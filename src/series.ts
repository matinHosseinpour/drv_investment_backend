import {BadRequestException,Controller,Get,Inject,Injectable,NotFoundException,Param,Query,Req} from '@nestjs/common';
import {AuthRequest} from './auth';
import {demand} from './access';
import {ModelsService,read} from './models';
import {UsdModelsService} from './usd-models';
import {TechnicalService} from './technical';
const {coverage}=require('../engine/market-archive.cjs');
const registry=require('../engine/series-catalogue.cjs'),{tehranDay}=require('../engine/live-origin.cjs');
@Injectable()
export class SeriesService{
 constructor(@Inject(ModelsService) private gold:ModelsService,@Inject(UsdModelsService) private usd:UsdModelsService,@Inject(TechnicalService) private technical:TechnicalService){}
 catalogue(user:any,q:any=''){if(typeof q!=='string'||q.length>150)throw new BadRequestException('جست‌وجوی داده معتبر نیست.');const items=registry.catalogue(user,q);return {schema:'chart_series_1',items,total:items.length};}
 history(user:any,id:string,metric?:string){const entry=registry.definition(id);if(!entry)throw new NotFoundException('سری داده ثبت نشده است.');demand(user,entry.permission);
  if(entry.kind==='fund-flow'){try{return {entry,...require('../engine/fund-flows.cjs').history(id,metric)};}catch{throw new BadRequestException('معیار جریان صندوق معتبر نیست.');}}
  if(entry.kind==='archive'){const data=registry.observations(id);return {entry,...data,coverage:coverage(data.points||[]),status:entry.status,snapshotId:entry.contentSha256,policy:'Collected archive in its original unit and native observation dates. Missing values are preserved. Observation dates are not evidence of publication availability.'};}
  if(entry.kind==='gold-d1-factor'){const context=this.gold.dailyFactorSeries([entry.factorId],'1900-01-01',tehranDay()),series=context.series[0];return {entry,points:series.points,events:[],snapshotId:context.snapshotId,status:series.observations?'observed':'unavailable',sourceAsOfDate:context.sourceAsOfDate,policy:'One-session input values available at their NY-close origin. Joint-market gaps and source units are preserved; no future observations are generated.'};}
  if(entry.kind==='market'){const result=this.technical.forUser(user,entry.marketId||id,id==='usd'?this.usd.dataset().snapshot.id:undefined);return {entry:{...entry,unit:result.asset.unit,sourceUrl:result.asset.sourceUrl},coverage:coverage(result.rows),status:result.rows.length?result.sourceStatus:'unavailable',snapshotId:result.snapshotId,points:result.rows.map((r:any)=>[r.date,r.close]),rows:result.rows,events:[],retrievedAt:result.retrievedAt,policy:result.policy};}
  if(entry.kind==='model-source'){const snapshot=this.gold.current(),data=read(snapshot.dataset_path),key=entry.sourceKey,gldIndex=({gldShares:1,gldOunces:2,gldPerShare:3} as any)[key],cotField=({cotLong:'nonCommercialLong',cotShort:'nonCommercialShort',cotOpenInterest:'openInterest'} as any)[key],raw=data.series[key]||(key==='silverMonthly'?data.silverMonthly:gldIndex?data.gld.map((r:any)=>[r[0],r[gldIndex]]):cotField?(data.v20Inputs?.cot||[]).map((r:any)=>[r.reportDate,r[cotField]]):key==='cpiFirstRelease'?(data.v20Inputs?.cpiFirstRelease||[]).map((r:any)=>[r.period,r.value]):[]);return {entry,snapshotId:snapshot.id,status:raw.length?'observed':'unavailable',points:raw.map((r:any)=>[r[0].length===7?r[0]+'-01':r[0],r[1]??null]),events:[],dateBasis:'Original source date; monthly YYYY-MM labels represented on the first calendar day of that source month. Never publication dates.',sourceAsOfDate:data.asOfDate};}
  const context=entry.permissionResource==='gold'?this.gold.factorSeries([entry.factorId],'2000-01-01',tehranDay(),undefined,false,entry.featureProfile):this.usd.factors([entry.factorId],'2000-01-01',tehranDay());const series=context.series[0];return {entry,points:series.points,events:[],snapshotId:context.snapshotId,status:series.points.some((p:any)=>Number.isFinite(p[1]))?'observed':'unavailable',policy:'Published operational feature values at origin; never future observed inputs.'};
 }
}
@Controller('series')
export class SeriesController{
 constructor(@Inject(SeriesService) private service:SeriesService){}
 @Get() catalogue(@Req() req:AuthRequest,@Query('q') q?:string){return this.service.catalogue(req.user,q);}
 @Get(':id/history') history(@Req() req:AuthRequest,@Param('id') id:string,@Query('metric') metric?:string){return this.service.history(req.user,id,metric);}
}
