import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';import os from 'node:os';import path from 'node:path';
const require=createRequire(import.meta.url),{assets,quote,history,view}=require('../engine/markets.cjs');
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
  const [a,b]=await Promise.all([service.summary(),service.summary()]);assert.equal(calls,3);assert.equal(a.items[0].value,b.items[0].value);
  const [h1,h2]=await Promise.all([service.history('usd'),service.history('usd')]);assert.equal(calls,4);assert.deepEqual(h1.rows,h2.rows);
  const saved=values.get('market:usd:history');assert.ok(h1.rows.length>8000);
  values.set('market:usd:history',JSON.stringify({...JSON.parse(saved),retrievedAt:'2020-01-01T00:00:00Z'}));values.delete('market:usd:historyAttempt');broken=true;
  const stale=await service.history('usd');assert.equal(stale.rows.length,h1.rows.length);assert.equal(stale.status,'stale');await service.history('usd');assert.equal(calls,5);
  values.delete('market:quotesAttempt');values.delete('market:quoteSchedule');await service.refreshQuotes();const offline=await service.summary();assert.equal(offline.items[0].value,100000);assert.equal(offline.items[0].fetchStatus,'failed');assert.equal(offline.items[0].observedAt,a.items[0].observedAt);
  await assert.rejects(service.history('https://untrusted.example/'));await service.onModuleDestroy();
 }finally{sql.close();rmSync(directory,{recursive:true,force:true});globalThis.fetch=originalFetch;if(env===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=env;}
});
