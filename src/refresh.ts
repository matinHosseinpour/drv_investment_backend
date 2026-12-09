import {Controller,Get,Inject,Injectable,OnApplicationBootstrap,Post,ConflictException,OnModuleDestroy} from '@nestjs/common';
import {Interval} from '@nestjs/schedule';
import {spawn,ChildProcess} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import path from 'node:path';
import {Db} from './db';
import {Require} from './access';
import {Admin} from './auth';
import {ModelsService,calculate,read} from './models';
import {backendRoot,storage,refreshMs,python} from './config';
const ingestion=require('../engine/data-health.cjs');
const calendar=require('../engine/gold-ridge-engine.js'),cadence=require('../engine/data-cadence.cjs');
const inputIdentity=(d:any)=>createHash('sha256').update(JSON.stringify([d.asOfDate,d.gold,d.series,d.gld,d.silverMonthly,d.v20Inputs,d.v22Inputs,d.shanghaiPremium,d.festivals,(d.provisionalQuotes||[]).map((q:any)=>[q.date,q.value])])).digest('hex');
@Injectable()
export class SourceCollector implements OnModuleDestroy{
 private child:ChildProcess|null=null;
 private stopping:Promise<void>|null=null;
 async collect(base:string,dir:string,dataset:string,onSource:(event:any)=>void){
  await new Promise<void>((resolve,reject)=>{
   const child=spawn(process.execPath,[path.join(backendRoot,'collector/download.mjs'),'--base',base,'--dir',dir,'--out',dataset,'--python',python,'--state',path.join(storage,'source-cadence.json'),'--raw-objects',path.join(storage,'raw','.objects')],{stdio:['ignore','pipe','pipe']});
   this.child=child;let timedOut=false,buffer='';
   const timeout=setTimeout(()=>{timedOut=true;void this.onModuleDestroy();},15*60*1000);
   child.stdout?.on('data',chunk=>{buffer+=chunk.toString();let index;while((index=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,index);buffer=buffer.slice(index+1);try{const event=JSON.parse(line);if(['source','schedule'].includes(event.type))onSource(event);}catch{}}});
   child.stderr?.on('data',()=>{});
   child.once('error',error=>{clearTimeout(timeout);this.child=null;reject(error);});
   child.once('exit',code=>{clearTimeout(timeout);this.child=null;code===0&&!timedOut?resolve():reject(Error(timedOut?'COLLECTOR_TIMEOUT':'COLLECTOR_FAILED'));});
  });
 }
 async onModuleDestroy(){
  if(this.stopping)return this.stopping;
  const child=this.child;if(!child||child.exitCode!==null)return;
  this.stopping=new Promise<void>(resolve=>{const kill=setTimeout(()=>child.kill('SIGKILL'),5000);child.once('exit',()=>{clearTimeout(kill);resolve();});child.kill('SIGTERM');});
  try{await this.stopping;}finally{this.stopping=null;}
 }
}
@Injectable()
export class RefreshService implements OnApplicationBootstrap,OnModuleDestroy{
 private running=false;private stopping=false;private completion:Promise<void>|null=null;private calculation:AbortController|null=null;private readonly leaseOwner=randomUUID();
 constructor(@Inject(Db) private db:Db,@Inject(ModelsService) private models:ModelsService,@Inject(SourceCollector) private collector:SourceCollector){}
 onApplicationBootstrap(){if(process.env.AUTO_REFRESH!=='false')void this.tick();}
 @Interval(60000) async tick(){if(process.env.AUTO_REFRESH==='false'||this.stopping)return;const activeSnapshot=this.models.current();if(activeSnapshot)void this.models.prepareHorizons(activeSnapshot.dataset_path,activeSnapshot.id).catch(()=>{});if(this.running)return;const latest=this.db.sql.prepare('SELECT * FROM refreshes ORDER BY started_at DESC, rowid DESC LIMIT 1').get();if(latest?.status==='running'){const lease=this.db.sql.prepare('SELECT expires FROM leases WHERE key=?').get('refresh');if(!lease||lease.expires<Date.now()){this.db.sql.prepare('UPDATE refreshes SET status=?,finished_at=?,next_at=? WHERE id=?').run('failed',new Date().toISOString(),new Date().toISOString(),latest.id);latest.next_at=new Date().toISOString();}}if(latest&&latest.status!=='running'&&Date.parse(latest.next_at)>Date.parse(latest.started_at)+refreshMs){latest.next_at=new Date(Date.parse(latest.started_at)+refreshMs).toISOString();this.db.sql.prepare('UPDATE refreshes SET next_at=? WHERE id=?').run(latest.next_at,latest.id);}if(!latest||Date.parse(latest.next_at)<=Date.now())await this.run().catch(()=>{});}
 status(){const row=this.db.sql.prepare('SELECT * FROM refreshes ORDER BY started_at DESC, rowid DESC LIMIT 1').get();return row?{id:row.id,status:row.status,startedAt:row.started_at,finishedAt:row.finished_at,nextAt:row.next_at,result:row.result?JSON.parse(row.result):null}:{status:'not_started',nextAt:new Date().toISOString()};}
 async run(){if(this.stopping)throw new ConflictException('سرویس در حال توقف است.');if(this.running)throw new ConflictException('به‌روزرسانی در حال اجراست.');const now=Date.now();const lock=this.db.sql.prepare('INSERT INTO leases(key,owner,expires) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE leases.expires<?').run('refresh',this.leaseOwner,now+20*60*1000,now);if(!lock.changes)throw new ConflictException('به‌روزرسانی دیگری در حال اجراست.');this.running=true;let finished!:()=>void;this.completion=new Promise<void>(resolve=>{finished=resolve;});this.calculation=new AbortController();const id=randomUUID(),started=new Date().toISOString(),next=new Date(now+refreshMs).toISOString(),dir=path.join(storage,'raw',id),dataset=path.join(storage,'snapshots',id+'.json'),output=path.join(storage,'snapshots',id+'-default.json');mkdirSync(path.dirname(dir),{recursive:true});this.db.sql.prepare('INSERT INTO refreshes(id,started_at,status,next_at) VALUES(?,?,?,?)').run(id,started,'running',next);
 const heartbeat=setInterval(()=>this.db.sql.prepare('UPDATE leases SET expires=? WHERE key=? AND owner=?').run(Date.now()+20*60*1000,'refresh',this.leaseOwner),30000);heartbeat.unref();
 try{await this.collector.collect(this.models.current().dataset_path,dir,dataset,event=>{if(event.type==='schedule'){this.db.set('cadence:'+event.id,JSON.stringify(event));return;}ingestion.record(this.db.sql,{sourceId:event.id,phase:'download',status:event.status==='downloaded'?'ok':'failed',code:event.error||null});const row=this.status(),events=row.result?.sources||[];events.push({id:event.id,status:event.status,code:event.error||null});this.db.sql.prepare('UPDATE refreshes SET result=? WHERE id=?').run(JSON.stringify({sources:events}),id);});
 const raw=read(dataset),d=require('../engine/model-history-tail.cjs').extend(raw);if(d!==raw)writeFileSync(dataset,JSON.stringify(d));for(const source of [...(d.live?.sources||[]),...(d.live?.optionalSources||[])].filter(s=>!s.cached))ingestion.record(this.db.sql,{sourceId:source.id,phase:'collector',status:source.status==='fresh'?'ok':'failed',code:source.status==='fresh'?null:source.error==='parse_invalid'?'NORMALIZATION_FAILED':'PROVIDER_UNAVAILABLE',observedThrough:source.observedThrough||null,rows:source.observations??null});const health=d.live;if(!health||!d.gold.length||!d.models.length)throw Error('INVALID_SNAPSHOT');if(inputIdentity(d)===inputIdentity(read(this.models.current().dataset_path))){this.db.sql.prepare('UPDATE refreshes SET status=?,finished_at=?,result=? WHERE id=?').run(health.status,new Date().toISOString(),JSON.stringify({...health,inputsChanged:false,retrained:false}),id);return this.status();}await calculate(dataset,output,'forecast',{start:d.gold[0][0],end:calendar.addMonths(d.asOfDate,5)},()=>{},this.calculation.signal);const horizons=await this.models.prepareHorizons(dataset,id,this.calculation.signal);this.db.sql.transaction(()=>{this.db.sql.prepare('INSERT INTO snapshots(id,dataset_path,default_path,created_at,status,summary) VALUES(?,?,?,?,?,?)').run(id,dataset,output,new Date().toISOString(),health.status,JSON.stringify(health));this.models.recordHorizons(horizons,id);this.db.set('active_snapshot',id);this.db.sql.prepare('UPDATE refreshes SET status=?,finished_at=?,result=? WHERE id=?').run(health.status,new Date().toISOString(),JSON.stringify(health),id);})();
 }catch{const existing=this.status().result;this.db.sql.prepare('UPDATE refreshes SET status=?,finished_at=?,result=?,next_at=? WHERE id=?').run('failed',new Date().toISOString(),JSON.stringify({...existing,error:'دریافت یا محاسبه کامل نشد؛ آخرین نسخهٔ سالم حفظ شده است.'}),new Date(Date.now()+5*60000).toISOString(),id);}finally{clearInterval(heartbeat);this.db.sql.prepare('DELETE FROM leases WHERE key=? AND owner=?').run('refresh',this.leaseOwner);this.running=false;this.calculation=null;finished();this.completion=null;}return this.status();}
 start(){if(this.running)throw new ConflictException('به‌روزرسانی در حال اجراست.');void this.run().catch(()=>{});return {status:'running'};}
 async onModuleDestroy(){this.stopping=true;this.calculation?.abort();await this.collector.onModuleDestroy();await this.completion;}
}
@Controller('refresh')
export class RefreshController{
 constructor(@Inject(RefreshService) private service:RefreshService){}
 @Require('gold.factors.read') @Get() status(){return this.service.status();}
 @Require('system.refresh') @Post() start(){return this.service.start();}
}
