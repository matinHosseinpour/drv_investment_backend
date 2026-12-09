import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),dir=mkdtempSync(path.join(tmpdir(),'chart-usd-service-'));
process.env.STORAGE_DIR=dir;process.env.NODE_ENV='test';process.env.CHART_ISOLATED_PREVIEW='true';process.env.AUTO_REFRESH='false';
const {Db}=await import('../dist/db.js'),{UsdModelsService}=await import('../dist/usd-models.js'),db=new Db(),service=new UsdModelsService(db);
service.onModuleInit();
const data=service.dataset().data;
const original=service.calculate;
service.fetchJSON=async url=>{
 const key=url.includes('USD_IRR_FREE')?'usd':url.includes('AED_IRR_FREE')?'aed':url.includes('afghan_usd')?'herat':'cpi';
 if(key==='cpi')return {series:{id:'IMF.CPI.IX.M',unit:'index'},truncated:false,data:data.cpi.map(r=>({geo:'IRN',period:r.month,value:r.value,obs_status:r.flag}))};
 if(key==='herat')return {recordsTotal:data.herat.length,data:data.herat.map(r=>[r.close,r.close,r.close,r.close,0,0,r.date.replaceAll('-','/')])};
 return {meta:{unit:'toman',symbol:key==='usd'?'USD_IRR_FREE':'AED_IRR_FREE',next_cursor:null},data:data[key].map(r=>({t_tehran:r.date+'T00:00:00+03:30',close:r.close/10,origin:'source'}))};
};
after(async()=>{service.calculate=original;await service.onModuleDestroy();db.onApplicationShutdown();rmSync(dir,{force:true,recursive:true});});
test('failed candidate calculation keeps the published dollar snapshot and issued history intact',async()=>{
 const old=service.current().id;service.calculate=async()=>{throw Error('private worker failure');};
 await assert.rejects(service.refresh(),e=>e.getStatus()===400&&!e.message.includes('private'));
 assert.equal(service.current().id,old);assert.equal(service.status().status,'failed');assert.equal(db.sql.prepare('SELECT count(*) n FROM usd_issues').get().n,0);
});
test('successful refresh activates the calculated candidate and archives only its real live output',async()=>{
 const old=service.current().id;service.calculate=original;const state=await service.refresh();
 assert.equal(state.status,'complete');assert.equal(service.current().id,state.snapshotId);assert.notEqual(state.snapshotId,old);assert.equal(service.prices().points.at(-1).value,data.usd.at(-1).close);
 const count=db.sql.prepare('SELECT count(*) n FROM usd_issues').get().n;assert.equal(count,1);await service.defaults();assert.equal(db.sql.prepare('SELECT count(*) n FROM usd_issues').get().n,1);
});

