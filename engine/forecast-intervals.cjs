/* Empirical intervals for the main rolling five-calendar-month forecast.
   This calibrates its own predictions; direct 1-day/1-month forecasts are not
   substituted for the main model, and existing point estimates are unchanged. */
'use strict';
const core=require('./gold-models-engine.js'),dates=require('./gold-ridge-engine.js');
const VERSION='rolling_five_month_log_error_2',MINIMUM=30,LOOKBACK=120;
const quantile=(values,p)=>{if(!values.length)return null;const a=[...values].sort((a,b)=>a-b),k=(a.length-1)*p,lo=Math.floor(k),hi=Math.ceil(k);return a[lo]+(a[hi]-a[lo])*(k-lo);};
const key=row=>row.id||[row.targetDate,row.originDate,row.kind].join('|');
const allRows=report=>[...new Map([...(report.records||[]),...(report.calendarRecords||[]),...(report.displayRecords||[])].map(row=>[key(row),row])).values()];
function calibrations(context,specs,daily=false){
 const pools=Object.fromEntries(specs.map(s=>[s.id,[]])),seen=new Map(specs.map(s=>[s.id,new Set()]));
 for(const row of context.history){
  if(row.date<context.data.policy.trainingStart||!row.targetDate||!Number.isFinite(row.actual)||row.actual<=0)continue;
  const fitted=context.models(row.date,'monthly');
  for(let i=0;i<specs.length;i++){
   const spec=specs[i],month=row.date.slice(0,7);if(!daily&&seen.get(spec.id).has(month)||!context.coverageFor(row,spec))continue;
   if(spec.featureIds.some(id=>['H','D'].includes(id))&&row.date<context.data.policy.h0KnownDate)continue;
   const model=fitted[context.data.models.findIndex(m=>m.id===spec.id)];if(!model||!model.maxTargetDate||model.maxTargetDate>=row.date)continue;
   const prediction=core.prediction(row.p,row.values,model);if(!prediction)continue;
   const error=100*Math.log(row.actual/prediction.price);if(!Number.isFinite(error))continue;
   seen.get(spec.id).add(month);pools[spec.id].push({originDate:row.date,nominalTargetDate:row.nominalTargetDate,targetDate:row.targetDate,actual:row.actual,prediction:prediction.price,logError:error,trainingCutoff:model.cutoff,maxTrainingTarget:model.maxTargetDate});
  }
 }
 return pools;
}
function build(data,report,existingContext){
 const specs=report.modelSpecifications||data.models,reference=report.settings.mode==='reference',profile=report.settings.featureProfile||specs[0]?.featureProfile||data.featureProfile;
 const reusable=existingContext instanceof core.Engine&&(existingContext.data.featureProfile||'legacy')===(profile||'legacy')&&existingContext.excludeFlagged===!!report.settings.excludeFlagged&&specs.every(s=>existingContext.data.models.some(m=>m.id===s.id));
 const context=reference?null:reusable?existingContext:new core.Engine({...data,featureProfile:profile,models:specs},{excludeFlagged:!!report.settings.excludeFlagged}),daily=context?calibrations(context,specs,true):Object.fromEntries(specs.map(s=>[s.id,[]])),pools=Object.fromEntries(specs.map(s=>{const seen=new Set();return [s.id,daily[s.id].filter(r=>{const m=r.originDate.slice(0,7);if(seen.has(m))return false;seen.add(m);return true;})];})),byRecord={},cache=new Map();
 for(const row of allRows(report)){
  const values={};for(const spec of specs){
   const prediction=row.predictions?.[spec.id];if(!prediction)continue;
   const cutoff=row.originDate&&row.originDate<data.referenceDate?row.originDate:data.referenceDate,windowStart=cutoff?dates.addMonths(cutoff,-LOOKBACK):null,cacheKey=spec.id+'|'+cutoff;
   let calibration=cache.get(cacheKey);if(!calibration){
    const samples=reference||!row.originDate?[]:pools[spec.id].filter(s=>s.originDate>=windowStart&&s.targetDate<cutoff),errors=samples.map(s=>s.logError),q10=quantile(errors,.1),q90=quantile(errors,.9);
    calibration={n:samples.length,q10,q90,cutoff,windowStart,firstOrigin:samples[0]?.originDate||null,lastOrigin:samples.at(-1)?.originDate||null,maxOutcomeDate:samples.reduce((d,s)=>s.targetDate>d?s.targetDate:d,'')||null,status:reference?'reference_mode_unavailable':samples.length>=MINIMUM?'available':'insufficient_samples'};cache.set(cacheKey,calibration);
   }
   let lower=null,upper=null;if(calibration.status==='available'&&Number.isFinite(prediction.price)&&prediction.price>0){lower=prediction.price*Math.exp(calibration.q10/100);upper=prediction.price*Math.exp(calibration.q90/100);if(!Number.isFinite(lower)||!Number.isFinite(upper)||lower<=0||upper<lower){lower=null;upper=null;}}
   values[spec.id]={lower,upper,calibrationSamples:calibration.n,intervalStatus:lower===null&&calibration.status==='available'?'invalid_numeric_bounds':calibration.status,intervalCalibration:{...calibration,scenarioConditioned:row.kind==='scenario'||row.sourceKind==='scenario'}};
  }byRecord[key(row)]=values;
 }
 const cutoff=data.asOfDate||data.referenceDate;const forecastErrorSummary=Object.fromEntries(specs.map(s=>[s.id,{...require('./forecast-error-summary.cjs').absoluteErrorSummary(daily[s.id],cutoff,'USD'),...(reference?{status:'reference_mode_unavailable'}:{}),sampling:'All eligible daily origins, each fitted to outcomes strictly before its origin; exact five-month historical outcomes. Retrospective display statistic, not a probability interval.'}]));
 return {version:VERSION,byRecord,pools,forecastErrorSummary,policy:{method:VERSION,lowerQuantile:.1,upperQuantile:.9,minimumSamples:MINIMUM,lookbackMonths:LOOKBACK,sampling:'First eligible forecast origin per month; five calendar months to the first observed outcome within seven days, matching the main model.',calibration:'Signed out-of-sample log error 100*ln(actual/predicted). Each historical prediction is fitted only to outcomes available before its origin. Each displayed interval uses only calibration outcomes strictly before its own origin, capped at the dataset reference date.',formula:'lower=prediction*exp(q10/100); upper=prediction*exp(q90/100). No rescaling of other horizons and no change to point forecasts.',limitations:'Pointwise historical 10–90 percentile range, not guaranteed future coverage. Long-horizon monthly samples overlap. Existing revised-input archives and model-selection limitations remain. Scenario bounds are conditional on the displayed future-input scenario; its input uncertainty is not calibrated. Reference-coefficient mode and insufficient samples remain unavailable.'}};
}
function apply(report,built){
 for(const rows of [report.records,report.calendarRecords,report.displayRecords])for(const row of rows||[])for(const [id,interval] of Object.entries(built.byRecord[key(row)]||{}))if(row.predictions?.[id])Object.assign(row.predictions[id],interval);
 report.forecastErrorSummary=built.forecastErrorSummary;report.predictionIntervalVersion=built.version;report.predictionIntervalPolicy=built.policy;report.predictionIntervalAudit=built.pools;return report;
}
function enrich(data,report,context){if(report.schemaVersion!=='gold_models_run_1'||report.predictionIntervalVersion===VERSION)return report;return apply(report,build(data,report,context));}
module.exports={VERSION,MINIMUM,LOOKBACK,quantile,key,calibrations,build,apply,enrich};
