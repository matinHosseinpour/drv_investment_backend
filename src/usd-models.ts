import {BadRequestException,Controller,Get,Post,Put,Param,Query,Req,Res,Inject,Injectable,OnModuleInit,OnApplicationBootstrap,OnModuleDestroy,NotFoundException,ForbiddenException,HttpException} from '@nestjs/common';
import {Interval} from '@nestjs/schedule';
import type {Response} from 'express';
import {Worker} from 'node:worker_threads';
import {randomUUID,createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,renameSync,existsSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import {Db} from './db';
import {ForecastSelections,selectionRequest} from './forecast-selections';
import {loadPublication,publicationMetadata,publicationView,readFactorPublication,unavailable} from './forecast-publications';
import {MarketsService} from './markets';
import {AuthRequest} from './auth';
import {Require,can,demand} from './access';
import {storage,backendRoot} from './config';
const core=require('../engine/usd-models.cjs'),input=require('../engine/usd-data.cjs'),health=require('../engine/data-health.cjs'),cadence=require('../engine/data-cadence.cjs');
const {validDate,addMonths}=require('../engine/gold-ridge-engine.js'),{tehranDay}=require('../engine/live-origin.cjs');
const digest=(v:any)=>createHash('sha256').update(JSON.stringify(v)).digest('hex'),read=(f:string)=>JSON.parse(readFileSync(f,'utf8'));
const folder=path.join(storage,'usd-models'),HOUR=3600000;
function publicReport(r:any,factors:boolean){if(factors)return r;const keys=['schemaVersion','resource','unit','currency','calculatedAtUTC','sourceAsOfDate','originGold','originPrice','originDate','sourceDate','actual','priceTimeline','metrics','kind','frozenInformationThrough','predictionIntervalPolicy','forecastErrorSummary','sessionPolicy'];const o:any=Object.fromEntries(keys.filter(k=>r[k]!==undefined).map(k=>[k,r[k]]));o.settings=Object.fromEntries(['start','end','originDate','effectiveOriginDate','targetDate'].filter(k=>r.settings[k]!==undefined).map(k=>[k,r.settings[k]]));o.modelIds=r.modelIds;o.selection={modelId:r.selection.modelId};o.modelSpecifications=r.modelSpecifications.map((m:any)=>({id:m.id,nameFa:m.nameFa}));const prediction=(p:any)=>p?Object.fromEntries(['price','logReturn','simpleReturnPct','lower','upper','calibrationSamples','intervalStatus'].filter(k=>p[k]!==undefined).map(k=>[k,p[k]])):null;if(r.records)o.records=r.records.map((row:any)=>({...Object.fromEntries(['date','targetDate','originDate','sourceDate','horizonSessions','horizonDays','actual','kind'].filter(k=>row[k]!==undefined).map(k=>[k,row[k]])),predictions:Object.fromEntries(Object.entries(row.predictions).map(([id,p])=>[id,prediction(p)]))}));if(r.horizons)o.horizons=r.horizons.map((h:any)=>({id:h.id,label:h.label,targetDate:h.targetDate,horizonDays:h.horizonDays,horizonSessions:h.horizonSessions,points:h.points,endpoint:prediction(h.endpoint)}));return o;}
@Injectable()
export class UsdModelsService implements OnModuleInit,OnApplicationBootstrap,OnModuleDestroy{
 private pending=new Map<string,Promise<any>>();private workers=new Map<string,Worker>();private requests=new Set<AbortController>();private stopped=false;private refreshTask:Promise<any>|null=null;private engineCache:any=null;
 constructor(@Inject(Db) private db:Db,@Inject(MarketsService) private markets?:MarketsService){}
 onModuleInit(){mkdirSync(folder,{recursive:true,mode:0o700});this.db.sql.exec(`CREATE TABLE IF NOT EXISTS usd_snapshots(id TEXT PRIMARY KEY,dataset_path TEXT NOT NULL,created_at TEXT NOT NULL);CREATE TABLE IF NOT EXISTS usd_jobs(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),snapshot_id TEXT NOT NULL,type TEXT NOT NULL,status TEXT NOT NULL,result_path TEXT,error TEXT,created_at TEXT NOT NULL);CREATE TABLE IF NOT EXISTS usd_issues(id TEXT PRIMARY KEY,scope TEXT NOT NULL,snapshot_id TEXT NOT NULL,selection_key TEXT NOT NULL,issued_at TEXT NOT NULL,issued_day TEXT NOT NULL,origin_date TEXT NOT NULL,payload TEXT NOT NULL);CREATE INDEX IF NOT EXISTS usd_issues_selection ON usd_issues(selection_key,scope,issued_at);`);this.db.sql.prepare("UPDATE usd_jobs SET status='failed',error='محاسبه با راه‌اندازی دوبارهٔ سرور متوقف شد.' WHERE status='running'").run();if(!this.current())this.publish(read(path.join(backendRoot,'seed/usd-models.json')));const archives=require('../engine/market-archive.cjs'),current=this.dataset().data,next=require('../engine/historical-inputs.cjs').extendCpi(input.extendObserved(current,{usd:archives.merge('usd',null),aed:archives.merge('aed',null)},tehranDay()));if(next!==current)this.publish(next);}
 onApplicationBootstrap(){if(this.enabled())void this.tick();}
 private enabled(){return process.env.AUTO_REFRESH!=='false'&&process.env.NODE_ENV!=='test';}
 current(){const id=this.db.get('usd_active_snapshot');return id?this.db.sql.prepare('SELECT * FROM usd_snapshots WHERE id=?').get(id):null;}
 private snapshot(id?:string){const s=id?this.db.sql.prepare('SELECT * FROM usd_snapshots WHERE id=?').get(id):this.current();if(!s)throw new NotFoundException('نسخهٔ دادهٔ دلار موجود نیست.');return s;}
 dataset(id?:string){const s=this.snapshot(id);return {snapshot:s,data:read(s.dataset_path)};}
 private publish(data:any,activate=true){data=require('../engine/historical-inputs.cjs').extendCpi(data);const id='usd-'+input.identity(data),file=path.join(folder,id+'.json');if(!existsSync(file)){writeFileSync(file+'.tmp',JSON.stringify(data),{mode:0o600});renameSync(file+'.tmp',file);}this.db.sql.transaction(()=>{this.db.sql.prepare('INSERT OR IGNORE INTO usd_snapshots VALUES(?,?,?)').run(id,file,new Date().toISOString());if(activate)this.db.set('usd_active_snapshot',id);})();return id;}
 private engine(id?:string){const s=this.snapshot(id);if(this.engineCache?.id!==s.id)this.engineCache={id:s.id,engine:new core.Engine(read(s.dataset_path))};return this.engineCache.engine;}
 status(){let last=null;try{last=JSON.parse(this.db.get('usd_refresh_status')||'null');}catch{}const {data}=this.dataset();return {id:'usd_models',enabled:this.enabled(),intervalMs:HOUR,sourceSchedules:data.sources.map((s:any)=>({...cadence.policy('usd_'+s.id),...s})),running:!!this.refreshTask,...last,coverage:Object.fromEntries(['usd','aed','herat','cpi'].map(id=>[id,{rows:data[id].length,first:data[id][0]?.date||data[id][0]?.month,last:data[id].at(-1)?.date||data[id].at(-1)?.month}]))};}
 @Interval(60000) async tick(){if(this.stopped||!this.enabled()||this.refreshTask)return;const s=this.status();if(s.startedAt&&Date.parse(s.nextAt)>Date.parse(s.startedAt)+HOUR)s.nextAt=new Date(Date.parse(s.startedAt)+HOUR).toISOString();if(!s.nextAt||Date.parse(s.nextAt)<=Date.now())await this.refresh().catch(()=>{});}
 private async fetchJSON(url:string){const u=new URL(url);if(u.protocol!=='https:'||!['raw.githubusercontent.com','api.tgju.org','statisticsoftheworld.com'].includes(u.hostname))throw Error('UNAPPROVED_USD_SOURCE');const c=new AbortController();this.requests.add(c);const timer=setTimeout(()=>c.abort(),30000);try{const r=await fetch(url,{headers:{'User-Agent':'Chart/1.0','Referer':u.origin+'/'},cache:'no-store',redirect:'error',signal:c.signal});if(!r.ok||!r.body)throw Error('SOURCE_HTTP_ERROR');const chunks:Uint8Array[]=[];let n=0;for await(const chunk of r.body as any){n+=chunk.length;if(n>14*1024*1024)throw Error('SOURCE_TOO_LARGE');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString());}finally{clearTimeout(timer);this.requests.delete(c);}}
 refresh(){
  if(this.refreshTask)return this.refreshTask;
  this.refreshTask=(async()=>{
   const startedAt=new Date().toISOString();
   try{
    const {data}=this.dataset();
    const collected=await input.collect(data,tehranDay(),(u:string)=>this.fetchJSON(u));
    const attempted=collected.sources.filter((s:any)=>!s.cached);
    for(const s of attempted)health.record(this.db.sql,{sourceId:'usd_'+s.id,phase:'usd_collector',status:s.status==='fresh'?'ok':'failed',code:s.status==='fresh'?null:s.code,observedThrough:s.observedThrough,rows:s.rows});
    if(attempted.length && attempted.every((s:any)=>s.status!=='fresh'))throw Error('USD_COLLECTION_FAILED');
    const next=input.extendObserved(collected,{usd:this.markets?.cachedHistory('usd'),aed:this.markets?.cachedHistory('aed')},tehranDay());
    const id=this.publish(next,false);
    const state={status:next.sources.every((s:any)=>s.status==='fresh')?'complete':'partial',snapshotId:id,startedAt,finishedAt:new Date().toISOString(),nextAt:new Date(Date.now()+HOUR).toISOString(),sources:next.sources};
    this.db.sql.transaction(()=>{
     this.db.set('usd_active_snapshot',id);
     this.db.set('usd_refresh_status',JSON.stringify(state));
    })();
    return state;
   }catch{
    const finishedAt=Date.now();
    const state={status:'failed',startedAt,finishedAt:new Date(finishedAt).toISOString(),nextAt:new Date(finishedAt+5*60000).toISOString(),code:'USD_REFRESH_FAILED'};
    this.db.set('usd_refresh_status',JSON.stringify(state));
    throw new BadRequestException('دریافت منابع دلار کامل نشد؛ نسخهٔ قبلی حفظ شده است.');
   }
  })().finally(()=>{this.refreshTask=null;});
  return this.refreshTask;
 }
 metadata(){const {snapshot,data}=this.dataset();const refresh=this.status();return {quality:refresh.status==='complete'?'fresh':refresh.status==='partial'?'partial':refresh.status==='failed'?'stale':'archive',resource:'usd',unit:'ریال / دلار',snapshotId:snapshot.id,asOfDate:data.asOfDate,liveForecastOriginDate:tehranDay(),defaultFeatureIds:core.ids,activeModelId:'USD_V4',factors:core.factors,specification:core.spec,sources:refresh.snapshotId===snapshot.id&&refresh.sources?refresh.sources:data.sources,refresh,firstDate:data.usd[0]?.date||null,latestPrice:data.usd.at(-1),parameterPolicy:'Published fixed versions; arbitrary subsets refit all active coefficients by pre-2023 no-intercept OLS.'};}
 prices(){const {snapshot,data}=this.dataset(),today=tehranDay(),cached=this.markets?.cachedHistory('usd'),map=new Map<string,any>();for(const row of cached?.rows||[])if(row.date<=today)map.set(row.date,{date:row.date,value:row.close*10,source:row.source||'TGJU',priceBasis:row.priceBasis||'published_close',provisional:row.date===today});for(const row of data.usd)if(row.date<=today)map.set(row.date,{date:row.date,value:row.close,source:row.source||'Model input archive',priceBasis:row.priceBasis||'published_close',provisional:false});const quote=this.markets?.cachedQuote('usd')?.quote;if(quote?.sourceDate===today)map.set(today,{date:today,value:quote.value*10,status:'provisional',provisional:true,observedAt:quote.observedAt,source:quote.source||'TGJU'});const points=[...map.values()].sort((a,b)=>a.date.localeCompare(b.date));return {snapshotId:snapshot.id,unit:'ریال / دلار',asOfDate:points.at(-1)?.date||data.asOfDate,modelAsOfDate:data.asOfDate,points,coverage:require('../engine/market-archive.cjs').fullCoverage(points),sources:cached?.archiveSources||[],liveQuote:quote?{...quote,value:quote.value*10,unit:'IRR / USD'}:null,provisional:quote?.sourceDate===today};}
 private calculate(snapshot:any,type:string,options:any,temporary?:string){
  const key=temporary||digest({method:type==='backtest'?5:4,snapshot:snapshot.id,type,options});
  const file=temporary||path.join(folder,key+'-report.json');
  if(existsSync(file)){
   try{return Promise.resolve({file,result:read(file)});}
   catch{/* Rebuild an unreadable cached report with the worker's atomic write. */}
  }
  let job=this.pending.get(key);
  if(!job){
   if(this.workers.size>=2)throw new HttpException('دو محاسبه در حال اجراست؛ کمی بعد امتحان کنید.',429);
   job=new Promise((resolve,reject)=>{
    const w=new Worker(path.join(backendRoot,'workers/usd-calculate.cjs'),{workerData:{dataset:snapshot.dataset_path,output:file,type,options},resourceLimits:{maxOldGenerationSizeMb:256}});
    this.workers.set(key,w);
    let settled=false;
    const finish=(error?:Error)=>{
     if(settled)return;
     settled=true;
     clearTimeout(timer);
     this.workers.delete(key);
     if(error){reject(error);return;}
     try{resolve({file,result:read(file)});}
     catch(error){reject(error);}
    };
    const timer=setTimeout(()=>{void w.terminate();finish(Error('COMPUTATION_TIMEOUT'));},180000);
    w.on('message',m=>finish(m.type==='done'?undefined:Error(m.error)));
    w.on('error',finish);
    w.on('exit',()=>{if(!settled)finish(Error('COMPUTATION_EXIT'));});
   }).finally(()=>this.pending.delete(key));
   this.pending.set(key,job);
  }
  return job;
 }
 async prepareDefault(snap=this.snapshot(),today=tehranDay()){
  const {result}=await this.calculate(snap,'default',{start:read(snap.dataset_path).usd[0].date,end:addMonths(today,5),today});
  return {snapshotId:snap.id,...result};
 }
 async prepareSelection(snap:any,origin:string,featureIds:string[]){
  const temporary=path.join(folder,'scheduled-selection-'+randomUUID()+'.json');
  try {
   const {result}=await this.calculate(snap,'forecast',{start:read(snap.dataset_path).usd[0].date,end:addMonths(origin,5),today:origin,featureIds},temporary);
   return {snapshotId:snap.id,origin,...result};
  }finally{for(const file of [temporary,temporary+'.tmp'])try{unlinkSync(file);}catch{}}
 }
 selectionForecast(owner:string){
  return new ForecastSelections(this.db).read(owner,'usd',this.current()?.id);
 }
 configureForecast(owner:string,body:any){
  const features=selectionRequest(body,false);
  let selection=null;
  if(features!==null){
   try {
    const {featureIds}=core.selection(features);
    if(featureIds.join(',')!==core.ids.join(','))selection={featureIds};
   } catch {throw new BadRequestException('عامل نامعتبر است.');}
  }
  new ForecastSelections(this.db).save(owner,'usd',selection);
  return this.selectionForecast(owner);
 }
 recordDefault(result:any,today:string){
  this.recordIssue(result.snapshotId,result.horizons);
  this.db.set('usd_last_issue_day',today);
 }
 defaults(){
  const saved=loadPublication('usd-default');
  if(saved)return publicationView(saved,saved.value.snapshotId!==this.current()?.id);
  const recent=this.db.sql.prepare("SELECT snapshot_id,issued_at,issued_day FROM usd_issues WHERE scope='global' ORDER BY issued_at DESC LIMIT 10").all();
  for(const row of recent){
   try {
    const {snapshot,data}=this.dataset(row.snapshot_id),today=row.issued_day;
    const options={start:data.usd[0].date,end:addMonths(today,5),today};
    const key=digest({method:4,snapshot:snapshot.id,type:'default',options});
    return publicationView({publishedAt:row.issued_at,value:{snapshotId:snapshot.id,...read(path.join(folder,key+'-report.json'))}},true);
   }catch{}
  }
  return unavailable();
 }
 forecastPublication(){return publicationMetadata('usd-default',this.current()?.id);}
 publishedFactorForecast(ids:string[],snapshot?:string){
  if(snapshot!==undefined&&!/^usd-[a-f0-9]{64}$/.test(snapshot))throw new BadRequestException('نسخهٔ داده معتبر نیست.');
  return readFactorPublication('usd-factors',ids,snapshot,this.current()?.id);
 }

 validate(type:string,body:any){if(!body||typeof body!=='object'||Array.isArray(body))throw new BadRequestException();const options:any={today:tehranDay()};if(body.featureIds!==undefined){try{options.featureIds=core.selection(body.featureIds).featureIds;}catch{throw new BadRequestException('عامل نامعتبر است.');}}const last=this.dataset().data.asOfDate;if(type==='backtest'){if(!validDate(body.originDate)||body.originDate<'2000-01-01'||body.originDate>last)throw new BadRequestException('مبدأ باید بین ابتدای ۲۰۰۰ و آخرین پایانی دلار باشد.');options.originDate=body.originDate;}else if(type==='revision'){if(!validDate(body.targetDate)||body.targetDate<'2000-01-01'||body.targetDate>addMonths(tehranDay(),5))throw new BadRequestException('تاریخ هدف معتبر وارد کنید.');options.targetDate=body.targetDate;}else if(type==='forecast'){const start=body.start||this.dataset().data.usd[0].date,end=body.end||addMonths(tehranDay(),5);if(!validDate(start)||!validDate(end)||start<'1900-01-01'||start>end||end>addMonths(tehranDay(),5))throw new BadRequestException('بازهٔ دلار معتبر نیست.');options.start=start;options.end=end;}else throw new BadRequestException();return options;}
 create(userId:string,type:string,body:any,readOnlyDisplay=false){if(this.workers.size>=2)throw new HttpException('دو محاسبه در حال اجراست؛ کمی بعد امتحان کنید.',429);const options=this.validate(type,body),snapshot=this.snapshot(),id=randomUUID();this.db.sql.prepare('INSERT INTO usd_jobs(id,user_id,snapshot_id,type,status,created_at) VALUES(?,?,?,?,?,?)').run(id,userId,snapshot.id,type,'running',new Date().toISOString());void this.calculate(snapshot,type,options).then(({file,result})=>{this.db.sql.prepare("UPDATE usd_jobs SET status='complete',result_path=? WHERE id=?").run(file,id);if(result.horizons&&!readOnlyDisplay)this.recordIssue(snapshot.id,result.horizons,userId);}).catch(()=>{this.db.sql.prepare("UPDATE usd_jobs SET status='failed',error='محاسبهٔ این ترکیب کامل نشد؛ ورودی‌ها یا نمونه‌های آموزش کافی نیستند.' WHERE id=?").run(id);});return {id,status:'running',snapshotId:snapshot.id};}
 owned(id:string,userId:string){const job=this.db.sql.prepare('SELECT * FROM usd_jobs WHERE id=? AND user_id=?').get(id,userId);if(!job)throw new NotFoundException();return job;}
 job(id:string,userId:string){const j=this.owned(id,userId);return {id,status:j.status,error:j.error,snapshotId:j.snapshot_id,...(j.status==='complete'?read(j.result_path):{})};}
 factors(ids:string[],start:string,end:string,snapshotId?:string){if(snapshotId!==undefined&&(typeof snapshotId!=='string'||!/^usd-[a-f0-9]{64}$/.test(snapshotId)))throw new BadRequestException('نسخهٔ داده معتبر نیست.');if(!validDate(start)||!validDate(end)||start>end||end>addMonths(tehranDay(),5))throw new BadRequestException();try{return {snapshotId:this.snapshot(snapshotId).id,...this.engine(snapshotId).factorContext(ids,start,end)};}catch{throw new BadRequestException('عامل یا نسخهٔ داده معتبر نیست.');}}
 private recordIssue(snapshotId:string,report:any,userId?:string){const selected=core.selection(report.selection.featureIds),scope=userId??(selected.modelId==='USD_V4'?'global':undefined);if(!scope)return;const selectionKey=digest(selected.featureIds),id=digest({snapshotId,scope,selectionKey,originDate:report.settings.start}),issuedAt=new Date().toISOString();this.db.sql.prepare('INSERT OR IGNORE INTO usd_issues VALUES(?,?,?,?,?,?,?,?)').run(id,scope,snapshotId,selectionKey,issuedAt,tehranDay(),report.settings.start,JSON.stringify(report));}
 history(userId:string,targetDate:string,featureIds?:string[]){if(!validDate(targetDate)||targetDate<'2000-01-01'||targetDate>addMonths(tehranDay(),5))throw new BadRequestException('تاریخ هدف معتبر نیست.');let selected;try{selected=core.selection(featureIds);}catch{throw new BadRequestException('عامل معتبر نیست.');}const serverNow=new Date().toISOString(),today=tehranDay(new Date(serverNow)),issues=this.db.sql.prepare("SELECT * FROM usd_issues WHERE selection_key=? AND (scope='global' OR scope=?) AND issued_at<=? AND origin_date<=? ORDER BY issued_at,id").all(digest(selected.featureIds),userId,serverNow,today),rows=issues.flatMap((i:any)=>{const r=JSON.parse(i.payload);if(r.calculatedAtUTC>serverNow)return [];const point=r.records.find((r:any)=>r.date===targetDate),p=point?.predictions[selected.modelId];return p?[{id:i.id,snapshotId:i.snapshot_id,issuedAt:i.issued_at,issuedDay:i.issued_day,originDate:i.origin_date,targetDate,horizonDays:point.horizonDays,sourceAsOfDate:r.sourceAsOfDate,calculatedAtUTC:r.calculatedAtUTC,inputGold:{date:r.originBasis?.gold?.date||null,value:r.originPrice},price:p.price,lower:p.lower,upper:p.upper,calibrationSamples:p.calibrationSamples,maxTrainingTarget:r.fit.maxTrainingTarget}]:[];});const daily=new Map();for(const r of rows)daily.set(r.issuedDay,r);const actual=targetDate<today?this.dataset().data.usd.find((r:any)=>r.date===targetDate):null;return {serverNow,timeZone:'Asia/Tehran',today,currentDataDate:this.dataset().data.usd.filter((r:any)=>r.date<today).at(-1)?.date||null,firstIssuedAt:rows[0]?.issuedAt||null,lastIssuedAt:rows.at(-1)?.issuedAt||null,targetDate,unit:'ریال / دلار',selection:selected,daily:[...daily.values()],timeline:rows,updates:[...rows].reverse(),total:rows.length,nextCursor:null,archiveStartedAt:issues[0]?.issued_at||null,actual:actual?{date:targetDate,value:actual.close}:null};}
 async onModuleDestroy(){this.stopped=true;for(const c of this.requests)c.abort();for(const w of this.workers.values())void w.terminate();await Promise.allSettled([...this.pending.values(),...(this.refreshTask?[this.refreshTask]:[])]);}
}
@Controller('usd-models')
export class UsdModelsController{
 constructor(@Inject(UsdModelsService) private service:UsdModelsService){}
 private visible(req:AuthRequest,result:any){const show=can(req.user,'usd.factors.read');return {...result,...(result.report?{report:publicReport(result.report,show)}:{}),...(result.horizons?{horizons:publicReport(result.horizons,show)}:{})};}
 @Require('usd.chart.read') @Get('prices') prices(){return this.service.prices();}
 @Require('usd.chart.read') @Get('metadata') metadata(@Req() req:AuthRequest){const m=this.service.metadata(),publications=can(req.user,'usd.forecast.read')?{default:this.service.forecastPublication()}:undefined;return can(req.user,'usd.factors.read')?{...m,publications}:{publications,quality:m.quality,resource:m.resource,unit:m.unit,snapshotId:m.snapshotId,asOfDate:m.asOfDate,liveForecastOriginDate:m.liveForecastOriginDate,firstDate:m.firstDate,latestPrice:m.latestPrice};}
 @Require('usd.forecast.read','usd.factors.read') @Get('forecast-selection') forecastSelection(@Req() req:AuthRequest){
  return this.service.selectionForecast(req.user.id);
 }
 @Require('usd.forecast.read','usd.forecast.run','usd.factors.write') @Put('forecast-selection') configureForecast(@Req() req:AuthRequest){
  if(req.user.panelView?.mode==='read')throw new ForbiddenException();
  return this.service.configureForecast(req.user.id,req.body);
 }
 @Require('usd.forecast.read') @Get('default') async defaults(@Req() req:AuthRequest){return this.visible(req,await this.service.defaults());}
 @Require('usd.factors.read') @Get('factors') factors(@Query('ids') ids:string,@Query('start') start:string,@Query('end') end:string,@Query('snapshotId') snapshot?:string){if(ids!==undefined&&(typeof ids!=='string'||ids.length>500))throw new BadRequestException();return this.service.factors(ids?ids.split(','):[],start,end,snapshot);}
 @Require('usd.factors.read') @Get('factors/forecast') factorForecast(@Req() req:AuthRequest,@Query('ids') ids:string,@Query('snapshotId') snapshot?:string){demand(req.user,'usd.forecast.read');if(typeof ids!=='string'||ids.length>500)throw new BadRequestException();return this.service.publishedFactorForecast(ids.split(','),snapshot);}
 @Require('usd.forecast.read') @Get('prediction-history') history(@Req() req:AuthRequest,@Query('targetDate') target:string,@Query('featureIds') ids?:string){if(ids!==undefined&&(typeof ids!=='string'||ids.length>500))throw new BadRequestException();if(ids!==undefined&&!can(req.user,'usd.factors.write'))throw new ForbiddenException();const r=this.service.history(req.user.id,target,ids===undefined?undefined:ids?ids.split(','):[]);if(can(req.user,'usd.factors.read'))return r;const item=(row:any)=>Object.fromEntries(['id','issuedAt','issuedDay','originDate','targetDate','horizonDays','price','lower','upper','calibrationSamples','sourceAsOfDate','inputGold'].filter(k=>row[k]!==undefined).map(k=>[k,row[k]]));return {...r,selection:{modelId:r.selection.modelId},daily:r.daily.map(item),updates:r.updates.map(item),timeline:r.timeline.map(item)};}
 @Post('jobs/:type') create(@Req() req:AuthRequest,@Param('type') type:string){demand(req.user,type==='backtest'?'usd.backtest.run':'usd.forecast.run');if(req.body?.featureIds!==undefined&&!can(req.user,'usd.factors.write'))throw new ForbiddenException();if(Object.keys(req.body||{}).some(k=>!['start','end','originDate','targetDate','featureIds'].includes(k)))throw new BadRequestException();return this.service.create(req.user.id,type,req.body,req.user.panelView?.mode==='read');}
 @Get('jobs/:id') job(@Req() req:AuthRequest,@Param('id') id:string){const j=this.service.owned(id,req.user.id);demand(req.user,j.type==='backtest'?'usd.backtest.run':'usd.forecast.read');return this.visible(req,this.service.job(id,req.user.id));}
 @Require('usd.export') @Get('jobs/:id/download') download(@Req() req:AuthRequest,@Param('id') id:string,@Query('format') format:string,@Res() res:Response){const result=this.job(req,id);if(!result.report)throw new BadRequestException();if(format==='csv'){const r=result.report,mid=r.modelIds[0],rows=[['date','origin_date','source_date','horizon_sessions','actual_irr','predicted_irr','lower_q10_irr','upper_q90_irr'],...r.records.map((p:any)=>[p.date,p.originDate,p.sourceDate,p.horizonSessions,p.actual,p.predictions[mid]?.price,p.predictions[mid]?.lower,p.predictions[mid]?.upper])];res.type('text/csv; charset=utf-8').attachment('usd-irr.csv').send('\ufeff'+rows.map((r:any[])=>r.map(v=>v==null?'':'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\r\n'));}else res.type('application/json').attachment('usd-irr.json').json(result.report);}
 @Require('system.refresh') @Post('refresh') refresh(){return this.service.refresh();}
}
export {publicReport as usdPublicReport};
