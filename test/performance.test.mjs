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

test('persisted gold and dollar reports detect atomic replacement without fitting or exposing restricted values',async()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'chart-derived-'));
 try{
  process.env.STORAGE_DIR=dir;
  const {ModelsService,ModelsController}=require('../dist/models.js'),{UsdModelsService}=require('../dist/usd-models.js');
  const {savePublication}=require('../dist/forecast-publications.js');
  const gold=new ModelsService({}),usd=new UsdModelsService({});
  let active='one';
  gold.current=usd.current=()=>({id:active});
  gold.prepareDefault=usd.calculate=()=>assert.fail('GET started a fit');
  const report=price=>({modelSpecifications:[{id:'V22'}],selection:{featureIds:['Y2']},fittedModels:{private:true},records:[{date:'2026-01-01',predictions:{V22:{price}}}]});
  const controller=new ModelsController(gold),viewer={user:{role:'user',access:{permissions:['gold.chart.read','gold.forecast.read']}}},analyst={user:{role:'admin'}};
  savePublication('gold-default',{snapshotId:'one',report:report(10)},Date.now());
  savePublication('usd-default',{snapshotId:'one',report:{}},Date.now());
  const a=await controller.defaults(viewer),b=await controller.defaults(analyst);
  assert.equal(a.report.fittedModels,undefined);assert.deepEqual(b.report.fittedModels,{private:true});
  active='two';
  assert.equal(usd.defaults().snapshotId,'one');
  assert.equal(usd.defaults().publication.status,'stale');
  savePublication('gold-default',{snapshotId:'two',report:report(20)},Date.now());
  const fresh=await controller.defaults(viewer);assert.equal(fresh.report.records[0].predictions.V22.price,20);assert.equal(fresh.report.fittedModels,undefined);
 }finally{rmSync(dir,{recursive:true,force:true});delete process.env.STORAGE_DIR;}
});

test('quote clock does not walk hourly archives; independent history clock retains warm-up and shutdown fences',async()=>{
 const {MarketsService}=require('../dist/markets.js'),values=new Map(),service=new MarketsService({get:k=>values.get(k),set:(k,v)=>values.set(k,v)});let quotes=0,backup=0,histories=0;service.enabled=()=>true;service.refreshQuotes=async()=>quotes++;service.refreshDomesticBackup=async()=>backup++;service.refreshIndustrial=async()=>{};service.warmHistories=async()=>histories++;
 await service.tick();await service.tick();assert.equal(quotes,2);assert.equal(backup,2);assert.equal(histories,0);await service.historyTick();assert.equal(histories,1);service.stopped=true;await service.tick();await service.historyTick();assert.equal(backup,2);assert.equal(histories,1);
});
