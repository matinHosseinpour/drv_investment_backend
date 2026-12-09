// USD/IRR V0–V4. No gold-model fitting, exogenous future values or implied candles.
const spec=require('./usd-specification.json');
const {validDate,addDays,addMonths}=require('./gold-ridge-engine.js');
const {createHash}=require('node:crypto');
const ids=Object.keys(spec.coefficients),finite=v=>typeof v==='number'&&Number.isFinite(v);
const clip=(x,l,u)=>Math.max(l,Math.min(u,x));
function quantile(values,p){if(!values.length)return null;const a=[...values].sort((a,b)=>a-b),k=(a.length-1)*p,i=Math.floor(k);return a[i]+(a[Math.ceil(k)]-a[i])*(k-i);}
const median=a=>quantile(a,.5);
const dayOfWeek=d=>new Date(d+'T00:00:00Z').getUTCDay();
const isSession=d=>dayOfWeek(d)!==5;
function sessionCount(start,end){let n=0;for(let d=addDays(start,1);d<=end;d=addDays(d,1))if(isSession(d))n++;return n;}
function sessionDate(start,h){let d=start;for(let n=0;n<h;){d=addDays(d,1);if(isSession(d))n++;}return d;}
function monthShift(month,n){return addMonths(month+'-01',n).slice(0,7);}
const fields=[
 ['CPI','تورم ماهانهٔ ایران','درصد','لگاریتم نسبت دو ماه متوالی CPI؛ از ابتدای دومین ماه بعد قابل استفاده فرض می‌شود. در مدل به صورت لگاریتم و بدون ضرب در ۱۰۰ وارد می‌شود.','cpi'],
 ['AEDgap','شکاف غیرعادی درهم','درصد لگاریتمی','ln(3.6725 × AED / USD) منهای میانهٔ ۳۰ تطبیق دقیقِ قبل؛ سپس محدودسازی طبق سند. نبود تطبیق به معنی سیگنال مؤثر صفر است.','aed'],
 ['AEDchange','تغییر یک‌جلسه‌ای شکاف درهم','واحد درصد لگاریتمی','تفاوت شکاف جاری و جلسهٔ قبلی دلار؛ جلسهٔ قبلی الزاماً آخرین روز دارای درهم نیست. در نبود هر یک، تغییر مؤثر صفر است.','aed'],
 ['HeratGap','شکاف غیرعادی هرات','درصد لگاریتمی','ln(USD هرات / USD تهران) منهای میانهٔ ۳۰ تطبیق دقیقِ قبل؛ هر دو قیمت به ریال‌اند.','herat'],
 ['HeratChange','تغییر یک‌جلسه‌ای شکاف هرات','واحد درصد لگاریتمی','اختلاف شکاف جاری و جلسهٔ قبلی دلار؛ بدون جایگزین‌کردن قیمت روز مجاور.','herat'],
 ['TehranUSD','دلار آزاد تهران','ریال / دلار','قیمت پایانی دلار آزاد؛ منبع Iran Market به تومان است و دقیقاً یک‌بار در ۱۰ ضرب می‌شود.','usd'],
 ['AED','درهم آزاد ایران','ریال / درهم','قیمت درهم آزاد ایران؛ واحد تومان منبع به ریال تبدیل می‌شود.','aed'],
 ['HeratUSD','دلار هرات','ریال / دلار','نماد afghan_usd در TGJU؛ قیمت دلار هرات است، نه پول افغانی. دادهٔ منبع از قبل ریال است.','herat'],
 ['IranCPI','شاخص قیمت مصرف‌کنندهٔ ایران','شاخص','شاخص ماهانهٔ کل اقلام IMF؛ روی محور تاریخ دسترسیِ فرضی نمایش داده می‌شود.','cpi'],
];
const factors=fields.map(([id,nameFa,unit,description,source])=>({id,nameFa,unit,description,source,inFormula:ids.includes(id)}));
function inflationSeries(data){const values=new Map((data.cpi||[]).map(r=>[r.month,r.value]));return (data.cpi||[]).flatMap(r=>{const previous=values.get(monthShift(r.month,-1));return previous>0?[{month:r.month,availableAt:monthShift(r.month,2)+'-01',index:r.value,u:Math.log(r.value/previous)}]:[];});}
function states(data){
 const a=new Map((data.aed||[]).map(r=>[r.date,r.close])),b=new Map((data.herat||[]).map(r=>[r.date,r.close])),inflation=inflationSeries(data);
 const aq=[],bq=[],rows=[];let ci=-1;
 for(const row of data.usd||[]){
  while(ci+1<inflation.length&&inflation[ci+1].availableAt<=row.date)ci++;
  const q=a.has(row.date)?Math.log(spec.aedParity*a.get(row.date)/row.close):null,bgap=b.has(row.date)?Math.log(b.get(row.date)/row.close):null;
  const z=q!=null&&aq.length>=30?clip(q-median(aq.slice(-30)),...spec.clips.aed):null,w=bgap!=null&&bq.length>=30?clip(bgap-median(bq.slice(-30)),...spec.clips.herat):null;
  const previous=rows.at(-1),zprev=z!=null&&previous?.z!=null?previous.z:z||0,wprev=w!=null&&previous?.w!=null?previous.w:w||0,cpi=inflation[ci]||null;
  rows.push({...row,cpi,z,w,z0:z??0,w0:w??0,zprev,wprev,values:{CPI:cpi?.u??null,AEDgap:z??0,AEDchange:z!=null&&previous?.z!=null?z-previous.z:0,HeratGap:w??0,HeratChange:w!=null&&previous?.w!=null?w-previous.w:0},fallbacks:[...(z==null?['AEDgap']:[]),...(w==null?['HeratGap']:[])],previousDate:previous?.date||null});
  if(q!=null)aq.push(q);if(bgap!=null)bq.push(bgap);
 }
 return rows;
}
function selection(features=ids){if(!Array.isArray(features)||new Set(features).size!==features.length||features.some(id=>!ids.includes(id)))throw Error('INVALID_FEATURES');const selected=ids.filter(id=>features.includes(id)),v=[0,1,2,3,5].indexOf(selected.length),registered=v>=0&&selected.every((id,i)=>id===ids[i]);return {featureIds:selected,modelId:registered?'USD_V'+v:'USD_CUSTOM',custom:!registered};}
// Modified Gram–Schmidt with a second orthogonalization pass; no intercept.
function leastSquares(x,y){const n=x.length,k=x[0]?.length||0;if(n<50||!k)throw Error('INSUFFICIENT_TRAINING');const q=[],r=Array.from({length:k},()=>Array(k).fill(0));for(let j=0;j<k;j++){const v=x.map(row=>row[j]);for(let pass=0;pass<2;pass++)for(let i=0;i<j;i++){const dot=v.reduce((s,a,t)=>s+a*q[i][t],0);r[i][j]+=dot;for(let t=0;t<n;t++)v[t]-=dot*q[i][t];}r[j][j]=Math.hypot(...v);if(r[j][j]<1e-10)throw Error('INSUFFICIENT_INDEPENDENT_SIGNALS');q.push(v.map(a=>a/r[j][j]));}const c=q.map(v=>v.reduce((s,a,t)=>s+a*y[t],0));for(let i=k-1;i>=0;i--){for(let j=i+1;j<k;j++)c[i]-=r[i][j]*c[j];c[i]/=r[i][i];}return c;}
// Square-root expanding OLS: each strictly matured outcome is appended once.
// Givens rotations avoid the conditioning loss of normal equations. Prefixes
// retain exact cutoff boundaries for random-order historical requests.
function priorPrefixes(train,k){const result=[null];let r=new Float64Array(k*k),q=new Float64Array(k),seen=Array(k).fill(false);for(const row of train){r=new Float64Array(r);q=new Float64Array(q);const x=[...row.x];let y=row.y;for(let j=0;j<k;j++){seen[j]||=row.x[j]!==0;const diagonal=Math.hypot(r[j*k+j],x[j]);if(!diagonal)continue;const c=r[j*k+j]/diagonal,s=x[j]/diagonal;for(let l=j;l<k;l++){const a=r[j*k+l],b=x[l];r[j*k+l]=c*a+s*b;x[l]=-s*a+c*b;}const a=q[j];q[j]=c*a+s*y;y=-s*a+c*y;}result.push({r,q,seen:[...seen]});}return result;}
function errorPrefixes(points){const sorted=[],dates=[],lower=new Float64Array(points.length),upper=new Float64Array(points.length),at=(p)=>{const k=(sorted.length-1)*p,i=Math.floor(k);return sorted[i]+(sorted[Math.ceil(k)]-sorted[i])*(k-i);};for(let i=0;i<points.length;i++){const {date,error}=points[i];let l=0,r=sorted.length;while(l<r){const m=(l+r)>>>1;if(sorted[m]<error)l=m+1;else r=m;}sorted.splice(l,0,error);dates.push(date);lower[i]=at(.1);upper[i]=at(.9);}return {dates,lower,upper};}
function priorFit(prefix,features){const {r,q,seen}=prefix,k=features.length,coef=Array(k).fill(null);for(let i=k-1;i>=0;i--){if(!seen[i])continue;if(Math.abs(r[i*k+i])<1e-10)throw Error('INSUFFICIENT_INDEPENDENT_SIGNALS');let v=q[i];for(let j=i+1;j<k;j++)if(seen[j])v-=r[i*k+j]*coef[j];coef[i]=v/r[i*k+i];}return coef;}
function coefficients(rows,selected,cutoff='2023-01-01'){
 if(!selected.custom)return {values:Object.fromEntries(selected.featureIds.map(id=>[id,spec.coefficients[id]])),mode:'published_fixed_pre2023',n:null,maxTrainingTarget:rows.findLast(r=>r.date<spec.trainingTargetBefore)?.date||null,cutoff:spec.trainingTargetBefore};
 const train=[];for(let i=0;i+5<rows.length;i++){const row=rows[i],target=rows[i+5];if(row.date<spec.trainingStart||target.date>=cutoff||target.date>=spec.trainingTargetBefore)continue;const x=selected.featureIds.map(id=>row.values[id]);if(x.every(finite))train.push({x,y:Math.log(target.close/row.close),target:target.date});}
 const coef=leastSquares(train.map(r=>r.x),train.map(r=>r.y));return {values:Object.fromEntries(selected.featureIds.map((id,i)=>[id,coef[i]])),mode:'custom_pre2023_no_intercept_ols',n:train.length,maxTrainingTarget:train.at(-1)?.target,cutoff};
}
const horizonWeights=new Map();
function weights(h){if(horizonWeights.has(h))return horizonWeights.get(h);const w={first:Math.min(5,h)/5,cpi:h/5,aed:0,aedChange:0,herat:0,heratChange:0};for(let s=0;s<h;s+=5){const part=Math.min(5,h-s)/5;for(const id of ['aed','herat']){const r=spec.persistence[id];w[id]+=part*r**s;if(s)w[id+'Change']+=part*(r**s-r**(s-1));}}horizonWeights.set(h,w);return w;}
function predict(state,h,fit){
 if(!Number.isInteger(h)||h<0||h>600)throw Error('INVALID_HORIZON');
 const coef=fit.values||fit;if(Object.hasOwn(coef,'CPI')&&!state.cpi)return null;
 const w=weights(h),u=state.cpi?.u||0;
 // Separate unidentified terms must each be zero at every recursive step;
 // cancellation in their aggregate must never manufacture identifiability.
 const unknown={CPI:u!==0,AEDgap:state.z0!==0,AEDchange:state.z0!==state.zprev||(h>5&&state.z0!==0),HeratGap:state.w0!==0,HeratChange:state.w0!==state.wprev||(h>5&&state.w0!==0)};
 if(h>0&&ids.some(id=>Object.hasOwn(coef,id)&&coef[id]===null&&unknown[id]))return null;
 const effective={CPI:w.cpi*u,AEDgap:w.aed*state.z0,AEDchange:w.first*(state.z0-state.zprev)+w.aedChange*state.z0,HeratGap:w.herat*state.w0,HeratChange:w.first*(state.w0-state.wprev)+w.heratChange*state.w0};
 const contributions=Object.fromEntries(ids.map(id=>[id,(coef[id]||0)*effective[id]])),logReturn=Object.values(contributions).reduce((a,b)=>a+b,0),price=state.close*Math.exp(logReturn);return finite(price)&&price>0?{price,logReturn,simpleReturnPct:100*Math.expm1(logReturn),contributions}:null;
}
function metrics(rows){const r=rows.filter(r=>finite(r.actual)&&finite(r.price)&&r.actual>0),n=r.length;if(!n)return {n:0,mape:null,mae:null,rmse:null,directionPct:null,biasPct:null};return {n,mape:100*r.reduce((s,r)=>s+Math.abs(r.price/r.actual-1),0)/n,mae:r.reduce((s,r)=>s+Math.abs(r.price-r.actual),0)/n,rmse:Math.sqrt(r.reduce((s,r)=>s+(r.price-r.actual)**2,0)/n),directionPct:100*r.filter(r=>Math.sign(r.price-r.base)===Math.sign(r.actual-r.base)).length/n,biasPct:100*r.reduce((s,r)=>s+r.price/r.actual-1,0)/n};}
class Engine{
 constructor(data,features){this.data=data;this.inflation=inflationSeries(data);this.rows=states(data);this.selection=selection(features);this.fit=coefficients(this.rows,this.selection);this.errors=new Map();this.byDate=new Map(this.rows.map(r=>[r.date,r]));this.priorFits=new Map();this.priorTraining=[];
  for(let i=0;i+5<this.rows.length;i++){const row=this.rows[i],target=this.rows[i+5],x=this.selection.featureIds.map(id=>row.values[id]);if(target.date<spec.trainingTargetBefore&&x.every(finite))this.priorTraining.push({x,y:Math.log(target.close/row.close),target:target.date});}
  this.priorPrefixes=priorPrefixes(this.priorTraining,this.selection.featureIds.length);
 }
 // The published fit contains training outcomes through 2022. It must never
 // be applied as a causal forecast before that cutoff. Refit the SAME selected
 // equation daily using only outcomes strictly before the decision date.
 fitAt(date){
  if(date>=spec.trainingTargetBefore)return this.fit;
  if(this.priorFits.has(date))return this.priorFits.get(date);
  let low=0,high=this.priorTraining.length;while(low<high){const mid=(low+high)>>>1;if(this.priorTraining[mid].target<date)low=mid+1;else high=mid;}const n=low,features=this.selection.featureIds;
  let result=null;
  if(!features.length)result={values:{},mode:'daily_prior_no_intercept_ols',n:0,maxTrainingTarget:null,cutoff:date};
  else if(n>=50){
   try{const coef=priorFit(this.priorPrefixes[n],features);result={values:Object.fromEntries(features.map((id,i)=>[id,coef[i]])),mode:'daily_prior_no_intercept_ols',unidentifiedFeatures:features.filter((_,i)=>coef[i]===null),n,maxTrainingTarget:this.priorTraining[n-1].target,cutoff:date};}catch(error){if(error.message!=='INSUFFICIENT_INDEPENDENT_SIGNALS')throw error;}
  }
  this.priorFits.set(date,result);return result;
 }
 origin(date){const row=this.rows.findLast(r=>r.date<=date);if(!row)return null;const cpi=this.inflation.findLast(r=>r.availableAt<=date)||null;return {...row,cpi,decisionDate:date,values:{...row.values,CPI:cpi?.u??null}};}
 band(h,cutoff,predicted){if(!predicted||h===0)return {lower:predicted?.price??null,upper:predicted?.price??null,calibrationSamples:0,intervalStatus:'anchor'};
  if(!this.errors.has(h)){const points=[];for(let i=0;i+h<this.rows.length;i++){const row=this.rows[i],target=this.rows[i+h];const fit=this.fitAt(row.date),p=fit?predict(row,h,fit):null;if(p)points.push({date:target.date,error:Math.log(target.close/p.price)});}this.errors.set(h,h===5?errorPrefixes(points):{dates:points.map(p=>p.date),raw:Float64Array.from(points.map(p=>p.error)),cache:new Map()});}
  const sample=this.errors.get(h);let l=0,r=sample.dates.length;while(l<r){const m=(l+r)>>>1;if(sample.dates[m]<=cutoff)l=m+1;else r=m;}const n=l;if(n<30)return {lower:null,upper:null,calibrationSamples:n,intervalStatus:'insufficient_prior_errors'};let bounds;if(sample.lower)bounds=[sample.lower[n-1],sample.upper[n-1]];else{bounds=sample.cache.get(n);if(!bounds){const sorted=Array.from(sample.raw.subarray(0,n)).sort((a,b)=>a-b),at=p=>{const k=(n-1)*p,i=Math.floor(k);return sorted[i]+(sorted[Math.ceil(k)]-sorted[i])*(k-i);};bounds=[at(.1),at(.9)];sample.cache.set(n,bounds);}}return {lower:predicted.price*Math.exp(bounds[0]),upper:predicted.price*Math.exp(bounds[1]),calibrationSamples:n,intervalStatus:'historical_q10_q90',calibrationThrough:cutoff};
 }
 prediction(state,h,cutoff=state.decisionDate||state.date){const fit=this.fitAt(state.decisionDate||state.date),p=fit?predict(state,h,fit):null;return p?{...p,...this.band(h,cutoff,p),fitMode:fit.mode,maxTrainingTarget:fit.maxTrainingTarget}:null;}
 errorSummary(cutoff=this.data.asOfDate){const rows=[];for(let i=0;i+5<this.rows.length;i++){const state=this.rows[i],target=this.rows[i+5];if(target.date>cutoff)continue;const fit=this.fitAt(state.date),p=fit?predict(state,5,fit):null;if(p)rows.push({targetDate:target.date,actual:target.close,prediction:p.price});}return {[this.selection.modelId]:{...require('./forecast-error-summary.cjs').absoluteErrorSummary(rows,cutoff,'IRR'),sampling:'All realized native five-session predictions across available observed history, with daily prior-target refits before 2023 and published parameters thereafter; retrospective display statistic, not a probability interval.'}};}
 base(start,end,cutoff=this.data.asOfDate){return {schemaVersion:'usd_irr_v4_report_1',calculationRevision:'full_history_1',historicalPolicy:'Before 2023 the same selected no-intercept equation is refitted at every decision date using only strictly earlier realized five-session targets (minimum 50 and full rank for nonzero columns). All-zero input coefficients remain unidentified/null; prediction is allowed only while their effective inputs are exactly zero, as specified by the original missing-signal policy. From 2023 the published fixed coefficients remain unchanged. Current source archive, not original publication vintages or historically issued forecasts.',resource:'usd',unit:'ریال / دلار',currency:'IRR',forecastErrorSummary:this.errorSummary(cutoff),calculatedAtUTC:new Date().toISOString(),sourceAsOfDate:this.data.asOfDate,settings:{start,end,featureIds:this.selection.featureIds,model:this.selection.modelId},selection:this.selection,modelSpecifications:[{id:this.selection.modelId,nameFa:this.selection.custom?'فرمول سفارشی دلار':'GPP USD/IRR '+this.selection.modelId.slice(4),featureIds:this.selection.featureIds}],modelIds:[this.selection.modelId],fit:this.fitAt(cutoff),policy:spec.limitationsFa,predictionIntervalPolicy:'Only errors with observed targets on/before the origin. 10th–90th empirical quantiles; minimum 30; not guaranteed future coverage.',sessionPolicy:'Native targets: fifth subsequent observed close. Calendar scenario: Saturday–Thursday, Friday carry; future holidays unverified.',sources:this.data.sources};}
 path(originDate,end,{actual=true}={}){const state=this.origin(originDate);if(!state||originDate<'2000-01-01')throw Error('INVALID_ORIGIN');const records=[];for(let date=originDate;date<=end;date=addDays(date,1)){const h=sessionCount(originDate,date),p=this.prediction(state,h,state.decisionDate||state.date);records.push({date,targetDate:date,originDate,sourceDate:state.date,horizonSessions:h,horizonDays:Math.round((Date.parse(date)-Date.parse(originDate))/86400000),actual:actual?this.byDate.get(date)?.close??null:null,kind:date===originDate?'anchor':'recursive',predictions:{[this.selection.modelId]:p},trainingCutoff:this.fitAt(state.decisionDate||state.date)?.cutoff??null});}return {state,records};}
 forecast({start=this.rows[0]?.date||'2000-01-01',end=addMonths(this.data.asOfDate,5),today=this.data.asOfDate}={}){
  const origin=this.origin(today),report=this.base(start,end,today),id=this.selection.modelId,records=[];if(!origin)throw Error('MISSING_ORIGIN');
  for(let i=0;i+5<this.rows.length;i++){const state=this.rows[i],target=this.rows[i+5];if(target.date<start||target.date>today||target.date>end)continue;const p=this.prediction(state,5,state.date);records.push({date:target.date,targetDate:target.date,originDate:state.date,sourceDate:state.date,actual:target.close,kind:'historical_native_5_sessions',horizonSessions:5,predictions:{[id]:p},trainingCutoff:this.fitAt(state.decisionDate||state.date)?.cutoff??null});}
  const future=end>=today?this.path(today,end).records:[];records.push(...future.filter(r=>r.date>=start));const all=this.rows.filter(r=>r.date>=start&&r.date<=end).map(r=>[r.date,r.close]);
  return {...report,records,priceTimeline:all,originPrice:origin.close,originGold:origin.close,originDate:today,sourceDate:origin.date,metrics:metrics(records.filter(r=>r.kind==='historical_native_5_sessions').map(r=>({actual:r.actual,price:r.predictions[id]?.price,base:this.byDate.get(r.originDate)?.close}))),live:today>this.data.asOfDate};
 }
 horizons(today){const end=addMonths(today,5),report=this.base(today,end,today),path=this.path(today,end,{actual:false}),id=this.selection.modelId;
  const definitions=[['week','یک هفته آینده',addDays(today,7)],...[1,2,3,4,5].map(m=>['month'+m,['','یک ماه آینده','دو ماه آینده','سه ماه آینده','چهار ماه آینده','پنج ماه آینده'][m],addMonths(today,m)])];
  return {...report,originGold:path.state.close,originPrice:path.state.close,originBasis:{gold:{date:path.state.date,status:'observed'},asset:'usd'},horizons:definitions.map(([hid,label,targetDate])=>{const rows=path.records.filter(r=>r.date<=targetDate),last=rows.at(-1),p=last.predictions[id];return {id:hid,label,targetDate,horizonDays:last.horizonDays,horizonSessions:last.horizonSessions,points:rows.map(r=>({date:r.date,value:r.predictions[id]?.price??null,lower:r.predictions[id]?.lower??null,upper:r.predictions[id]?.upper??null,status:r.date===today?'anchor':isSession(r.date)?'scenario':'carried_non_session',sourceDate:path.state.date})),endpoint:{...p,horizonDays:last.horizonDays,horizonSessions:last.horizonSessions}};}),records:path.records};
 }
 backtest(originDate){
  const end=addMonths(originDate,5),report=this.base(originDate,end,originDate),path=this.path(originDate,end),id=this.selection.modelId;
  // The first row is the known origin close, useful for plotting but not an outcome.
  const outcomes=path.records.slice(1).map(r=>({actual:r.actual,price:r.predictions[id]?.price,base:path.state.close}));
  return {...report,settings:{...report.settings,originDate,effectiveOriginDate:path.state.date},originGold:path.state.close,originPrice:path.state.close,records:path.records,metrics:metrics(outcomes),frozenInformationThrough:originDate};
 }
 revision(targetDate,today=this.data.asOfDate){const start=addMonths(targetDate,-5),end=addDays(targetDate,-1),report=this.base(start,end),id=this.selection.modelId,records=[];for(let date=start;date<=end&&date<=today;date=addDays(date,1)){if(date<'1999-01-01')continue;const state=this.origin(date);if(!state)continue;const h=sessionCount(date,targetDate),p=this.prediction(state,h,state.decisionDate||state.date);records.push({date,targetDate,originDate:date,sourceDate:state.date,horizonDays:Math.round((Date.parse(targetDate)-Date.parse(date))/86400000),horizonSessions:h,actual:this.byDate.get(targetDate)?.close??null,predictions:{[id]:p},trainingCutoff:this.fitAt(state.decisionDate||state.date)?.cutoff??null});}return {...report,settings:{...report.settings,targetDate},actual:this.byDate.has(targetDate)?{date:targetDate,value:this.byDate.get(targetDate).close}:null,records,kind:'historical_reconstruction_not_issued'};}
 factorContext(requested,start,end){if(!Array.isArray(requested)||requested.length>20||requested.some(id=>!factors.some(f=>f.id===id)))throw Error('INVALID_FACTORS');return {unit:'IRR',series:requested.map(id=>{const f=factors.find(f=>f.id===id);let points;if(id==='AED'||id==='HeratUSD')points=(id==='AED'?this.data.aed:this.data.herat).map(r=>[r.date,r.close]);else if(id==='IranCPI'||id==='CPI'){const values=new Map(this.data.cpi.map(r=>[r.month,r.value]));points=this.data.cpi.flatMap(r=>{const previous=values.get(monthShift(r.month,-1));return id==='IranCPI'?[[monthShift(r.month,2)+'-01',r.value]]:previous>0?[[monthShift(r.month,2)+'-01',100*(r.value/previous-1)]]:[];});}else points=this.rows.map(r=>[r.date,id==='TehranUSD'?r.close:id==='CPI'?r.cpi?100*Math.expm1(r.cpi.u):null:id==='AEDgap'?r.z==null?null:100*r.z:id==='HeratGap'?r.w==null?null:100*r.w:id==='AEDchange'?r.z==null?null:100*r.values[id]:r.w==null?null:100*r.values[id]]);points=points.filter(p=>p[0]>=start&&p[0]<=end);return {...f,points,observations:points.filter(p=>finite(p[1])).length};})};}
}
module.exports={Engine,priorPrefixes,priorFit,leastSquares,errorPrefixes,spec,ids,factors,states,selection,coefficients,predict,metrics,quantile,sessionDate,sessionCount,isSession};
