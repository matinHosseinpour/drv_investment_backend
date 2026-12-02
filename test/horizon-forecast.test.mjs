import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{Engine,quantile}=require('../engine/gold-horizon-forecast.cjs'),dates=require('../engine/gold-ridge-engine.js'),data=JSON.parse(readFileSync(new URL('../seed/models.json',import.meta.url)));let saved;
const base=()=>saved??=new Engine(data).run({model:'V20'});
test('six direct horizon paths have genuine rolling-origin 10–90 log-error bands and audited label cutoffs',async()=>{
 const r=await base(),version='V20';assert.equal(r.horizons.length,6);assert.deepEqual(r.horizons.map(h=>h.id),['week','m1','m2','m3','m4','m5']);assert.equal(r.horizons[0].targetDate,dates.addDays(r.settings.start,7));for(let i=1;i<=5;i++)assert.equal(r.horizons[i].targetDate,dates.addMonths(r.settings.start,i));
 assert.ok(r.inputAudit.maxTrainingTarget<r.settings.start);assert.ok(r.inputAudit.maxCalibrationOutcome<=r.settings.start);assert.equal(r.models.length,r.records.length);
 for(const row of r.records){const p=row.predictions[version];assert.ok(p.price>0);assert.ok(row.lower>0&&row.upper>=row.lower);assert.ok(row.calibration.n>=30);assert.ok(row.calibration.samples.every(s=>s.maxTrainingTarget<s.originDate&&s.targetDate<=r.settings.start&&s.originDate<s.targetDate));
  const errors=row.calibration.samples.map(s=>100*Math.log(s.actual/s.prediction));assert.ok(Math.abs(quantile(errors,.1)-row.calibration.q10)<1e-10);assert.ok(Math.abs(row.lower-p.price*Math.exp(row.calibration.q10/100))<1e-8);assert.ok(Math.abs(row.upper-p.price*Math.exp(row.calibration.q90/100))<1e-8);
 }
 for(const h of r.horizons){assert.equal(h.points.length,h.horizonDays+1);assert.equal(h.points[0].lower,r.originGold);assert.equal(h.points[0].upper,r.originGold);assert.equal(h.points.at(-1).value,h.endpoint.price);}
});
test('an archived calibration prediction equals a fresh fit using only its own historical origin',async()=>{
 const r=await base(),sample=r.records[6].calibration.samples.at(-4),historical=await new Engine(data).run({model:'V20',originDate:sample.originDate});assert.ok(Math.abs(historical.records[6].predictions.V20.price-sample.prediction)<1e-8);
});
test('post-origin outcomes, indicators, unreleased reports and provided coefficients do not change forecasts or bands',async()=>{
 const originDate='2024-02-01',original=await new Engine(data).run({model:'V20',originDate}),changed=structuredClone(data),change=rows=>rows.map(r=>[r[0],...r.slice(1).map(v=>typeof v==='number'&&(r[0].length===7?r[0]>=originDate.slice(0,7):r[0]>originDate)?v*1.6+777:v)]);
 changed.gold=change(changed.gold);changed.gld=change(changed.gld);changed.silverMonthly=change(changed.silverMonthly);for(const [id,rows] of Object.entries(changed.series))changed.series[id]=change(rows);changed.shanghaiPremium.monthly=change(changed.shanghaiPremium.monthly);changed.v20Inputs.cot=changed.v20Inputs.cot.map(r=>r.availableDate>originDate?{...r,value:99999}:r);changed.v20Inputs.cpiFirstRelease=changed.v20Inputs.cpiFirstRelease.map(r=>r.releaseDate>originDate?{...r,value:99999}:r);for(const m of changed.models){m.intercept=1e9;m.coef=m.coef.map(()=>1e9);}changed.provisionalQuotes=[{date:originDate,value:999999}];const result=await new Engine(changed).run({model:'V20',originDate});assert.equal(result.forecastFingerprint,original.forecastFingerprint);assert.deepEqual(result.horizons,original.horizons);
});
test('insufficient calibration stays unavailable, cancellation and registered model validation work',async()=>{
 const r=await new Engine(data).run({model:'V20',originDate:'2018-01-03'});assert.ok(r.records.some(row=>row.calibration.n<30));assert.ok(r.records.filter(row=>row.calibration.n<30).every(row=>row.lower===null&&row.upper===null));await assert.rejects(new Engine(data).run({model:'V20'},{shouldCancel:()=>true}),/CANCELLED/);await assert.rejects(new Engine(data).run({model:'UNKNOWN'}),/UNKNOWN_MODEL/);assert.equal(quantile([], .1),null);assert.equal(quantile([1,2,3,4],.5),2.5);
});
