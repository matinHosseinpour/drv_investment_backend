import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import core from '../engine/iran-gold.cjs';
import calendar from '../engine/gold-ridge-engine.js';
import origin from '../engine/live-origin.cjs';
import {IranGoldService} from '../dist/iran-gold.js';
test('V1 keeps the exact ounce/purity expression and IRR units from the supplied specification',()=>{assert.ok(Math.abs(core.price(3754.41,2940500)-266204386.31)<.01);for(const v of [0,-1,null,NaN,Infinity])assert.equal(core.price(3754.41,v),null);});
test('daily rolling origins use pre-2000 warm-up, shift each day and reject target/future quotes',()=>{const input={start:'2000-01-01',end:'2000-01-04',today:'2000-01-05',actual:[['2000-01-01',5000],['2000-01-02',5100]],gold:[['1999-12-31',100],['2000-01-01',200],['2000-01-02',300],['2000-01-05',999999]],usd:[['1999-12-31',1000],['2000-01-01',2000],['2000-01-02',3000],['2000-01-05',999999]]},result=core.historical(input);assert.deepEqual(result.records.map(r=>r.originDate),['1999-12-31','2000-01-01','2000-01-02','2000-01-03']);assert.deepEqual(result.records.map(r=>r.predictions[core.ID].price),[core.price(100,1000),core.price(200,2000),core.price(300,3000),core.price(300,3000)]);const changed=core.historical({...input,gold:input.gold.slice(0,-1),usd:input.usd.slice(0,-1)});assert.deepEqual(result,changed);assert.equal(result.summary[core.ID].count,2);});
test('stale prior quotes and missing market targets stay unavailable, without invented actuals or zero metrics',()=>{const r=core.historical({gold:[['1999-12-28',100]],usd:[['1999-12-28',1000]],actual:[],start:'2000-01-01',end:'2000-01-02'});assert.ok(r.records.every(r=>r.actual===null&&r.predictions[core.ID]===null));assert.equal(r.summary[core.ID].mae,null);});
test('future V1 uses only both exact-date issued input predictions, never target-day actuals, interpolation or later origins',()=>{const row=(date,originDate,key,value)=>({date,originDate,actual:999999,predictions:{[key]:{price:value}}}),r=core.future({today:'2026-12-05',end:'2026-12-08',goldModel:'G',usdModel:'D',gold:[row('2026-12-06','2026-12-05','G',4000),row('2026-12-07','2026-12-06','G',4100)],usd:[row('2026-12-06','2026-12-05','D',3000000),row('2026-12-08','2026-12-05','D',3100000)]});assert.equal(r[0].predictions[core.ID].price,core.price(4000,3000000));assert.equal(r[1].predictions[core.ID],null);assert.equal(r[2].predictions[core.ID],null);});

for(const missing of ['gold','usd']){
 test(`V1 returns archived prices and back history when the ${missing} forecast snapshot is absent`,async()=>{
  const today=origin.tehranDay();
  const date=calendar.addDays(today,-2);
  const priorDate=calendar.addDays(date,-1);
  const histories={
   gold18:[{date,close:15000000}],
   gold_world:[{date:priorDate,close:4000}],
   usd:[{date:priorDate,close:300000}],
  };
  const markets={history:async asset=>({rows:histories[asset],status:'archive',archiveSources:[]})};
  const forecastCalls=[];
  const gold={current:()=>missing==='gold'?undefined:{id:'gold-active'},prepareHorizons:()=>forecastCalls.push('gold')};
  const usd={current:()=>missing==='usd'?null:{id:'usd-active'},defaults:()=>forecastCalls.push('usd')};
  const report=await new IranGoldService(markets,gold,usd).prepareDefault(null,null);

  assert.deepEqual(forecastCalls,[]);
  assert.equal(report.futureStatus,'input_forecast_unavailable');
  assert.equal(report.records[0].date,date);
  assert.equal(report.records[0].actual,150000000);
  assert.equal(report.records[0].predictions[core.ID].price,core.price(4000,3000000));
  assert.equal(report.metrics.count,1);
  const future=report.records.filter(row=>row.kind==='conditional_input_forecasts');
  assert.equal(future[0].date,calendar.addDays(today,1));
  assert.equal(future.at(-1).date,calendar.addMonths(today,5));
  assert.ok(future.every(row=>row.predictions[core.ID]===null&&row.actual===null));
 });
}
