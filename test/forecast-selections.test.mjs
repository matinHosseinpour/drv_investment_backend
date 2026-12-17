import 'reflect-metadata';
import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const dir=mkdtempSync(path.join(tmpdir(),'chart-forecast-selections-'));
Object.assign(process.env,{STORAGE_DIR:dir,CHART_ISOLATED_PREVIEW:'true',NODE_ENV:'test',AUTO_REFRESH:'false'});
const {ForecastScheduler}=require('../dist/forecast-scheduler.js');
const {FORECAST_INTERVAL,loadPublication}=require('../dist/forecast-publications.js');
const {ForecastSelections,selectionPublication,SELECTION_NEXT}=require('../dist/forecast-selections.js');
const {ModelsService,ModelsController}=require('../dist/models.js'), {UsdModelsService,UsdModelsController}=require('../dist/usd-models.js');
const {Db}=require('../dist/db.js');
const db=new Db(),store=new ForecastSelections(db);
for(const owner of ['one','two','three','four','five','six']){
 db.sql.prepare("INSERT INTO users (id,username,name,password,role,created_at) VALUES (?,?,?,'fixture','user',?)").run(owner,owner,owner,new Date().toISOString());
}
after(()=>{db.onApplicationShutdown();rmSync(dir,{recursive:true,force:true});});

test('registration is canonical and read-only, scoped by owner and market, and queues every active cohort',()=>{
 const snapshot={id:'gold-fixture',dataset_path:path.resolve('seed/models.json')};
 const gold=new ModelsService(db),usd=new UsdModelsService(db);
 gold.current=()=>snapshot;usd.current=()=>({id:'usd-fixture'});
 gold.prepareSelection=usd.prepareSelection=()=>assert.fail('an HTTP request started a worker');
 const gc=new ModelsController(gold),uc=new UsdModelsController(usd);
 const req=(id,body)=>({user:{id},body});
 const first=gc.configureForecast(req('one',{featureIds:['S','Y2'],excludeFlagged:true}));
 const second=gc.configureForecast(req('two',{featureIds:['Y2','S'],excludeFlagged:true}));
 assert.equal(first.status,'pending');
 assert.equal(first.configuration.id,second.configuration.id);
 assert.equal(uc.forecastSelection(req('one')).status,'default');
 assert.equal(gc.forecastSelection(req('six')).result,null);
 assert.throws(()=>gc.configureForecast(req('one',{featureIds:['forged']})),e=>e.getStatus()===400);
 assert.throws(()=>uc.configureForecast(req('one',{featureIds:[],excludeFlagged:true})),e=>e.getStatus()===400);
 assert.throws(()=>uc.configureForecast({user:{id:'one',panelView:{mode:'read'}},body:{featureIds:[]}}),e=>e.getStatus()===403);
 assert.equal(uc.configureForecast(req('one',{featureIds:[]})).status,'pending');
 for(const [i,id] of ['three','four','five','six'].entries())store.save(id,'gold',{featureIds:['valid-'+i]});
 assert.equal(gc.forecastSelection(req('one')).configuration.id,first.configuration.id);
 assert.equal(store.groups().filter(group=>group.market==='gold').length,5);
 db.sql.prepare('UPDATE users SET disabled=1 WHERE id=?').run('six');
 assert.equal(store.groups().filter(group=>group.market==='gold').length,4);
 assert.equal(store.stillActive(gc.forecastSelection(req('six')).configuration.id),false);
 db.sql.prepare('UPDATE users SET disabled=0 WHERE id=?').run('six');
 assert.equal(gc.configureForecast(req('three',{featureIds:null})).status,'default');
 store.save('one','gold',{featureIds:['Y2']});
 assert.equal(gc.forecastSelection(req('one')).result,null);
 for(const owner of ['one','two','three','four','five','six'])for(const market of ['gold','usd'])store.save(owner,market,null);
});

test('cold explicit precompute prepares once per cohort, atomically pairs gold, and retains the prior private result on failure',async t=>{
 let clock=Date.now(),goldRuns=0,usdRuns=0,publicFailed=true;
 t.mock.method(Date,'now',()=>clock);
 const quote=path.join(dir,'horizons.json');writeFileSync(quote,JSON.stringify({records:[]}));
 const gold={current:()=>({id:'gold-s1'}),dailyArchive:()=>null,
  prepareDefault:async()=>({report:{records:[]},jobId:'default:gold-s1'}),
  prepareHorizons:async()=>{if(publicFailed)throw Error('fixture');return quote;},
  prepareIranHorizons:async()=>{if(publicFailed)throw Error('fixture');return {snapshotId:'gold-s1',report:{settings:{model:'V22'}}};},
  prepareSelection:async(snap,today,signal,selection)=>{goldRuns++;return {snapshotId:snap.id,origin:today,report:{selection},horizons:{selection}};}
 };
 const usd={current:()=>({id:'usd-s1'}),prepareDefault:async()=>({snapshotId:'usd-s1',horizons:{}}),recordDefault(){},
  prepareSelection:async(snap,origin,features)=>{usdRuns++;if(usdRuns>1)throw Error('fixture');return {snapshotId:snap.id,origin,report:{features},horizons:{}};}
 };
 const iran={prepareDefault:async(g,d)=>({futureStatus:g?.report?.settings?.model==='V22'&&d?'partial_input_forecast':'input_forecast_unavailable',coverage:{last:'2026-01-01'}})};
 const config={featureIds:['Y2']};
 store.save('one','gold',config);store.save('two','gold',config);
 store.save('one','usd',{featureIds:[]});
 const first=new ForecastScheduler(db,gold,usd,iran),second=new ForecastScheduler(db,gold,usd,iran);
 t.after(async()=>{await first.onModuleDestroy();await second.onModuleDestroy();});
 await first.tick();assert.equal(goldRuns,0);
 const work=first.publishDue();assert.equal(first.publishDue(),work);
 await Promise.all([work,second.publishDue()]);
 assert.equal(loadPublication('gold-pair'),null);
 assert.equal(loadPublication('iran-gold').value.futureStatus,'input_forecast_unavailable');
 assert.equal(goldRuns,1);assert.equal(usdRuns,1);
 const published=store.read('one','gold');
 assert.deepEqual(published.result,store.read('two','gold').result);
 assert.equal(store.read('three','gold').result,null);
 assert.equal(loadPublication(selectionPublication(published.configuration.id)).value.snapshotId,'gold-s1');
 assert.equal(Number(db.get(SELECTION_NEXT)),clock+FORECAST_INTERVAL);

 publicFailed=false;
 clock+=5*60000;await second.publishDue();
 assert.equal(loadPublication('gold-pair').value.snapshotId,'gold-s1');
 assert.equal(loadPublication('iran-gold').value.futureStatus,'partial_input_forecast');
 assert.equal(goldRuns,1);assert.equal(usdRuns,1);

 const savedUsd=store.read('one','usd').result;
 clock+=FORECAST_INTERVAL-5*60000;await first.publishDue();
 assert.equal(goldRuns,2);assert.equal(usdRuns,2);
 const failed=store.read('one','usd');
 assert.equal(failed.reason,'CALCULATION_FAILED');assert.equal(failed.status,'stale');
 assert.equal(failed.result.publication.publishedAt,savedUsd.publication.publishedAt);
 store.save('one','usd',{featureIds:['AED']});
 assert.equal(store.read('one','usd').status,'pending');
 assert.equal(store.read('one','usd').result,null);
});
