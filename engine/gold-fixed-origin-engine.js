/* Direct daily-horizon models, all fitted at ONE historical origin.
   Future observations are removed before feature construction or fitting.
   The untouched archive is consulted only after every forecast is frozen. */
'use strict';
const core=require('./gold-models-engine.js');
const dates=require('./gold-ridge-engine.js');
const horizon=require('./gold-target-revision-engine.js');
const {createHash}=require('node:crypto');
const DAY=86400000,epoch=d=>Date.parse(d+'T00:00:00Z'),finite=Number.isFinite;
const specifications=data=>data.models.map(m=>({id:m.id,nameFa:m.nameFa,featureIds:[...m.featureIds],trainingCohort:m.trainingCohort,featureProfile:m.featureProfile}));

function freezeData(data,cutoff){
 const month=cutoff.slice(0,7),before=rows=>(rows||[]).filter(r=>r[0].length===7?r[0]<month:r[0]<=cutoff);
 return {
  schemaVersion:data.schemaVersion,asOfDate:cutoff,referenceDate:cutoff,coefficientReferenceDate:cutoff,
  featureProfile:data.featureProfile,v22Revision:data.v22Revision,v22Inputs:{goldOhlc:(data.v22Inputs?.goldOhlc||[]).filter(r=>r[0]<=cutoff)},models:specifications(data),featureIds:[...data.featureIds],policy:structuredClone(data.policy),
  gold:before(data.gold),goldFlaggedDates:(data.goldFlaggedDates||[]).filter(d=>d<=cutoff),
  series:Object.fromEntries(Object.entries(data.series).map(([id,rows])=>[id,before(rows)])),
  silverMonthly:before(data.silverMonthly),gld:before(data.gld),
  // Future calendar dates are known exogenous inputs, never market outcomes.
  festivals:structuredClone(data.festivals),
  shanghaiPremium:data.shanghaiPremium?{benchmark:data.shanghaiPremium.benchmark,monthly:before(data.shanghaiPremium.monthly)}:undefined,
  v20Inputs:{cot:(data.v20Inputs?.cot||[]).filter(r=>(data.featureProfile==='v22'?require('./gold-v22.cjs').cotAvailability(r):r.availableDate)<=cutoff&&r.reportDate<=cutoff),cpiFirstRelease:(data.v20Inputs?.cpiFirstRelease||[]).filter(r=>r.releaseDate<=cutoff)},
  limitationsFa:[...(data.limitationsFa||[])],provisionalQuotes:[],
 };
}

function originDate(data,requested,excludeFlagged){
 if(!dates.validDate(requested)||requested<'2015-01-01'||requested>data.asOfDate)throw Error('INVALID_ORIGIN_DATE');
 const two=new Map(data.series.DGS2),ten=new Map(data.series.DGS10),flagged=new Set(excludeFlagged?data.goldFlaggedDates:[]);
 const joint=data.gold.filter(([d,p])=>d<=requested&&finite(p)&&p>0&&finite(two.get(d))&&finite(ten.get(d))&&!flagged.has(d));
 const date=joint.at(-1)?.[0];
 if(!date||date<'2015-01-01'||epoch(requested)-epoch(date)>7*DAY)throw Error('NO_RECENT_JOINT_ORIGIN');
 return date;
}

