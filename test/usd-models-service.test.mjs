import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),dir=mkdtempSync(path.join(tmpdir(),'chart-usd-service-'));
process.env.STORAGE_DIR=dir;process.env.NODE_ENV='test';process.env.CHART_ISOLATED_PREVIEW='true';process.env.AUTO_REFRESH='false';
const {Db}=await import('../dist/db.js'),{UsdModelsService}=await import('../dist/usd-models.js'),data=require('../seed/usd-models.json'),db=new Db(),service=new UsdModelsService(db);
service.onModuleInit();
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
