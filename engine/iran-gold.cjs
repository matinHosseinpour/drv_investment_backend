// Iran Gold V1: exact physical parity. No fitted premium and no future observed inputs.
const {validDate,addDays}=require('./gold-ridge-engine.js');
const ID='IRAN_GOLD_V1',OUNCE_GRAMS=31.1034768,PURITY=18/24,MAX_AGE_DAYS=3;
const positive=v=>Number.isFinite(v)&&v>0;
function price(goldUsd,usdIrr){return positive(goldUsd)&&positive(usdIrr)?PURITY*goldUsd*usdIrr/OUNCE_GRAMS:null;}
function observations(rows){return [...new Map((rows||[]).flatMap(r=>{const date=Array.isArray(r)?r[0]:r.date,value=Array.isArray(r)?r[1]:r.close??r.value;return validDate(date)&&positive(value)?[[date,{...(!Array.isArray(r)?r:{}),date,close:value}]]:[];})).values()].sort((a,b)=>a.date.localeCompare(b.date));}
function metrics(rows){const n=rows.length;if(!n)return {count:0,mae:null,mape:null,biasPct:null,firstTargetDate:null,lastTargetDate:null};return {count:n,mae:rows.reduce((s,r)=>s+Math.abs(r.price-r.actual),0)/n,mape:100*rows.reduce((s,r)=>s+Math.abs(r.price/r.actual-1),0)/n,biasPct:100*rows.reduce((s,r)=>s+r.price/r.actual-1,0)/n,firstTargetDate:rows[0].date,lastTargetDate:rows.at(-1).date};}
function historical({actual,gold,usd,start='2000-01-01',end,today=end}){
 if(!validDate(start)||!validDate(end)||start>end||start<'2000-01-01'||end>today)throw Error('INVALID_IRAN_GOLD_RANGE');
 const g=observations(gold),d=observations(usd),a=new Map(observations(actual).map(r=>[r.date,r])),records=[],evaluated=[];let gi=-1,di=-1;
 // A new origin for EVERY target day, including the first day of the range.
 // Warm-up observations before start are eligible; target-day quotes never are.
 for(let date=start;date<=end;date=addDays(date,1)){
  while(gi+1<g.length&&g[gi+1].date<date)gi++;
  while(di+1<d.length&&d[di+1].date<date)di++;
  const G=g[gi],D=d[di],originDate=addDays(date,-1),valid=r=>r&&Date.parse(date)-Date.parse(r.date)<=MAX_AGE_DAYS*86400000,value=valid(G)&&valid(D)?price(G.close,D.close):null,target=a.get(date);
  records.push({date,targetDate:date,originDate,kind:'strict_prior_input',actual:target?.close??null,predictions:{[ID]:value===null?null:{price:value}},inputDates:{gold:valid(G)?G.date:null,usd:valid(D)?D.date:null},status:value===null?'missing_prior_input':'reconstructed_prior_date',provisional:!!target?.provisional||date===today});
  if(value!==null&&target&&!target.provisional&&date<today)evaluated.push({date,price:value,actual:target.close});
 }
 return {modelIds:[ID],settings:{start,end,originMode:'daily_rolling',maximumInputAgeDays:MAX_AGE_DAYS},records,summary:{[ID]:metrics(evaluated)}};
}
function future({gold,usd,goldModel,usdModel,today,end}){
 if(!validDate(today)||!validDate(end)||end<today)throw Error('INVALID_IRAN_GOLD_RANGE');
 const map=rows=>new Map((rows||[]).map(r=>[r.targetDate||r.date,r])),g=map(gold),d=map(usd),records=[];
 for(let date=addDays(today,1);date<=end;date=addDays(date,1)){
  const G=g.get(date),D=d.get(date),eligible=r=>r&&validDate(r.originDate)&&r.originDate<=today&&r.originDate<date,gp=eligible(G)?G.predictions?.[goldModel]?.price:null,dp=eligible(D)?D.predictions?.[usdModel]?.price:null,value=price(gp,dp);
  records.push({date,targetDate:date,originDate:today,kind:'conditional_input_forecasts',actual:null,predictions:{[ID]:value===null?null:{price:value}},inputOrigins:{gold:eligible(G)?G.originDate:null,usd:eligible(D)?D.originDate:null},status:value===null?'missing_input_forecast':'conditional_projection'});
 }
 return records;
}
module.exports={ID,OUNCE_GRAMS,PURITY,MAX_AGE_DAYS,price,observations,historical,future,metrics};
