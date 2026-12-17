import {BadRequestException} from '@nestjs/common';
import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {Db} from './db';
const {tehranDay}=require('../engine/live-origin.cjs');
const calendar=require('../engine/gold-ridge-engine.js');
const factors=require('../engine/gold-v24-report.cjs');
const digest=(value:any)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Bump this identity when the daily-horizon fitting method changes. Refit
// coefficients and data vintages are revisions within the same method.
const methodFor=(profile:string)=>profile==='v24'?factors.ID:'direct_daily_ridge_v1';
function selectionKey(model:string,features:string[],profile:string,excludeFlagged:boolean){return digest({method:methodFor(profile),model,features:[...features].sort(),profile,excludeFlagged});}
const finite=(value:any)=>typeof value==='number'&&Number.isFinite(value)?value:null;

function inputGold(row:any){const basis=JSON.parse(row.origin_basis)?.gold||{},value=finite(row.origin_gold)??finite(basis.value);return value===null?null:{date:basis.date||null,value,status:basis.status||'unknown',observedAtUTC:basis.observedAtUTC||null};}

export class ForecastHistory{
 private recorded=new Map<string,string>();
 constructor(private db:Db){}
 record(file:string,snapshotId:string,userId?:string,provenance='live_output'){
  const snap=this.db.sql.prepare('SELECT dataset_path,created_at FROM snapshots WHERE id=?').get(snapshotId);
  // A candidate refresh is not published yet. Its caller records it inside
  // the publishing transaction, after inserting the snapshot.
  if(!snap)return;
  const stat=statSync(file),cacheKey=snapshotId+':'+(userId||'global')+':'+file,stamp=stat.mtimeMs+':'+stat.size;
  if(this.recorded.get(cacheKey)===stamp)return;
  const report=JSON.parse(readFileSync(file,'utf8'));
  if(report.schemaVersion!=='gold_multi_horizon_forecast_1'||report.settings?.live!==true)return;
  const spec=report.modelSpecifications?.[0],features=report.selection?.featureIds||spec?.featureIds,profile=report.settings.featureProfile||spec?.featureProfile||'legacy';
  if(!spec||!Array.isArray(features)||!calendar.validDate(report.settings.start)||!Number.isFinite(Date.parse(report.calculatedAtUTC)))return;
  const data=JSON.parse(readFileSync(snap.dataset_path,'utf8')),defaultSelection=factors.resolve(data);
  const isDefault=spec.id===defaultSelection.model.id&&features.length===defaultSelection.featureIds.length&&features.every((id:string)=>defaultSelection.featureIds.includes(id))&&!report.settings.excludeFlagged;
  if(!isDefault&&!userId)return;
  const scope=userId??'global',key=selectionKey(spec.id,features,profile,!!report.settings.excludeFlagged);
  const calculated=report.calculatedAtUTC,issuedAt=new Date(Math.max(Date.parse(calculated),Date.parse(snap.created_at))).toISOString(),issuedDay=tehranDay(new Date(issuedAt));
  const issueId=(issueScope:string)=>digest({scope:issueScope,snapshotId,key,calculated,fingerprint:report.forecastFingerprint});
  const id=issueId(scope);
  if(userId&&isDefault&&this.db.sql.prepare('SELECT 1 FROM forecast_issues WHERE id=?').get(issueId('global')))return;
  const insert=this.db.sql.prepare('INSERT OR IGNORE INTO forecast_issues VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const value=this.db.sql.prepare('INSERT INTO forecast_values VALUES(?,?,?,?,?,?,?,?,?,?)');
  this.db.sql.transaction(()=>{
   const added=insert.run(id,scope,snapshotId,key,issuedAt,issuedDay,calculated,report.settings.start,spec.id,JSON.stringify(features),report.settings.excludeFlagged?1:0,report.forecastFingerprint,report.sourceAsOfDate||null,finite(report.originGold),JSON.stringify(report.originBasis||null),JSON.stringify(report.inputAudit||null),new Date().toISOString(),provenance);
   if(!added.changes)return;
   const models=new Map((report.models||[]).map((model:any)=>[model.id,model]));
   for(const row of report.records||[]){
    if(!calendar.validDate(row.targetDate)||row.targetDate<=report.settings.start||profile==='v24'&&row.targetDate<issuedDay)continue;
    const model:any=models.get(row.modelIds?.[spec.id]);
    value.run(id,row.targetDate,row.horizonDays,finite(row.predictions?.[spec.id]?.price),finite(row.lower),finite(row.upper),row.calibration?.n||0,row.trainingCutoff||null,model?.maxTargetDate||null,row.reasons?.[spec.id]||null);
   }
  })();
  this.recorded.set(cacheKey,stamp);if(this.recorded.size>500)this.recorded.delete(this.recorded.keys().next().value!);
 }
 query(userId:string,data:any,targetDate:string,featureIds:string[]|undefined,excludeFlagged:boolean,cursor?:string,now=new Date()){
  if(!calendar.validDate(targetDate)||targetDate<'2015-01-01'||targetDate>'2100-12-31')throw new BadRequestException('تاریخ هدف معتبر وارد کنید.');
  let selection;try{selection=factors.resolve(data,featureIds);}catch{throw new BadRequestException('عوامل انتخاب‌شده نامعتبرند.');}
  let after:{at:string;id:string}|null=null;
  if(cursor){try{if(cursor.length>300)throw Error();after=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'));if(!after||!/^\d{4}-\d{2}-\d{2}T/.test(after.at)||!Number.isFinite(Date.parse(after.at))||!/^[a-f0-9]{64}$/.test(after.id))throw Error();}catch{throw new BadRequestException('صفحهٔ تاریخچه نامعتبر است.');}}
  const serverNow=now.toISOString(),today=tehranDay(now);
  const profile=selection.model.featureProfile||data.featureProfile||'legacy',key=selectionKey(selection.model.id,selection.featureIds,profile,excludeFlagged),params=[key,userId,targetDate,serverNow,serverNow,today];
  const filter="i.selection_key=? AND (i.scope='global' OR i.scope=?) AND v.target_date=? AND i.issued_at<=? AND i.calculated_at<=? AND i.origin_date<=?";
  const columns='i.id,i.snapshot_id,i.issued_at,i.issued_day,i.calculated_at,i.origin_date,i.source_as_of_date,i.origin_gold,i.origin_basis,i.input_audit,i.provenance,v.*';
  const daily=this.db.sql.prepare(`SELECT * FROM (SELECT ${columns},ROW_NUMBER() OVER(PARTITION BY i.issued_day ORDER BY i.issued_at DESC,i.id DESC) daily_rank FROM forecast_issues i JOIN forecast_values v ON v.issue_id=i.id WHERE ${filter}) WHERE daily_rank=1 ORDER BY issued_at,id`).all(...params);
  const updates=this.db.sql.prepare(`SELECT ${columns} FROM forecast_issues i JOIN forecast_values v ON v.issue_id=i.id WHERE ${filter}${after?' AND (i.issued_at<? OR (i.issued_at=? AND i.id<?))':''} ORDER BY i.issued_at DESC,i.id DESC LIMIT 101`).all(...params,...(after?[after.at,after.at,after.id]:[]));
  const timeline=this.db.sql.prepare(`SELECT i.id,i.snapshot_id,i.issued_at,i.issued_day,i.calculated_at,i.origin_date,i.source_as_of_date,i.origin_gold,i.origin_basis,v.price,v.horizon_days,v.max_training_target FROM forecast_issues i JOIN forecast_values v ON v.issue_id=i.id WHERE ${filter} ORDER BY i.issued_at,i.id`).all(...params).map((r:any)=>({id:r.id,snapshotId:r.snapshot_id,issuedAt:r.issued_at,issuedDay:r.issued_day,calculatedAtUTC:r.calculated_at,price:r.price,originDate:r.origin_date,sourceAsOfDate:r.source_as_of_date,inputGold:inputGold(r),horizonDays:r.horizon_days,maxTrainingTarget:r.max_training_target}));
  const stats=this.db.sql.prepare(`SELECT COUNT(*) total,MIN(i.issued_at) first,MAX(i.issued_at) last FROM forecast_issues i JOIN forecast_values v ON v.issue_id=i.id WHERE ${filter}`).get(...params);
  const available=this.db.sql.prepare("SELECT MIN(v.target_date) start,MAX(v.target_date) end,MIN(i.issued_at) firstIssuedAt FROM forecast_issues i JOIN forecast_values v ON v.issue_id=i.id WHERE i.selection_key=? AND (i.scope='global' OR i.scope=?) AND i.issued_at<=? AND i.calculated_at<=? AND i.origin_date<=?").get(key,userId,serverNow,serverNow,today);
  const item=(r:any)=>({id:r.id,snapshotId:r.snapshot_id,issuedAt:r.issued_at,issuedDay:r.issued_day,calculatedAtUTC:r.calculated_at,originDate:r.origin_date,targetDate:r.target_date,horizonDays:r.horizon_days,price:r.price,lower:r.lower_value,upper:r.upper_value,calibrationSamples:r.calibration_samples,trainingCutoff:r.training_cutoff,maxTrainingTarget:r.max_training_target,sourceAsOfDate:r.source_as_of_date,originGold:r.origin_gold,inputGold:inputGold(r),originBasis:JSON.parse(r.origin_basis),inputAudit:JSON.parse(r.input_audit),provenance:r.provenance,reason:r.reason});
  const hasMore=updates.length>100,page=updates.slice(0,100),last=page.at(-1),actual=targetDate<today&&!(data.goldFlaggedDates||[]).includes(targetDate)?data.gold.find((p:any)=>p[0]===targetDate):null;
  return {schemaVersion:'gold_issued_forecast_history_1',serverNow,timeZone:'Asia/Tehran',today,currentDataDate:data.gold?.filter(([d]:any)=>d<today&&!(data.goldFlaggedDates||[]).includes(d)).at(-1)?.[0]||null,targetDate,selection:{...selection,method:methodFor(profile),profile,excludeFlagged},daily:daily.map(item),timeline,updates:page.map(item),nextCursor:hasMore?Buffer.from(JSON.stringify({at:last.issued_at,id:last.id})).toString('base64url'):null,total:stats.total,firstIssuedAt:stats.first,lastIssuedAt:stats.last,availableTargetRange:available.start?{start:available.start,end:available.end}:null,archiveStartedAt:available.firstIssuedAt,actual:actual?{date:actual[0],value:actual[1],status:'observed'}:null,policy:'Actual stored live outputs only; latest issue per Tehran day on the chart. All intra-day issues are retained. Historical refits are never presented as issued forecasts. Actual target closes are a comparison only.'};
 }
}
