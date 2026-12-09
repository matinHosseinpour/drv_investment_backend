import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';import os from 'node:os';import path from 'node:path';
const require=createRequire(import.meta.url),{assets,quote,history,view}=require('../engine/markets.cjs');
const {domesticBackupQuotes,domesticBackupUrl,wantsDomesticBackup}=require('../engine/iran-market-sources.cjs');
const now=Date.parse('2026-12-02T09:00:00Z'),usd=assets.find(a=>a.id==='usd');
test('Iran markets have explicit rial provenance; silver is 999 per gram and tether is IRR, not USD',()=>{
 assert.deepEqual(assets.map(a=>a.id),['usd','silver','usdt','eur','aed','usd_istanbul','usd_aed']);assert.equal(assets.find(a=>a.id==='usdt').instrument,'crypto-tether-irr');assert.equal(assets.find(a=>a.id==='silver').instrument,'silver_999');assert.ok(assets.filter(a=>a.instrument).every(a=>a.divisor===10&&a.currency==='IRT'&&a.sourceUrl.startsWith('https://')));
});
test('quotes convert rial exactly once and use the upstream Tehran timestamp, never retrieval as observation time',()=>{
 const raw={current:{[usd.instrument]:{p:'1,000,000',ts:'2026-12-02 12:29:00'}}},q=quote(raw,usd,now);
 assert.equal(q.value,100000);assert.equal(q.observedAt,'2026-12-02T08:59:00.000Z');assert.equal(q.retrievedAt,'2026-12-02T09:00:00.000Z');assert.equal(view(usd,{quote:q},null,now).status,'fresh');
 assert.equal(view(usd,{quote:q},null,now+21*60000).status,'stale');assert.equal(view(usd,{quote:q,error:true},null,now).status,'stale');assert.equal(view(usd,null,null,now).value,null);
 raw.current[usd.instrument].ts='2026-12-02 00:00:00';assert.equal(quote(raw,usd,now).timePrecision,'day');assert.equal(view(usd,{quote:quote(raw,usd,now)},null,now).status,'stale');
});
test('malformed, future and nonpositive quotes are rejected instead of fabricated',()=>{
 for(const row of [{p:'0',ts:'2026-12-02 12:29:00'},{p:'nan',ts:'2026-12-02 12:29:00'},{p:'100',ts:'2026-12-03 12:29:00'},{p:'100',ts:'2026-02-31 12:29:00'},{p:'100',ts:'12:00:00'}])assert.equal(quote({current:{[usd.instrument]:row}},usd,now),null);
});
test('daily history is sorted and deduplicated without forward filling or fake candles',()=>{
 const h=history({recordsTotal:4,data:[['100','90','110','105','','','2026/12/01'],['100','120','90','104','','','2026/11/29'],['100','90','110','106','','','2026/12/01']]},now);
 assert.equal(h.rows.length,2);assert.equal(h.rows[0].date,'2026-11-29');assert.equal(h.rows[0].close,10.4);assert.equal(h.rows[0].open,undefined);assert.equal(h.rows[1].close,10.6);assert.equal(h.rows[1].open,10);assert.equal(h.truncated,true);assert.equal(h.invalidCandles,1);assert.throws(()=>history({data:[]},now));
 const q={value:11,sourceDate:'2026-12-02',observedAt:'2026-12-02T08:59:00Z',retrievedAt:'2026-12-02T09:00:00Z'};assert.ok(Math.abs(view(usd,{quote:q},h,now).changePct-(11/10.6-1)*100)<1e-8);
});

