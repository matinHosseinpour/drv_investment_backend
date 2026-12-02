'use strict';
const spec=require('./v22-specification.json');
const {addDays,addMonths,asof,validDate}=require('./gold-ridge-engine.js');
const DAY=86400000,age=(a,b)=>(Date.parse(a)-Date.parse(b))/DAY,finite=Number.isFinite;
const period=(m,k)=>addMonths(m+'-01',k).slice(0,7);
function validCandle(r){return Array.isArray(r)&&validDate(r[0])&&![0,6].includes(new Date(r[0]+'T00:00:00Z').getUTCDay())&&r.slice(1,5).length===4&&r.slice(1,5).every(v=>finite(v)&&v>0)&&r[2]>r[3]&&r[1]>=r[3]&&r[1]<=r[2]&&r[4]>=r[3]&&r[4]<=r[2];}
function candles(rows,cutoff){return [...new Map((rows||[]).filter(r=>validCandle(r)&&r[0]<=cutoff).map(r=>[r[0],r.slice(0,5)])).values()].sort((a,b)=>a[0].localeCompare(b[0]));}
function monthlyCandles(rows,cutoff){
 const groups=new Map();for(const r of rows){const m=r[0].slice(0,7);if(m>=cutoff.slice(0,7))continue;if(!groups.has(m))groups.set(m,[]);groups.get(m).push(r);}
 const out=new Map();for(const [m,rs] of groups){const end=addDays(addMonths(m+'-01',1),-1);if(rs.length<10||age(rs[0][0],m+'-01')>7||age(end,rs.at(-1)[0])>7)continue;out.set(m,{period:m,high:Math.max(...rs.map(r=>r[2])),low:Math.min(...rs.map(r=>r[3])),close:rs.at(-1)[4],lastDate:rs.at(-1)[0],observations:rs.length});}return out;
}
function midMonth(months,m,n){const rs=Array.from({length:n},(_,i)=>months.get(period(m,-i)));return rs.every(Boolean)?(Math.max(...rs.map(r=>r.high))+Math.min(...rs.map(r=>r.low)))/2:null;}
function cloud(months,m){
 const required=Array.from({length:78},(_,i)=>months.get(period(m,-i)));if(!required.every(Boolean))return {period:m,value:null,reason:'missing_78_complete_months'};
 const current=months.get(m),old=months.get(period(m,-26)),T=midMonth(months,m,9),K=midMonth(months,m,26),lag=period(m,-26),A=(midMonth(months,lag,9)+midMonth(months,lag,26))/2,B=midMonth(months,lag,52),upper=Math.max(A,B),lower=Math.min(A,B),G=Math.max(0,100*Math.log(current.close/upper))+Math.min(0,100*Math.log(current.close/lower));
 const bullish=G>0&&T>K&&A>B&&current.close>old.close,bearish=G<0&&T<K&&A<B&&current.close<old.close;
 return {period:m,value:bullish||bearish?G:0,T,K,A,B,upper,lower,G,bullish,bearish,close:current.close,comparisonClose:old.close,lastCandleDate:current.lastDate,reason:null};
}
function cotAvailability(row){
 let date=addDays(row.reportDate,10);const explicit=spec.cotExceptionalReleases[row.reportDate];
 // The stored availability date is also a lower bound for reports seen live.
 const known=explicit||row.releaseDate||row.actualReleaseDate||(row.publicationBasis?.startsWith('official')?row.availableDate:null);
 if(known&&addDays(known,1)>date)date=addDays(known,1);
 if(row.reportDate>=spec.cotFloor.from&&row.reportDate<=spec.cotFloor.through&&date<spec.cotFloor.availableDate)date=spec.cotFloor.availableDate;
 if(row.publicationBasis==='first_seen_at_ingestion'&&row.availableDate>date)date=row.availableDate;
 return date;
}
class Inputs{
 constructor(data){
  this.candles=candles(data.v22Inputs?.goldOhlc,addDays(data.referenceDate,-1));this.daily=[];
  for(let i=25;i<this.candles.length;i++){const rs=this.candles.slice(i-25,i+1),r=rs.at(-1),K=(Math.max(...rs.map(x=>x[2]))+Math.min(...rs.map(x=>x[3])))/2;this.daily.push({date:r[0],value:100*Math.log(r[4]/K),close:r[4],kijun:K,windowStart:rs[0][0],observations:26});}
  this.dailySeries=this.daily.map(r=>[r.date,r.value]);this.dailyMap=new Map(this.daily.map(r=>[r.date,r]));this.months=monthlyCandles(this.candles,data.referenceDate);this.clouds=new Map([...this.months.keys()].map(m=>[m,cloud(this.months,m)]));
  this.cot=(data.v20Inputs?.cot||[]).map(r=>({...r,date:cotAvailability(r),availableDate:cotAvailability(r)})).filter(r=>r.date<=data.referenceDate).sort((a,b)=>a.date.localeCompare(b.date)||a.reportDate.localeCompare(b.reportDate));
  const cpi=new Map(data.series.CPIAUCNS||[]);this.inflation=[...cpi].sort((a,b)=>a[0].localeCompare(b[0])).flatMap(([m,value])=>{const before=cpi.get(period(m,-12));return value>0&&before>0?[{date:m+'-01',period:m,value:100*Math.log(value/before),current:value,previous:before,previousPeriod:period(m,-12),vintage:'retrieved_revised_archive'}]:[];});
 }
 at(date){const cutoff=addDays(date,-1),d=asof(this.dailySeries,cutoff,7),daily=d?this.dailyMap.get(d.date):null,m=period(date.slice(0,7),-1);return {daily:daily||{value:null,reason:'missing_or_stale_prior_daily_candles'},monthly:this.clouds.get(m)||{period:m,value:null,reason:'missing_completed_month'}};}
 cotAt(date){let out=null;for(const r of this.cot){if(r.date>date)break;out=r;}return out?{...out,projected:false}:null;}
 inflationAt(date){const requested=period(date.slice(0,7),-2);let out=null;for(const r of this.inflation){if(r.period>requested)break;out=r;}return out?{...out,requestedPeriod:requested,fallback:out.period!==requested,projected:false}:null;}
}
function upgrade(data,supplement){
 if(data.v22Revision===spec.revision)return data;
 const old=structuredClone(data),merge=(a,b)=>[...new Map([...a,...b].map(r=>[r[0],r])).values()].sort((a,b)=>a[0].localeCompare(b[0]));
 old.modelArchive=(old.modelArchive||old.models).filter(m=>m.id!=='V22').map(m=>({...m,featureProfile:m.featureProfile||'legacy'}));old.models=[structuredClone(spec.model)];old.featureProfile='v22';old.featureIds=[...spec.model.featureIds];old.featureCounts={...old.featureCounts,V22:25};old.v22Revision=spec.revision;old.coefficientReferenceDate=spec.model.coefficientReferenceDate;
 old.v22Inputs={...(old.v22Inputs||{}),goldOhlc:candles(merge(supplement.goldOhlc||[],old.v22Inputs?.goldOhlc||[]),addDays(old.referenceDate,-1))};
 old.series.CPIAUCNS=merge(supplement.cpiMonthly||[],old.series.CPIAUCNS||[]).filter(r=>r[0]<old.referenceDate.slice(0,7));
 old.v22Specification=structuredClone(spec);old.limitationsFa=[...spec.implementationDifferencesFa,...old.limitationsFa];old.policy.v22={featureCount:25,profile:'v22',dailyCandleMaximumAgeDays:7,monthlyMinimumValidCandles:10,monthlyBoundaryMaximumGapDays:7,monthlyCloudMinimumConsecutiveMonths:78,cotMinimumLagDays:10,cpiVintage:'retrieved_revised_archive',cpiFallback:'last_valid_annual_log_inflation_at_or_before_m_minus_2',premiumMinimumMatchedDays:10};
 for(const [key,rows] of [['gold_ohlc_daily',old.v22Inputs.goldOhlc],['CPIAUCNS',old.series.CPIAUCNS]])old.coverage[key]={rows:rows.length,first:rows[0]?.[0]||null,last:rows.at(-1)?.[0]||null};
 old.sources=[...old.sources,{...spec.sourceDocument,role:'user_formula_document'},...(supplement.sources||[]).map(s=>({...s,role:'v22_operational_input'}))];return old;
}
module.exports={Inputs,upgrade,validCandle,candles,monthlyCandles,midMonth,cloud,cotAvailability,spec};
