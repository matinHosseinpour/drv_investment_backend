// A positive allowlist prevents model inputs/coefficients leaking to forecast viewers.
const pick=(value,keys)=>Object.fromEntries(keys.filter(k=>value?.[k]!==undefined).map(k=>[k,value[k]]));
function forecastReport(r){
 const clean={...pick(r,['schemaVersion','actual','originGold','priceTimeline','sourceAsOfDate','latestObservedGold','latestGold','calculatedAtUTC','predictionIntervalPolicy','forecastErrorSummary','metrics','counts','commonEvaluatedOrigins']),settings:pick(r.settings,['start','end','targetDate','model','originDate']),modelSpecifications:(r.modelSpecifications||[]).map(m=>pick(m,['id','nameFa'])),selection:pick(r.selection,['modelId']),modelIds:r.modelIds};
 if(r.schemaVersion==='gold_fixed_origin_five_month_backtest_1'){
  Object.assign(clean.settings,pick(r.settings,['effectiveOriginDate']));
  clean.summary=Object.fromEntries(Object.entries(r.summary||{}).map(([id,summary])=>[id,pick(summary,['predictedDays','n','mape','mae','rmse','baselineMape','endpointPrediction','endpointActual','endpointErrorPct','predictedReturnPct','actualReturnPct','lastComparedDate'])]));
 }
 if(r.records)clean.records=r.records.map(row=>({...pick(row,['id','date','targetDate','originDate','sourceDate','kind','actual','horizonDays','trainingCutoff']),predictions:Object.fromEntries(Object.entries(row.predictions||{}).map(([id,p])=>[id,p?pick(p,['price','logReturn','simpleReturnPct','lower','upper','calibrationSamples','intervalStatus']):null]))}));
 if(r.horizons)clean.horizons=r.horizons.map(h=>({...pick(h,['id','label','targetDate','horizonDays']),points:h.points.map(p=>pick(p,['date','value','lower','upper','status','sourceDate'])),endpoint:pick(h.endpoint,['price','lower','upper','horizonDays','calibrationSamples'])}));
 return clean;
}
module.exports={forecastReport};
