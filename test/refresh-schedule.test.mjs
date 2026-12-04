import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
const {RefreshService}=await import('../dist/refresh.js'),previous=process.env.AUTO_REFRESH;
after(()=>{if(previous===undefined)delete process.env.AUTO_REFRESH;else process.env.AUTO_REFRESH=previous;});
test('the minute tick warms the dated live cache without a browser, even during a collection',async()=>{
 process.env.AUTO_REFRESH='true';let warmed=0;
 const models={current:()=>({id:'snapshot',dataset_path:'fixture'}),prepareHorizons:async(file,id)=>{assert.equal(file,'fixture');assert.equal(id,'snapshot');warmed++;}};
 const service=new RefreshService({},models,{});service.running=true;await service.tick();assert.equal(warmed,1);
 process.env.AUTO_REFRESH='false';await service.tick();assert.equal(warmed,1);
});
test('an existing twelve-hour persisted deadline is advanced to the fifteen-minute source check',async()=>{
 process.env.AUTO_REFRESH='true';const now=Date.now(),latest={id:'old',status:'complete',started_at:new Date(now-2*3600000).toISOString(),next_at:new Date(now+10*3600000).toISOString()};let ran=0,updated;
 const db={sql:{prepare:sql=>({get:()=>latest,run:(next,id)=>{assert.equal(id,'old');updated=next;}})}};
 const service=new RefreshService(db,{current:()=>null},{});service.run=async()=>{ran++;};await service.tick();
 assert.equal(updated,new Date(Date.parse(latest.started_at)+15*60000).toISOString());assert.equal(ran,1);
});