test('quote/history cache shares inflight requests, preserves good data on failure, and bounds retries',async()=>{
 const directory=mkdtempSync(path.join(os.tmpdir(),'chart-market-health-')),sql=require('../tools/store.cjs').openStore(directory);const {MarketsService}=require('../dist/markets.js'),values=new Map(),db={sql,get:k=>values.get(k),set:(k,v)=>values.set(k,v)},service=new MarketsService(db),originalFetch=globalThis.fetch,env=process.env.NODE_ENV;
 process.env.NODE_ENV='development';let calls=0,broken=false;
 globalThis.fetch=async url=>{calls++;await new Promise(r=>setTimeout(r,5));if(broken)throw Error('offline');return new Response(JSON.stringify(String(url).includes('ajax.json')?{current:Object.fromEntries(assets.map(a=>[a.instrument,{p:'1,000,000',ts:new Date().toISOString().slice(0,10)+' 00:00:00'}]))}:{recordsTotal:1,data:[['100','90','110','105','','','2026/12/01']]}),{status:200});};
 try{
  const [a,b]=await Promise.all([service.summary(),service.summary()]);assert.equal(calls,2);assert.equal(a.items[0].value,b.items[0].value);
  const [h1,h2]=await Promise.all([service.history('usd'),service.history('usd')]);assert.equal(calls,3);assert.deepEqual(h1.rows,h2.rows);
  const saved=values.get('market:usd:history');assert.ok(h1.rows.length>8000);
  values.set('market:usd:history',JSON.stringify({...JSON.parse(saved),retrievedAt:'2020-01-01T00:00:00Z'}));values.delete('market:usd:historyAttempt');broken=true;
  const stale=await service.history('usd');assert.equal(stale.rows.length,h1.rows.length);assert.equal(stale.status,'stale');await service.history('usd');assert.equal(calls,4);
  values.delete('market:quotesAttempt');values.delete('market:quoteSchedule');await service.refreshQuotes();const offline=await service.summary();assert.equal(offline.items[0].value,100000);assert.equal(offline.items[0].fetchStatus,'failed');assert.equal(offline.items[0].observedAt,a.items[0].observedAt);
  await assert.rejects(service.history('https://untrusted.example/'));await service.onModuleDestroy();
 }finally{sql.close();rmSync(directory,{recursive:true,force:true});globalThis.fetch=originalFetch;if(env===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=env;}
});

test('domestic backup validates the Tehran publication time and keeps the original toman unit',()=>{
 const clock=Date.parse('2026-12-09T11:17:45Z');
 const raw={date:'1405/09/18',time:'14:46',rates:{dollar:100000,gold:10000000}};
 const rates=domesticBackupQuotes(raw,clock);
 assert.equal(rates.usd.value,100000);
 assert.equal(rates.gold18.value,10000000);
 assert.equal(rates.usd.observedAt,'2026-12-09T11:16:00.000Z');
 assert.equal(rates.usd.retrievedAt,'2026-12-09T11:17:45.000Z');
 assert.equal(rates.usd.timePrecision,'minute');
 assert.equal(rates.usd.sourceUnit,'IRT');
 assert.equal(rates.usd.divisor,1);
 for(const time of ['', '14:48', '99:10'])assert.deepEqual(domesticBackupQuotes({...raw,time},clock),{});
 assert.deepEqual(domesticBackupQuotes({...raw,date:'1405/09/17'},clock),{});
 assert.deepEqual(Object.keys(domesticBackupQuotes({...raw,rates:{dollar:'100000',gold:10000000}},clock)),['gold18']);
 assert.equal(wantsDomesticBackup({quote:{timePrecision:'second',observedAt:'bad time'}},clock),true);
 assert.equal(wantsDomesticBackup({quote:{timePrecision:'second',observedAt:'2026-12-09T11:18:00Z'}},clock),true);
 assert.equal(wantsDomesticBackup({quote:{timePrecision:'second',observedAt:'2026-12-09T11:17:00Z'}},clock),false);
 assert.equal(view(usd,{quote:rates.usd},null,clock).status,'fresh');
 const stale=view(usd,{quote:rates.usd},null,clock+90_000);
 assert.equal(stale.status,'stale');
 assert.equal(stale.value,100000);
 const old=domesticBackupQuotes({...raw,time:'14:43'},clock);
 assert.equal(view(usd,{quote:old.usd},null,clock).status,'stale');
});

test('both domestic assets fall back during a TGJU outage and return to TGJU when a newer quote arrives',async(t)=>{
 const directory=mkdtempSync(path.join(os.tmpdir(),'chart-market-fallback-'));
 const sql=require('../tools/store.cjs').openStore(directory);
 const {MarketsService}=require('../dist/markets.js');
 const {rialQuote,quoteState}=require('../engine/simulator.cjs');
 const clock=new Date('2026-12-09T11:17:45Z');
 t.mock.timers.enable({apis:['Date'],now:clock});
 const values=new Map();
 const db={sql,get:k=>values.get(k),set:(k,v)=>values.set(k,v)};
 const service=new MarketsService(db);
 const otherWorker=new MarketsService(db);
 let calls=0,primaryAvailable=false;
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async (url)=>{
  if(url===domesticBackupUrl){
   calls++;
   return Response.json({date:'1405/09/18',time:'14:47',rates:{dollar:100000,gold:10000000}});
  }
  if(!primaryAvailable||!String(url).includes('ajax.json'))return new Response(null,{status:503});
  const quote={ts:'2026-12-09 14:47:50',p:1000010};
  return Response.json({current:{price_dollar_rl:quote,geram18:{...quote,p:100000010}}});
 };
 // The clock is 14:47:45 in Tehran. An old cached rate starts both instruments on the primary.
 for(const id of ['usd','gold18']){
  values.set('market:'+id,JSON.stringify({quote:{value:1,sourceDate:'2026-12-09',
   observedAt:'2026-12-09T11:13:00.000Z',retrievedAt:clock.toISOString(),timePrecision:'second'}}));
 }
 try{
  await service.refreshQuotes();
  await Promise.all([service.refreshDomesticBackup(),service.refreshDomesticBackup(),otherWorker.refreshDomesticBackup()]);
  assert.equal(calls,1);
  for(const id of ['usd','gold18']){
   assert.equal(service.cachedQuote(id).quote.source,'Nerkhsanj');
   assert.equal((await service.quotesOnly()).items.find(item=>item.id===id).status,'fresh');
  }
  const dollars=service.cachedQuote('usd');
  assert.equal(rialQuote(dollars).quote.value,1000000);
  assert.equal(quoteState(rialQuote(dollars),+clock,'usd').reason,'QUOTE_TIME_PRECISION');
  t.mock.timers.tick(10_000);
  values.delete('market:quoteSchedule');
  await service.refreshQuotes();
  assert.equal(service.cachedQuote('usd').error,false);
  assert.equal(service.cachedQuote('usd').quote.source,'Nerkhsanj');
  primaryAvailable=true;
  values.delete('market:quoteSchedule');
  values.delete('market:quotesAttempt');
  await service.refreshQuotes();
  assert.equal((await service.quotesOnly()).items.find(item=>item.id==='usd').source,'TGJU');
  assert.equal(service.cachedQuote('usd').quote.value,100001);
  await service.refreshDomesticBackup();
  assert.equal(calls,1);
 }finally{
  globalThis.fetch=originalFetch;
  await Promise.all([service.onModuleDestroy(),otherWorker.onModuleDestroy()]);
  sql.close();
  rmSync(directory,{recursive:true,force:true});
 }
});
