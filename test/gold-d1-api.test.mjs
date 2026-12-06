import 'reflect-metadata';
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),directory=mkdtempSync(path.join(tmpdir(),'gold-d1-service-'));
process.env.NODE_ENV='test';process.env.CHART_ISOLATED_PREVIEW='true';process.env.STORAGE_DIR=directory;
const {ModelsService}=await import('../dist/models.js'),db=require('../tools/store.cjs').openStore(directory);
const service=new ModelsService({sql:db,get(){},set(){}});
after(()=>{service.onModuleDestroy();db.close();rmSync(directory,{recursive:true,force:true});});
// The user-provided worked example supplies this projection fixture.
// These service cases make no historical-data or fitted-model claim.
const sourceId='b'.repeat(64),archive={schemaVersion:'gold_d1_archive_1',sourceId,asOfDate:'2026-06-26',prices:[{date:'2026-06-26',value:4071.69}],records:[{originDate:'2026-06-25',targetDate:'2026-06-26',actual:4071.69,price:4073.61,appliedModel:'V23-D1-LC'}],factorSeries:{PHILC:[['2026-06-25',0.054730954485260]]}};
writeFileSync(path.join(directory,'gold-d1.json'),JSON.stringify(archive));
test('daily metadata and observations never leak factors to a forecast-only projection',()=>{
 const clean=service.dailyView();assert.ok(!('factors' in clean)&&!('selection' in clean)&&!('factorSeries' in clean));
 const full=service.dailyView(undefined,true);assert.ok(full.factors.some(f=>f.id==='PHILC'&&f.inFormula));
 assert.ok(service.dailyMetadata().defaultFeatureIds.includes('PHILC'));
 assert.equal(service.dailyFactorSeries(['PHILC'],'2026-01-01','2026-12-01',sourceId).series[0].observations,1);
 assert.throws(()=>service.dailyFactorSeries(['PHILC'],'2026-01-01','2026-12-01','c'.repeat(64)),e=>e.getStatus()===409);
});
test('custom daily request rejects forged coefficients, unknown factors and stale input identities before starting a worker',async()=>{
 await assert.rejects(service.dailySelection({featureIds:['Y2'],sourceId,coefficients:[1]}),e=>e.getStatus()===400);
 await assert.rejects(service.dailySelection({featureIds:['DXY'],sourceId}),e=>e.getStatus()===400);
 await assert.rejects(service.dailySelection({featureIds:['Y2'],sourceId:'c'.repeat(64)}),e=>e.getStatus()===409);
 await assert.rejects(service.dailySelection({featureIds:['Y2'],sourceId}),e=>e.getStatus()===503);
});
