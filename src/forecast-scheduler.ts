import {Inject,Injectable,OnApplicationBootstrap,OnModuleDestroy} from '@nestjs/common';
import {Interval} from '@nestjs/schedule';
import {unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {Db} from './db';
import {storage} from './config';
import {ModelsService,calculate,read} from './models';
import {UsdModelsService} from './usd-models';
import {IranGoldService} from './iran-gold';
import {FORECAST_INTERVAL,loadPublication,pruneSelectionPublications,savePublication} from './forecast-publications';
import {ForecastSelections,selectionPublication,SELECTION_NEXT,type ForecastSelection} from './forecast-selections';
const {tehranDay}=require('../engine/live-origin.cjs');
const goldD1=require('../engine/gold-d1-archive.cjs');

const POLL = 60_000;
const RETRY = 5 * POLL;
const LEASE = 'published-forecasts-v1';
const NEXT = 'published-forecasts-v24:next';

@Injectable()
export class ForecastScheduler implements OnApplicationBootstrap,OnModuleDestroy {
 private readonly owner=randomUUID();
 private pending:Promise<void>|null=null;
 private controller:AbortController|null=null;
 private stopped=false;

 constructor(@Inject(Db) private db:Db,@Inject(ModelsService) private gold:ModelsService,
  @Inject(UsdModelsService) private usd:UsdModelsService,@Inject(IranGoldService) private iran: IranGoldService){}

 onApplicationBootstrap(){void this.tick();}

 @Interval(POLL) tick(now=Date.now()):Promise<void>{
  if(process.env.AUTO_REFRESH==='false'||process.env.NODE_ENV==='test')return Promise.resolve();
  return this.publishDue(now);
 }

 publishDue(now=Date.now()):Promise<void>{
  if(this.pending)return this.pending;
  if(this.stopped)return Promise.resolve();
  const next=Number(this.db.get(NEXT)||0);
  if(now<next)return Promise.resolve();
  const lock=this.db.sql.prepare('INSERT INTO leases(key,owner,expires) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE leases.expires<=?')
   .run(LEASE,this.owner,now+RETRY,now);
  if(!lock.changes)return Promise.resolve();
  const signal=(this.controller=new AbortController()).signal;
  const heartbeat=setInterval(()=>{
   this.db.sql.prepare('UPDATE leases SET expires=? WHERE key=? AND owner=?').run(Date.now()+RETRY,LEASE,this.owner);
  },POLL);
  heartbeat.unref();
  this.pending=this.run(now,signal).catch(()=>{}).finally(()=>{
   clearInterval(heartbeat);
   this.db.sql.prepare('DELETE FROM leases WHERE key=? AND owner=?').run(LEASE,this.owner);
   this.pending=null;
   this.controller=null;
  });
  return this.pending;
 }

 private ownsLease(){
  return !!this.db.sql.prepare('SELECT 1 FROM leases WHERE key=? AND owner=? AND expires>?').get(LEASE,this.owner,Date.now());
 }

 private async run(now:number,signal:AbortSignal){
  const origin=tehranDay(new Date(now)),gold=this.gold.current(),usd=this.usd.current();
  const allDue:number[]=[];
  const publish=async(key:string,build:()=>Promise<any>,after?:(value:any)=>void,replace?:(value:any)=>boolean)=>{
   const saved=loadPublication(key),published=Date.parse(saved?.publishedAt||'');
   if(published<=now&&now-published<FORECAST_INTERVAL&&!replace?.(saved?.value)){
    allDue.push(published+FORECAST_INTERVAL);
    return saved?.value;
   }
   if(signal.aborted||!this.ownsLease())return null;
   try {
    const value=await build();
    if(signal.aborted||!this.ownsLease())return null;
    if(!value)throw Error('FORECAST_INPUT_UNAVAILABLE');
    const completed=Date.now();
    savePublication(key,value,completed);
    after?.(value);
    allDue.push(completed+FORECAST_INTERVAL);
    return value;
   } catch {
    allDue.push(Date.now()+RETRY);
    return null;
   }
  };

  await publish('gold-pair',async()=>{
   if(!gold)return null;
   const {report,jobId}=await this.gold.prepareDefault(gold,origin,signal);
   const file=await this.gold.prepareHorizons(gold.dataset_path,gold.id,signal,origin);
   return {snapshotId:gold.id,origin,jobId,report,horizons:read(file)};
  },undefined,value=>!!value?.report?.selection&&value.report.selection.modelId!==require('../engine/gold-v24.cjs').ID);
  const dollar=await publish('usd-default',async()=>usd?{...await this.usd.prepareDefault(usd,origin),origin}:null,
   value=>this.usd.recordDefault(value,origin));
  const hasPair=!!(gold&&dollar&&dollar.origin===origin);
  await publish('iran-gold',async()=>{
   // gold18 has a separate V22 input even when the XAU/USD report is unavailable.
   if(hasPair){
    try{
     const input=await this.gold.prepareIranHorizons(gold,origin,signal);
     return this.iran.prepareDefault(input,dollar,origin);
    }catch(error){if(loadPublication('iran-gold')||signal.aborted)throw error;}
   }
   if(loadPublication('iran-gold'))return null;
   const historical=await this.iran.prepareDefault(null,null,origin);
   return historical.coverage.last?historical:null;
  },undefined,value=>value?.futureStatus==='input_forecast_unavailable'&&hasPair);

  const daily=this.gold.dailyArchive();
  const factorJobs=[
   ...['v24','legacy','v22'].flatMap(profile=>[false,true].map(exclude=>({
    key:'gold-factors-'+profile+(exclude?'-excluded':''),market:'gold',dataset:gold?.dataset_path,id:gold?.id,profile,exclude,
   }))),
   {key:'usd-factors',market:'usd',dataset:usd?.dataset_path,id:usd?.id},
   {key:'gold-factors-daily',market:'daily',dataset:daily?.sourceId?path.join(storage,goldD1.FILE):null,id:daily?.sourceId},
  ];
  for(const {key,dataset,id,...options} of factorJobs){
   await publish(key,async()=>{
    if(!dataset||!id)return null;
    const temporary=path.join(storage,'forecast-publications',key+'-'+this.owner+'.work');
    try {
     await calculate(dataset,temporary,'published-factors',{...options,id,origin,asOf:now},()=>{},signal);
     return read(temporary);
    } finally {try {unlinkSync(temporary);}catch{}}
   });
  }
  allDue.push(await this.prepareSelections(now,origin,gold,usd,signal));
  if(!signal.aborted&&this.ownsLease()&&allDue.length)this.db.set(NEXT,String(Math.min(...allDue)));
 }

 private async prepareSelections(now:number,origin:string,gold:any,usd:any,signal:AbortSignal){
  const next=Number(this.db.get(SELECTION_NEXT)||0);
  if(now<next)return next;
  const store=new ForecastSelections(this.db);
  const groups=store.groups();
  for(const entry of groups){
   if(signal.aborted||!this.ownsLease())return now+RETRY;
   if(!store.stillActive(entry.cohort))continue;
   try {
    const selection=JSON.parse(entry.selection) as ForecastSelection;
    const value=entry.market==='gold'
     ? gold&&await this.gold.prepareSelection(gold,origin,signal,selection)
     : usd&&await this.usd.prepareSelection(usd,origin,selection.featureIds);
    if(signal.aborted||!this.ownsLease())return now+RETRY;
    if(!value)throw Error('FORECAST_INPUT_UNAVAILABLE');
    if(!store.stillActive(entry.cohort))continue;
    savePublication(selectionPublication(entry.cohort),value,Date.now());
    store.outcome(entry.cohort,true);
   }catch {
    if(!signal.aborted&&this.ownsLease())store.outcome(entry.cohort,false);
   }
  }
  const due=now+FORECAST_INTERVAL;
  if(!signal.aborted&&this.ownsLease()){
   store.prune(now,pruneSelectionPublications);
   this.db.set(SELECTION_NEXT,String(due));
  }
  return due;
 }

 async onModuleDestroy(){
  this.stopped=true;
  this.controller?.abort();
  await this.pending;
 }
}
