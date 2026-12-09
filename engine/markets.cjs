// TGJU publishes Iranian market prices in rial. Never mix these with USD quotes.
const {MAX_DOMESTIC_QUOTE_AGE}=require('./iran-market-sources.cjs');
const domesticAssets=new Set(['usd','gold18']);
const assets=[
 {id:'usd',instrument:'price_dollar_rl',name:'دلار',description:'دلار آزاد آمریکا',unit:'تومان / دلار',color:'#118d83'},
 {id:'silver',instrument:'silver_999',name:'نقره',description:'هر گرم نقرهٔ ۹۹۹',unit:'تومان / گرم',color:'#8295af'},
 {id:'usdt',instrument:'crypto-tether-irr',name:'تتر',description:'تتر در بازار ایران',unit:'تومان / USDT',color:'#26a17b'},
 {id:'eur',instrument:'price_eur',name:'یورو',description:'یورو در بازار آزاد',unit:'تومان / یورو',color:'#7368df'},
 {id:'aed',instrument:'price_aed',name:'درهم امارات',description:'درهم در بازار آزاد ایران',unit:'تومان / درهم',color:'#64748b'},
].map(a=>({...a,source:'TGJU',sourceUrl:'https://www.tgju.org/profile/'+a.instrument,sourceUnit:'IRR',currency:'IRT',divisor:10})).concat([{id:'usd_istanbul',name:'دلار استانبول',description:'دلار بازار استانبول به تومان',unit:'تومان / دلار',provider:'alanchand',source:'Alanchand',sourceUrl:'https://alanchand.com/currencies-price/usd-ist',sourceUnit:'IRT',currency:'IRT',divisor:1},{id:'usd_aed',name:'دلار ضمنی درهم',description:'قیمت درهم × 3.6725؛ نرخ محاسبه‌شدهٔ دلار',unit:'تومان / دلار',provider:'derived',derivedFrom:'aed',multiplier:3.6725,multiplierSourceUrl:'https://centralbank.ae/umbraco/Surface/Exchange/GetExchangeRateAllCurrency',source:'TGJU؛ محاسبه از درهم',sourceUrl:'https://www.tgju.org/profile/price_aed',currency:'IRT',sourceUnit:'IRT',divisor:1}]);
function number(v){if(typeof v!=='string'&&typeof v!=='number')return null;const n=Number(String(v).replaceAll(',',''));return Number.isFinite(n)&&n>0&&n<1e14?n:null;}
function day(v){if(typeof v!=='string')return null;const s=v.replaceAll('/','-');return /^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s?s:null;}
function quote(raw,asset,now=Date.now()){
 const p=raw?.current?.[asset.instrument],value=number(p?.p);
 if(!value||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(p?.ts||'')||!day(p.ts.slice(0,10)))return null;
 const observedAt=new Date(p.ts.replace(' ','T')+'+03:30');if(!Number.isFinite(+observedAt)||+observedAt>now+(domesticAssets.has(asset.id)?0:5*60000))return null;
 return {value:value/(asset.divisor||10),observedAt:observedAt.toISOString(),sourceDate:p.ts.slice(0,10),timePrecision:p.ts.endsWith('00:00:00')?'day':'second',retrievedAt:new Date(now).toISOString()};
}
function history(raw,now=Date.now(),divisor=10){
 if(!Array.isArray(raw?.data)||!raw.data.length||raw.data.length>10000)throw Error('INVALID_MARKET_HISTORY');
 const points=new Map(),today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);let rejected=0;
 for(const row of raw.data){const date=day(row?.[6]),close=number(row?.[3]);if(!date||!close||date>today){rejected++;continue;}
  const [open,low,high]=row.slice(0,3).map(number),valid=!!(open&&low&&high&&low<=open&&open<=high&&low<=close&&close<=high);
  points.set(date,{date,close:close/divisor,...(valid?{open:open/divisor,low:low/divisor,high:high/divisor}:{}),ohlcValid:valid});
 }
 if(!points.size)throw Error('EMPTY_MARKET_HISTORY');
 const rows=[...points.values()].sort((a,b)=>a.date.localeCompare(b.date));return {rows,rejected,invalidCandles:rows.filter(r=>!r.ohlcValid).length,totalReported:Number(raw.recordsTotal)||rows.length,truncated:Number(raw.recordsTotal)>raw.data.length,retrievedAt:new Date(now).toISOString()};
}
function view(asset,cached,historyCache,now=Date.now()){
 const q=cached?.quote||null,age=q?now-Date.parse(q.observedAt):Infinity,retrievalAge=q?now-Date.parse(q.retrievedAt):Infinity;
 const previous=q?historyCache?.rows?.filter(r=>r.date<q.sourceDate).at(-1):null;
 const maxAge=domesticAssets.has(asset.id)?MAX_DOMESTIC_QUOTE_AGE:20*60000;
 const fresh=q&&q.timePrecision!=='day'&&age>=0&&age<=maxAge&&retrievalAge>=0&&retrievalAge<=120_000&&!cached.error;
 return {...asset,...(q||{value:null,observedAt:null,sourceDate:null,retrievedAt:null,timePrecision:null}),changePct:previous?100*(q.value/previous.close-1):null,previousDate:previous?.date||null,status:!q?'unavailable':fresh?'fresh':'stale',fetchStatus:cached?.error?'failed':q?'ok':'pending',lastAttemptAt:cached?.lastAttemptAt||null};
}
module.exports={assets,number,quote,history,view};
