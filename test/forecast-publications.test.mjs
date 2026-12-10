import 'reflect-metadata';
import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const dir=mkdtempSync(path.join(tmpdir(),'chart-publications-'));
process.env.STORAGE_DIR=dir;
process.env.CHART_ISOLATED_PREVIEW='true';
process.env.NODE_ENV='test';
const {ForecastScheduler}=require('../dist/forecast-scheduler.js');
const {FORECAST_INTERVAL,loadPublication,publicationView,readFactorPublication,savePublication}=require('../dist/forecast-publications.js');
const {ModelsService,ModelsController}=require('../dist/models.js'), {Db}=require('../dist/db.js');
const db=new Db();
after(()=>{db.onApplicationShutdown();rmSync(dir,{recursive:true,force:true});});

test('publications distinguish cold, warm, stale and corrupt data without calculating',async()=>{
 const models=new ModelsService(db);
 models.prepareHorizons=()=>assert.fail('GET started a worker');
 models.prepareDefault=()=>assert.fail('GET started a worker');
 const controller=new ModelsController(models);
 const feature=['A'];
 const req={user:{role:'admin'}};
 assert.throws(()=>models.publishedHorizons(),e=>e.getStatus()===503);
 assert.throws(()=>models.dailyDefaultReport(),e=>e.getStatus()===503);
 const payload={snapshotId:'s1',series:[{id:'A',points:[],forecast:{points:[{date:'2027-01-01',value:1}]}}]};
 savePublication('gold-factors-default',payload,Date.now());
 assert.deepEqual(readFactorPublication('gold-factors-default',feature,'s1').series,payload.series);
 assert.throws(()=>readFactorPublication('gold-factors-default',['foreign'],'s1'),e=>e.getStatus()===400);
 assert.throws(()=>readFactorPublication('gold-factors-default',feature,'s2'),e=>e.getStatus()===503);
 const stamp=Date.now()-FORECAST_INTERVAL;
 savePublication('gold-horizons',{snapshotId:'s1',report:{settings:{},records:[]}},stamp);
 assert.equal(models.publishedHorizons().publication.status,'stale');
 assert.equal(publicationView(loadPublication('gold-horizons'),false,stamp+FORECAST_INTERVAL-1).publication.status,'current');
 writeFileSync(path.join(dir,'forecast-publications','gold-horizons.json'),'{truncated');
 assert.throws(()=>models.publishedHorizons(),e=>e.getStatus()===503);
 assert.equal(typeof controller.factorForecast,'function');
});

test('scheduled producers coalesce across instances, preserve a failed output and publish at 12h',async t=>{
 let now=Date.now(),runs=0,broken=false;
 t.mock.method(Date,'now',()=>now);
 t.mock.method(console,'error',()=>{});
 const oldEnv=process.env.NODE_ENV;
 process.env.NODE_ENV='development';process.env.AUTO_REFRESH='true';
 t.after(()=>{process.env.NODE_ENV=oldEnv;delete process.env.AUTO_REFRESH;});
 const horizonPath=path.join(dir,'fixture-horizons.json');writeFileSync(horizonPath,JSON.stringify({records:[{date:'2027-01-01'}]}));
 const gold={current:()=>({id:'s1'}),dailyArchive:()=>null,prepareDefault:async()=>{
  runs++;await new Promise(r=>setImmediate(r));return {snapshotId:'s1',report:{runs}};
 },prepareHorizons:async()=>{if(broken)throw Error('fixture');return horizonPath;}};
 const usd={current:()=>null},iran={};
 const first=new ForecastScheduler(db,gold,usd,iran),second=new ForecastScheduler(db,gold,usd,iran);
 t.after(async()=>{await first.onModuleDestroy();await second.onModuleDestroy();});
 const a=first.tick();assert.equal(first.tick(),a);await Promise.all([a,second.tick()]);
 assert.equal(runs,1);
 const initial=loadPublication('gold-pair');
 assert.equal(initial.value.horizons.records[0].date,'2027-01-01');
 now+=FORECAST_INTERVAL-1;await second.tick();assert.equal(runs,1);
 now++;broken=true;await first.tick();assert.equal(runs,2);
 assert.deepEqual(loadPublication('gold-pair'),initial);
 now+=5*60000;broken=false;await second.tick();
 assert.equal(loadPublication('gold-pair').value.report.runs,3);
});

test('factor fit ignores observations after the pinned publication day',()=>{
 const {forecast}=require('../engine/factor-forecast.cjs');
 const day='2025-03-01', points=Array.from({length:59},(_,i)=>[new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),i+10]);
 assert.deepEqual(forecast({id:'A',points},day),forecast({id:'A',points:[...points,['2025-03-02',999999]]},day));
});
