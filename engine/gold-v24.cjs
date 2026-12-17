'use strict';
// GPP-V24.0-8F. All returns, slopes and contributions are in decimal log units.
const {addDays,addMonths,asof,validDate}=require('./gold-ridge-engine.js');
const {solve}=require('./gold-models-engine.js');
const ID='GPP-V24.0-8F', FEATURES=['Y2','S','U','V','C','K','B','J'];
const DEFAULTS=['1D','5D','1M','2M','3M'];
const ALL=[...Array.from({length:63},(_,i)=>(i+1)+'D'),'1M','2M','3M'];
const START='2004-12-01', TRAIN='2007-02-01', MIN_ROWS=1000, MIN_SCORES=504, WINDOW=1260;
const DAY=86400000, finite=Number.isFinite, positive=x=>finite(x)&&x>0;
const weekday=d=>new Date(d).getUTCDay();
const isWeekday=d=>weekday(d)>0&&weekday(d)<6;
const holiday=d=>['01-01','12-25'].includes(d.slice(5));
const distance=(a,b)=>(Date.parse(a)-Date.parse(b))/DAY;
const shiftWeekdays=(date,k)=>addDays(date,k+2*Math.floor((weekday(date)-1+k)/5));
function anniversary(date,h){
 const day=addMonths(date,parseInt(h,10));
 return isWeekday(day)?day:addDays(day,weekday(day)===6?2:1);
}
// January is a calendar covariate. Count weekday holidays even if no bar will exist.
function january(date,h){
 const end=h.endsWith('D')?shiftWeekdays(date,parseInt(h,10)):anniversary(date,h);
 const jan=end.slice(0,4)+'-01';
 if(date.slice(0,7)>jan)return 0;
 const from=date.slice(0,7)===jan?Number(date.slice(8))+1:1;
 const to=end.slice(0,7)===jan?Number(end.slice(8)):31;
 const first=weekday(jan+'-01');
 let count=0;
 for(let d=from;d<=to;d++){
  const day=(first+d-1)%7;
  if(day!==0&&day!==6)count++;
 }
 return count;
}
function projectedDates(origin){
 const result={};let date=origin;
 for(let k=1;k<=63;k++){
  do{date=shiftWeekdays(date,1);}while(holiday(date));
  result[k+'D']=date;
 }
 for(const h of ['1M','2M','3M']){
  date=anniversary(origin,h);
  while(holiday(date))date=shiftWeekdays(date,1);
  result[h]=date;
 }
 return result;
}
function checkSeries(rows,valid,name){
 let prev='';
 for(const row of rows){
  if(!validDate(row[0])||row[0]<=prev||!valid(row))throw Error('V24_INVALID_'+name+':'+row[0]);
  prev=row[0];
 }
}
// The shared market archive also has non-session labels. Exclude them here,
// before passing the dedicated, final-only weekday series to the strict engine.
function sessionCloses(data,through=data.asOfDate,excludeFlagged=false){
 const flagged=new Set(excludeFlagged?data.goldFlaggedDates:[]);
 return data.gold.filter(([d])=>d>=START&&d<=through&&isWeekday(d)&&!holiday(d)&&!flagged.has(d));
}
function snapshot(data,through=data.asOfDate,excludeFlagged=false){
 if(!Array.isArray(data.gold))throw Error('V24_MISSING_GOLD');
 for(const key of ['DGS2','DGS10','EXCHUS']){
  if(!Array.isArray(data.series?.[key]))throw Error('V24_MISSING_'+key);
 }
 const gold=sessionCloses(data,through,excludeFlagged);
 const series=data.series;
 const daily=key=>{
  const rows=series[key].filter(([d])=>d<=through);
  checkSeries(rows,r=>r[1]===null||finite(r[1]),key);
  return rows.filter(r=>finite(r[1]));
 };
 const tens=new Map(daily('DGS10'));
 const rates=daily('DGS2').filter(([d])=>tens.has(d)).map(([d,v])=>[d,v,tens.get(d)]);
 const fx=series.EXCHUS.filter(([m,v])=>m.slice(0,7)<=through.slice(0,7)&&v!==null)
  .map(([m,v])=>[m.length===7?m+'-01':m,v]);
 return {gold,rates,fx};
}
function prepare({gold,rates,fx},asOf){
 checkSeries(gold,([d,p,final])=>isWeekday(d)&&positive(p)&&(final===undefined||final===true||final===1),'GOLD');
 checkSeries(rates,([,a,b])=>finite(a)&&finite(b),'RATES');
 checkSeries(fx,([d,v])=>d.endsWith('-01')&&positive(v),'EXCHUS');
 const closes=gold.filter(([date])=>!holiday(date));
 if(closes.length<1654)throw Error('V24_SHORT_HISTORY');
 if(asOf!==undefined&&closes.at(-1)[0]!==asOf)throw Error('V24_AS_OF_MISMATCH');
 const yuan=new Map(fx),joint=new Map(rates.map(([d,a,b])=>[d,b-a]));
 const rho=2**(-1/21),decay=2**(-1/63),squares=[];
 let carry=0,weighted=0,weight=0,rolling=0,started=false;
 const rows=closes.map(([date,p],i)=>{
  if(i&&distance(date,closes[i-1][0])>7)throw Error('V24_SESSION_GAP:'+date);
  const six=asof(closes,addMonths(date,-6),7);
  const excess=six?Math.max(0,Math.log(p/six.value)-0.2306209763211177):0;
  carry=Math.max(excess,carry*decay);
  const window=closes.slice(Math.max(0,i-25),i+1).map(r=>r[1]);
  const b=i<25?null:Math.log(2*p/(Math.min(...window)+Math.max(...window)));
  if(i){
   const square=Math.log(p/closes[i-1][1])**2;
   weighted=rho*weighted+square;weight=rho*weight+1;
   squares.push(square);rolling+=square;
   if(i>252)rolling-=squares[i-253];
  }
  const vol=i<252?null:Math.max(1e-8,Math.sqrt(.5*weighted/weight+Math.max(0,rolling)/504));
  const u=shiftWeekdays(date,-2),w=addMonths(u,-3),month=addMonths(date.slice(0,7)+'-01',-2);
  const now=asof(rates,u,7),before=asof(rates,w,7),fxValue=yuan.get(month);
  if(!now||!before||!positive(fxValue)){
   if(started)throw Error('V24_MISSING_'+(!now||!before?'JOINT_RATE':'EXCHUS')+':'+date);
   return {date,p,x:null,vol};
  }
  started=true;
  const slope=joint.get(now.date);
  const x=b===null?null:[now.value,slope,now.value-before.value,slope-joint.get(before.date),Math.log(fxValue/7),carry,b];
  return {date,p,x,vol,basis:{cutoff:u,previousCutoff:w,rates:now.date,previousRates:before.date,fx:month,sixMonth:six?.date??null}};
 });
 if(!started)throw Error('V24_NO_MACRO_HISTORY');
 return rows;
}

