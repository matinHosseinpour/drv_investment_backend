// Independent, explicitly labelled baseline; never fed into the main formula.
'use strict';
const {addDays,addMonths}=require('./gold-ridge-engine.js'),DAY=86400000;
const epoch=date=>Date.parse(date+'T00:00:00Z')/DAY;
function fit(rows){const sample=rows.slice(-60);if(sample.length<24)return null;const t=epoch(sample.at(-1)[0]),xs=sample.map(p=>epoch(p[0])-t),mx=xs.reduce((a,b)=>a+b,0)/xs.length,my=sample.reduce((s,p)=>s+p[1],0)/sample.length;let xy=0,xx=0;for(let i=0;i<sample.length;i++){xy+=(xs[i]-mx)*(sample[i][1]-my);xx+=(xs[i]-mx)**2;}if(!xx)return null;const slope=xy/xx;return date=>my+slope*(epoch(date)-t-mx);}
function forecast(series,today){
 const end=addMonths(today,5),rows=[...new Map((series.points||[]).filter(p=>/^\d{4}-\d{2}-\d{2}$/.test(p[0])&&p[0]<=today&&Number.isFinite(p[1])).map(p=>[p[0],p])).values()].sort((a,b)=>a[0].localeCompare(b[0])),intervals=rows.slice(1).map((p,i)=>epoch(p[0])-epoch(rows[i][0])).sort((a,b)=>a-b),cadence=intervals[Math.floor(intervals.length/2)]||1,last=rows.at(-1)?.[0]||null,predict=fit(rows),stale=!last||epoch(today)-epoch(last)>Math.max(90,3*cadence),positive=rows.every(p=>p[1]>=0),errors=[];
 let month='';for(let i=24;i<rows.length;i++){const origin=rows[i-1][0];if(origin.slice(0,7)===month)continue;month=origin.slice(0,7);const target=addMonths(origin,5),actual=rows.find(p=>p[0]>=target);if(!actual||epoch(actual[0])-epoch(target)>Math.max(7,2*cadence))continue;const historical=fit(rows.slice(0,i)),value=historical?.(actual[0]);if(Number.isFinite(value))errors.push(Math.abs(actual[1]-value));}
 const mae=errors.length>=12?errors.reduce((a,b)=>a+b,0)/errors.length:null,points=[];for(let date=addDays(today,1);date<=end;date=addDays(date,1)){let value=!stale&&predict?predict(date):null;if(!Number.isFinite(value)||positive&&value<0)value=null;points.push({date,value,lower:value!==null&&mae!==null?value-mae:null,upper:value!==null&&mae!==null?value+mae:null});}
 return {id:series.id,originDate:today,end,sourceDate:last,status:stale?'stale':predict?'ready':'insufficient_history',method:'rolling_ols_60',methodLabel:'روند خطی 60 مشاهدهٔ گذشته؛ مستقل از فرمول قیمت',trainingObservations:Math.min(60,rows.length),errorSummary:{count:errors.length,mae,unit:series.unit,horizonMonths:5},points};
}
function contextForecast(context,today){return {...context,series:context.series.map(s=>({...s,forecast:forecast(s,today)}))};}
module.exports={forecast,contextForecast};
