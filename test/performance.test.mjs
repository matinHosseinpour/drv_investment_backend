import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{VersionedCache}=require('../engine/versioned-cache.cjs');

test('derived cache invalidates replaced sources and bounds retained data by bytes and LRU',()=>{
 const c=new VersionedCache({maxEntries:2,maxBytes:10});c.set('a','1',{v:1},4);c.set('b','1',{v:2},4);assert.equal(c.get('a','1').v,1);c.set('c','1',{v:3},4);assert.equal(c.get('b','1'),undefined);assert.equal(c.get('a','2'),undefined);assert.ok(c.bytes<=10);c.set('large','1',{},11);assert.equal(c.get('large','1'),undefined);
});

test('default gold chart reuses its derived view but detects atomic source replacement and still filters each account',async()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'chart-derived-')),file=path.join(dir,'report.json'),dataset=path.join(dir,'dataset.json');
 const {ModelsService,ModelsController}=require('../dist/models.js'),{tehranDay}=require('../engine/live-origin.cjs'),{addMonths}=require('../engine/gold-ridge-engine.js');
 const snap={id:'one',dataset_path:dataset,default_path:file},db={sql:{prepare:()=>({get:()=>snap})}},service=new ModelsService(db);let reads=0;
 const report=price=>({schemaVersion:'gold_models_run_1',calculationRevision:'full_history_1',settings:{start:'2000-01-01',end:addMonths(tehranDay(),5)},modelSpecifications:[{id:'V22'}],selection:{featureIds:['Y2']},fittedModels:{private:true},records:[{date:'2026-01-01',predictions:{V22:{price}}}]});
 writeFileSync(dataset,JSON.stringify({gold:[['2000-01-01',10]]}));writeFileSync(file,JSON.stringify(report(10)));service.current=()=>snap;service.reportFor=()=>{reads++;return JSON.parse(require('node:fs').readFileSync(file));};
 try{
  const controller=new ModelsController(service),viewer={user:{role:'user',access:{permissions:['gold.chart.read','gold.forecast.read']}}},analyst={user:{role:'admin'}};
  const a=await controller.defaults(viewer),b=await controller.defaults(analyst);assert.equal(reads,1);assert.equal(a.report.fittedModels,undefined);assert.deepEqual(b.report.fittedModels,{private:true});assert.equal(b.report.records[0].predictions.V22.price,10);
  writeFileSync(file+'.tmp',JSON.stringify(report(20)));renameSync(file+'.tmp',file);const fresh=await controller.defaults(viewer);assert.equal(reads,2);assert.equal(fresh.report.records[0].predictions.V22.price,20);assert.equal(fresh.report.fittedModels,undefined);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('USD default reuse follows the active immutable snapshot without duplicating issued history writes',async()=>{
 const {UsdModelsService}=require('../dist/usd-models.js');let id='one',calculations=0,issues=0,writes=0;const service=new UsdModelsService({set:()=>writes++});service.snapshot=()=>({id});service.dataset=()=>({data:{usd:[{date:'1981-09-29',close:270}]}});service.calculate=async()=>{calculations++;return {result:{report:{snapshot:id},horizons:{}}};};service.recordIssue=()=>issues++;
 assert.equal((await service.defaults()).snapshotId,'one');await service.defaults();assert.equal(calculations,1);assert.equal(issues,1);assert.equal(writes,1);id='two';assert.equal((await service.defaults()).snapshotId,'two');assert.equal(calculations,2);assert.equal(issues,2);
});

test('quote clock does not walk hourly archives; independent history clock retains warm-up and shutdown fences',async()=>{
 const {MarketsService}=require('../dist/markets.js'),values=new Map(),service=new MarketsService({get:k=>values.get(k),set:(k,v)=>values.set(k,v)});let quotes=0,backup=0,histories=0;service.enabled=()=>true;service.refreshQuotes=async()=>quotes++;service.refreshDomesticBackup=async()=>backup++;service.refreshIndustrial=async()=>{};service.warmHistories=async()=>histories++;
 await service.tick();await service.tick();assert.equal(quotes,2);assert.equal(backup,2);assert.equal(histories,0);await service.historyTick();assert.equal(histories,1);service.stopped=true;await service.tick();await service.historyTick();assert.equal(backup,2);assert.equal(histories,1);
});
