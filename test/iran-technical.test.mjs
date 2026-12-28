import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import Database from 'better-sqlite3';
import engine from '../engine/iran-technical.cjs';
import access from '../engine/access.cjs';
import reports from '../engine/iran-reports.cjs';
const {history,technical,identify,validId}=engine;
const snapshot=name=>JSON.parse(gunzipSync(readFileSync(new URL('../seed/iran-'+name+'.json.gz',import.meta.url))));
const seed=snapshot('technical'),isin='IRO1MSMI0001',symbol='فملی',now=Date.parse('2026-12-28T19:00:00Z');
const trade=(day=28)=>({instrumentid:isin,devenrlc:20261200+day,lasttradedate:'2026-12-'+day+'T12:30:03',
 highvalue:33330,lowvalue:31750,lastprice:31930,tradevolume:609084147,closingprice:32360,yesterdayPrice:32350,firstPrice:32350});
function fixture(t,known=true){
 const db=new Database(':memory:');t.after(()=>db.close());
 db.exec('CREATE TABLE ir_issuers(symbol TEXT PRIMARY KEY,name TEXT)');
 const {directory}=seed;
 for(const s of [symbol,'فولاد'])db.prepare('INSERT INTO ir_issuers VALUES(?,?)').run(s,directory[s].name);
 const calls=[],replies=[];
 let time=now;
 const build=()=>technical(db,{directory:known?directory:{},snapshots:{}},{now:()=>time,request:async(url,options)=>{
  calls.push(url);assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
  return replies.shift();
 }});
 return {db,build,calls,replies,advance:ms=>{time+=ms;},...build()};
}
test('seed issuer IDs are unique, dated and linked to the correct Codal listings',()=>{
 const {directory,snapshots}=seed;
 const issuers=snapshot('issuers').filter(x=>x.t===1);
 const ids=new Set();
 for(const [s,record] of Object.entries(directory)){
  assert.equal(record.name,reports.clean(issuers.find(r=>reports.clean(r.sy)===s).n));
  assert.ok(validId(record.id));assert.ok(!ids.has(record.id));ids.add(record.id);
 }
 assert.equal(ids.size,911);
 for(const [s,record] of Object.entries(snapshots)){
  assert.equal(record.isin,directory[s].id);
  const {rows}=record.history;
  assert.ok(rows.every((r,i)=>r.ohlcValid&&(!i||rows[i-1].date<r.date)&&r.low<=r.close&&r.high>=r.close&&r.volume>0));
 }
 assert.equal(snapshots[symbol].history.rows.length,4355);
 assert.deepEqual(snapshots[symbol].history.rows.at(-1),history([trade()],isin,now).rows[0]);
 assert.equal(snapshots['مایکت'].history.rejected,1);
 assert.equal(snapshots['آریا'].history.rows.length,1339);
});
test('last trade is distinct from closing price, no invented OHLC, dates, volume or cross-instrument rows',()=>{
 const sample=trade(),bad=[{lastprice:34000},{firstPrice:null},{tradevolume:0},{devenrlc:20261229},{lasttradedate:'2026-02-30',devenrlc:20260230}];
 const parsed=history([sample,...bad.map(v=>({...sample,...v})),trade(29),trade(27)],isin,now);
 assert.equal(parsed.rejected,6);
 assert.deepEqual(parsed.rows.map(b=>b.date),['2026-12-27','2026-12-28']);
 assert.equal(parsed.rows[0].close,31930);assert.equal(parsed.rows[0].settlement,32360);
 assert.throws(()=>history([{...sample,instrumentid:'IRO1FOLD0001'}],isin,now),/identity/);
 assert.throws(()=>history([sample,{...sample,lastprice:32000}],isin,now),/conflict/);
});
test('exact ordinary symbol only, never guess between multiple or partial matches',async t=>{
 const item={instrument_Name:'فملي',subgroupname:'سهام عادی بورس',markettypeid:'NO',instrumentid:isin};
 for(const result of [{items:[item,item]},{items:[item],hasNextPage:true},{items:[{...item,instrument_Name:'فملیح'}]},{items:[{...item,markettypeid:'BL'}]}])assert.equal(identify(result,symbol),null);
 const f=fixture(t,false);
 assert.equal(f.read('https://other.invalid',true),null);
 assert.equal(f.read(symbol,false).status,'offline');await f.tick();assert.equal(f.calls.length,0);
 f.replies.push(Response.json({items:[item]}),Response.json([trade()]));
 f.read(symbol,true);await f.tick();assert.equal(f.read(symbol,true).isin,isin);
 await f.tick();assert.equal(f.calls.length,1);
 f.advance(12000);await f.tick();assert.equal(f.read(symbol,true).status,'ready');
 assert.equal(f.calls[1],'https://webgw.tse.ir/InstrumentProvider/api/v1/History/Archive/fa?InstrumentId='+isin);
});
test('multiple tabs and workers share one queue, no truncation or stale replacement, retained through restart',async t=>{
 const f=fixture(t),other=f.build();
 for(let i=0;i<12;i++)assert.equal(f.read(symbol,true).status,'queued');
 f.replies.push(Response.json([trade(),trade(27)]),Response.json([trade()]));
 await Promise.all([f.tick(),other.tick()]);assert.equal(f.calls.length,1);
 assert.equal(other.read(symbol,true).rows.length,2);
 f.advance(4*3600000);assert.equal(other.read(symbol,true).status,'queued');await f.tick();
 const result=f.build().read(symbol,true);
 assert.equal(result.status,'failed');assert.equal(result.rows.length,2);assert.equal(result.received,now);
 f.advance(2*86400000);assert.equal(f.read(symbol,false).stale,true);
});
test('rate limits, Retry-After and HTML challenge stop the entire queue across restarts',async t=>{
 for(const response of [new Response('blocked',{status:403}),new Response('busy',{status:429,headers:{'retry-after':'18000'}}),new Response('<html>')]){
  const f=fixture(t);f.replies.push(response);
  f.read(symbol,true);f.read('فولاد',true);await f.tick();
  f.advance((response.status===429?18000:14400)*1000-1);
  const other=f.build();await other.tick();assert.equal(f.calls.length,1);assert.equal(other.read('فولاد',true).status,'paused');
 }
});
test('Iran chart, export and drawings depend on issuer access, no implicit analyst grant',()=>{
 const chart='iran_equities.chart.read';
 assert.deepEqual(access.normalize(['iran_equities.export']),[chart,'iran_equities.export','iran_stocks.read']);
 assert.deepEqual(access.effective(['iran_equities.drawings.write'],['iran_stocks.read']),[]);
 assert.ok(!access.presets.find(p=>p.id==='analyst').permissions.includes(chart));
});
