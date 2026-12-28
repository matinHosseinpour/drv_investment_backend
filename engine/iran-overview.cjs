'use strict';
const {key,number,month,ratio,growth,amount,toman,clean,validDate,round}=require('./iran-reports.cjs');

function trailing(p,field){
 if(!p||![3,6,9,12].includes(p.months)||!Number.isFinite(p[field])||month(p.yearEnd)-month(p.date)!==12-p.months)return null;
 if(p.months===12)return p[field];
 const prior=p.prior?.[field],annual=p.annual?.[field];
 return Number.isFinite(prior)&&Number.isFinite(annual)?annual+p[field]-prior:null;
}

// Never apply a later restatement to an earlier portfolio valuation.
function marketTrend(quotes,rows,yearEnd){
 const statements=rows.filter(r=>r.kind==='IncomeStatement'&&r.published)
  .sort((a,b)=>b.date.localeCompare(a.date)||Number(!!a.provisional)-Number(!!b.provisional)||b.published.localeCompare(a.published)||b.id-a.id);
 const groups=new Map(),offset=yearEnd?month(yearEnd):0;
 for(const q of quotes){
  const group=Math.ceil((month(q.date)-offset)/3);
  const old=groups.get(group);
  if(!old||q.date>old.date)groups.set(group,q);
 }
 return [...groups.values()].sort((a,b)=>a.date.localeCompare(b.date)).slice(-5).map(q=>{
  const p=statements.find(r=>r.date<=q.date&&r.published.slice(0,10)<=q.date);
  return {date:q.date,id:q.id,cap:q.cap,statementId:p?.id,statementDate:p?.date,statementUrl:p?.url,
   pe:ratio(q.cap,trailing(p,'net')),ps:ratio(q.cap,trailing(p,'revenue'))};
 });
}

// Comparative columns can stand in for a missing older filing, only when the
// period heading and the independently parsed totals agree.
function incomeSheet(p,grids){
 const row=p.addresses?.operating?.slice(1);
 if(!row||!Number.isFinite(p.operating))return null;
 const sheets=grids.filter(t=>t.cells.some(([a,v])=>a==='A'+row&&key(v)==='سودزیانعملیاتی'));
 if(sheets.length!==1)return null;
 const cells=new Map(sheets[0].cells);
 return number(cells.get(p.addresses.operating))===p.operating?cells:null;
}
function incomeParts(p,cells,col='B'){
 const result={primary:null,income:null,cost:null,otherOperating:null,dividend:null,deposit:null,otherNonOperating:null,combined:p?.other??null,addresses:{}};
 if(!cells)return result;
 const operatingRow=Number(p.addresses.operating.slice(1)),grossRow=Number(p.addresses.gross?.slice(1));
 function field(id,re,accept=()=>true){
  const match=[...cells].filter(([a,v])=>/^A\d+$/.test(a)&&accept(+a.slice(1))&&re.test(key(v)));
  if(match.length!==1)return null;
  const address=col+match[0][0].slice(1),value=number(cells.get(address));
  if(value!=null)result.addresses[id]=address;
  return value;
 }
 const within=i=>i>grossRow&&i<operatingRow;
 result.income=field('income',/^سایردرآمدها(?:یعملیاتی)?$/,within);
 result.cost=field('cost',/^سایرهزینهها(?:یعملیاتی)?$/,within);
 if([p.operating,result.income,result.cost].every(Number.isFinite)&&result.cost<=0){
  result.otherOperating=result.income+result.cost;
  result.primary=p.operating-result.otherOperating;
 }
 result.dividend=field('dividend',/^(?:درآمد)?سودسهام(?:دریافتی)?$/);
 result.deposit=field('deposit',/^(?:درآمد)?سودسپرده(?:های)?(?:بانکی)?$/);
 result.otherNonOperating=field('otherNonOperating',/^سایردرآمدهایغیرعملیاتی$/);
 return result;
}

