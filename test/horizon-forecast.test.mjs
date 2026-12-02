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

test('live forecasts roll from today using dated inputs, refit matured labels, and exclude all later observations',async()=>{
 const requested='2026-12-01',{tehranDay}=require('../engine/live-origin.cjs');assert.equal(tehranDay(new Date('2026-12-01T20:29:59Z')),'2026-12-01');assert.equal(tehranDay(new Date('2026-12-01T20:30:00Z')),'2026-12-02');
 const archive=structuredClone(data);archive.provisionalQuotes=[{date:requested,value:3700,status:'provisional',observedAtUTC:'2026-12-01T10:00:00Z'}];
 const original=await new Engine(archive).run({model:'V20',live:true,originDate:requested});
 assert.equal(original.settings.start,requested);assert.equal(original.horizons[0].targetDate,'2026-12-08');assert.equal(original.originGold,3700);assert.equal(original.originBasis.gold.status,'provisional');assert.ok(original.fittedModels>140);assert.ok(original.inputAudit.maxTrainingTarget<requested);
 assert.ok(original.originBasis.featureCarry.some(r=>r.id==='Q'));assert.ok(original.originBasis.featureCarry.every(r=>r.featureDate<requested));
 const changed=structuredClone(archive);changed.asOfDate='2026-12-02';changed.gold.push(['2026-12-02',999999]);changed.series.DGS2.push(['2026-12-02',99]);changed.series.DGS10.push(['2026-12-02',99]);changed.provisionalQuotes.push({date:'2026-12-02',value:999999,status:'provisional'});
 const again=await new Engine(changed).run({model:'V20',live:true,originDate:requested});assert.equal(again.forecastFingerprint,original.forecastFingerprint);
 const rolled=await new Engine(archive).run({model:'V20',live:true,originDate:'2026-12-02'});assert.equal(rolled.settings.start,'2026-12-02');assert.equal(rolled.horizons[0].targetDate,'2026-12-09');assert.notEqual(rolled.forecastFingerprint,original.forecastFingerprint);assert.equal(rolled.originBasis.gold.date,requested);
 assert.deepEqual(archive.gold,data.gold);assert.equal(archive.gold.some(([date])=>date===requested),false);
});
