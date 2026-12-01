import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{Engine,freezeData,originDate}=require('../engine/gold-fixed-origin-engine.js'),dates=require('../engine/gold-ridge-engine.js');
const data=JSON.parse(readFileSync(new URL('../seed/models.json',import.meta.url))),cutoff='2024-02-01';
let baseline;
const base=()=>baseline??=new Engine(data).run({originDate:cutoff});

test('all daily horizons are fitted once at the fixed origin using matured labels only',async()=>{
 const r=await base();assert.equal(r.settings.end,'2024-07-01');assert.equal(r.records.length,151);assert.equal(r.fittedModels,151*14);
 assert.ok(r.models.every(m=>m.fittedAt===cutoff&&m.cutoff===cutoff&&m.maxTargetDate<=cutoff));
 for(const row of r.records){assert.equal(row.originDate,cutoff);assert.equal(row.sourceDate,cutoff);assert.equal(row.trainingCutoff,cutoff);assert.equal(row.date,dates.addDays(cutoff,row.horizonDays));}
 assert.equal(r.records.find(r=>r.date==='2024-02-03').actual,null); // Saturday is not an invented actual.
 assert.ok(r.records.some(r=>r.date==='2024-02-03'&&r.predictions.V20));
 assert.ok(r.summary.V20.n<r.records.length);assert.equal(r.inputAudit.maximumTrainingTarget,cutoff);
});

test('changing ALL post-origin market observations, unreleased reports and reference coefficients leaves the forecast byte-identical',async()=>{
 const original=await base(),changed=structuredClone(data);
 const perturb=rows=>rows.map(r=>[(r[0]),...r.slice(1).map(v=>typeof v==='number'&&(r[0].length===7?r[0]>=cutoff.slice(0,7):r[0]>cutoff)?v*1.7+987:v)]);
 changed.gold=perturb(changed.gold);changed.gld=perturb(changed.gld);changed.silverMonthly=perturb(changed.silverMonthly);
 for(const [id,rows] of Object.entries(changed.series))changed.series[id]=perturb(rows);
 changed.shanghaiPremium.monthly=perturb(changed.shanghaiPremium.monthly);
 changed.v20Inputs.cot=changed.v20Inputs.cot.map(r=>r.availableDate>cutoff?{...r,value:99999}:r);
 changed.v20Inputs.cot.push({...changed.v20Inputs.cot[0],reportDate:'2024-01-30',availableDate:'2024-02-09',value:999999});
 changed.v20Inputs.cpiFirstRelease.push({period:'2023-12',releaseDate:'2024-02-02',value:999999,firstRelease:true});
 for(const m of changed.models){m.intercept=1e9;m.coef=m.coef.map(()=>1e9);}
 changed.provisionalQuotes=[{date:cutoff,value:999999}];
 const r=await new Engine(changed).run({originDate:cutoff});
 assert.equal(r.forecastFingerprint,original.forecastFingerprint);assert.deepEqual(r.models,original.models);
 assert.deepEqual(r.records.map(row=>row.predictions),original.records.map(row=>row.predictions));
 assert.notEqual(r.summary.V20.mape,original.summary.V20.mape); // Actuals affect scoring, not predictions.
});

test('data fence removes future observations, reference fits, current partial months and unreleased COT/CPI before feature construction',()=>{
 const f=freezeData(data,cutoff);assert.equal(f.referenceDate,cutoff);assert.ok(f.models.every(m=>m.coef===undefined&&m.intercept===undefined));
 for(const rows of Object.values(f.series))assert.ok(rows.every(r=>r[0].length===7?r[0]<'2024-02':r[0]<=cutoff));
 assert.ok(f.v20Inputs.cot.every(r=>r.availableDate<=cutoff));assert.ok(f.v20Inputs.cpiFirstRelease.every(r=>r.releaseDate<=cutoff));assert.deepEqual(f.provisionalQuotes,[]);
});

test('non-trading origins normalize backward only, invalid/future origins fail and cancellation is supported',async()=>{
 assert.equal(originDate(data,'2024-02-04',false),'2024-02-02');
 assert.throws(()=>originDate(data,'2099-01-01',false));assert.throws(()=>originDate(data,'2024-02-30',false));
 await assert.rejects(()=>new Engine(data).run({originDate:cutoff},{shouldCancel:()=>true}),/CANCELLED/);
});

test('incomplete five-month windows retain daily forecasts without inventing future actuals or accuracy',async()=>{
 const recent=structuredClone(data);recent.models=[recent.models[0]];
 const last=originDate(recent,recent.asOfDate,false),r=await new Engine(recent).run({originDate:last});
 assert.equal(r.settings.end,dates.addMonths(last,5));assert.ok(r.records.every(row=>row.actual===null));
 assert.ok(r.records.every(row=>row.predictions.V1?.price>0));assert.equal(r.summary.V1.n,0);assert.equal(r.summary.V1.mape,null);assert.equal(r.summary.V1.endpointActual,null);
});
