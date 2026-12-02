/* Direct daily-horizon Ridge forecasts with rolling-origin, out-of-sample
   signed log-error quantiles. All training and calibration labels are matured
   by the fixed forecast origin; no reference coefficients or future scenarios. */
'use strict';
const core=require('./gold-models-engine.js'),dates=require('./gold-ridge-engine.js'),direct=require('./gold-target-revision-engine.js'),fixed=require('./gold-fixed-origin-engine.js');
const {createHash}=require('node:crypto');
const {tehranDay,liveOrigin}=require('./live-origin.cjs');
const DAY=86400000,epoch=d=>Date.parse(d+'T00:00:00Z'),finite=Number.isFinite;
const HORIZONS=[{id:'week',label:'یک هفته آینده',days:7},...Array.from({length:5},(_,i)=>({id:'m'+(i+1),label:['یک ماه آینده','دو ماه آینده','سه ماه آینده','چهار ماه آینده','پنج ماه آینده'][i],months:i+1}))];
function quantile(values,p){if(!values.length)return null;const a=[...values].sort((a,b)=>a-b),index=(a.length-1)*p,lo=Math.floor(index),hi=Math.ceil(index);return a[lo]+(a[hi]-a[lo])*(index-lo);}
function monthlyOrigins(context,group,start,end){const months=new Set(),rows=[];for(let i=0;i<context.history.length;i++){const r=context.history[i],month=r.date.slice(0,7);if(r.date<start||r.date>end||!group.eligible[i]||months.has(month))continue;months.add(month);rows.push(r);}return rows;}
function valuesFor(row,group,window,context){return group.features.map((id,j)=>id==='J'?window.J:id==='I'?window.I:row.values[group.indices[j]]);}
class Engine{
 constructor(data,{excludeFlagged=false}={}){this.archive=data;this.excludeFlagged=excludeFlagged;}
 async run(options={}, {onProgress=()=>{},shouldCancel=()=>false}={}){
  const version=options.model||this.archive.models.at(-1).id,spec=this.archive.models.find(m=>m.id===version);if(!spec)throw Error('UNKNOWN_MODEL');
  const live=options.live===true,requested=options.originDate||(live?tehranDay():this.archive.asOfDate);
  if(live&&(!dates.validDate(requested)||requested<'2015-01-01'||requested>tehranDay()))throw Error('INVALID_LIVE_ORIGIN');
  const origin=live?requested:fixed.originDate(this.archive,requested,this.excludeFlagged),frozen=fixed.freezeData(this.archive,origin),context=new direct.Engine(frozen,{excludeFlagged:this.excludeFlagged}),row=live?liveOrigin(context,this.archive,origin):context.historyMap.get(origin);
  if(!row)throw Error('MISSING_ORIGIN');
  if(live)row.liveBasis.featureCarry=row.liveBasis.featureCarry.filter(input=>spec.featureIds.includes(input.id));
  const group=context.groups.find(g=>g.specs.some(m=>m.id===version)),indices=group.modelIndices.get(version),cutoff=dates.addDays(origin,-1),end=dates.addMonths(origin,5),total=Math.round((epoch(end)-epoch(origin))/DAY),minimumErrors=30;
  const calendar=direct.calendarWindows(frozen,context.core.history[0].date,end),calibrationStart=spec.featureIds.some(id=>['H','D'].includes(id))&&dates.addMonths(origin,-120)<frozen.policy.h0KnownDate?frozen.policy.h0KnownDate:dates.addMonths(origin,-120),origins=monthlyOrigins(context,group,calibrationStart,origin),models=[],records=[];
  for(let h=1;h<=total;h++){
   if(shouldCancel())throw Error('CANCELLED');
   const labels=[];let gi=0;
   for(let i=0;i<context.history.length;i++){
    const train=context.history[i],nominal=train.epoch+h*DAY;if(nominal>epoch(cutoff))break;
    if(!group.eligible[i])continue;while(gi<context.goldEpochs.length&&context.goldEpochs[gi]<nominal)gi++;
    if(gi>=context.goldEpochs.length||context.goldEpochs[gi]>epoch(cutoff)||context.goldEpochs[gi]-nominal>7*DAY)continue;
    const x=valuesFor(train,group,calendar(train.epoch,nominal),context),targetDate=context.core.gold[gi][0],actual=context.core.gold[gi][1];if(!x.every(finite))continue;
    labels.push({row:train,x,y:100*Math.log(actual/train.p),targetDate,targetEpoch:epoch(targetDate)});
   }
   const stats=direct.moments(group.features.length),errors=[],audit=[];let consumed=0;
   const addThrough=t=>{while(consumed<labels.length&&labels[consumed].targetEpoch<=t){const l=labels[consumed++];direct.accumulate(stats,l.x,l.y,l.row,l.targetDate);}};
   const actualFor=t=>{let lo=0,hi=context.goldEpochs.length;while(lo<hi){const mid=(lo+hi)>>1;if(context.goldEpochs[mid]<t)lo=mid+1;else hi=mid;}return lo<context.goldEpochs.length&&context.goldEpochs[lo]-t<=7*DAY?{date:context.core.gold[lo][0],value:context.core.gold[lo][1]}:null;};
   for(const historical of origins){
    const nominal=historical.epoch+h*DAY,actual=actualFor(nominal);if(!actual||epoch(actual.date)>epoch(origin))continue;
    addThrough(historical.epoch-DAY);if(stats.n<frozen.policy.minimumTrainingRows)continue;
    const allX=valuesFor(historical,group,calendar(historical.epoch,nominal),context),x=indices.map(j=>allX[j]);if(!x.every(finite))continue;
    const fitted=direct.fit(stats,indices,frozen.policy.lambda),p=core.prediction(historical.p,x,fitted);if(!p)continue;
    const error=100*Math.log(actual.value/p.price);if(!finite(error))continue;errors.push(error);
    audit.push({originDate:historical.date,targetDate:actual.date,nominalTargetDate:dates.addDays(historical.date,h),horizonDays:h,actual:actual.value,prediction:p.price,logError:error,trainingRows:stats.n,trainingCutoff:dates.addDays(historical.date,-1),maxTrainingTarget:stats.maxTargetDate});
   }
   addThrough(epoch(cutoff));const target=dates.addDays(origin,h),allX=valuesFor(row,group,calendar(row.epoch,epoch(target)),context),x=indices.map(j=>allX[j]),missing=spec.featureIds.filter((_,i)=>!finite(x[i]));
   let prediction=null,model=null,reason=null;
   if(missing.length)reason='missing_features:'+missing.join('|');else if(!context.core.coverageFor(row,spec))reason='incomplete_macro_coverage';else if(stats.n<frozen.policy.minimumTrainingRows)reason='insufficient_training_rows';else{
    model={...direct.fit(stats,indices,frozen.policy.lambda),id:version+'-horizon-'+origin+'-'+h,version,featureIds:spec.featureIds,trainingCohort:group.name,cutoff,fittedAt:origin,maxTargetDate:stats.maxTargetDate,horizonDays:h,firstTrainingOrigin:stats.first,lastTrainingOrigin:stats.last};prediction=core.prediction(row.p,x,model);if(!prediction)reason='invalid_numeric_prediction';else models.push(model);
   }
   const q10=quantile(errors,.1),q90=quantile(errors,.9),enough=errors.length>=minimumErrors;let lower=prediction&&enough?prediction.price*Math.exp(q10/100):null,upper=prediction&&enough?prediction.price*Math.exp(q90/100):null;
   if(!finite(lower)||!finite(upper)||lower<=0||upper<=0){lower=null;upper=null;}
   records.push({id:target,date:target,targetDate:target,originDate:origin,kind:'direct_horizon',originGold:row.p,horizonDays:h,trainingCutoff:cutoff,predictions:{[version]:prediction},modelIds:model?{[version]:model.id}:{},values:row.values.map((v,i)=>{const id=frozen.featureIds[i];return id==='J'?calendar(row.epoch,epoch(target)).J:id==='I'?calendar(row.epoch,epoch(target)).I:v;}),reasons:reason?{[version]:reason}:{},lower,upper,calibration:{n:errors.length,q10,q90,firstOrigin:audit[0]?.originDate||null,lastOrigin:audit.at(-1)?.originDate||null,lastOutcomeDate:audit.reduce((d,r)=>r.targetDate>d?r.targetDate:d,'')||null,status:enough?'available':'insufficient_samples',samples:audit}});
   onProgress({completed:h,total,date:target,fittedModels:models.length});await new Promise(r=>setTimeout(r,0));
  }
  const anchor={date:origin,value:row.p,lower:row.p,upper:row.p,samples:0,kind:live?'reference':'observed',...(live?{status:row.liveBasis.gold.status,sourceDate:row.liveBasis.gold.date}:{})},horizons=HORIZONS.map(h=>{
   const target=h.days?dates.addDays(origin,h.days):dates.addMonths(origin,h.months),days=Math.round((epoch(target)-epoch(origin))/DAY),endpoint=records.find(r=>r.date===target),model=endpoint?.modelIds[version]?models.find(m=>m.id===endpoint.modelIds[version]):null;
   return {...h,targetDate:target,horizonDays:days,points:[anchor,...records.filter(r=>r.date<=target).map(r=>({date:r.date,value:r.predictions[version]?.price??null,lower:r.lower,upper:r.upper,samples:r.calibration.n,kind:'forecast'}))],endpoint:{price:endpoint?.predictions[version]?.price??null,returnPct:endpoint?.predictions[version]?.simpleReturnPct??null,lower:endpoint?.lower??null,upper:endpoint?.upper??null,reason:endpoint?.reasons[version]||null,calibration:endpoint?Object.fromEntries(Object.entries(endpoint.calibration).filter(([k])=>k!=='samples')):null,training:model?{rows:model.n,cutoff:model.cutoff,maxTargetDate:model.maxTargetDate}:null}};
  });
  const policies={method:'One direct Ridge fit for each calendar-day horizon, all fitted at the fixed latest joint origin. Original registered feature structures/cohort eligibility retained. No time-scaled five-month returns, future scenarios or recursive generated labels.',training:'Each fit uses only labels observed by the day before its origin; standardization is recomputed from that matured training cohort. At each historical calibration origin the same rule is applied.',calibration:'First eligible origin per month within the preceding ten years; signed error = 100*ln(actual/predicted). Actual outcome is the first observed close on/after the daily target, at most seven days later, and must be observed by the final forecast origin.',interval:'Pointwise empirical 10th/90th percentile error range: prediction*exp(q10/100), prediction*exp(q90/100). At least 30 out-of-sample errors per daily horizon. No Gaussian assumption, fixed percentage, square-root scaling or interpolation between horizons.',limitations:'The empirical 10–90 range is not a guaranteed 80% future coverage or simultaneous path interval. Monthly forecast origins overlap for long horizons. Structural selection and revised macro archives are not undone; only observations and release lags represented in the existing dataset are fenced.'};
  if(live)policies.liveInputs='Latest valid dated gold and yields within seven days. Unavailable monthly derived inputs may hold their last computable value within 45 days, explicitly audited in originBasis.featureCarry. No daily technical candle or training label is filled.';
  if(live)policies.method='Live rolling-origin direct Ridge: origin is the current Tehran calendar day. Each daily horizon is refitted from matured observed labels. Latest available inputs retain their original observation dates; provisional quotes are prediction inputs only, never training outcomes.';
  return {schemaVersion:'gold_multi_horizon_forecast_1',settings:{model:version,live,originDate:requested,effectiveOriginDate:origin,start:origin,end,excludeFlagged:this.excludeFlagged,calibrationYears:10,minimumErrors,lowerQuantile:.1,upperQuantile:.9,trainingCutoff:cutoff},calculatedAtUTC:new Date().toISOString(),originBasis:row.liveBasis||null,originGold:row.p,sourceAsOfDate:this.archive.asOfDate,horizons,records,models,modelSpecifications:[{id:spec.id,nameFa:spec.nameFa,featureIds:spec.featureIds,trainingCohort:spec.trainingCohort}],fittedModels:models.length,forecastFingerprint:createHash('sha256').update(JSON.stringify({origin,horizons,models})).digest('hex'),policies,inputAudit:{marketCutoff:origin,maxTrainingTarget:models.reduce((d,m)=>m.maxTargetDate>d?m.maxTargetDate:d,'')||null,maxCalibrationOutcome:records.reduce((d,r)=>(r.calibration.lastOutcomeDate||'')>d?r.calibration.lastOutcomeDate:d,'')||null},featureIds:frozen.featureIds};
 }
}
module.exports={Engine,HORIZONS,quantile,monthlyOrigins};
