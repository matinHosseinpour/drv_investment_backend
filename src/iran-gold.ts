import {Controller,Get,Inject,Injectable,Req} from '@nestjs/common';
import {MarketsService} from './markets';
import {ModelsService,read} from './models';
import {UsdModelsService} from './usd-models';
import {Require,can} from './access';
import {AuthRequest} from './auth';
import {createHash} from 'node:crypto';
const core=require('../engine/iran-gold.cjs'),dates=require('../engine/gold-ridge-engine.js'),{tehranDay}=require('../engine/live-origin.cjs'),{fullCoverage}=require('../engine/market-archive.cjs');
@Injectable()
export class IranGoldService{
 private pending=new Map<string,Promise<any>>();
 constructor(@Inject(MarketsService) private markets:MarketsService,@Inject(ModelsService) private gold:ModelsService,@Inject(UsdModelsService) private usd:UsdModelsService){}
 async prices(){const data=await this.markets.history('gold18'),today=tehranDay(),rows=data.rows.filter((r:any)=>r.date<=today).map((r:any)=>({...r,close:r.close*10,...(r.ohlcValid?{open:r.open*10,low:r.low*10,high:r.high*10}:{}),provisional:r.date===today}));return {resource:'gold18',unit:'ریال / گرم',currency:'IRR',points:rows.map((r:any)=>({date:r.date,value:r.close,source:r.source||'TGJU',provisional:r.provisional})),rows,coverage:fullCoverage(rows),sourceStatus:data.status,sources:data.archiveSources,policy:'Independent published 18-karat market prices; toman converted to rial once. Parity is never stored as an actual market price.'};}
 async defaults(){
  const [actual,gold,usd]=await Promise.all([this.prices(),this.markets.history('gold_world'),this.markets.history('usd')]);
  const today=tehranDay(),end=dates.addMonths(today,5);
  const goldSnapshot=this.gold.current(),usdSnapshot=this.usd.current();
  const key=createHash('sha256').update(JSON.stringify([today,goldSnapshot?.id??null,usdSnapshot?.id??null,actual.points,gold.rows,usd.rows])).digest('hex');
  if(this.pending.has(key))return this.pending.get(key);
  const pending=(async()=>{
   const past=core.historical({actual:actual.rows,gold:gold.rows,usd:usd.rows.map((r:any)=>({...r,close:r.close*10})),start:actual.coverage.first||'2000-01-01',end:today,today});
   let future, futureStatus='input_forecast_unavailable';
   if(goldSnapshot&&usdSnapshot){
    try {
     const [goldFile,dollar]=await Promise.all([this.gold.prepareHorizons(goldSnapshot.dataset_path,goldSnapshot.id),this.usd.defaults()]);
     const g=read(goldFile),d=dollar.horizons;
     future=core.future({gold:g.records,usd:d.records,goldModel:g.modelSpecifications[0].id,usdModel:d.modelIds[0],today,end});
     futureStatus=future.every((row:any)=>row.predictions[core.ID])?'available'
      :future.some((row:any)=>row.predictions[core.ID])?'partial_input_forecast':'missing_input_forecast';
    } catch {
     // Market history remains available when the upstream forecast job fails.
    }
   }
   future??=core.future({gold:[],usd:[],today,end});
   const summary=past.summary[core.ID];
   return {snapshotId:'iran-gold-'+key,resource:'gold18',unit:'ریال / گرم',currency:'IRR',modelIds:[core.ID],modelSpecifications:[{id:core.ID,nameFa:'طلای ایران؛ فرمول V1'}],settings:{...past.settings,end},records:[...past.records,...future],metrics:summary,forecastErrorSummary:{[core.ID]:{...summary,unit:'IRR',asOfDate:today,method:'all_historical_absolute_price_errors_v1',status:summary.count?'available':'no_realized_predictions'}},predictionIntervalPolicy:'Retrospective own-model MAE only; no probabilistic interval is inferred by multiplying input bounds.',coverage:actual.coverage,sourceAsOfDate:actual.coverage.last,futureStatus,calculatedAtUTC:new Date().toISOString(),historicalPolicy:'Daily rolling prior-date reconstruction. Both dated inputs strictly precede each target by at most three calendar days. Original publication vintages are unavailable; not a claim of historically issued forecasts.',futurePolicy:'Conditional projection from both exact target-date gold/USD model predictions. No observed future inputs, fitted premium, interpolation or cross-horizon substitution.'};
  })();this.pending.set(key,pending);if(this.pending.size>2)this.pending.delete(this.pending.keys().next().value!);try{const result=await pending;if(result.futureStatus!=='available')this.pending.delete(key);return result;}catch(e){this.pending.delete(key);throw e;}
 }
 formula(){return {model:core.ID,expression:'(18/24) × XAU_USD × USD_IRR / 31.1034768',purity:core.PURITY,gramsPerTroyOunce:core.OUNCE_GRAMS,outputUnit:'IRR / gram',maximumPriorInputAgeDays:core.MAX_AGE_DAYS,inputIds:['gold','usd'],inputUnits:['USD / troy ounce','IRR / USD'],historicalOrigin:'Previous calendar day for each target; strictly earlier dated input observations only.',future:'Both source-model predictions for the exact target date; missing input means unavailable.',sources:['https://www.tgju.org/profile/geram18/history','https://www.tgju.org/profile/ons/history','https://www.tgju.org/profile/price_dollar_rl/history','https://zarscope.com/archive','https://alanchand.com/currencies-price/archive/usd'],documentMetricsStatus:'quoted_not_reproduced',training:'No fitted parameters, premium or intercept.'};}
}
@Controller('iran-gold')
export class IranGoldController{
 constructor(@Inject(IranGoldService) private service:IranGoldService){}
 @Require('gold18.chart.read') @Get('prices') prices(){return this.service.prices();}
 @Require('gold18.forecast.read') @Get('default') async defaults(@Req() req:AuthRequest){const result=await this.service.defaults();return {...result,...(can(req.user,'gold18.factors.read')?{formula:this.service.formula()}:{})};}
 @Require('gold18.factors.read') @Get('formula') formula(){return this.service.formula();}
}
