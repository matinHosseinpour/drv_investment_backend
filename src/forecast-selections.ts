import {BadRequestException, HttpException} from '@nestjs/common';
import {createHash} from 'node:crypto';
import {Db} from './db';
import {FORECAST_INTERVAL,loadPublication,publicationView} from './forecast-publications';

export type ForecastMarket = 'gold'|'usd';
export type ForecastSelection = {featureIds:string[];excludeFlagged?:boolean};
export const SELECTION_NEXT = 'forecast-selections:next';
const MAX_SELECTIONS_PER_MARKET = 4;
const RETENTION = 2*FORECAST_INTERVAL;
const prefix='selection-';
export const selectionPublication = (key:string)=>prefix+key;

export class ForecastSelections {
 constructor(private db:Db){}

 read(owner:string,market:ForecastMarket,snapshot?:string){
  const row=this.db.sql.prepare('SELECT * FROM forecast_selections WHERE owner=? AND market=?').get(owner,market);
  if(!row)return {status:'default',configuration:null,result:null,nextAt:null,lastAttemptAt:null};
  const configuration={...JSON.parse(row.selection),id:row.cohort,updatedAt:row.updated_at};
  const next=Number(this.db.get(SELECTION_NEXT)||0);
  const nextAt=next?new Date(next).toISOString():null;
  const lastAttemptAt=row.attempted_at||null;
  const saved=loadPublication(selectionPublication(row.cohort));
  if(!saved)return {status:'pending',configuration,result:null,nextAt,lastAttemptAt,...(row.failed?{reason:'CALCULATION_FAILED'}:{})};
  const result=publicationView(saved,!!row.failed||!!snapshot&&snapshot!==saved.value.snapshotId);
  return {status:result.publication.status,configuration,result,nextAt,lastAttemptAt,...(row.failed?{reason:'CALCULATION_FAILED'}:{})};
 }

 save(owner:string,market:ForecastMarket,selection:ForecastSelection|null){
  this.db.sql.transaction(()=>{
   if(!selection){
    this.db.sql.prepare('DELETE FROM forecast_selections WHERE owner=? AND market=?').run(owner,market);
    return;
   }
   const input=JSON.stringify(selection),cohort=createHash('sha256').update(JSON.stringify([1,market,selection])).digest('hex');
   const others=this.db.sql.prepare('SELECT DISTINCT cohort FROM forecast_selections JOIN users ON users.id=owner WHERE owner<>? AND market=? AND users.disabled=0').all(owner,market);
   if(others.length>=MAX_SELECTIONS_PER_MARKET&&!others.some((row:{cohort:string})=>row.cohort===cohort)){
    throw new HttpException({code:'FORECAST_SELECTION_CAPACITY',message:'ظرفیت ترکیب‌های زمان‌بندی‌شدهٔ این بازار پر است.'},429);
   }
   this.db.sql.prepare(`INSERT INTO forecast_selections(owner,market,cohort,selection,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(owner,market) DO UPDATE SET cohort=excluded.cohort,selection=excluded.selection,updated_at=excluded.updated_at,attempted_at=NULL,failed=0
    WHERE forecast_selections.cohort<>excluded.cohort`).run(owner,market,cohort,input,new Date().toISOString());
  }).immediate();
 }

 groups(){
  const query=this.db.sql.prepare(`SELECT market,cohort,selection FROM forecast_selections JOIN users ON users.id=owner
   WHERE market=? AND users.disabled=0 GROUP BY cohort ORDER BY MIN(updated_at),cohort LIMIT ?`);
  return (['gold','usd'] as const).flatMap(market=>query.all(market,MAX_SELECTIONS_PER_MARKET)) as
   {market:ForecastMarket;cohort:string;selection:string}[];
 }

 outcome(cohort:string,ok:boolean){
  this.db.sql.prepare('UPDATE forecast_selections SET attempted_at=?,failed=? WHERE cohort=?')
   .run(new Date().toISOString(),ok?0:1,cohort);
 }

 stillActive(cohort:string){
  return !!this.db.sql.prepare('SELECT 1 FROM forecast_selections WHERE cohort=? LIMIT 1').get(cohort);
 }

 prune(now:number,remove:(active:Set<string>,cutoff:number)=>void){
  const rows=this.db.sql.prepare('SELECT DISTINCT cohort FROM forecast_selections').all() as {cohort:string}[];
  remove(new Set(rows.map(row=>selectionPublication(row.cohort))),now-RETENTION);
 }
}

export function selectionRequest(body:any,gold:boolean):string[]|null {
 const keys=gold?['featureIds','excludeFlagged']:['featureIds'];
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!keys.includes(key))||
    (body.excludeFlagged!==undefined&&typeof body.excludeFlagged!=='boolean')||
    (body.featureIds!==null&&(!Array.isArray(body.featureIds)||body.featureIds.length>100)))throw new BadRequestException('ترکیب عوامل نامعتبر است.');
 return body.featureIds;
}
