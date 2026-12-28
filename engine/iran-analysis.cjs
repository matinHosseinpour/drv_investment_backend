'use strict';
const {month,ratio,growth,amount,round,toman}=require('./iran-reports.cjs');

// Inputs keep the reported million rials. Only the channel presentation rounds before annualizing.
function analyze(rows,quotes=[]){
 function series(kind){
  const latest=new Map();
  for(const row of rows.filter(r=>r.kind===kind).sort((a,b)=>a.published.localeCompare(b.published)||a.id-b.id)){
   const old=latest.get(row.date);
   if(!old||!row.provisional||old.provisional)latest.set(row.date,row);
  }
  return [...latest.values()].sort((a,b)=>b.date.localeCompare(a.date));
 }
 const sales=series('sales'),profits=series('IncomeStatement'),balances=series('BalanceSheet'),dividends=series('dividend'),
  portfolios=series('portfolio'),cash=series('CashFlow'),s=sales[0],p=profits[0],b=balances[0],port=portfolios[0];
 const monthly=sales.map(r=>{
  const previous=n=>sales.find(v=>month(v.date)===month(r.date)-n&&v.table===r.table);
  const annual=previous(r.months);
  const priorMonths=sales.filter(v=>v.table===r.table&&month(v.yearEnd)===month(r.yearEnd)-12);
  const summed=priorMonths.length===12&&new Set(priorMonths.map(v=>v.months)).size===12?priorMonths.reduce((a,v)=>a+v.current,0):null;
  const reported=annual?.months===12&&month(annual.yearEnd)===month(r.yearEnd)-12?annual.cumulative:r.previousYear;
  const base=summed??reported;
  const annualized=r.months===12?amount(r.cumulative):round(amount(r.cumulative)*12/r.months);
  return {...r,amount:amount(r.current),ytd:amount(r.cumulative),annualized,
   exactAnnual:toman(r.cumulative)*12/r.months,avg:round(toman(r.cumulative)/r.months),
   baseMethod:summed!=null?"sum":reported!=null?"reported":null,reported:amount(reported),lastYear:amount(base),annualAvg:base==null?null:round(toman(base)/12),
   realization:ratio(r.cumulative,base,100),mom:growth(amount(r.current),amount(previous(1)?.current)),yoy:growth(amount(r.current),amount(previous(12)?.current)),
   exactMom:growth(r.current,previous(1)?.current),exactYoy:growth(r.current,previous(12)?.current),
   ytdGrowth:growth(r.cumulative,r.priorYtd??previous(12)?.cumulative),
   exportPct:ratio(r.components.exports?.cumulative,r.cumulative,100)};
 });
 const quarters=profits.filter(v=>[3,6,9,12].includes(v.months)).map(v=>{
  const prev=profits.find(r=>r.yearEnd===v.yearEnd&&r.months===v.months-3&&month(v.date)-month(r.date)===3);
  const diff=k=>v[k]==null?null:v.months===3?v[k]:prev?.[k]!=null?v[k]-prev[k]:null;
  const revenue=diff('revenue'),operating=diff('operating'),net=diff('net');
  return {date:v.date,revenue,operating,net,margin:ratio(operating,revenue,100),id:v.id,baseId:prev?.id};
 });
 const latest=monthly[0],q=quotes[0],cap=q?.cap??null;
 const based=p&&s&&!s.special&&p.yearEnd===s.yearEnd&&p.date<=s.date;
 const margin=ratio(p?.net,p?.revenue),forecast=based&&margin!=null?latest.annualized*margin:null;
 const payoutHistory=dividends.filter(r=>r.payout!=null).slice(0,3);
 const payout=payoutHistory.length?payoutHistory.reduce((a,r)=>a+r.payout,0)/payoutHistory.length:null;
 const expectedDividend=forecast>0&&payout!=null?forecast*payout/100:null;
 const nav=port?.market!=null&&port.cost!=null&&b?.equity!=null&&b.date<=port.date?b.equity+port.market-port.cost:null;
 function ttm(k){
  if(p?.[k]==null)return null;
  if(p.months===12)return p[k];
  return p.annual[k]!=null&&p.prior[k]!=null?p.annual[k]+p[k]-p.prior[k]:null;
 }
 const aligned=p&&b&&p.id===b.id;
 function days(stock,base){
  if(!aligned||b[stock]==null||b.annual[stock]==null||!p[base])return null;
  return ((b[stock]+b.annual[stock])/2)*p.months*30/Math.abs(p[base]);
 }
 const stats={margin:margin==null?null:margin*100,forecast,payout,expectedDividend,nav,
  cap,pe:ratio(cap,ttm('net')),ps:ratio(cap,ttm('revenue')),pa:ratio(cap,b?.assets),pb:ratio(cap,b?.equity),
  forwardPE:ratio(toman(cap),forecast),forwardPS:s&&!s.special?ratio(toman(cap),latest.annualized):null,
  forwardPD:ratio(toman(cap),expectedDividend),pnav:ratio(cap,nav,100),inventoryDays:days('inventory','cost'),
  collectionDays:days('receivable','revenue'),receivablePct:ratio(b?.receivable,b?.assets,100),
  ttmNet:ttm('net'),ttmRevenue:ttm('revenue')};
 return {monthly,quarters,profits,balances,cash,dividends,portfolios,stats,quotes,
  provisional:rows.some(r=>r.provisional)||quotes.some(q=>q.provisional),
  revisions:rows.filter(r=>rows.some(v=>v!==r&&v.kind===r.kind&&v.date===r.date))};
}
module.exports={analyze};
