'use strict';
const {cdcUrl,cards,benchmarkAllowed}=require('./dashboard-assets.cjs');
const {tehranDate}=require('./iran-market-sources.cjs');
const number=n=>typeof n==='number'&&Number.isFinite(n)&&n>0&&n<1e14;
const ratio=(value,base)=>number(value)&&number(base)?100*(value/base-1):null;
const dayMs=86400000;
function validDate(day,now){
 return typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&new Date(day).toISOString().slice(0,10)===day&&day<=tehranDate(now);
}
function certificateBoard(payload,now=Date.now()){
 if(!Array.isArray(payload?.rows)||payload.rows.length>1000)throw Error('INVALID_CDC');
 const result={};
 for(const c of cards.filter(c=>c.contract)){
  const matches=payload.rows.filter(row=>row?.contract_code===c.contract);
  const x=matches[0];
  if(matches.length!==1||x.currency!=='ریال'||x.contract_size!==c.size||!number(x.last_price)||!Number.isFinite(Date.parse(x.ts))||Date.parse(x.ts)>now)continue;
  const stamp=Date.parse(x.carried_from||x.ts);
  if(!Number.isFinite(stamp)||stamp>Date.parse(x.ts))continue;
  // ts is the feed timestamp. last_trade_date is the contract expiry, not a trade.
  result[c.id]={value:x.last_price,previous:number(x.settlement_price)?x.settlement_price:null,
   observedAt:new Date(stamp).toISOString(),retrievedAt:new Date(now).toISOString(),
   sourceDate:tehranDate(stamp),source:'شاخص‌بان · تابلوی گواهی سپرده',sourceUrl:'https://www.shakhesban.com/ime/gavahi',
   timePrecision:'board',tradeDateVerified:false};
 }
 if(!Object.keys(result).length)throw Error('EMPTY_CDC');
 return result;
}
function certificateHistory(c,data,now=Date.now()){
 const unit=c.id==='gold_coin'?'toman / 0.001 coin':c.id==='rebar_cdc'?'toman / kg':'toman / certificate';
 if(!c.contract||data?.id!=='ime-'+c.history||data.unit!==unit||!Array.isArray(data.points)||data.points.length>20000)throw Error('INVALID_CERTIFICATE_HISTORY');
 const observed=data.mode==='observed';
 if(observed?data.url!==cdcUrl:data.mode!=='source_history'||!['gold_bar','silver_bar'].includes(c.id))throw Error('UNKNOWN_CERTIFICATE_SERIES');
 const rows=new Map();
 for(const p of data.points){
  if(!number(p.price)||!Number.isSafeInteger(p.ts)||p.ts>now||p.ts<946684800000)continue;
  if(observed){
   if(p.unit!==unit||p.sourceUrl!==cdcUrl||!Number.isFinite(Date.parse(p.checkedAt))||Date.parse(p.checkedAt)>now)continue;
   if(c.id==='gold_coin'&&p.certificateFraction!==.001)continue;
  }else if(!validDate(p.day,now)||Date.parse(p.day)!==p.ts)continue;
  rows.set(observed?new Date(p.ts).toISOString():p.day,p.price*10);
 }
 if(!rows.size)throw Error('EMPTY_CERTIFICATE_HISTORY');
 return {intraday:observed,rows:[...rows].sort(([a],[b])=>a.localeCompare(b)),retrievedAt:new Date(now).toISOString(),
  source:observed?'ثبت‌های تابلوی شاخص‌بان در BubbleTime، زمان مشاهده و نه زمان معامله':'پایانی روزانهٔ گواهی در TGJU از طریق BubbleTime، جدا از آخرین تابلو'};
}
function quote(q,scale=1,now=Date.now()){
 if(!number(q?.value)||!validDate(q.sourceDate,now)||Date.parse(q.observedAt)>now)return null;
 const precise=['second','minute'].includes(q.timePrecision);
 if((precise||q.timePrecision==='board')&&(!Number.isFinite(Date.parse(q.observedAt))||tehranDate(q.observedAt)!==q.sourceDate))return null;
 const age=now-Date.parse(q.observedAt),delay=now-Date.parse(q.retrievedAt);
 const fresh=precise&&age>=0&&age<=180000&&delay>=0&&delay<=120000&&!q.error;
 return {...q,value:q.value*scale,status:fresh?'fresh':q.timePrecision==='board'?'board':'stale'};
}
function benchmark(c,ref,usd){
 if(!number(ref))return null;
 if(!c.factor)return c.reference==='nav'?ref:ref*10;
 return number(usd)?ref*c.factor*usd*10:null;
}
function snapshot(user,c,read,now=Date.now()){
 const q=quote(read(c.market),c.scale,now),entitled=benchmarkAllowed(user,c);
 const out={id:c.id,price:q?.value??null,change:q?ratio(q.value,q.previous*c.scale):null,status:q?.status||'unavailable',
  source:q?.source||null,sourceUrl:q?.sourceUrl||null,observedAt:q?.observedAt||null,date:q?.sourceDate||null,
  precision:q?.timePrecision||null,note:c.note||null,premium:null,base:null,basis:entitled?c.referenceName:null,reason:null};
 if(!c.reference||!q)return out;
 if(!entitled)return {...out,reason:'دسترسی به مرجع مقایسه فعال نیست.'};
 const ref=quote(read(c.reference),1,now),usd=c.factor?quote(read('usd'),1,now):null;
 const refs=c.factor?[ref,usd]:[ref];
 if(refs.some(r=>!r))return {...out,reason:'نرخ مرجع در دسترس نیست.'};
 const dates=refs.map(r=>r.sourceDate);
 // The comparison is for the latest available screen, never a backdated trade.
 // NAV always belongs to the same Tehran trading day. Market closures can leave
 // international benchmarks older than the local price, so label these explicitly.
 const datesMs=[...dates,q.sourceDate].map(s=>Date.parse(s));
 const limit=c.reference==='nav'||c.reference==='usd'?0:c.reference==='rebar'?10:3;
 if(Math.max(...datesMs)-Math.min(...datesMs)>limit*dayMs||Math.max(...datesMs)<Date.parse(tehranDate(now))-limit*dayMs-dayMs)
  return {...out,reason:c.reference==='nav'?'NAV هم‌تاریخ با قیمت عیار موجود نیست.':'فاصلهٔ زمانی قیمت و مرجع بیش از حد مجاز است.'};
 const base=benchmark(c,ref.value,usd?.value);
 const inputs=refs.map(r=>({date:r.sourceDate,at:r.timePrecision==='day'?null:r.observedAt,source:r.source}));
 return {...out,base,premium:ratio(q.value,base),inputs,
  approximate:c.reference==='rebar'||q.status!=='fresh'||refs.some(r=>r.status!=='fresh')};
}
// Historical ratios only use observations on the same calendar date. No forward fill.
function history(c,prices,references,fx){
 const ref=new Map(references),dollars=new Map(fx);
 return prices.flatMap(([day,value])=>{
  const base=benchmark(c,ref.get(day),dollars.get(day)),pct=ratio(value,base);
  return pct===null?[]:[[day,pct]];
 });
}
module.exports={certificateBoard,certificateHistory,snapshot,history,quote,validDate};
