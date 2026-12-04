import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),c=require('../engine/data-cadence.cjs');
test('the lightweight quote endpoint filters symbols by current chart grants',async()=>{
 const {MarketsController}=require('../dist/markets.js');const controller=new MarketsController({quotesOnly:async()=>({pollIntervalMs:2000,items:[{id:'gold_world',value:1},{id:'usd',value:2},{id:'silver',value:3}]})});
 assert.deepEqual((await controller.quotes({user:{role:'user',access:{permissions:['gold.chart.read']}}})).items,[{id:'gold_world',value:1}]);
 assert.deepEqual((await controller.quotes({user:{role:'user',access:{permissions:[]}}})).items,[]);
});
test('USD daily source checks do not redownload a monthly CPI series before its own deadline',async()=>{
 const {collect}=require('../engine/usd-data.cjs'),previous=structuredClone(require('../seed/usd-models.json')),now=Date.now(),calls=[];
 previous.sources=['usd','aed','herat','cpi'].map(id=>({id,status:'fresh',...c.checked('usd_'+id,{},true,id==='cpi'?now:now-2*c.HOUR)}));
 const next=await collect(previous,'2026-12-04',async url=>{calls.push(url);throw Error('offline test');});
 assert.ok(calls.length>=3);assert.ok(calls.every(url=>!url.includes('IMF.CPI')));assert.deepEqual(next.cpi,previous.cpi);assert.equal(next.sources.find(s=>s.id==='cpi').cached,true);assert.equal(next.sources.find(s=>s.id==='cpi').lastAttemptAt,previous.sources.find(s=>s.id==='cpi').lastAttemptAt);
});
test('every configured and unknown source is bounded to twelve hours',()=>{
 for(const id of [...Object.keys(c.policies),'future-new-source']){
  const p=c.policy(id,Date.parse('2026-12-03T02:00:00Z'));assert.ok(p.intervalMs>=2000&&p.intervalMs<=12*3600000,id);
  const at=Date.parse('2026-12-03T02:00:00Z'),s={lastAttemptAt:new Date(at).toISOString(),nextAt:new Date(at+7*86400000).toISOString()};assert.ok(c.nextAt(id,s,at)<=at+c.MAX_INTERVAL,id);
 }
 assert.equal(c.policy('quotes').intervalMs,2000);assert.equal(c.policy('industrial').intervalMs,900000);assert.equal(c.policy('silver').intervalMs,c.MAX_INTERVAL);
});
test('H15 publication window accelerates a saved deadline in EST and EDT',()=>{
 for(const date of ['2026-12-03T21:16:00Z','2026-07-02T20:16:00Z']){
  const now=Date.parse(date),s={lastAttemptAt:new Date(now-20*60000).toISOString(),nextAt:new Date(now+5*3600000).toISOString()};
  assert.equal(c.policy('DGS2',now).intervalMs,15*60000);assert.equal(c.due('DGS2',s,now),true);
 }
 assert.equal(c.policy('DGS10',Date.parse('2026-12-05T21:16:00Z')).intervalMs,6*3600000);
});
test('COT uses Friday publication time, not the Tuesday position date',()=>{
 assert.equal(c.policy('cot',Date.parse('2026-12-04T20:31:00Z')).intervalMs,900000);
 assert.equal(c.policy('cot',Date.parse('2026-12-01T20:31:00Z')).intervalMs,c.MAX_INTERVAL);
});
test('source errors back off without becoming fresh, and never exceed twelve hours',()=>{
 const now=Date.parse('2026-12-03T01:00:00Z'),good=c.checked('quotes',{},true,now),bad=c.checked('quotes',good,false,now+2000,'HTTP_429');
 assert.equal(bad.lastSuccessAt,good.lastSuccessAt);assert.equal(bad.code,'HTTP_429');assert.equal(c.due('quotes',bad,now+4000),false);assert.ok(Date.parse(bad.nextAt)>now+4000);
 for(const id of Object.keys(c.policies)){const s=c.checked(id,{failures:100},false,now);assert.ok(Date.parse(s.nextAt)-now<=c.MAX_INTERVAL);}
 assert.equal(c.due('quotes',{lastAttemptAt:'2099-01-01'},now),true);
});
