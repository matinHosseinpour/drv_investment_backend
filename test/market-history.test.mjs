import {test} from 'node:test';import assert from 'node:assert/strict';import source from '../engine/market-history.cjs';
const row=(date,close,open=close,low=close,high=close)=>[String(open),String(low),String(high),String(close),'0','0',date.replaceAll('-','/')];
test('all pages are loaded with original dates/units, while invalid OHLC stays close-only',async()=>{
 const calls=[],pages=[{recordsTotal:3,data:[row('2026-12-04',30000),row('2026-12-03',28000,29000,29500,29000)]},{recordsTotal:3,data:[row('1981-09-29',270)]}];
 const r=await source.history('price_dollar_rl',async url=>{calls.push(new URL(url));return pages[calls.length-1];},{pageSize:2,now:Date.parse('2026-12-06'),divisor:10});
 assert.deepEqual(calls.map(u=>u.searchParams.get('start')),['0','2']);assert.deepEqual(r.rows.map(x=>[x.date,x.close]),[['1981-09-29',27],['2026-12-03',2800],['2026-12-04',3000]]);assert.equal(r.rows[1].ohlcValid,false);assert.equal(r.rows[1].open,undefined);assert.equal(r.totalReported,3);assert.equal(r.truncated,false);
});
test('an empty or changing continuation fails instead of publishing a partial archive as complete',async()=>{
 for(const tail of [{recordsTotal:3,data:[]},{recordsTotal:4,data:[row('2000-01-03',10)]}]){let n=0;await assert.rejects(source.history('ons',async()=>n++?tail:{recordsTotal:3,data:[row('2026-12-04',20),row('2026-12-03',19)]},{pageSize:2}),/INCOMPLETE_MARKET_HISTORY/);}
 await assert.rejects(source.history('ons',async()=>({recordsTotal:50001,data:[row('2000-01-03',10)]})),/INCOMPLETE_MARKET_HISTORY/);
});
test('oversized and repeated pages cannot be accepted as complete history',async()=>{
 await assert.rejects(source.history('ons',async()=>({recordsTotal:1,data:[row('2000-01-03',10),row('2000-01-02',9)]})),/INCOMPLETE_MARKET_HISTORY/);
 await assert.rejects(source.history('ons',async()=>({recordsTotal:4,data:[row('2000-01-03',10),row('2000-01-02',9)]}),{pageSize:2}),/REPEATED_MARKET_HISTORY_PAGE/);
});