test('all attempted dollar sources failing keeps the snapshot and issues, while skipped sources are not failures',async t=>{
 const readDataset=service.dataset,fetchJSON=service.fetchJSON,calculate=service.calculate;
 t.after(()=>{service.dataset=readDataset;service.fetchJSON=fetchJSON;service.calculate=calculate;});
 const {snapshot,data}=service.dataset();
 const cached={lastAttemptAt:new Date().toISOString(),nextAt:new Date(Date.now()+3600000).toISOString()};
 const count=table=>db.sql.prepare('SELECT count(*) n FROM '+table).get().n;
 const checks=()=>db.sql.prepare("SELECT source_id,attempts,failures FROM ingestion_checks WHERE phase='usd_collector' ORDER BY source_id").all();
 const before={issues:count('usd_issues'),snapshots:count('usd_snapshots'),issueDay:db.get('usd_last_issue_day')};
 const initialChecks=new Map(checks().map(row=>[row.source_id,row]));
 let requests=0, calculations=0;
 service.fetchJSON=async()=>{requests++;throw Error('fixture unavailable');};
 service.calculate=async(...args)=>{calculations++;return calculate.apply(service,args);};
 service.dataset=function(id){
  if(id)return readDataset.call(this,id);
  return {snapshot,data:{...data,sources:data.sources.map(s=>s.id==='cpi'?{...s,...cached}:{...s,lastAttemptAt:null})}};
 };

 await assert.rejects(service.refresh(),e=>e.getStatus()===400);
 assert.equal(requests,5); // USD and AED each try their fallback, Herat tries once, CPI is skipped.
 assert.equal(calculations,0);
 const state=service.status();
 assert.equal(state.status,'failed');
 assert.equal(state.code,'USD_REFRESH_FAILED');
 assert.equal(Date.parse(state.nextAt)-Date.parse(state.finishedAt),5*60000);
 assert.equal(service.current().id,snapshot.id);
 assert.equal(count('usd_snapshots'),before.snapshots);
 assert.equal(count('usd_issues'),before.issues);
 assert.equal(db.get('usd_last_issue_day'),before.issueDay);
 for (const row of checks()) {
  const prior=initialChecks.get(row.source_id);
  const attempt=row.source_id==='usd_cpi'?0:1;
  assert.equal(row.attempts,(prior?.attempts||0)+attempt);
  assert.equal(row.failures,(prior?.failures||0)+attempt);
 }

 const afterOutage=checks();
 service.dataset=function(id){
  if(id)return readDataset.call(this,id);
  return {snapshot,data:{...data,sources:data.sources.filter(s=>['usd','aed','herat','cpi'].includes(s.id)).map(s=>({...s,...cached}))}};
 };
 const skipped=await service.refresh();
 assert.equal(skipped.status,'complete');
 assert.ok(skipped.sources.every(s=>s.cached));
 assert.equal(requests,5);
 assert.deepEqual(checks(),afterOutage);
});


test('dollar backtests exclude the origin from scores and recover an unreadable report cache',async t=>{
 const prev=service.current().id,snapshot='usd-backtest-fixture',file=path.join(dir,'backtest-data.json');
 t.after(()=>db.set('usd_active_snapshot',prev));
 const first='2025-01-02',last='2025-01-04',prices=[{date:first,close:400000},{date:last,close:420000}];
 writeFileSync(file,JSON.stringify({asOfDate:last,usd:prices,aed:[],herat:[],cpi:[],sources:[]}));
 db.sql.prepare('INSERT INTO usd_snapshots VALUES(?,?,?)').run(snapshot,file,new Date().toISOString());
 db.set('usd_active_snapshot',snapshot);
 db.sql.prepare('INSERT INTO users (id,username,name,password,role,created_at) VALUES (?,?,?,?,?,?)').run('backtest-fixture','backtest-fixture','Fixture','unused','user',new Date().toISOString());
 const run=async originDate=>{
  const {id}=service.create('backtest-fixture','backtest',{originDate,featureIds:[]});
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){
   const job=service.job(id,'backtest-fixture');
   if(job.status!=='running')return {job,artifact:service.owned(id,'backtest-fixture').result_path};
   await delay(20);
  }
  assert.fail('Backtest did not reach a terminal state');
 };
 const noOutcomes=await run(last);
 assert.equal(noOutcomes.job.status,'complete');
 assert.equal(noOutcomes.job.report.records[0].predictions.USD_V0.price,420000);
 assert.deepEqual(noOutcomes.job.report.metrics,{n:0,mape:null,mae:null,rmse:null,directionPct:null,biasPct:null});
 const compared=await run(first);
 assert.equal(compared.job.report.metrics.n,1);
 assert.equal(compared.job.report.metrics.mae,20000);
 writeFileSync(compared.artifact,'{truncated');
 const recovered=await run(first);
 assert.equal(recovered.job.status,'complete');
 assert.deepEqual(recovered.job.report.metrics,compared.job.report.metrics);
 assert.equal(JSON.parse(readFileSync(recovered.artifact,'utf8')).report.metrics.n,1);
 rmSync(recovered.artifact);
 mkdirSync(recovered.artifact);
 const failed=await run(first);
 assert.equal(failed.job.status,'failed');
 assert.ok(failed.job.error);
});