// Online centered cross-products give an expanding sample without subtracting
// near-equal sums of squares. Nothing is clipped in the training matrix.
class Moments{
 constructor(k){
  this.n=0;this.intercept=0;
  this.means=Array(k).fill(0);this.xy=Array(k).fill(0);
  this.xx=Array.from({length:k},()=>Array(k).fill(0));
 }
 add(x,y,origin,target){
  const n=++this.n,dx=x.map((v,j)=>v-this.means[j]);
  this.intercept+=(y-this.intercept)/n;
  for(let j=0;j<x.length;j++)this.means[j]+=dx[j]/n;
  for(let j=0;j<x.length;j++){
   this.xy[j]+=dx[j]*(y-this.intercept);
   for(let k=0;k<x.length;k++)this.xx[j][k]+=dx[j]*(x[k]-this.means[k]);
  }
  if(n===1)this.first=origin;
  this.last=origin;this.maxTargetDate=target;
 }
 fit(){
  const {n,means,xx,xy,intercept}=this;
  if(n<MIN_ROWS)return null;
  const scales=means.map((_,j)=>Math.sqrt(Math.max(0,xx[j][j]/n))).map(s=>s<=1e-10?1:s);
  const matrix=xx.map((row,j)=>row.map((v,k)=>v/n/scales[j]/scales[k]+(j===k ? .25 : 0)));
  const coef=solve(matrix,xy.map((v,j)=>v/n/scales[j]));
  return {n,means:[...means],scales,intercept,coef,firstTrainingOrigin:this.first,lastTrainingOrigin:this.last,maxTargetDate:this.maxTargetDate};
 }
}
function predict(p,x,fit){
 const z=x.map((v,j)=>Math.max(-4,Math.min(4,(v-fit.means[j])/fit.scales[j])));
 const contributions=z.map((v,j)=>v*fit.coef[j]);
 const logReturn=contributions.reduce((sum,c)=>sum+c,fit.intercept);
 const price=p*Math.exp(logReturn);
 if(!positive(price))throw Error('V24_INVALID_PREDICTION');
 return {price,logReturn,simpleReturnPct:100*Math.expm1(logReturn),z,contributions};
}
function bounds(price,vol,q){
 return [price*Math.exp(-vol*q),price*Math.exp(vol*q)];
}
function calibrate(scores,price,vol){
 const recent=scores.slice(-WINDOW),n=recent.length;
 if(n<MIN_SCORES||!positive(vol))return null;
 const sorted=recent.map(r=>r.score).sort((a,b)=>a-b);
 const q80=sorted[Math.ceil((n-1)*.8)],q95=sorted[Math.ceil((n-1)*.95)];
 return {n,q80,q95,vol,firstOrigin:recent[0].origin,lastOrigin:recent.at(-1).origin,
  lastOutcomeDate:recent.at(-1).target,band80:bounds(price,vol,q80),band95:bounds(price,vol,q95)};
}
// One pass per horizon. Training advances only at month boundaries, scores
// advance at each close. The outcome of the current issue is never needed.
function replay(rows,h,features=FEATURES,want=(_,i)=>i===rows.length-1){
 if(!ALL.includes(h))throw Error('V24_INVALID_HORIZON');
 const indices=features.map(id=>FEATURES.indexOf(id)),stats=new Moments(indices.length);
 const points=[],labels=[],pending=[],scores=[];
 let fit,month,trained=0,matured=0,j=0;
 const days=h.endsWith('D')?parseInt(h,10):0;
 for(let i=0;i<rows.length;i++){
  const row=rows[i],{date,p,vol}=row;
  if(!row.x||date<TRAIN)continue;
  const cutoff=date.slice(0,7)+'-01';
  if(month!==cutoff){
   month=cutoff;
   while(trained<labels.length&&labels[trained].target<cutoff){
    const l=labels[trained++];stats.add(l.x,l.y,l.origin,l.target);
   }
   fit=stats.fit();
  }
  while(matured<pending.length&&pending[matured].target<=date)scores.push(pending[matured++]);
  const x=indices.map(k=>k===7?january(date,h):row.x[k]);
  if(days)j=i+days;
  else{
   const anniversaryDate=addMonths(date,parseInt(h,10));
   while(j<rows.length&&rows[j].date<anniversaryDate)j++;
  }
  const outcome=rows[j],y=outcome?Math.log(outcome.p/p):null;
  if(outcome)labels.push({origin:date,target:outcome.date,x,y});
  if(!fit)continue;
  const prediction=predict(p,x,fit);
  if(!positive(vol))throw Error('V24_MISSING_VOLATILITY:'+date);
  if(outcome)pending.push({origin:date,target:outcome.date,score:Math.abs(y-prediction.logReturn)/vol});
  if(!want(row,i,outcome))continue;
  const calibration=calibrate(scores,prediction.price,vol);
  if(!calibration)continue;
  points.push({h,i,origin:date,p,x,cutoff,fit,prediction,calibration,target:outcome?.date??null,actual:outcome?.p??null});
 }
 return points;
}
function issue(rows,horizons=DEFAULTS,features=FEATURES){
 const forecasts={},dates=projectedDates(rows.at(-1).date);
 for(const h of horizons){
  const point=replay(rows,h,features)[0];
  if(!point)throw Error('V24_INSUFFICIENT_FIT_OR_SCORES:'+h);
  const {prediction,calibration,x,fit}=point;
  forecasts[h]={...point,target:dates[h],point:prediction.price,band80:calibration.band80,band95:calibration.band95,
   terms:features.map((id,j)=>({id,raw:x[j],mean:fit.means[j],scale:fit.scales[j],slope:fit.coef[j],z:prediction.z[j],contribution:prediction.contributions[j]}))};
 }
 return forecasts;
}
module.exports={ID,FEATURES,DEFAULTS,ALL,START,TRAIN,MIN_ROWS,MIN_SCORES,WINDOW,sessionCloses,snapshot,prepare,shiftWeekdays,january,projectedDates,Moments,predict,bounds,calibrate,replay,issue};
