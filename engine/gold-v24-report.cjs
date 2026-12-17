'use strict';
const {createHash}=require('node:crypto');
const {addDays}=require('./gold-ridge-engine.js');
const {summarize}=require('./gold-models-engine.js');
const {absoluteErrorSummary}=require('./forecast-error-summary.cjs');
const legacy=require('./factor-selection.cjs');
const v=require('./gold-v24.cjs');
const {ID,FEATURES}=v;
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const days=(a,b)=>(Date.parse(b)-Date.parse(a))/86400000;
const spec={id:ID,nameFa:'اونس جهانی طلا',featureIds:FEATURES,featureProfile:'v24',trainingCohort:'v24'};
const policy={revision:ID,horizonMonths:3,dailySessions:63,trainingStart:v.TRAIN,minimumTrainingRows:v.MIN_ROWS,
 lambda:.25,refit:'monthly',logReturnUnit:'decimal',minimumScores:v.MIN_SCORES,maximumScores:v.WINDOW,
 target:'Retained closes for daily horizons. First close on or after anniversary for monthly horizons. Future dates are provisional.',
 vintage:'Project closing prices and retrieved macro series. Original publication vintages are incomplete.'};
const descriptions=[
 ['بازده اوراق دوسالهٔ آمریکا','آخرین ردیف مشترک تا 2 روز کاری پیش از مبدأ','٪'],
 ['شیب منحنی بازده','اختلاف بازده اوراق 10 و 2 ساله در همان ردیف','واحد درصد'],
 ['تغییر بازده دوساله','تغییر نسبت به 3 ماه پیش از تاریخ قطع داده','واحد درصد'],
 ['تغییر شیب بازده','تغییر شیب نسبت به 3 ماه پیش از تاریخ قطع داده','واحد درصد'],
 ['نرخ دلار به یوان','لگاریتم نسبت میانگین ماهانهٔ دو ماه قبل به 7','لگاریتم'],
 ['ماندگاری رشد طلا','بیشینهٔ رشد مازاد 6 ماهه با نیمه‌عمر 63 قیمت پایانی','لگاریتم'],
 ['جایگاه قیمت طلا','فاصلهٔ لگاریتمی از میانگین بیشترین و کمترین قیمت پایانی 26 جلسه','لگاریتم'],
 ['روزهای کاری ژانویه','تعداد روزهای دوشنبه تا جمعه در ژانویه تا افق هدف. نمودار عامل برای افق 1 جلسه است.','روز'],
];
const catalogue=FEATURES.map((id,i)=>({id,nameFa:descriptions[i][0],description:descriptions[i][1],unit:descriptions[i][2],inFormula:true}));
catalogue.push({id:'Y10',nameFa:'بازده اوراق ده‌سالهٔ آمریکا',description:'بازده ده‌ساله در ردیف مشترک با بازده دوساله',unit:'٪',inFormula:false});
function resolve(data,ids){
 // Old history-only records have neither a market date nor a series archive.
 // A missing series in a market snapshot must never select an earlier formula.
 if((!data.series&&!data.asOfDate)||(ids!==undefined&&(!Array.isArray(ids)||ids.some(id=>!FEATURES.includes(id)))))return legacy.resolve(data,ids);
 const featureIds=FEATURES.filter(id=>ids===undefined||ids.includes(id));
 if(ids&&featureIds.length!==ids.length)throw Error('INVALID_FACTORS');
 const custom=featureIds.length!==FEATURES.length;
 const model=custom?{...spec,id:'V24_CUSTOM_'+hash(featureIds).slice(0,12),featureIds,nameFa:'اونس با عوامل انتخابی'}:spec;
 return {model,featureIds,custom,matchedVersion:custom?null:ID,method:custom?'refitted_selected_factors':'registered_formula'};
}
function factorContext(data,ids,start,end,snapshotId,excludeFlagged=false){
 if(ids.some(id=>!catalogue.some(d=>d.id===id)))throw Error('INVALID_FACTORS');
 const rows=v.prepare(v.snapshot(data,data.asOfDate,excludeFlagged)).filter(r=>r.date>=start&&r.date<=end);
 const series=catalogue.filter(d=>ids.includes(d.id)).map(d=>{
  const k=FEATURES.indexOf(d.id);
  const points=rows.map(({date,x})=>[date,!x?null:d.id==='J'?v.january(date,'1D'):d.id==='Y10'?x[0]+x[1]:x[k]]);
  const valid=points.filter(r=>Number.isFinite(r[1]));
  return {...d,points,observations:valid.length,observedThrough:valid.at(-1)?.[0]??null};
 });
 return {snapshotId,sourceAsOfDate:rows.at(-1)?.date??null,start,end,series,purpose:'observed_feature_values_at_origin'};
}
function metrics(records,id){
 const eligible=records.filter(r=>r.actual!=null&&r.predictions[id]);
 const nonzero=eligible.filter(r=>r.actual!==r.originGold);
 const result=summarize(eligible,id);
 result.directionAccuracy=nonzero.length?100*nonzero.filter(r=>Math.sign(r.predictions[id].logReturn)===Math.sign(r.actual-r.originGold)).length/nonzero.length:null;
 return result;
}
function build(data,type,options,selection,progress=()=>{}){
 const {model,featureIds}=selection,id=model.id,backtest=type==='backtest',revision=type==='revision';
 const requested=revision?addDays(options.targetDate,-1):options.originDate;
 const through=requested&&requested<data.asOfDate?requested:data.asOfDate;
 const input=v.snapshot(data,through,options.excludeFlagged);
 const rows=v.prepare(input),last=rows.at(-1),origin=last.date;
 if(options.originDate&&!options.live&&days(origin,options.originDate)>7)throw Error('V24_STALE_ORIGIN');
 const models=new Map();
 function record(point,kind){
  const {h,fit,p,origin:at,target,cutoff,actual,calibration:c,prediction,x}=point;
  const modelId=[id,h,cutoff].join('-');
  if(!models.has(modelId))models.set(modelId,{...fit,id:modelId,version:id,featureIds,cutoff,fittedAt:cutoff,horizon:h});
  const [lower,upper]=c.band80;
  const predictionData={...prediction,lower,upper,band80:c.band80,band95:c.band95,calibrationSamples:c.n,intervalStatus:'available'};
  return {id:target,date:target,targetDate:target,originDate:at,sourceDate:at,kind,actual,originGold:p,horizon:h,horizonDays:days(at,target),
   trainingCutoff:cutoff,values:x,modelIds:{[id]:modelId},predictions:{[id]:predictionData},reasons:{},lower,upper,calibration:c};
 }
 const settings={model:id,featureProfile:'v24',featureIds,mode:'monthly',excludeFlagged:!!options.excludeFlagged,horizonMonths:3,
  originDate:options.originDate||origin,effectiveOriginDate:origin,start:origin,trainingCutoff:origin.slice(0,7)+'-01'};
 const common={calculationRevision:ID,calculatedAtUTC:new Date().toISOString(),modelSpecifications:[model],modelIds:[id],featureIds,
  selection:{modelId:id,featureIds,custom:selection.custom,method:selection.method,matchedVersion:selection.matchedVersion},
  sourceAsOfDate:origin,policies:policy,trainingPolicies:policy,predictionIntervalPolicy:{method:'volatility_scaled_higher_quantile',levels:[.8,.95],minimumSamples:v.MIN_SCORES,maximumSamples:v.WINDOW},
  originGold:last.p,originBasis:{gold:{date:origin,value:last.p,status:'final'},macro:last.basis}};
 function finish(report){
  return {...common,...report,models:[...models.values()],fittedModels:models.size};
 }
 if(revision){
  // Determine the session number from the calendar known at each origin.
  // Never count future observed bars to select a fitted horizon.
  const target=options.targetDate,forecasts=[];
  for(const row of rows){
   if(row.date>=target||days(row.date,target)>100)continue;
   const h=Object.entries(v.projectedDates(row.date)).find(([key,d])=>key.endsWith('D')&&d===target)?.[0];
   if(!h)continue;
   const point=v.replay(rows,h,featureIds,r=>r===row)[0];
   if(point)forecasts.push({...record({...point,target,actual:null},'revision'),date:row.date,id:row.date});
  }
  if(!forecasts.length)throw Error('V24_NO_SESSION_FOR_TARGET');
  const actual=v.sessionCloses(data,data.asOfDate,options.excludeFlagged).find(([d])=>d===target)?.[1]??null;
  const latest=forecasts.at(-1).predictions[id].price;
  return finish({schemaVersion:'gold_fixed_target_daily_revisions_1',settings:{...settings,start:forecasts[0].date,end:target,targetDate:target},
   records:forecasts,actual,summary:{[id]:{refits:forecasts.length,lastAbsoluteErrorPct:actual?100*Math.abs(latest/actual-1):null}}});
 }
 const issued=v.issue(rows,v.ALL,featureIds);
 const all=v.ALL.map(h=>record(issued[h],'direct_horizon'));
 const daily=all.slice(0,63),calendarRecords=all.slice(63);
 const end=[daily.at(-1).date,calendarRecords.at(-1).date].sort().at(-1);
 const fingerprint=hash({id,origin,forecasts:all,models:[...models.values()]});
 const inputAudit={marketCutoff:origin,...last.basis,maxTrainingTarget:[...models.values()].map(m=>m.maxTargetDate).sort().at(-1),
  maxCalibrationOutcome:all.map(r=>r.calibration.lastOutcomeDate).sort().at(-1)};
 const base={inputAudit,forecastFingerprint:fingerprint,calendarRecords};
 const horizons=v.DEFAULTS.map(h=>{
  const f=issued[h],r=all.find(r=>r.horizon===h),prediction=r.predictions[id];
  const points=[{date:origin,value:last.p,kind:'observed'},...daily.filter(d=>d.date<r.date).map(d=>({date:d.date,value:d.predictions[id].price,lower:d.lower,upper:d.upper,kind:'forecast'})),
   {date:r.date,value:prediction.price,lower:r.lower,upper:r.upper,band95:prediction.band95,kind:'forecast'}];
  return {id:h,label:h,targetDate:r.date,horizonDays:r.horizonDays,points,
   endpoint:{...prediction,returnPct:prediction.simpleReturnPct,calibration:r.calibration,terms:f.terms,
    training:{rows:f.fit.n,cutoff:f.cutoff,maxTargetDate:f.fit.maxTargetDate}}};
 });
 progress({completed:66,total:66,date:origin});
 if(type==='horizons')return finish({...base,schemaVersion:'gold_multi_horizon_forecast_1',settings:{...settings,end,live:!!options.live},records:daily,horizons});
 if(backtest){
  // Only after sealing the forecast do we read post-origin prices. Score kD
  // on the kth retained close, even if an additional feed holiday occurred.
  const observed=v.sessionCloses(data,data.asOfDate,options.excludeFlagged).filter(([date])=>date>origin);
  for(const [i,[date,p,final]] of observed.slice(0,63).entries()){
   if(!Number.isFinite(p)||p<=0||![undefined,true,1].includes(final)||days(observed[i-1]?.[0]||origin,date)>7)throw Error('V24_INVALID_OUTCOME');
  }
  let date=origin;
  const records=daily.map((r,i)=>{
   date=observed[i]?.[0]||v.projectedDates(date)['1D'];
   return {...r,id:date,date,targetDate:date,nominalTargetDate:r.date,actualTargetDate:observed[i]?.[0]??null,
    calendarAdjusted:date!==r.date,actual:observed[i]?.[1]??null,horizonDays:days(origin,date)};
  });
  const result=metrics(records,id),endpoint=records.at(-1),price=endpoint.predictions[id].price;
  const summary={[id]:{...result,predictedDays:records.length,endpointPrediction:price,endpointActual:endpoint.actual,
   endpointErrorPct:endpoint.actual?100*Math.abs(price/endpoint.actual-1):null}};
  return finish({...base,schemaVersion:'gold_fixed_origin_v24_1',settings:{...settings,end:date},records,summary,
   counts:{pendingDays:records.length-result.n,observedPrices:result.n+1},priceTimeline:[{date:origin,value:last.p},...records.filter(r=>r.actual).map(r=>({date:r.date,value:r.actual}))]});
 }
 const start=options.start||rows[0].date,limit=options.end&&options.end<end?options.end:end;
 if(start>limit)throw Error('V24_UNSUPPORTED_RANGE');
 const historical=v.replay(rows,'1D',featureIds,(_row,_i,outcome)=>outcome&&outcome.date>=start&&outcome.date<=limit).map(p=>record(p,'historical'));
 const summary=absoluteErrorSummary(historical.map(r=>({targetDate:r.targetDate,actual:r.actual,prediction:r.predictions[id].price})),origin,'USD');
 const records=[...historical,...daily.filter(r=>r.date>=start&&r.date<=limit)];
 const endpoints=horizons.filter(r=>r.targetDate>=start&&r.targetDate<=limit).map(({id,targetDate,endpoint})=>({
  id,targetDate,price:endpoint.price,band80:endpoint.band80,band95:endpoint.band95
 }));
 const latestGold={date:origin,value:last.p,status:'final'};
 return finish({...base,calendarRecords:calendarRecords.filter(r=>r.date>=start&&r.date<=limit),endpoints,schemaVersion:'gold_models_run_1',settings:{...settings,start,end:limit},records,latestGold,latestObservedGold:latestGold,
  priceTimeline:data.gold.filter(([d])=>d>=start&&d<=limit&&d<=through).map(([date,value])=>({date,value,status:'final',sourceDate:date})),
  forecastErrorSummary:{[id]:{...summary,horizon:'1D'}},metrics:{[id]:metrics(historical,id)},commonEvaluatedOrigins:summary.count,
  commonEvaluationPeriod:{first:summary.firstTargetDate,last:summary.lastTargetDate}});
}
module.exports={ID,spec,policy,resolve,build,catalogue,factorContext};
