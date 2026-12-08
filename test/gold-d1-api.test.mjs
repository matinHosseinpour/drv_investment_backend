import 'reflect-metadata';
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),directory=mkdtempSync(path.join(tmpdir(),'gold-d1-service-'));
process.env.NODE_ENV='test';process.env.CHART_ISOLATED_PREVIEW='true';process.env.STORAGE_DIR=directory;
const {ModelsService}=await import('../dist/models.js'),db=require('../tools/store.cjs').openStore(directory);
const service=new ModelsService({sql:db,
 get(key){return db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value;},
 set(key,value){db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,value);},
});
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

test('every chart load recalculates the pointwise default while simultaneous readers share only an in-flight replay',async t=>{
 const {FEATURES}=require('../engine/gold-d1.cjs'),{build}=require('../engine/gold-d1-archive.cjs');
 const dates=[];
 for(let stamp=Date.UTC(2018,0,1);dates.length<790;stamp+=86400000){const day=new Date(stamp);if(day.getUTCDay()%6)dates.push(day.toISOString().slice(0,10));}
 const input={sourceId,featureIds:FEATURES,asOfDate:dates.at(-1),eligibleDates:dates,
  featureRows:dates.map((date,i)=>({date,values:FEATURES.map((_,j)=>Math.sin(i*(j+1)/23))})),
  spotCloses:dates.map((date,i)=>({date,price:1800+i/10})),venues:[]};
 mkdirSync(path.join(directory,'gold-d1-online'),{recursive:true});
 writeFileSync(path.join(directory,'gold-d1-online','input-'+sourceId+'.json'),JSON.stringify(input));
 writeFileSync(path.join(directory,'gold-d1.json'),JSON.stringify({...build(input),sourceId,profile:'online_reconstruction'}));
 t.after(()=>writeFileSync(path.join(directory,'gold-d1.json'),JSON.stringify(archive)));
 const [first,shared]=await Promise.all([service.dailyChart(true),service.dailyChart(false)]);
 assert.ok(first.records.length>0);
 assert.equal(first.calculation.method,'point_by_point_monthly_fits');
 assert.equal(first.calculation.calculatedAt,shared.calculation.calculatedAt);
 assert.ok(!('factors' in shared)&&!('selection' in shared));
 assert.ok(shared.records.every(r=>!('featureDate' in r)&&!('trainingCutoff' in r)));
 const reloaded=await service.dailyChart(true);
 assert.notEqual(reloaded.calculation.calculatedAt,first.calculation.calculatedAt);
 assert.deepEqual(reloaded.records,first.records);
});

test('a chart-issued live price survives a new source snapshot and keeps its first issue time',async t=>{
 const {FEATURES}=require('../engine/gold-d1.cjs'),{build}=require('../engine/gold-d1-archive.cjs');
 const {addDays}=require('../engine/gold-ridge-engine.js');
 const clock=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date());
 let origin=clock.slice(0,10);
 while([0,6].includes(new Date(origin+'T12:00:00Z').getUTCDay())||clock<origin+' 16:00')origin=addDays(origin,-1);
 const dates=[];for(let day=origin;dates.length<790;day=addDays(day,-1))if(new Date(day+'T12:00:00Z').getUTCDay()%6)dates.unshift(day);
 const input={sourceId,featureIds:FEATURES,asOfDate:origin,eligibleDates:dates,
  featureRows:dates.map((date,i)=>({date,values:FEATURES.map((_,j)=>Math.sin(i*(j+1)/23))})),
  spotCloses:dates.map((date,i)=>({date,price:1800+i/10})),venues:[]};
 const publish=value=>{writeFileSync(path.join(directory,'gold-d1-online','input-'+value.sourceId+'.json'),JSON.stringify(value));writeFileSync(path.join(directory,'gold-d1.json'),JSON.stringify({...build(value),sourceId:value.sourceId,profile:'online_reconstruction'}));};
 t.after(()=>writeFileSync(path.join(directory,'gold-d1.json'),JSON.stringify(archive)));
 publish(input);const first=await service.dailyChart(true),forecast=first.records.find(r=>r.actual===null);assert.ok(forecast);
 const key='gold-d1:issued:'+FEATURES.concat('PHILC').join(','),issued=JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(key).value).at(-1);
 publish({...input,sourceId:'c'.repeat(64),spotCloses:input.spotCloses.map(r=>r.date===origin?{...r,price:r.price+1000}:r)});
 const refreshed=(await service.dailyChart(true)).records.find(r=>r.actual===null);
 assert.equal(refreshed.price,forecast.price);
 const retained=JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(key).value).at(-1);
 assert.equal(retained.issuedAt,issued.issuedAt);
});
