// Retrospective display statistics only. Inputs are already causally eligible predictions.
function absoluteErrorSummary(rows,asOfDate,unit){
 const eligible=rows.filter(r=>typeof r.targetDate==='string'&&r.targetDate<=asOfDate&&Number.isFinite(r.actual)&&r.actual>0&&Number.isFinite(r.prediction)&&r.prediction>0),dates=eligible.map(r=>r.targetDate).sort();
 return {method:'all_historical_absolute_price_errors_v1',unit,count:eligible.length,mae:eligible.length?eligible.reduce((sum,r)=>sum+Math.abs(r.actual-r.prediction),0)/eligible.length:null,firstTargetDate:dates[0]||null,lastTargetDate:dates.at(-1)||null,asOfDate,status:eligible.length?'available':'no_realized_predictions'};
}
module.exports={absoluteErrorSummary};
