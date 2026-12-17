const {parentPort,workerData}=require('node:worker_threads');const fs=require('node:fs');const path=require('node:path');
function publishedFactors(data, options) {
 const {market,id,origin,profile,exclude,asOf}=options;
 const start='2000-01-01';
 let context;
 if(market==='gold'){
  const selection=require('../engine/factor-selection.cjs');
  if(profile==='v24'||profile==='default'){
   const v24=require('../engine/gold-v24-report.cjs');
   context=v24.factorContext(data,v24.catalogue.map(f=>f.id),start,origin,id,exclude);
   return require('../engine/factor-forecast.cjs').contextForecast(context,origin);
  }
  if(profile==='legacy'&&data.modelArchive)data={...data,featureProfile:'legacy',models:data.modelArchive};
  if(profile==='v22'&&data.v22Revision)data={...data,featureProfile:'v22'};
  context=selection.factorContext(data,selection.catalogue(data).map(f=>f.id),start,origin,id,{excludeFlagged:exclude});
 }else if(market==='usd'){
  const usd=require('../engine/usd-models.cjs');
  context={snapshotId:id,...new usd.Engine(data).factorContext(usd.factors.map(f=>f.id),start,origin)};
 }else{
  if(data.sourceId!==id)throw Error('D1_FACTOR_INPUT_CHANGED');
  const catalogue=require('../engine/gold-d1-factors.cjs').catalogue();
  context=require('../engine/gold-d1-archive.cjs').factorContext(data,catalogue.map(f=>f.id),start,origin,new Date(asOf));
 }
 return require('../engine/factor-forecast.cjs').contextForecast(context,origin);
}
(async()=>{try{
if(workerData.type==='published-factors'){
 const result=publishedFactors(JSON.parse(fs.readFileSync(workerData.dataset,'utf8')),workerData.options);
 fs.mkdirSync(path.dirname(workerData.output),{recursive:true});
 fs.writeFileSync(workerData.output,JSON.stringify(result));parentPort.postMessage({type:'done'});return;
}
const original=JSON.parse(fs.readFileSync(workerData.dataset,'utf8'));
const factors=require('../engine/factor-selection.cjs'),v24=require('../engine/gold-v24-report.cjs');
const {options,type,output}=workerData;
const requested=options.featureIds??[...(original.modelArchive||[]),...original.models].find(m=>m.id===options.model)?.featureIds;
const explicitLegacy=options.model&&[...(original.modelArchive||[]),...original.models].some(m=>m.id===options.model);
const selection=explicitLegacy?factors.resolve(original,requested):v24.resolve(original,requested);
if(selection.model.featureProfile==='v24'){
 const report=v24.build(original,type,options,selection,progress=>parentPort.postMessage({type:'progress',progress}));
 fs.mkdirSync(path.dirname(output),{recursive:true});
 fs.writeFileSync(output+'.tmp',JSON.stringify(report));fs.renameSync(output+'.tmp',output);
 parentPort.postMessage({type:'done'});return;
}
const data=factors.dataset(original,selection);
if(type==='horizons')options.model=selection.model.id;
const engine=workerData.type==='horizons'?new(require('../engine/gold-horizon-forecast.cjs').Engine)(data,{excludeFlagged:!!workerData.options.excludeFlagged}):workerData.type==='backtest'?new(require('../engine/gold-fixed-origin-engine.js').Engine)(data,{excludeFlagged:!!workerData.options.excludeFlagged}):workerData.type==='revision'?new(require('../engine/gold-target-revision-engine.js').Engine)(data,{excludeFlagged:!!workerData.options.excludeFlagged}):new(require('../engine/gold-models-engine.js').Engine)(data,{excludeFlagged:!!workerData.options.excludeFlagged});
const report=['revision','backtest','horizons'].includes(workerData.type)?await engine.run(workerData.options,{onProgress:p=>{if(p.completed%5===0||p.completed===p.total)parentPort.postMessage({type:'progress',progress:p});}}):engine.run(workerData.options);
const result=workerData.type==='horizons'?{...report,sources:data.sources,trainingPolicies:data.policy}:workerData.type==='backtest'?{...report,modelSpecifications:require('../engine/gold-fixed-origin-engine.js').specifications(data),featureIds:data.featureIds,sources:data.sources,trainingPolicies:data.policy}:{...report,modelSpecifications:data.models,featureIds:data.featureIds,sources:data.sources,silverSource:data.silverSource,documentExample:data.documentExample,documentEvaluation:data.documentEvaluation,v17Specification:data.v17Specification,v20Specification:data.v20Specification,v22Specification:data.v22Specification,v20Inputs:data.v20Inputs,shanghaiPremium:data.shanghaiPremium,trainingPolicies:data.policy};
const selected=selection?factors.selectReport(result,selection):result;require('../engine/forecast-intervals.cjs').enrich(original,selected,engine);
fs.mkdirSync(path.dirname(workerData.output),{recursive:true});fs.writeFileSync(workerData.output+'.tmp',JSON.stringify(selected));fs.renameSync(workerData.output+'.tmp',workerData.output);parentPort.postMessage({type:'done'});
}catch(error){parentPort.postMessage({type:'error',error:error.message});process.exitCode=1;}})();
