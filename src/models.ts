import {BadRequestException,Controller,ForbiddenException,Get,Inject,Injectable,NotFoundException,OnModuleInit,OnModuleDestroy,Param,Post,Put,Query,Req,Res,HttpException} from '@nestjs/common';
import type {Response} from 'express';
import {randomUUID,createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,renameSync,linkSync,copyFileSync,existsSync,readdirSync,statSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {Db} from './db';
import {ForecastSelections,selectionRequest,type ForecastSelection} from './forecast-selections';
import {loadPublication,publicationMetadata,publicationView,readFactorPublication,readPublication,unavailable} from './forecast-publications';
import {MarketsService} from './markets';
import {ForecastHistory} from './forecast-history';
import {AuthRequest} from './auth';
import {can,demand,Require} from './access';
const {forecastReport}=require('../engine/access-report.cjs');
import {backendRoot,storage,refreshMs} from './config';
const factors=require('../engine/factor-selection.cjs');
const v24=require('../engine/gold-v24-report.cjs');
const calendar=require('../engine/gold-ridge-engine.js');
const finalModel=require('../engine/gold-v22.cjs');
const {tehranDay}=require('../engine/live-origin.cjs');
const {treasuryContext}=require('../engine/treasury-context.cjs');
const goldD1=require('../engine/gold-d1-archive.cjs');
const dailyModel=require('../engine/gold-d1.cjs'),dailyFactors=require('../engine/gold-d1-factors.cjs');
export const read=(file:string)=>JSON.parse(readFileSync(file,'utf8'));
function publishHorizonCache(output:string,cache:string,jobId:string) {
 try { linkSync(output,cache); }
 catch (error) {
  const code=(error as NodeJS.ErrnoException).code;
  if(code==='EEXIST')return;
  if(code!=='EXDEV'&&code!=='EPERM'&&code!=='ENOTSUP')throw error;
  const temporary=cache+'.'+jobId+'.tmp';
  copyFileSync(output,temporary);
  renameSync(temporary,cache);
 }
}
export function calculate(dataset:string,output:string,type:string,options:any,onProgress:(p:any)=>void=()=>{},signal?:AbortSignal){return new Promise<void>((resolve,reject)=>{if(signal?.aborted){reject(Error('CANCELLED'));return;}const worker=new Worker(path.join(backendRoot,'workers/calculate.cjs'),{workerData:{dataset,output,type,options},resourceLimits:{maxOldGenerationSizeMb:512}});let settled=false;const abort=()=>{settled=true;clearTimeout(timer);void worker.terminate();reject(Error('CANCELLED'));};signal?.addEventListener('abort',abort,{once:true});const timer=setTimeout(()=>{worker.terminate();reject(Error('COMPUTATION_TIMEOUT'));},180000);worker.on('message',m=>{if(m.type==='progress')onProgress(m.progress);else if(m.type==='done'){settled=true;clearTimeout(timer);resolve();}else if(m.type==='error'){settled=true;clearTimeout(timer);reject(Error(m.error));}});worker.on('error',e=>{settled=true;clearTimeout(timer);reject(e);});worker.on('exit',code=>{signal?.removeEventListener('abort',abort);clearTimeout(timer);if(!settled)reject(Error('COMPUTATION_EXIT_'+code));});});}
const selectPrice=(p:any)=>p?{price:p.price,logReturn:p.logReturn,simpleReturnPct:p.simpleReturnPct,...(Object.hasOwn(p,'lower')?{lower:p.lower,upper:p.upper,band80:p.band80,band95:p.band95,calibrationSamples:p.calibrationSamples,intervalStatus:p.intervalStatus}:{})}:null;
export function chartReport(report:any){if(report.schemaVersion==='gold_multi_horizon_forecast_1'){const {records,models,...chart}=report;return chart;}const revision=report.schemaVersion==='gold_fixed_target_daily_revisions_1',rows=report.displayRecords||report.records;return {schemaVersion:report.schemaVersion,endpoints:report.endpoints,settings:report.settings,predictionIntervalPolicy:report.predictionIntervalPolicy,forecastErrorSummary:report.forecastErrorSummary,metrics:report.metrics,summary:report.summary,counts:report.counts,commonEvaluationPeriod:report.commonEvaluationPeriod,commonEvaluatedOrigins:report.commonEvaluatedOrigins,totalCommonRealizedOrigins:report.totalCommonRealizedOrigins,missingCounts:report.missingCounts,actual:report.actual,targetObservation:report.targetObservation,sourceAsOfDate:report.sourceAsOfDate,latestObservedGold:report.latestObservedGold,latestGold:report.latestGold,fittedModels:report.fittedModels,policies:report.policies,selection:report.selection,modelSpecifications:report.modelSpecifications,modelIds:report.modelSpecifications.map((m:any)=>m.id),priceTimeline:report.priceTimeline,treasuryYields:report.treasuryYields,originGold:report.originGold,originBasis:report.originBasis,inputAudit:report.inputAudit,forecastFingerprint:report.forecastFingerprint,records:rows.map((r:any)=>({id:r.id||r.date,date:r.date,targetDate:r.targetDate,originDate:r.originDate,sourceDate:r.sourceDate,kind:r.kind,actual:r.actual,originGold:r.originGold,horizon:r.horizon,horizonDays:r.horizonDays,sourceHorizonDays:r.sourceHorizonDays,trainingCutoff:r.trainingCutoff,calendarAdjusted:r.calendarAdjusted,postHocThreshold:r.postHocThreshold,hindsight:r.hindsight,forecastNominalTargetDate:r.forecastNominalTargetDate,reasons:r.reasons,predictions:Object.fromEntries(Object.entries(r.predictions).map(([k,p])=>[k,selectPrice(p)]))}))};}
function csv(report:any){
 if(report.calculationRevision===v24.ID){
  const id=report.selection.modelId;
  const header=['target_date','origin_date','horizon',id+'_price','actual','log_return_decimal','lower80','upper80','lower95','upper95','calibration_samples','training_cutoff',...report.featureIds];
  const rows=[...report.records,...(report.calendarRecords||[])].map((r:any)=>{
   const p=r.predictions[id];
   return [r.targetDate,r.originDate,r.horizon,p.price,r.actual,p.logReturn,...p.band80,...p.band95,p.calibrationSamples,r.trainingCutoff,...r.values];
  });
  return '\ufeff'+[header,...rows].map(row=>row.map((v:any)=>v==null?'':'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\r\n');
 }
 if(report.schemaVersion==='gold_multi_horizon_forecast_1'){const id=report.settings.model;return '\ufeff'+[['date','horizon_days','model','predicted_usd','lower_q10_usd','upper_q90_usd','calibration_samples','training_cutoff'],...report.records.map((r:any)=>[r.date,r.horizonDays,id,r.predictions[id]?.price,r.lower,r.upper,r.calibration.n,r.trainingCutoff])].map(row=>row.map((v:any)=>v==null?'':'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\r\n');}const yields=(report.treasuryYields?.series||[]) as any[],yieldMaps=yields.map(s=>new Map(s.points));const rev=report.schemaVersion==='gold_fixed_target_daily_revisions_1',ids=report.modelSpecifications.map((m:any)=>m.id),rows=report.displayRecords||report.records;const header=['target_date','review_or_origin_date','source_date','kind','actual','nominal_target_date','actual_target_date','calendar_adjusted','forecast_nominal_target_date','remaining_days','training_cutoff',...yields.map(s=>s.id+'_percent'),...ids.flatMap((id:string)=>[id+'_price',id+'_log_return',id+'_origin_gold',id+'_model_id',...report.featureIds.map((f:string)=>id+'_'+f)])];const output=rows.map((r:any)=>[rev?report.settings.targetDate:r.targetDate,rev?r.date:r.originDate,r.sourceDate||r.originDate,r.kind,rev?report.actual:r.actual,r.nominalTargetDate,r.actualTargetDate,!!r.calendarAdjusted,r.forecastNominalTargetDate,r.horizonDays,r.trainingCutoff,...yieldMaps.map(m=>m.get(r.targetDate)??null),...ids.flatMap((id:string)=>{const values=Array.isArray(r.values)?r.values:r.values?.[id]||[];return [r.predictions[id]?.price,r.predictions[id]?.logReturn,typeof r.originGold==='number'?r.originGold:r.originGold?.[id],r.modelIds?.[id],...report.featureIds.map((f:string,i:number)=>values[i])];})]);const cell=(v:any)=>v==null?'':'"'+String(v).replaceAll('"','""')+'"';return '\ufeff'+[header,...output].map(row=>row.map(cell).join(',')).join('\r\n');}
@Injectable()
export class ModelsService implements OnModuleInit,OnModuleDestroy{
 private dailyStored:{stamp:string;archive:any}|null=null;
 private dailySelections=new Map<string,Promise<any>>();
 private dailyWorkers=new Set<Worker>();
 private horizonPreparing=new Map<string,Promise<void>>();private horizonControllers=new Map<string,AbortController>();private factorContexts=new Map<string,any>();private active=0;private controllers=new Map<string,AbortController>();
 private readonly history:ForecastHistory;
 constructor(@Inject(Db) private db:Db,@Inject(MarketsService) private markets?:MarketsService){this.history=new ForecastHistory(db);}
 async onModuleInit(){mkdirSync(path.join(storage,'snapshots'),{recursive:true});mkdirSync(path.join(storage,'jobs'),{recursive:true});this.db.sql.prepare("UPDATE jobs SET status='failed',error='سرور هنگام محاسبه دوباره راه‌اندازی شده است.' WHERE status IN ('queued','running')").run();if(!this.current()){const file=path.join(storage,'snapshots/seed.json');if(!existsSync(file)){const seed=read(path.join(backendRoot,'seed/models.json'));writeFileSync(file,JSON.stringify(seed));}const d=read(file),id='seed-'+createHash('sha256').update(readFileSync(file)).digest('hex').slice(0,12);this.db.sql.prepare('INSERT OR IGNORE INTO snapshots(id,dataset_path,created_at,status,summary) VALUES(?,?,?,?,?)').run(id,file,new Date().toISOString(),'seed',JSON.stringify({asOfDate:d.asOfDate,status:'archive',sources:[],message:'دادهٔ آرشیوی اولیه؛ دریافت زنده هنوز کامل نشده است.'}));this.db.set('active_snapshot',id);}let c=this.current();const prior=read(c.dataset_path),upgraded=require('../engine/model-history-tail.cjs').extend(finalModel.upgrade(prior,read(path.join(backendRoot,'seed/v22-inputs.json'))));if(upgraded!==prior){const bytes=JSON.stringify(upgraded),id='v22-'+createHash('sha256').update(bytes).digest('hex').slice(0,20),file=path.join(storage,'snapshots',id+'.json');if(!existsSync(file)){writeFileSync(file+'.tmp',bytes);renameSync(file+'.tmp',file);}this.db.sql.transaction(()=>{
   this.db.sql.prepare('INSERT OR IGNORE INTO snapshots(id,dataset_path,created_at,status,summary) VALUES(?,?,?,?,?)').run(id,file,new Date().toISOString(),c.status,c.summary);
   this.db.set('active_snapshot',id);
  })();c=this.current();}
  // A missing model input must not take down unrelated markets or replace a good issue.
  const out=path.join(storage,'snapshots',c.id+'-v24-default.json');
  if(!this.validReport(out)){
   const d=read(c.dataset_path);
   try {await calculate(c.dataset_path,out,'forecast',{start:d.gold[0][0]});}
   catch(e){if(!(e instanceof Error&&e.message.startsWith('V24_')))throw e;}
  }
  if(this.validReport(out)&&c.default_path!==out)this.db.sql.prepare('UPDATE snapshots SET default_path=? WHERE id=?').run(out,c.id);
  this.importForecastHistory();}
 recordHorizons(file:string,snapshotId:string,userId?:string,provenance='live_output'){this.history.record(file,snapshotId,userId,provenance);}
 private importForecastHistory(){
  if(this.db.get('forecast_history_import_v1'))return;
  const files=readdirSync(path.join(storage,'snapshots')),snapshots=this.db.sql.prepare('SELECT id FROM snapshots').all();
  for(const snapshot of snapshots)for(const file of files)if(file.startsWith(snapshot.id+'-horizons-')&&file.endsWith('.json'))this.recordHorizons(path.join(storage,'snapshots',file),snapshot.id,undefined,'stored_live_output');
  for(const job of this.db.sql.prepare("SELECT user_id,snapshot_id,result_path FROM jobs WHERE type='horizons' AND display_only=0 AND status='complete' AND result_path IS NOT NULL").all())if(existsSync(job.result_path))this.recordHorizons(job.result_path,job.snapshot_id,job.user_id,'stored_live_output');
  this.db.set('forecast_history_import_v1',new Date().toISOString());
 }
 predictionHistory(userId:string,targetDate:string,ids:string|undefined,excludeFlagged:string|undefined,cursor?:string){if(ids!==undefined&&(typeof ids!=='string'||ids.length>2000)||excludeFlagged!==undefined&&!['true','false'].includes(excludeFlagged))throw new BadRequestException();return this.history.query(userId,read(this.current().dataset_path),targetDate,ids===undefined?undefined:ids?ids.split(','):[],excludeFlagged==='true',cursor);}
 horizonCache(snapshotId:string,options:any){const key=createHash('sha256').update(JSON.stringify({version:4,featureIds:options.featureIds,model:options.model,live:!!options.live,originDate:options.originDate||null,excludeFlagged:!!options.excludeFlagged})).digest('hex').slice(0,20);return path.join(storage,'snapshots',snapshotId+'-horizons-'+key+'.json');}
 private validReport(file:string){try{return typeof read(file).schemaVersion==='string';}catch{return false;}}
 async prepareHorizons(dataset:string,snapshotId:string,signal?:AbortSignal,today=tehranDay()){const d=read(dataset),selection=v24.resolve(d),options={model:selection.model.id,featureIds:selection.featureIds,excludeFlagged:false,live:true,originDate:today},file=this.horizonCache(snapshotId,options);if(!this.validReport(file)){let pending=this.horizonPreparing.get(file);if(!pending){const controller=new AbortController(),abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)controller.abort();this.horizonControllers.set(file,controller);pending=calculate(dataset,file,'horizons',options,()=>{},controller.signal).finally(()=>{signal?.removeEventListener('abort',abort);this.horizonPreparing.delete(file);this.horizonControllers.delete(file);});this.horizonPreparing.set(file,pending);}await pending;}this.recordHorizons(file,snapshotId);return file;}
 // The domestic parity formula is pinned to its original five-month V22 input.
 async prepareIranHorizons(snapshot:any,originDate:string,signal:AbortSignal){
  const model=finalModel.spec.model;
  const options={model:model.id,featureIds:model.featureIds,excludeFlagged:false,live:true,originDate};
  const file=this.horizonCache(snapshot.id,options);
  if(!this.validReport(file))await calculate(snapshot.dataset_path,file,'horizons',options,()=>{},signal);
  const report=read(file);
  if(report.settings.model!==model.id)throw Error('INVALID_IRAN_GOLD_INPUT');
  return {snapshotId:snapshot.id,report};
 }
 current(){const id=this.db.get('active_snapshot');return id?this.db.sql.prepare('SELECT * FROM snapshots WHERE id=?').get(id):null;}
 dailyArchive(){
  const file=path.join(storage,goldD1.FILE);if(!existsSync(file))return null;
  const s=statSync(file),stamp=[s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':');
  if(this.dailyStored?.stamp!==stamp)this.dailyStored={stamp,archive:read(file)};
  return this.dailyStored!.archive;
 }
 dailyMetadata(){const archive=this.dailyArchive();return {snapshotId:archive?.sourceId||'daily-unavailable',asOfDate:archive?.asOfDate||tehranDay(),activeModelId:dailyModel.CANDIDATE,defaultFeatureIds:[...dailyModel.DEFAULT_FEATURES],featureIds:[...dailyModel.DEFAULT_FEATURES],factors:dailyFactors.catalogue(),specificationRevision:dailyModel.REVISION,researchStatus:'experimental_not_validated_for_production'};}
 dailyView(archive=this.dailyArchive(),includeFactors=false){
  const file=path.join(storage,'gold-d1-online','status.json'),sync=existsSync(file)?read(file):null;
  return {...goldD1.chart(archive),profile:archive?.profile||null,
   calculation:archive?.calculatedAt?{method:'point_by_point_monthly_fits',calculatedAt:archive.calculatedAt,specificationRevision:dailyModel.REVISION}:null,
   ...(includeFactors?{factors:dailyFactors.catalogue(),defaultFeatureIds:[...dailyModel.DEFAULT_FEATURES],selection:archive?.selection||dailyModel.selection()}:{}),
   sync:sync?{checkedAt:sync.checkedAt,condition:sync.condition,observations:sync.observations,asOfDate:sync.asOfDate,eligible:sync.eligible,adjusted:sync.adjusted??null}:null};
 }
 dailyFactorSeries(ids:string[],start:string,end:string,sourceId?:string){
  let archive=this.dailyArchive();
  if(sourceId&&sourceId!=='daily-unavailable'&&archive?.sourceId!==sourceId){
   if(!/^[a-f0-9]{64}$/.test(sourceId))throw new BadRequestException();
   const file=path.join(storage,'gold-d1-online','input-'+sourceId+'.json'),key='daily:'+sourceId;
   if(!existsSync(file))throw new HttpException('آرشیو این ورودی یک‌سشن دیگر در دسترس نیست؛ صفحه را از نمودار جاری باز کنید.',409);
   let cached=this.factorContexts.get(key);if(!cached){const input=read(file);if(input.sourceId!==sourceId)throw new BadRequestException();cached={archive:{sourceId,asOfDate:input.asOfDate,factorSeries:dailyFactors.buildSeries(input)}};this.factorContexts.set(key,cached);if(this.factorContexts.size>2)this.factorContexts.delete(this.factorContexts.keys().next().value!);}archive=cached.archive;
  }
  try{return goldD1.factorContext(archive,ids,start,end);}catch{throw new BadRequestException('عامل یک‌سشن نامعتبر است.');}
 }
 async dailySelection(body:any){
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['featureIds','sourceId'].includes(k))||typeof body.sourceId!=='string'||!/^[a-f0-9]{64}$/.test(body.sourceId))throw new BadRequestException();
  let selected;try{selected=dailyModel.selection(body.featureIds);}catch{throw new BadRequestException('ترکیب عوامل یک‌سشن معتبر نیست.');}
  if(!Array.isArray(body.featureIds))throw new BadRequestException();
  const archive=this.dailyArchive();if(archive?.sourceId!==body.sourceId)throw new HttpException('ورودی‌های یک‌سشن تازه شده‌اند؛ دوباره دریافت کنید.',409);
  if(selected.featureIds.join(',')===dailyModel.DEFAULT_FEATURES.join(','))return this.dailyRetained(archive);
  return this.recalculateDaily(archive,selected);
 }
 dailyChart(includeFactors=false){
  const archive=this.dailyArchive(),retained=archive?.settlementOnly?this.dailyRetained(archive):archive;
  const result=this.dailyView(retained,includeFactors);
  const at=retained?.calculatedAt;
  return at?publicationView({publishedAt:at,value:result},!!retained.settlementOnly):result;
 }
 private dailyRetained(archive:any){
  const saved=this.db.get('gold-d1:issued:'+dailyModel.DEFAULT_FEATURES.join(','));
  if(!saved)return archive;
  const origins=new Set(archive.records.map((row:any)=>row.originDate));
  const extra=JSON.parse(saved).filter((row:any)=>row.issuedAt&&row.originDate<=archive.asOfDate&&!origins.has(row.originDate));
  if(!extra.length)return archive;
  const records=[...archive.records,...extra].sort((a,b)=>a.originDate.localeCompare(b.originDate));
  return goldD1.settleArchive({...archive,records},[]);
 }
 private async recalculateDaily(archive:any,selected:any){
  const sourceId=archive.sourceId;
  if(typeof sourceId!=='string'||!/^[a-f0-9]{64}$/.test(sourceId))throw new HttpException('شناسهٔ ورودی یک‌سشن معتبر نیست.',503);
  const input=path.join(storage,'gold-d1-online','input-'+sourceId+'.json');
  if(!existsSync(input))throw new HttpException('ورودی بازآموزی یک‌سشن هنوز آماده نیست.',503);
  const settlementOnly=archive.settlementOnly===true;
  const key=sourceId+':'+settlementOnly+':'+selected.featureIds.join(',');let pending=this.dailySelections.get(key);
  const issuedKey='gold-d1:issued:'+selected.featureIds.join(',');
  if(!pending){
   if(this.active>=2)throw new HttpException('دو محاسبه در حال اجراست؛ کمی بعد دوباره امتحان کنید.',429);
   this.active++;
   pending=new Promise((resolve,reject)=>{
    const saved=this.db.get(issuedKey);
    const issued=[...archive.records.filter((row:any)=>row.issuedAt),...(saved?JSON.parse(saved):[])];
    let delivered=false;const worker=new Worker(path.join(backendRoot,'workers/gold-d1-selection.cjs'),{workerData:{input,sourceId,featureIds:selected.featureIds,now:new Date().toISOString(),issued,settlementOnly}});this.dailyWorkers.add(worker);
    const timeout=setTimeout(()=>{void worker.terminate();reject(new HttpException('بازآموزی یک‌سشن کامل نشد.',503));},120000);
    const finish=()=>{clearTimeout(timeout);this.dailyWorkers.delete(worker);};
    worker.once('message',message=>{delivered=true;finish();if(message.archive)resolve(message.archive);else reject(new HttpException('برای این ترکیب پیش‌بینی معتبر یک‌سشن آماده نیست.',503));});
    worker.once('error',()=>{delivered=true;finish();reject(new HttpException('بازآموزی یک‌سشن کامل نشد.',503));});
    worker.once('exit',()=>{finish();if(!delivered)reject(new HttpException('بازآموزی یک‌سشن متوقف شد.',503));});
   }).finally(()=>{this.active--;this.dailySelections.delete(key);});
   // Share simultaneous readers only. Each subsequent chart load replays every
   // origin from the pinned observations and its own historical feature fence.
   this.dailySelections.set(key,pending);
  }
  const result=await pending;if(this.dailyArchive()!==archive)throw new HttpException('ورودی‌های یک‌سشن تازه شده‌اند؛ دوباره دریافت کنید.',409);
  if(settlementOnly)return goldD1.settleArchive(result,archive.prices);
  const future=result.records.find((row:any)=>row.actual===null);
  if(future){
   const saved=this.db.get(issuedKey),issued=saved?JSON.parse(saved):[];
   const existing=issued.find((row:any)=>row.originDate===future.originDate);
   if(existing)future.issuedAt=existing.issuedAt;
   else{future.issuedAt=new Date().toISOString();issued.push(future);this.db.set(issuedKey,JSON.stringify(issued));}
  }
  return result;
 }
 prices(){const snap=this.current(),d=read(snap.dataset_path),cached=this.markets?.cachedHistory('gold_world'),today=tehranDay(),map=new Map<string,any>();for(const row of cached?.rows||[])if(row.date<=today)map.set(row.date,{date:row.date,value:row.close,source:row.source||'TGJU'});for(const [date,value] of d.gold)if(date<=today)map.set(date,{date,value,source:'Model input archive'});const points=[...map.values()].sort((a,b)=>a.date.localeCompare(b.date));return {snapshotId:snap.id,points,unit:'USD / اونس',coverage:require('../engine/market-archive.cjs').fullCoverage(points),sources:cached?.archiveSources||[]};}
 metadata(){const snapshot=this.current();if(!snapshot)throw new NotFoundException();const d=read(snapshot.dataset_path);const close=require('../engine/gold-v24.cjs').sessionCloses(d).at(-1);
  const refresh=this.db.sql.prepare('SELECT * FROM refreshes ORDER BY started_at DESC, rowid DESC LIMIT 1').get();return {snapshotId:snapshot.id,asOfDate:d.asOfDate,lastGoldDate:close?.[0],lastPublishedAt:snapshot.created_at,coefficientReferenceDate:null,models:[...(d.modelArchive||[]),...d.models,v24.spec],activeModelId:v24.ID,
  finalModel:{model:v24.spec,policy:v24.policy},modelInputSources:d.sources.filter((s:any)=>['gold','DGS2','DGS10','EXCHUS'].includes(s.id)),
  factors:v24.catalogue,defaultFeatureIds:v24.spec.featureIds,featureIds:v24.spec.featureIds,
  featureGuide:Object.fromEntries(v24.catalogue.map((f:any)=>[f.id,[f.nameFa,f.description]])),
  coverage:d.coverage,limitations:[v24.policy.vintage],policy:v24.policy,sourceHealth:JSON.parse(snapshot.summary),refresh:refresh?{id:refresh.id,status:refresh.status,startedAt:refresh.started_at,finishedAt:refresh.finished_at,nextAt:refresh.next_at,result:refresh.result?JSON.parse(refresh.result):null}:null,refreshHours:refreshMs/3600000,liveForecastOriginDate:close?.[0],fixedExample:{documentExample:d.documentExample,v17:d.v17Specification,v20:d.v20Specification,v22:d.v22Specification},latestGold:close};}
 reportFor(file:string,snapshotId:string){let report=read(file);if(report.schemaVersion==='gold_models_run_1'){const snapshot=this.db.sql.prepare('SELECT dataset_path,default_path FROM snapshots WHERE id=?').get(snapshotId);if(!snapshot)throw new NotFoundException();const data=read(snapshot.dataset_path);report.treasuryYields=treasuryContext(data,report.settings,snapshotId);if(!report.selection&&snapshot.default_path===file)report=factors.selectReport(report,factors.resolve(data));}return report;}
 factorSeries(ids:string[],start:string,end:string,snapshotId?:string,excludeFlagged=false,profile?:string){if(profile==='daily'){if(!calendar.validDate(start)||!calendar.validDate(end)||start>end||start<'1900-01-01')throw new BadRequestException();return this.dailyFactorSeries(ids,start,end,snapshotId);}if(profile!==undefined&&!['legacy','v22','v24'].includes(profile))throw new BadRequestException();if(!calendar.validDate(start)||!calendar.validDate(end)||start>end||start<'1900-01-01')throw new BadRequestException();const snap=snapshotId?this.db.sql.prepare('SELECT * FROM snapshots WHERE id=?').get(snapshotId):this.current();if(!snap)throw new NotFoundException();
  if(!profile||profile==='v24'){
   const data=read(snap.dataset_path);
   if(end>calendar.addMonths(data.asOfDate,120))throw new BadRequestException();
   try{return v24.factorContext(data,ids,start,end,snap.id,excludeFlagged);}
   catch{throw new BadRequestException('عامل نامعتبر یا دادهٔ موردنیاز ناقص است.');}
  }
  const key=snap.id+':'+excludeFlagged+':'+(profile||'default');let cached=this.factorContexts.get(key);if(!cached){let data=read(snap.dataset_path);if(profile==='legacy'&&data.modelArchive)data={...data,featureProfile:'legacy',models:data.modelArchive};else if(profile==='v22'&&data.v22Revision)data={...data,featureProfile:'v22'};cached={data,engine:new(require('../engine/gold-models-engine.js').Engine)(data,{excludeFlagged})};this.factorContexts.set(key,cached);if(this.factorContexts.size>2)this.factorContexts.delete(this.factorContexts.keys().next().value!);}const d=cached.data;if(end>calendar.addMonths(d.asOfDate,120))throw new BadRequestException();try{return factors.factorContext(d,ids,start,end,snap.id,{excludeFlagged,engine:cached.engine});}catch{throw new BadRequestException('عامل نامعتبر است.');}}
 async prepareDefault(snap:any,today:string,signal:AbortSignal){
  const start=read(snap.dataset_path).gold[0][0];
  const file=path.join(storage,'snapshots',snap.id+'-v24-default.json');
  if(!this.validReport(file))await calculate(snap.dataset_path,file,'forecast',{start},()=>{},signal);
  if(snap.default_path!==file)this.db.sql.prepare('UPDATE snapshots SET default_path=? WHERE id=?').run(file,snap.id);
  const report=chartReport(this.reportFor(file,snap.id));
  return {snapshotId:snap.id,jobId:'default:'+snap.id,report};
 }
 async prepareSelection(snap:any,origin:string,signal:AbortSignal,configuration:ForecastSelection){
  const data=read(snap.dataset_path),selected=v24.resolve(data,configuration.featureIds);
  const options={featureIds:selected.featureIds,excludeFlagged:!!configuration.excludeFlagged};
  const base=path.join(storage,'snapshots','scheduled-selection-'+randomUUID());
  try {
   await calculate(snap.dataset_path,base,'forecast',{...options,start:data.gold[0][0],end:calendar.addMonths(origin,5)},()=>{},signal);
   const report=chartReport(this.reportFor(base,snap.id));
   await calculate(snap.dataset_path,base,'horizons',{...options,model:selected.model.id,live:true,originDate:origin},()=>{},signal);
   return {snapshotId:snap.id,origin,report,horizons:read(base)};
  } finally {for(const file of [base,base+'.tmp'])try{unlinkSync(file);}catch{}}
 }
 private pair(){
  const saved=loadPublication('gold-pair');
  if(!saved)return null;
  const report=saved.value.report;
  const outdated=report?.selection?.modelId!==v24.ID||calendar.addDays(report.sourceAsOfDate,7)<tehranDay();
  return publicationView(saved,outdated||saved.value.snapshotId!==this.current()?.id);
 }
 publishedPair(){
  const pair=this.pair();
  return pair??unavailable();
 }
 selectionForecast(owner:string){
  return new ForecastSelections(this.db).read(owner,'gold',this.current()?.id);
 }
 configureForecast(owner:string,body:any){
  const features=selectionRequest(body,true);
  let selection:ForecastSelection|null=null;
  if(features!==null){
   const snapshot=this.current();
   if(!snapshot)return unavailable();
   const data=read(snapshot.dataset_path);
   try {
    const {featureIds}=v24.resolve(data,features),defaults=v24.resolve(data).featureIds;
    if(body.excludeFlagged===true||featureIds.join(',')!==defaults.join(','))selection={featureIds,excludeFlagged:body.excludeFlagged===true};
   } catch {throw new BadRequestException('عامل نامعتبر است.');}
  }
  new ForecastSelections(this.db).save(owner,'gold',selection);
  return this.selectionForecast(owner);
 }
 dailyDefaultReport(){
  const pair=this.pair();
  if(pair){const {horizons,...report}=pair;return report;}
  const saved=loadPublication('gold-default'),current=this.current();
  if(saved)return publicationView(saved,saved.value.snapshotId!==current?.id);
  const reports=this.db.sql.prepare('SELECT * FROM snapshots WHERE default_path IS NOT NULL ORDER BY created_at DESC LIMIT 10').all();
  for(const snapshot of reports){
   try{return publicationView({publishedAt:snapshot.created_at,value:{snapshotId:snapshot.id,jobId:'default:'+snapshot.id,report:chartReport(this.reportFor(snapshot.default_path,snapshot.id))}},true);}
   catch {}
  }
  return unavailable();
 }
 publishedHorizons(){
  const pair=this.pair();
  if(pair)return {snapshotId:pair.snapshotId,origin:pair.origin,report:pair.horizons,publication:pair.publication};
  const snapshot=this.current(),saved=loadPublication('gold-horizons');
  if(saved)return publicationView(saved,saved.value.snapshotId!==snapshot?.id);
  const previous=this.db.sql.prepare("SELECT snapshot_id,issued_at,origin_date,model_id,feature_ids FROM forecast_issues WHERE scope='global' AND exclude_flagged=0 ORDER BY issued_at DESC LIMIT 10").all();
  for(const row of previous){
   try{return publicationView({publishedAt:row.issued_at,value:{snapshotId:row.snapshot_id,report:read(this.horizonCache(row.snapshot_id,{featureIds:JSON.parse(row.feature_ids),model:row.model_id,live:true,originDate:row.origin_date}))}},true);}
   catch {}
  }
  return unavailable();
 }
 forecastPublications(profile?:string){
  if(profile==='daily'){
   const archive=this.dailyArchive(),at=archive?.calculatedAt;
   return {daily:at?{snapshotId:archive.sourceId,...publicationView({publishedAt:at,value:{}},!!archive.settlementOnly).publication}:null};
  }
  const active=this.current()?.id;
  const pair=publicationMetadata('gold-pair',active);
  return {default:pair||publicationMetadata('gold-default',active),horizons:pair||publicationMetadata('gold-horizons',active)};
 }
 publishedFactorForecast(ids:string[],snapshot?:string,excluded=false,profile?:string){
  if(profile!==undefined&&!['legacy','v22','v24','daily'].includes(profile))throw new BadRequestException();
  const key=profile==='daily'?'gold-factors-daily':'gold-factors-'+(profile||'v24')+(excluded?'-excluded':'');
  return readFactorPublication(key,ids,snapshot,profile==='daily'?this.dailyArchive()?.sourceId:this.current()?.id);
 }

 options(body:any,type:string){if(!body||typeof body!=='object'||Array.isArray(body))throw new BadRequestException();const settings:any={excludeFlagged:body.excludeFlagged===true};const d=read(this.current().dataset_path);if(body.featureIds!==undefined){try{const selection=v24.resolve(d,body.featureIds);settings.featureIds=selection.featureIds;if(body.mode==='reference'&&(selection.custom||selection.model.featureProfile==='v24'))throw Error('NO_REFERENCE');}catch{throw new BadRequestException('ترکیب عوامل یا روش ضرایب نامعتبر است؛ ترکیب سفارشی باید بازآموزی شود.');}}if(type==='horizons'){
  const selected=v24.resolve(d,settings.featureIds);
  const model=body.model||selected.model.id,registry=[...(d.modelArchive||[]),...d.models,v24.spec,selected.model];
  if(typeof model!=='string'||!registry.some((m:any)=>m.id===model)||body.featureIds&&selected.model.id!==model)throw new BadRequestException('مدل انتخاب‌شده موجود نیست.');if(body.originDate!==undefined&&(!calendar.validDate(body.originDate)||body.originDate<'2000-01-01'||body.originDate>d.asOfDate))throw new BadRequestException('مبدأ پیش‌بینی نامعتبر است.');return {...settings,featureIds:settings.featureIds||registry.find((m:any)=>m.id===model).featureIds,model,...(body.originDate?{originDate:body.originDate}:{live:true,originDate:tehranDay()})};}if(type==='backtest'){if(!calendar.validDate(body.originDate)||body.originDate<'2000-01-01'||body.originDate>d.gold.at(-1)?.[0])throw new BadRequestException('تاریخ شروع باید بین ۲۰۰۰ و آخرین قیمت پایانی موجود باشد.');return {...settings,originDate:body.originDate};}if(type==='revision'){if(!calendar.validDate(body.targetDate)||body.targetDate<'2000-01-01'||body.targetDate>calendar.addMonths(d.asOfDate,120))throw new BadRequestException('تاریخ هدف معتبر وارد کنید.');return {...settings,targetDate:body.targetDate};}for(const key of ['start','end'])if(!calendar.validDate(body[key]))throw new BadRequestException('بازهٔ تاریخ معتبر وارد کنید.');if(body.start>body.end||body.start<'1900-01-01'||body.end>calendar.addMonths(d.asOfDate,120))throw new BadRequestException('بازه خارج از محدوده است.');if(v24.resolve(d,settings.featureIds).model.featureProfile==='v24'&&(body.mode==='reference'||body.scenarioMode==='custom'))throw new BadRequestException('مدل V24 فقط از قیمت‌های پایانی و برازش ماهانه استفاده می‌کند.');
  settings.start=body.start;settings.end=body.end;settings.mode=body.mode==='reference'?'reference':'monthly';settings.scenarioMode=body.scenarioMode==='custom'?'custom':'flat';for(const key of ['futureY2','futureY10','silverGrowth','gldGrowth','cnyEnd','epuEnd','tpuEnd','gprEnd','oilGrowth','realYieldEnd','premiumEnd','nonCommercialEnd','receiptsGrowth','deficitRatioEnd','cpiGrowth'])if(body[key]!==undefined){if(typeof body[key]!=='number'||!Number.isFinite(body[key]))throw new BadRequestException('ورودی سناریو نامعتبر است.');const bounds:Record<string,[number,number]>={futureY2:[-5,30],futureY10:[-5,30],silverGrowth:[-90,300],gldGrowth:[-90,300],cnyEnd:[.1,100],epuEnd:[.00001,1000000],tpuEnd:[.00001,1000000],gprEnd:[.00001,1000000],oilGrowth:[-90,300],realYieldEnd:[-10,30],premiumEnd:[-100,100],nonCommercialEnd:[-100,100],receiptsGrowth:[-90,300],deficitRatioEnd:[-500,500],cpiGrowth:[-90,300]};if(body[key]<bounds[key][0]||body[key]>bounds[key][1])throw new BadRequestException('ورودی سناریو خارج از محدوده است.');settings[key]=body[key];}return settings;}
 create(userId:string,type:string,body:any,readOnlyDisplay=false){if(!['forecast','revision','backtest','horizons'].includes(type))throw new BadRequestException();const options=this.options(body,type),id=randomUUID(),snapshot=this.current(),out=path.join(storage,'jobs',id+'.json'),cache=type==='horizons'?this.horizonCache(snapshot.id,options):null;if(cache&&existsSync(cache)){if(!readOnlyDisplay)this.recordHorizons(cache,snapshot.id,userId);this.db.sql.prepare('INSERT INTO jobs(id,user_id,snapshot_id,type,status,result_path,created_at,display_only) VALUES(?,?,?,?,?,?,?,?)').run(id,userId,snapshot.id,type,'complete',cache,new Date().toISOString(),readOnlyDisplay?1:0);return {id,status:'complete',snapshotId:snapshot.id};}if(this.active>=2)throw new HttpException('دو محاسبه در حال اجراست؛ کمی بعد دوباره امتحان کنید.',429);this.db.sql.prepare('INSERT INTO jobs(id,user_id,snapshot_id,type,status,created_at,display_only) VALUES(?,?,?,?,?,?,?)').run(id,userId,snapshot.id,type,'running',new Date().toISOString(),readOnlyDisplay?1:0);this.active++;const controller=new AbortController();this.controllers.set(id,controller);void calculate(snapshot.dataset_path,out,type,options,p=>{this.db.sql.prepare('UPDATE jobs SET progress=? WHERE id=?').run(JSON.stringify(p),id);},controller.signal).then(()=>{if(cache){publishHorizonCache(out,cache,id);if(!readOnlyDisplay)this.recordHorizons(out,snapshot.id,userId);}this.db.sql.prepare("UPDATE jobs SET status='complete',result_path=? WHERE id=?").run(out,id);}).catch((error)=>{this.db.sql.prepare('UPDATE jobs SET status=?,error=? WHERE id=?').run(error.message==='CANCELLED'?'cancelled':'failed',error.message==='CANCELLED'?'محاسبه لغو شد.':'محاسبه با این ورودی‌ها کامل نشد. بازه و داده‌های موردنیاز را بررسی کنید.',id);}).finally(()=>{this.active--;this.controllers.delete(id);});return {id,status:'running',snapshotId:snapshot.id};}
 cancel(id:string,userId:string){this.owned(id,userId);this.controllers.get(id)?.abort();return {ok:true};}
 onModuleDestroy(){for(const worker of this.dailyWorkers)void worker.terminate();for(const controller of [...this.controllers.values(),...this.horizonControllers.values()])controller.abort();}
 owned(id:string,userId:string){if(id.startsWith('default:')){const [,sid,end,...extra]=id.split(':');const s=this.db.sql.prepare('SELECT * FROM snapshots WHERE id=?').get(sid);if(!s||extra.length||end!==undefined&&!calendar.validDate(end))throw new NotFoundException();const file=end&&/^[a-zA-Z0-9-]+$/.test(sid)?path.join(storage,'snapshots',sid+'-full-history-display-'+end+'.json'):s.default_path;if(!file||!existsSync(file))throw new NotFoundException();return {id,status:'complete',snapshot_id:sid,result_path:file};}const j=this.db.sql.prepare('SELECT * FROM jobs WHERE id=? AND user_id=?').get(id,userId);if(!j)throw new NotFoundException();return j;}
 job(id:string,userId:string){const j=this.owned(id,userId);return {id:j.id,status:j.status,snapshotId:j.snapshot_id,progress:j.progress?JSON.parse(j.progress):null,error:j.error||null,...(j.status==='complete'?{report:chartReport(this.reportFor(j.result_path,j.snapshot_id))}:{})};}
 point(id:string,userId:string,recordId:string,version:string){const job=this.owned(id,userId);if(job.status!=='complete')throw new BadRequestException('محاسبه هنوز کامل نشده است.');const r=this.reportFor(job.result_path,job.snapshot_id),row=(r.displayRecords||r.records).find((x:any)=>(x.id||x.date)===recordId);if(!row||!r.modelSpecifications.some((m:any)=>m.id===version))throw new NotFoundException();const model=r.models.find((m:any)=>m.id===row.modelIds?.[version]);return {row,model,version,actual:r.actual};}
 download(id:string,userId:string,format:string,res:Response){const j=this.owned(id,userId);if(j.status!=='complete')throw new BadRequestException();if(format==='csv'){res.type('text/csv; charset=utf-8').attachment('gold-forecast.csv').send(csv(this.reportFor(j.result_path,j.snapshot_id)));}else res.type('application/json').attachment('gold-forecast.json').json(this.reportFor(j.result_path,j.snapshot_id));}
}
@Controller('models')
export class ModelsController{
 constructor(@Inject(ModelsService) private models:ModelsService){}
 @Require('gold.chart.read') @Get('metadata') metadata(@Req() req:AuthRequest,@Query('profile') profile?:string){if(profile!==undefined&&profile!=='daily')throw new BadRequestException();const m:any=profile==='daily'?this.models.dailyMetadata():this.models.metadata();const publications=can(req.user,'gold.forecast.read')?this.models.forecastPublications(profile):undefined;if(can(req.user,'gold.factors.read'))return {...m,publications};return {publications,snapshotId:m.snapshotId,asOfDate:m.asOfDate,lastGoldDate:m.lastGoldDate,lastPublishedAt:m.lastPublishedAt,liveForecastOriginDate:m.liveForecastOriginDate,latestGold:m.latestGold,activeModelId:m.activeModelId};}
 @Require('gold.chart.read') @Get('prices') prices(){return this.models.prices();}
 @Require('gold.chart.read','gold.forecast.read') @Get('daily-close') dailyClose(@Req() req:AuthRequest){return this.models.dailyChart(can(req.user,'gold.factors.read'));}
 @Require('gold.factors.write','gold.forecast.run') @Post('daily-close') async dailySelection(@Req() req:AuthRequest){return this.models.dailyView(await this.models.dailySelection(req.body),true);}
 @Require('gold.forecast.read') @Get('horizons') async horizons(@Req() req:AuthRequest,@Query('view') view?:string){if(view!==undefined&&view!=='chart')throw new BadRequestException();const result=this.models.publishedHorizons();return {...result,report:this.visible(req,view==='chart'?chartReport(result.report):result.report)};}
 private visible(req:AuthRequest,report:any){return can(req.user,'gold.factors.read')?report:forecastReport(report);}
 private options(req:AuthRequest){if(!can(req.user,'gold.factors.write')){const b=req.body||{},allowed=['start','end','targetDate','originDate','excludeFlagged','mode'];if(Object.keys(b).some(key=>!allowed.includes(key))||b.mode==='reference')throw new ForbiddenException('تغییر عوامل و سناریو برای این حساب مجاز نیست.');}}
 private jobAccess(req:AuthRequest,id:string){const j=this.models.owned(id,req.user.id);demand(req.user,j.type==='backtest'?'gold.backtest.run':j.type==='revision'?'gold.forecast.run':'gold.forecast.read');return j;}
 @Require('gold.factors.read') @Get('factors') factors(@Query('ids') ids:string,@Query('start') start:string,@Query('end') end:string,@Query('snapshotId') snapshotId:string,@Query('excludeFlagged') excludeFlagged:string,@Query('profile') profile:string){return this.models.factorSeries(ids?ids.split(','):[],start,end,snapshotId,excludeFlagged==='true',profile);}
 @Require('gold.factors.read') @Get('factors/forecast') factorForecast(@Req() req:AuthRequest,@Query('ids') ids:string,@Query('snapshotId') snapshotId:string,@Query('excludeFlagged') excludeFlagged:string,@Query('profile') profile:string){demand(req.user,'gold.forecast.read');if(typeof ids!=='string'||ids.length>2000)throw new BadRequestException();return this.models.publishedFactorForecast(ids.split(','),snapshotId,excludeFlagged==='true',profile);}
 @Require('gold.forecast.read') @Get('prediction-history') history(@Req() req:AuthRequest,@Query('targetDate') targetDate:string,@Query('featureIds') ids:string,@Query('excludeFlagged') excludeFlagged:string,@Query('cursor') cursor:string){if(ids!==undefined&&!can(req.user,'gold.factors.write'))throw new ForbiddenException();const result=this.models.predictionHistory(req.user.id,targetDate,ids,excludeFlagged,cursor);if(can(req.user,'gold.factors.read'))return result;return this.historyView(result);}
 private historyView(result:any){const point=(r:any)=>Object.fromEntries(['id','issuedAt','issuedDay','originDate','targetDate','price','lower','upper','calibrationSamples','sourceAsOfDate','inputGold'].filter(k=>r[k]!==undefined).map(k=>[k,r[k]]));return {serverNow:result.serverNow,timeZone:result.timeZone,today:result.today,currentDataDate:result.currentDataDate,firstIssuedAt:result.firstIssuedAt,lastIssuedAt:result.lastIssuedAt,targetDate:result.targetDate,actual:result.actual,nextCursor:result.nextCursor,total:result.total,daily:result.daily?.map(point),updates:result.updates?.map(point),timeline:result.timeline?.map(point),availableTargetRange:result.availableTargetRange,archiveStartedAt:result.archiveStartedAt};}
 @Require('gold.forecast.read') @Get('forecast-publication') forecastPublication(@Req() req:AuthRequest){
  const pair=this.models.publishedPair();
  return {...pair,report:this.visible(req,pair.report),horizons:this.visible(req,pair.horizons)};
 }
 @Require('gold.forecast.read','gold.factors.read') @Get('forecast-selection') forecastSelection(@Req() req:AuthRequest){
  return this.models.selectionForecast(req.user.id);
 }
 @Require('gold.forecast.read','gold.forecast.run','gold.factors.write') @Put('forecast-selection') configureForecast(@Req() req:AuthRequest){
  if(req.user.panelView?.mode==='read')throw new ForbiddenException();
  return this.models.configureForecast(req.user.id,req.body);
 }
 @Require('gold.forecast.read') @Get('default') async defaults(@Req() req:AuthRequest){const result=await this.models.dailyDefaultReport();return {...result,report:this.visible(req,result.report)};}
 @Post('jobs/:type') create(@Req() req:AuthRequest,@Param('type') type:string){demand(req.user,type==='backtest'?'gold.backtest.run':'gold.forecast.run');this.options(req);return this.models.create(req.user.id,type,req.body,req.user.panelView?.mode==='read');}
 @Get('jobs/:id') job(@Req() req:AuthRequest,@Param('id') id:string){this.jobAccess(req,id);const result=this.models.job(id,req.user.id);return {...result,...(result.report?{report:this.visible(req,result.report)}:{})};}
 @Post('jobs/:id/cancel') cancel(@Req() req:AuthRequest,@Param('id') id:string){this.jobAccess(req,id);demand(req.user,'gold.forecast.run');return this.models.cancel(id,req.user.id);}
 @Require('gold.factors.read') @Get('jobs/:id/point') point(@Req() req:AuthRequest,@Param('id') id:string,@Query('record') record:string,@Query('model') model:string){this.jobAccess(req,id);return this.models.point(id,req.user.id,record,model);}
 @Require('gold.export') @Get('jobs/:id/download') download(@Req() req:AuthRequest,@Param('id') id:string,@Query('format') format:string,@Res() res:Response){this.jobAccess(req,id);if(can(req.user,'gold.factors.read'))return this.models.download(id,req.user.id,format,res);const result=this.models.job(id,req.user.id);if(!result.report)throw new BadRequestException();const clean=forecastReport(result.report);if(format==='csv'){const ids=clean.modelSpecifications.map((m:any)=>m.id),rows=[['date','actual',...ids.map((id:string)=>id+'_price')],...(clean.records||[]).map((r:any)=>[r.date,r.actual,...ids.map((id:string)=>r.predictions?.[id]?.price)])];res.type('text/csv; charset=utf-8').attachment('gold-forecast.csv').send('\ufeff'+rows.map((r:any[])=>r.map(v=>v==null?'':'\"'+String(v).replaceAll('\"','\"\"')+'\"').join(',')).join('\r\n'));return;}res.type('application/json').attachment('gold-forecast.json').json(clean);}
}