class Engine {
 constructor(data,options={}){this.archive=data;this.excludeFlagged=!!options.excludeFlagged;}
 async run(options,{onProgress=()=>{},shouldCancel=()=>false}={}){
  const requested=options.originDate,start=originDate(this.archive,requested,this.excludeFlagged),end=dates.addMonths(start,5);
  const frozen=freezeData(this.archive,start),context=new horizon.Engine(frozen,{excludeFlagged:this.excludeFlagged});
  const row=context.historyMap.get(start);if(!row)throw Error('MISSING_ORIGIN');
  const total=Math.round((epoch(end)-epoch(start))/DAY),cutoffEpoch=epoch(start);
  const calendar=horizon.calendarWindows(frozen,context.core.history[0].date,end);
  const ids=frozen.models.map(m=>m.id),records=[],models=[];
  for(let h=1;h<=total;h++){
   if(shouldCancel())throw Error('CANCELLED');
   const target=dates.addDays(start,h),stats=context.groups.map(g=>horizon.moments(g.features.length));let gi=0;
   for(let r=0;r<context.history.length;r++){
    const train=context.history[r],nominal=train.epoch+h*DAY;if(nominal>cutoffEpoch)break;
    while(gi<context.goldEpochs.length&&context.goldEpochs[gi]<nominal)gi++;
    if(gi>=context.goldEpochs.length||context.goldEpochs[gi]>cutoffEpoch||context.goldEpochs[gi]-nominal>7*DAY)continue;
    const y=100*Math.log(context.core.gold[gi][1]/train.p),window=calendar(train.epoch,nominal);
    context.groups.forEach((g,index)=>{
     if(!g.eligible[r])return;
     const x=g.features.map((id,j)=>id==='J'?window.J:id==='I'?window.I:train.values[g.indices[j]]);
     if(x.every(finite))horizon.accumulate(stats[index],x,y,train,context.core.gold[gi][0]);
    });
   }
   const window=calendar(epoch(start),epoch(target)),values=row.values.slice();
   for(const id of ['I','J'])if(context.featureIndex.has(id))values[context.featureIndex.get(id)]=window[id];
   const record={id:target,date:target,targetDate:target,originDate:start,sourceDate:start,kind:'fixed_origin',horizonDays:h,trainingCutoff:start,originGold:row.p,values,basis:{...row.basis,forecastCalendar:{start,end:target,J:window.J,I:window.I}},predictions:Object.fromEntries(ids.map(id=>[id,null])),modelIds:{},reasons:{}};
   context.groups.forEach((g,index)=>{
    for(const spec of g.specs){
     const x=spec.featureIds.map(id=>values[context.featureIndex.get(id)]),missing=spec.featureIds.filter((id,j)=>!finite(x[j]));
     if(missing.length){record.reasons[spec.id]='missing_features:'+missing.join('|');continue;}
     if(!context.core.coverageFor(row,spec)){record.reasons[spec.id]='incomplete_macro_coverage';continue;}
     if(stats[index].n<frozen.policy.minimumTrainingRows){record.reasons[spec.id]='insufficient_training_rows';continue;}
     const model={...horizon.fit(stats[index],g.modelIndices.get(spec.id),frozen.policy.lambda),id:spec.id+'-frozen-'+start+'-'+h+'d',version:spec.id,featureIds:spec.featureIds,trainingCohort:g.name,mode:'fixed_origin_direct_horizon',originDate:start,fittedAt:start,cutoff:start,horizonDays:h,firstTrainingOrigin:stats[index].first,lastTrainingOrigin:stats[index].last,maxTargetDate:stats[index].maxTargetDate};
     const p=core.prediction(row.p,x,model);if(!p){record.reasons[spec.id]='invalid_numeric_prediction';continue;}
     record.predictions[spec.id]=p;record.modelIds[spec.id]=model.id;models.push(model);
    }
   });
   records.push(record);onProgress({completed:h,total,date:target,fittedModels:models.length});
   await new Promise(resolve=>setTimeout(resolve,0));
  }
  // Fingerprint excludes actuals and the current archive's as-of date. Updating
  // any post-origin price/indicator can change evaluation, never this path.
  const forecastFingerprint=createHash('sha256').update(JSON.stringify({start,end,originGold:row.p,records,models})).digest('hex');
  const flagged=new Set(this.excludeFlagged?this.archive.goldFlaggedDates:[]);
  const observations=this.archive.gold.filter(([d,p])=>d>=start&&d<=end&&d<=this.archive.asOfDate&&!flagged.has(d)&&finite(p)&&p>0);
  const actuals=new Map(observations);
  for(const record of records){record.actual=actuals.get(record.date)??null;record.nominalTargetDate=record.date;record.actualTargetDate=finite(record.actual)?record.date:null;record.calendarAdjusted=false;}
  const summary=Object.fromEntries(ids.map(id=>{
   const valid=records.filter(r=>r.predictions[id]),compared=valid.filter(r=>finite(r.actual));
   const errors=compared.map(r=>r.predictions[id].price-r.actual),n=compared.length,endpoint=records.at(-1)?.predictions[id]?.price??null,actual=actuals.get(end)??null;
   return [id,{predictedDays:valid.length,n,mape:n?100*compared.reduce((s,r)=>s+Math.abs(r.predictions[id].price/r.actual-1),0)/n:null,mae:n?errors.reduce((s,e)=>s+Math.abs(e),0)/n:null,rmse:n?Math.sqrt(errors.reduce((s,e)=>s+e*e,0)/n):null,baselineMape:n?100*compared.reduce((s,r)=>s+Math.abs(row.p/r.actual-1),0)/n:null,endpointPrediction:endpoint,endpointActual:actual,endpointErrorPct:finite(endpoint)&&finite(actual)?100*(endpoint/actual-1):null,predictedReturnPct:finite(endpoint)?100*(endpoint/row.p-1):null,actualReturnPct:finite(actual)?100*(actual/row.p-1):null,lastComparedDate:compared.at(-1)?.date??null}];
  }));
  return {
   schemaVersion:'gold_fixed_origin_five_month_backtest_1',settings:{originDate:requested,effectiveOriginDate:start,start,end,trainingCutoff:start,horizonMonths:5,method:'fixed_origin_direct_horizon',excludeFlagged:this.excludeFlagged,lambda:frozen.policy.lambda,minimumTrainingRows:frozen.policy.minimumTrainingRows},
   originGold:row.p,originBasis:row.basis,sourceAsOfDate:this.archive.asOfDate,forecastFingerprint,records,models,summary,fittedModels:models.length,
   priceTimeline:observations.map(([date,value])=>({date,value,status:'observed'})),
   counts:{calendarDays:records.length,observedPrices:records.filter(r=>finite(r.actual)).length,pendingDays:records.filter(r=>r.date>this.archive.asOfDate).length},
   inputAudit:{marketCutoff:start,lastGold:frozen.gold.at(-1)?.[0],lastSeriesDates:Object.fromEntries(Object.entries(frozen.series).map(([id,rows])=>[id,rows.at(-1)?.[0]??null])),lastCotAvailability:frozen.v20Inputs.cot.at(-1)?.availableDate??null,lastCpiRelease:frozen.v20Inputs.cpiFirstRelease.at(-1)?.releaseDate??null,maximumTrainingTarget:models.reduce((latest,m)=>m.maxTargetDate>latest?m.maxTargetDate:latest,'')||null},
   policies:{method:'One direct model per calendar-day horizon and version, all estimated once at the effective origin. No future-feature scenarios, recursive generated labels, reference coefficients or refitting after origin.',labels:'Historical origin u has nominal target u+h days. The first observed close on/after that date, at most seven days later, must be observed by the fixed origin. Standardization uses only this matured training cohort.',inputs:'All dated market series are truncated before feature construction; monthly observations must precede the origin month. COT and initial-release CPI are additionally filtered by availability/release dates. Future festival and January dates are known calendar inputs only.',origin:'A non-joint requested date uses the last available joint gold/yield close within seven days; the five-calendar-month window starts at that effective date.',evaluation:'Only exact observed official gold closes are evaluated. No provisional quotes, forward-filled closes or interpolated outcomes. Correlated daily points of this single path are not independent backtests; MAPE is not a success probability.',vintage:'Observation cutoff does not reconstruct historical revisions or undo later selection of model structures/thresholds. Some inputs are current revised archives, not full point-in-time vintages.',limitations:this.archive.limitationsFa},
  };
 }
}
module.exports={Engine,freezeData,originDate,specifications};
