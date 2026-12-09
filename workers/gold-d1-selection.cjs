'use strict';
const {parentPort,workerData}=require('node:worker_threads');
const fs=require('node:fs');
const {build,liveInput}=require('../engine/gold-d1-archive.cjs');
try{
 const input=JSON.parse(fs.readFileSync(workerData.input,'utf8'));
 if(input.sourceId!==workerData.sourceId)throw Error('D1_SOURCE_CHANGED');
 const replay={...input,issued:workerData.issued||[],selectedFeatureIds:workerData.featureIds};
 const forecast=workerData.settlementOnly
  ? {...replay,nextSessionDate:null,nextSessionBasis:null}
  : liveInput(replay,new Date(workerData.now));
 const archive=build(forecast,{includeFactors:false});
 parentPort.postMessage({archive:{...archive,sourceId:input.sourceId,profile:'online_reconstruction',calculatedAt:workerData.now}});
}catch(error){parentPort.postMessage({error:error.message==='NO_D1_FORECASTS'?'D1_SELECTION_UNAVAILABLE':'D1_SELECTION_FAILED'});}
