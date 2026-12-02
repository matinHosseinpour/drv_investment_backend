'use strict';
const {createHash}=require('node:crypto');
const core=require('./gold-models-engine.js');
function resolve(data,ids){
 const chosen=ids===undefined?[...data.models.at(-1).featureIds]:ids;
 if(!Array.isArray(chosen)||chosen.length>data.featureIds.length||chosen.some(id=>typeof id!=='string'||!data.featureIds.includes(id))||new Set(chosen).size!==chosen.length)throw Error('INVALID_FACTORS');
 const featureIds=data.featureIds.filter(id=>chosen.includes(id));
 const exact=[...(data.modelArchive||[]),...data.models].find(m=>m.featureIds.length===featureIds.length&&m.featureIds.every(id=>featureIds.includes(id)));
 const model=exact||{id:'CUSTOM_'+createHash('sha256').update(featureIds.join('|')).digest('hex').slice(0,12),nameFa:'پیش‌بینی عوامل انتخابی',featureIds,trainingCohort:'custom',...(data.featureProfile?{featureProfile:data.featureProfile}:{})};
 return {model,featureIds,matchedVersion:exact?.id||null,custom:!exact,method:exact?'registered_formula':'refitted_selected_factors'};
}
function dataset(data,selection){if(data.v22Revision)return {...data,models:selection.model.featureProfile==='legacy'?data.modelArchive:[selection.model],featureProfile:selection.model.featureProfile||'v22'};return selection.custom?{...data,models:[...data.models,selection.model]}:data;}
function selectReport(report,selection){
 const id=selection.model.id,pick=value=>value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.entries(value).filter(([key])=>key===id)):value;
 const trim=row=>{const r={...row,predictions:pick(row.predictions),modelIds:pick(row.modelIds),reasons:pick(row.reasons)};for(const key of ['values','originGold','basis'])if(row[key]&&typeof row[key]==='object'&&!Array.isArray(row[key])&&Object.hasOwn(row[key],id))r[key]=pick(row[key]);return r;};
 const refitOnly=['gold_fixed_origin_five_month_backtest_1','gold_fixed_target_daily_revisions_1','gold_multi_horizon_forecast_1'].includes(report.schemaVersion),spec=refitOnly?Object.fromEntries(['id','nameFa','featureIds','trainingCohort','featureProfile'].map(key=>[key,selection.model[key]])):selection.model;
 const result={...report,selection:{featureIds:selection.featureIds,modelId:id,matchedVersion:selection.matchedVersion,custom:selection.custom,method:selection.method},modelSpecifications:[spec]};
 for(const key of ['records','displayRecords','calendarRecords'])if(report[key])result[key]=report[key].map(trim);
 if(report.models){result.models=report.models.filter(m=>m.version===id||m.id===id||m.id.startsWith(id+'-'));result.fittedModels=result.models.length;}if(Array.isArray(report.modelIds))result.modelIds=[id];
 for(const key of ['metrics','summary','missingCounts','legacyMetrics','preV17Metrics','preV20Metrics'])if(report[key])result[key]=pick(report[key]);
 if(report.schemaVersion==='gold_models_run_1'){
  const rows=result.records.filter(r=>r.actual!=null&&r.predictions[id]&&(report.settings.mode==='reference'||!r.hindsight&&!r.postHocThreshold));
  result.metrics={[id]:core.summarize(rows,id)};result.commonEvaluatedOrigins=rows.length;result.commonEvaluationPeriod={first:rows[0]?.targetDate??null,last:rows.at(-1)?.targetDate??null};
 }
 result.settings={...report.settings,featureIds:selection.featureIds,featureProfile:selection.model.featureProfile||'legacy'};
 return result;
}
const units={Y2:'٪',S:'واحد درصد',U:'واحد درصد',V:'واحد درصد',Q:'۱۰۰ × ln',Q3:'واحد لگاریتمی',Q6:'واحد لگاریتمی',E:'٪ لگاریتمی',H:'٪ لگاریتمی',C:'۱۰۰ × ln',D:'٪ لگاریتمی',F:'٪ لگاریتمی',T:'٪ لگاریتمی',J:'سهم تقویمی',I:'سهم تقویمی',Z:'٪ لگاریتمی',M:'تعامل',O:'٪ لگاریتمی',SP2:'٪ لگاریتمی',SP11:'٪ لگاریتمی',X:'واحد درصد',BD9:'٪',A:'٪ لگاریتمی',IK:'٪ لگاریتمی',IM:'٪ لگاریتمی'};
const names={Y2:'نرخ بهرهٔ دوسالهٔ آمریکا',S:'شیب منحنی بازده ۱۰ساله و دوساله',U:'تغییر سه‌ماههٔ نرخ دوساله',V:'تغییر سه‌ماههٔ شیب بازده',Q:'نسبت قیمت طلا به نقره',Q3:'تغییر سه‌ماههٔ نسبت طلا به نقره',Q6:'تغییر شش‌ماههٔ نسبت طلا به نقره',E:'نااطمینانی سیاست اقتصادی آمریکا',H:'رشد بیش از آستانهٔ طلا',C:'نرخ دلار به یوان چین',D:'حافظهٔ ریسک اصلاح طلا',F:'تغییر تعداد واحدهای صندوق GLD',T:'نااطمینانی سیاست تجاری',J:'اثر تقویمی ژانویه',I:'جشن‌های خرید طلای هند',Z:'ریسک ژئوپلیتیک جهان',M:'تعامل رشد طلا و بازده حقیقی',O:'شوک مثبت قیمت نفت WTI',SP2:'پرمیوم شانگهای؛ تأخیر دوماهه',SP11:'پرمیوم شانگهای؛ تأخیر یازده‌ماهه',X:'موقعیت معامله‌گران COMEX',BD9:'کسری بودجه نسبت به درآمد آمریکا',A:'تورم CPI آمریکا',IK:'فاصله از کیجون روزانهٔ ایچیموکو',IM:'فاصلهٔ تأییدشده از ابر ماهانهٔ ایچیموکو'};
function catalogue(data){const guide=require('./feature-guide.json');return [...data.featureIds.map(id=>({id,nameFa:names[id]||guide[id]?.[0]||id,description:(id==='A'&&data.featureProfile==='v22'?['تورم لگاریتمی سالانهٔ CPIAUCNS؛ پایان m−2، آرشیو تاریخی فعلی FRED؛ در نبود ماه لازم، آخرین تورم سالانهٔ معتبر قبلی']:id==='X'&&data.featureProfile==='v22'?['تغییر یک‌ماههٔ سهم خالص موقعیت‌های غیرتجاری؛ دسترسی حداکثرِ تاریخ گزارش +۱۰ روز و انتشار واقعی +۱ روز؛ استثناهای سند لحاظ می‌شوند']:guide[id]||[]).join('؛ '),unit:units[id]||'مقدار عامل',inFormula:true})),{id:'Y10',nameFa:'نرخ اسمی اوراق ۱۰ساله',description:'DGS10 از FRED؛ در فرمول از طریق شیب S = Y10 − Y2 و تغییر آن استفاده می‌شود.',unit:'٪',inFormula:false}];}
function factorContext(data,ids,start,end,snapshotId,options={}){
 const definitions=catalogue(data);if(!Array.isArray(ids)||ids.length>definitions.length||ids.some(id=>!definitions.some(d=>d.id===id)))throw Error('INVALID_FACTORS');
 const engine=options.engine||new core.Engine(data,{excludeFlagged:!!options.excludeFlagged}),last=end<data.referenceDate?end:data.referenceDate,technical=!engine.technical&&ids.some(id=>['IK','IM'].includes(id))&&data.v22Inputs?new(require('./gold-v22.cjs').Inputs)(data):null;
 return {snapshotId,sourceAsOfDate:data.asOfDate,purpose:'observed_feature_values_at_origin',start,end,series:definitions.filter(d=>ids.includes(d.id)).map(d=>{const rows=['Y2','Y10'].includes(d.id)?data.series[d.id==='Y2'?'DGS2':'DGS10'].filter(r=>r[0]>=start&&r[0]<=last&&Number.isFinite(r[1])):engine.history.filter(r=>r.date>=start&&r.date<=last).map(r=>[r.date,technical&&['IK','IM'].includes(d.id)?technical.at(r.date)[d.id==='IK'?'daily':'monthly'].value:r.values[data.featureIds.indexOf(d.id)]??null]);return {...d,points:rows,observations:rows.filter(r=>Number.isFinite(r[1])).length,observedThrough:rows.filter(r=>Number.isFinite(r[1])).at(-1)?.[0]||null};})};
}
module.exports={resolve,dataset,selectReport,catalogue,factorContext};