// Reconstruction from published examples, not an official accounting subtotal.
// Amounts are rounded separately, in billion tomans. Losses remain in net.
function adjusted(p,income){
 if(!p||![p.net,p.revenue,p.other,income].every(Number.isFinite)||income<0||amount(p.revenue)<=0)return null;
 const net=amount(p.net),revenue=amount(p.revenue),operatingIncome=amount(income),nonOperatingIncome=Math.max(0,amount(p.other));
 const profit=net-operatingIncome-nonOperatingIncome;
 return {net,revenue,operatingIncome,nonOperatingIncome,profit,margin:ratio(profit,revenue,100)};
}
function history(profits,load){
 const periods=new Map(),latest=profits[0];
 let parts=incomeParts(null,null);
 if(!latest)return {parts,adjustment:null,quarters:[]};
 const cutoff=month(latest.date)-24;
 for(const p of profits){
  if(month(p.date)<cutoff)break;
  const cells=incomeSheet(p,load(p.id)||[]);
  const current=incomeParts(p,cells);
  if(p===latest)parts=current;
  if(![3,6,9,12].includes(p.months)||month(p.yearEnd)-month(p.date)!==12-p.months)continue;
  const put=(row,fields,source)=>{
   const index=month(row.date);
   // Prefer direct reports. For duplicates among comparatives keep the latest.
   if(source!=='B'&&periods.has(index))return;
   periods.set(index,{...row,source,adjustment:adjusted(row,fields.income)});
  };
  put(p,current,'B');
  if(!cells)continue;
  for(const column of ['D','C']){
   const header=clean(cells.get(column+'1'))+' '+clean(cells.get(column+'2'));
   const date=header.match(/1[34]\d\d\/\d\d\/\d\d/)?.[0];
   if(!date||!validDate(date)||month(date)<cutoff)continue;
   const months=month(date)===month(p.yearEnd)-12?12:month(date)===month(p.date)-12?p.months:0;
   const facts=months===12?p.annual:p.prior;
   if(!months||!facts||!['operating','revenue'].every(k=>Number.isFinite(facts[k])))continue;
   const check=['revenue','operating','net','other'].every(k=>facts[k]==null||
    number(cells.get(column+p.addresses[k]?.slice(1)))===facts[k]);
   if(!check)continue;
   const row={...facts,date,months,id:p.id,addresses:p.addresses};
   put(row,incomeParts(row,cells,column),column);
  }
 }
 const quarters=[...periods.values()].filter(p=>month(p.date)>cutoff).sort((x,y)=>y.date.localeCompare(x.date)).map(p=>{
  const previous=periods.get(month(p.date)-3);
  const base=p.months>3&&previous?.months===p.months-3?previous:null;
  const diff=(value,before)=>!Number.isFinite(value)?null:p.months===3?value:Number.isFinite(before)?value-before:null;
  const revenue=diff(p.revenue,base?.revenue),operating=diff(p.operating,base?.operating);
  const adjustedProfit=diff(p.adjustment?.profit,base?.adjustment?.profit);
  const adjustedRevenue=diff(p.adjustment?.revenue,base?.adjustment?.revenue);
  return {date:p.date,id:p.id,column:p.source,baseId:base?.id,baseColumn:base?.source,revenue,operating,
   margin:ratio(operating,revenue,100),adjustedProfit,adjustedRevenue,adjustedMargin:ratio(adjustedProfit,adjustedRevenue,100)};
 });
 return {parts,adjustment:periods.get(month(latest.date))?.adjustment??null,quarters};
}
function overview(a,rows,load=()=>null){
 const s=a.monthly[0],p=a.profits[0],b=a.balances.find(v=>v.id===p?.id);
 const {parts,adjustment,quarters}=history(a.profits,load);
 const matched=s&&!s.special&&p&&p.yearEnd===s.yearEnd&&p.date<=s.date&&p.months!==12;
 const projected=matched&&adjustment?round(s.annualized*round(adjustment.margin*100)/10000):null;
 const recent=[s,p,a.balances[0],a.cash[0],a.portfolios[0],a.dividends[0]].filter(Boolean).sort((x,y)=>y.date.localeCompare(x.date));
 const yearEnd=recent[0]?.yearEnd??null;
 const monthly=s?a.monthly.filter(v=>v.yearEnd===s.yearEnd&&v.table===s.table):[];
 const prior=s&&a.monthly.find(r=>r.table===s.table&&month(r.date)===month(s.date)-12);
 const lastYear=s?.priorYtd??(prior?.months===s?.months?prior?.cumulative:null);
 const comparison=(kind,base,current,change)=>({kind,base:base??null,current:current??null,change:change??growth(current,base)});
 const comparisons=s?[
  comparison('month',prior?.amount,s.amount,s.yoy),
  comparison('average',s.annualAvg,s.avg),
  comparison('total',amount(lastYear),s.ytd,growth(s.cumulative,lastYear))
 ]:[];
 const payouts=a.dividends.filter(v=>Number.isFinite(v.payout)).slice(0,3);
 const ttmRevenue=trailing(p,'revenue');
 const years=a.dividends.slice(0,4).reverse().map(v=>({id:v.id,date:v.date,net:v.net,paid:v.paid,payout:v.payout,dps:v.dps}));
 return {yearEnd,period:recent[0]?.date??null,
  monthly:monthly.map(r=>({date:r.date,id:r.id,months:r.months,current:r.current,mom:r.months===1?null:r.mom})),
  comparisons,market:marketTrend(a.quotes,rows,yearEnd),years,
  gauges:{operating:ratio(p?.operating,p?.revenue,100),
   receivables:ratio(b?.receivable,ttmRevenue,100),balanceId:b?.id,exportShare:s?.exportPct??null,
   payout:a.stats.payout,payoutCount:payouts.length},
  parts,quarters,adjustment,projected,annualNet:p?.months===12&&(!s||p.date>=s.date)?toman(p.net):null,
  estimate:matched?a.stats.forecast:null};
}
module.exports={overview,trailing,marketTrend,adjusted,history};
