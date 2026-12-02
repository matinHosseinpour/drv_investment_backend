import {test} from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),data=require('../seed/models.json'),factors=require('../engine/factor-selection.cjs'),core=require('../engine/gold-models-engine.js'),direct=require('../engine/gold-target-revision-engine.js');
test('registered factor sets preserve exact existing predictions and canonical ordering',()=>{
 const original=new core.Engine(data).run({start:'2025-01-01',end:'2026-11-30'}),selection=factors.resolve(data,['V','S','U','Y2']);assert.equal(selection.model.id,'V1');assert.equal(selection.custom,false);const r=factors.selectReport(original,selection);assert.equal(r.modelSpecifications.length,1);assert.deepEqual(r.records.map(row=>row.predictions.V1),original.records.map(row=>row.predictions.V1));assert.deepEqual(Object.keys(r.records[0].predictions),['V1']);assert.equal(factors.resolve(data).model.id,data.models.at(-1).id);
});
test('non-prefix subsets refit intercept, normalization and coefficients using only active factors',()=>{
 const selection=factors.resolve(data,['A','Y2']),engine=new core.Engine(factors.dataset(data,selection)),id=selection.model.id,model=engine.models('2026-11-27').at(-1),rows=engine.customCohorts.get(id).training.filter(r=>r.targetDate<=model.cutoff),stats=direct.moments(2);
 for(const row of rows)direct.accumulate(stats,row.values,row.y,row,row.targetDate);const independent=direct.fit(stats,[0,1],data.policy.lambda);
 assert.deepEqual(model.featureIds,['Y2','A']);assert.equal(model.n,independent.n);assert.ok(Math.abs(model.intercept-independent.intercept)<1e-8);model.coef.forEach((value,i)=>assert.ok(Math.abs(value-independent.coef[i])<1e-8));
 const row=engine.history.at(-1),p=core.prediction(row.p,row.values,model);assert.ok(Math.abs(p.price-row.p*Math.exp((model.intercept+model.coef[0]*row.values[0]+model.coef[1]*row.values[22])/100))<1e-8);
 const changed=structuredClone(data);changed.gld=[];const other=new core.Engine(factors.dataset(changed,selection)).models('2026-11-27').at(-1);assert.deepEqual(other.coef,model.coef);assert.equal(other.n,model.n);
});
test('custom direct horizons preserve selected features and historical cutoffs',async()=>{
 const selected=factors.resolve(data,['Y2','A']),d=factors.dataset(data,selected),r=await new(require('../engine/gold-horizon-forecast.cjs').Engine)(d).run({model:selected.model.id,originDate:'2024-02-01'}),trimmed=factors.selectReport(r,selected);
 assert.equal(trimmed.modelSpecifications.length,1);assert.ok(trimmed.models.length>100);assert.ok(trimmed.models.every(m=>m.featureIds.join(',')==='Y2,A'&&m.maxTargetDate<'2024-02-01'));assert.ok(trimmed.records.every(row=>Object.keys(row.predictions).length===1));
});
test('factor overlays expose original rates and transformed inputs without future scenario values',()=>{
 const r=factors.factorContext(data,['Y2','Y10','A'],'2025-01-01','2027-01-01','snapshot');assert.equal(r.snapshotId,'snapshot');assert.deepEqual(r.series.find(s=>s.id==='Y2').points,data.series.DGS2.filter(r=>r[0]>='2025-01-01'&&r[0]<=data.referenceDate&&Number.isFinite(r[1])));assert.ok(r.series.every(s=>s.points.every(p=>p[0]<=data.referenceDate)));assert.equal(factors.catalogue(data).filter(f=>f.inFormula).length,23);
 for(const ids of [['Y2','Y2'],['BAD'],'Y2'])assert.throws(()=>factors.resolve(data,ids),/INVALID_FACTORS/);assert.throws(()=>factors.factorContext(data,['BAD'],'2025-01-01','2026-01-01','s'),/INVALID_FACTORS/);
});
