const {number}=require('./markets.cjs');
const OUNCE_GRAMS=31.1034768,IME_URL='https://www.ime.co.ir/offer-stat.html';
const REBAR_URL='https://ahanonline.com/product/'+encodeURIComponent('میلگرد-آجدار-پردیس-16-a3-شاخه-12-متری-کارخانه')+'/';
const common={currency:'IRT',sourceUnit:'IRR',divisor:10};
const commodities=[
 {id:'mithqal',name:'مثقال طلا',symbol:'Au',description:'۴٫۶۰۸۳ گرم · عیار ۷۰۵',unit:'تومان / مثقال',instrument:'mesghal',provider:'tgju',benchmark:'gold_world',factor:4.6083*.705/OUNCE_GRAMS,color:'#c29845'},
 {id:'gold18',name:'گرم طلا',symbol:'Au',description:'طلای ۱۸ عیار · ۷۵۰',unit:'تومان / گرم',instrument:'geram18',provider:'tgju',benchmark:'gold_world',factor:.75/OUNCE_GRAMS,color:'#c29845'},
 {id:'silver',name:'گرم نقره',symbol:'Ag',description:'نقرهٔ ۹۹۹ · هر گرم',unit:'تومان / گرم',instrument:'silver_999',provider:'tgju',benchmark:'silver_world',factor:.999/OUNCE_GRAMS,color:'#8295af'},
 {id:'rebar',name:'میلگرد',symbol:'Fe',description:'پردیس · A3 سایز ۱۶ · کیلوگرم',unit:'تومان / کیلوگرم',provider:'ahanonline',sourceUnit:'IRT',divisor:1,benchmark:'rebar_exchange',source:'آهن آنلاین',sourceUrl:REBAR_URL,taxBasis:'بدون مالیات و حمل',color:'#7a8a9d'},
 {id:'copper',name:'مس کاتد',symbol:'Cu',description:'میانگین معاملات نقدی بورس · کیلوگرم',unit:'تومان / کیلوگرم',provider:'ime',benchmark:'copper_world',factor:1/1000,source:'بورس کالای ایران',sourceUrl:IME_URL,taxBasis:'قیمت معامله؛ بدون مالیات، کارمزد و حمل',cat:3,subCat:16,color:'#c8845c'},
 {id:'zinc',name:'شمش روی',symbol:'Zn',description:'خلوص ۹۹٫۹۸٪ · بورس · کیلوگرم',unit:'تومان / کیلوگرم',provider:'ime',benchmark:'zinc_world',factor:1/1000,source:'بورس کالای ایران',sourceUrl:IME_URL,taxBasis:'قیمت معامله؛ بدون مالیات، کارمزد و حمل',cat:4,subCat:18,color:'#6c94b5'},
].map(a=>({...common,...a,...(a.provider==='tgju'?{source:'TGJU',sourceUrl:'https://www.tgju.org/profile/'+a.instrument,taxBasis:'نرخ خام فلز؛ بدون اجرت، مالیات و هزینهٔ معامله'}:{})}));
const benchmarks=[
 {id:'gold_world',instrument:'ons',name:'اونس جهانی طلا',unit:'دلار / اونس تروا'},
 {id:'silver_world',instrument:'silver',name:'اونس جهانی نقره',unit:'دلار / اونس تروا'},
 {id:'copper_world',instrument:'basemetal-london-copper',name:'شاخص مس لندن TGJU',unit:'دلار / تن متریک'},
 {id:'zinc_world',instrument:'basemetal-zinc',name:'شاخص جهانی روی TGJU',unit:'دلار / تن متریک'},
].map(a=>({...a,provider:'tgju',currency:'USD',sourceUnit:'USD',divisor:1,source:'TGJU',sourceUrl:'https://www.tgju.org/profile/'+a.instrument}));
const rebarExchange={...common,id:'rebar_exchange',provider:'ime',name:'سبد میلگرد پردیس ۱۴ تا ۲۰ A3',unit:'تومان / کیلوگرم',source:'بورس کالای ایران',sourceUrl:IME_URL,cat:1,subCat:6,producer:2027};
const latin=s=>String(s).replace(/[۰-۹٠-٩]/g,c=>{const n='۰۱۲۳۴۵۶۷۸۹'.indexOf(c);return n<0?'٠١٢٣٤٥٦٧٨٩'.indexOf(c):n;});
const normalized=s=>latin(s||'').replace(/ي/g,'ی').replace(/ك/g,'ک').replace(/\u200c/g,' ').replace(/\s+/g,' ').trim();
const persianFormatter=new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn',{timeZone:'UTC',year:'numeric',month:'2-digit',day:'2-digit'}),years=new Map();
function persianParts(d){const parts=Object.fromEntries(persianFormatter.formatToParts(d).map(p=>[p.type,p.value]));return {year:+parts.year,month:+parts.month,day:+parts.day};}
function gregorian(y,m,d){if(!years.has(y)){const dates=new Map();for(let i=0;i<370;i++){const t=new Date(Date.UTC(y+621,2,18+i)),p=persianParts(t);if(p.year===y)dates.set(`${p.month}/${p.day}`,t.toISOString().slice(0,10));}years.set(y,dates);}return years.get(y).get(`${m}/${d}`)||null;}
function iranDay(s){const m=latin(s).match(/^(1[34]\d{2})\/(\d{1,2})\/(\d{1,2})$/);return m?gregorian(+m[1],+m[2],+m[3]):null;}
function quoteFromRows(rows,now=Date.now()){const last=rows.at(-1);return last?{value:last.close,sourceDate:last.date,observedAt:new Date(last.date+'T00:00:00+03:30').toISOString(),retrievedAt:new Date(now).toISOString(),timePrecision:'day'}:null;}
function imeHistory(raw,id,now=Date.now()){
 let rows=typeof raw?.d==='string'?JSON.parse(raw.d):raw?.d;if(!Array.isArray(rows)||rows.length>20000)throw Error('INVALID_IME_DATA');
 const result=new Map(),seen=new Set();let rejected=0;
 for(const row of rows){const name=normalized(row.GoodsName),producer=normalized(row.ProducerName),contract=normalized(row.ContractType);
  const match=id==='copper'?name==='مس کاتد'&&String(row.Category)==='1-3-16':id==='zinc'?name==='شمش روی 99.98'&&String(row.Category)==='1-4-18':id==='rebar_exchange'?/^میلگرد\s*14\s*تا\s*20\s*-?\s*A3$/i.test(name)&&producer==='صنعت تجارت پردیس آذربایجان':false;
  if(!match||!contract.startsWith('نقدی'))continue;
  const date=iranDay(row.date),p=number(row.Price),quantity=number(row.Quantity),total=number(row.TotalPrice),unit=normalized(row.Unit),currency=normalized(row.Currency),kg=quantity*(unit==='تن'?1000:unit==='کیلوگرم'?1:NaN);
  if(!date||date>new Date(now+3.5*3600000).toISOString().slice(0,10)||!p||!total||!Number.isFinite(kg)||kg<=0||currency!=='ریال'||Math.abs(total*1000/kg-p)/p>.005){rejected++;continue;}
  const key=[date,row.Symbol,row.arzehPk,contract,quantity,p].join('|');if(seen.has(key))continue;seen.add(key);
  const acc=result.get(date)||{date,notional:0,volumeKg:0,trades:0,symbols:new Set(),settlements:new Set()};acc.notional+=p*kg;acc.volumeKg+=kg;acc.trades++;acc.symbols.add(row.Symbol);acc.settlements.add(normalized(row.Tasvieh));result.set(date,acc);
 }
 const data=[...result.values()].map(a=>({date:a.date,close:a.notional/a.volumeKg/10,volumeKg:a.volumeKg,trades:a.trades,symbols:[...a.symbols],settlements:[...a.settlements],ohlcValid:false})).sort((a,b)=>a.date.localeCompare(b.date));
 return {rows:data,rejected,totalReported:data.length,truncated:false,retrievedAt:new Date(now).toISOString(),method:'Volume-weighted cash contract trades; Price in IRR/kg is verified against TotalPrice (thousand IRR) and Quantity (tonnes or kg), then divided by 10. Transaction price excludes tax, commissions and delivery. Zinc restricted to 99.98; copper excludes cathode 2. Rebar is the explicitly approximate Pardis 14–20 A3 basket.'};
}
function ahanQuote(html,now=Date.now()){
 const text=normalized(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ').replace(/<[^>]*>/g,' ').replace(/&nbsp;/g,' '));
 if(!text.includes('میلگرد 16 پردیس')||!text.includes('A3')||!text.includes('قیمت بدون احتساب 10 درصد مالیات'))throw Error('REBAR_PRODUCT_OR_TAX_MISMATCH');
 const price=text.match(/قیمت\s+هر\s+کیلوگرم\s*:\s*([\d,]+)\s*تومان/),date=text.match(/به\s*روز\s*رسانی:\s*[^\d]*?(\d{1,2})\s+(فروردین|اردیبهشت|خرداد|تیر|مرداد|شهریور|مهر|آبان|آذر|دی|بهمن|اسفند)\s+(1[34]\d{2})/);
 const months=['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
 const sourceDate=date?gregorian(+date[3],months.indexOf(date[2])+1,+date[1]):null,value=number(price?.[1]);
 if(!sourceDate||!value||Date.parse(sourceDate)>now)throw Error('INVALID_REBAR_QUOTE');return {...quoteFromRows([{date:sourceDate,close:value}],now),taxBasis:'excluded',taxRateShownBySource:10};
}
function ahanHistory(html,lastDate,now=Date.now()){
 const labels=html.match(/labels:\s*'([\d/,]+)'\.split\(','\)/),prices=html.match(/data:\s*Array\(([\d.,\s]+)\)/);
 if(!labels||!prices)throw Error('INVALID_REBAR_HISTORY');const days=labels[1].split(','),values=prices[1].split(',').map(s=>number(s.trim()));if(days.length!==values.length||days.length>5000)throw Error('INVALID_REBAR_HISTORY_LENGTH');
 let year=persianParts(new Date(lastDate)).year,next=persianParts(new Date(lastDate)),nextMd=next.month*100+next.day;const points=new Map();
 for(let i=days.length-1;i>=0;i--){const [m,d]=days[i].split('/').map(Number),md=m*100+d;if(md>nextMd)year--;nextMd=md;const date=gregorian(year,m,d);if(!date||date>lastDate||Date.parse(lastDate)-Date.parse(date)>366*86400000||!values[i])continue;if(!points.has(date))points.set(date,{date,close:values[i],ohlcValid:false});}
 return {rows:[...points.values()].sort((a,b)=>a.date.localeCompare(b.date)),retrievedAt:new Date(now).toISOString(),totalReported:points.size,truncated:false,method:'Published AhanOnline Pardis A3 16mm factory prices, toman per kg excluding VAT. MM/DD labels are reconstructed backwards from the explicit quote date over the requested 365-day window. Duplicate intraday rows use the last published value; no interpolation.'};
}
function input(asset,q,date){return {id:asset.id,name:asset.name,value:q.value??q.close,date:q.sourceDate??q.date,observedAt:q.observedAt||null,retrievedAt:q.retrievedAt||null,unit:asset.unit,source:asset.source,sourceUrl:asset.sourceUrl};}
function premium(asset,cache,now=Date.now()){
 const local=cache(asset.id)?.quote,worldId=asset.benchmark;
 const unavailable=reason=>({value:null,fairValue:null,status:'unavailable',reason,formula:'100 × (قیمت ایران ÷ ارزش مبنا − 1)'});
 if(!local)return unavailable('قیمت داخلی معتبر دریافت نشده است.');
 const benchmark=worldId==='rebar_exchange'?rebarExchange:benchmarks.find(b=>b.id===worldId),fxAsset={id:'usd',name:'دلار آزاد',unit:'تومان / دلار',source:'TGJU',sourceUrl:'https://www.tgju.org/profile/price_dollar_rl'};
 const failedInput=cache(asset.id)?.error||cache(worldId)?.error||(asset.id!=='rebar'&&cache('usd')?.error);
 const live=[local,cache(worldId)?.quote,...(asset.id==='rebar'?[]:[cache('usd')?.quote])];
 const synchronized=asset.id!=='rebar'&&!failedInput&&live.every(q=>q?.timePrecision==='second'&&now-Date.parse(q.observedAt)<=20*60000)&&Math.max(...live.map(q=>Date.parse(q.observedAt)))-Math.min(...live.map(q=>Date.parse(q.observedAt)))<=15*60000;
 let b,fx,pricingDate=local.sourceDate,matchedLocal=local,mode=synchronized?'live':'as_of_publication';
 const before=(id,date,days)=>{const rows=cache(id+':history')?.rows||[],p=rows.filter(p=>p.date<=date).at(-1);return p&&Date.parse(date)-Date.parse(p.date)<=days*86400000?{...p,retrievedAt:cache(id+':history')?.retrievedAt}:null;};
 if(synchronized){b=cache(worldId).quote;fx=cache('usd').quote;}
 else if(asset.id==='rebar'){
  b=before(worldId,pricingDate,10);if(!b)return unavailable('معاملهٔ سبد هم‌برند در ده روزِ منتهی به تاریخ قیمت داخلی موجود نیست.');
  const h=before(asset.id,b.date,0);if(local.sourceDate===b.date)matchedLocal=local;else if(h)matchedLocal={value:h.close,sourceDate:h.date,retrievedAt:cache(asset.id+':history')?.retrievedAt};else return unavailable('قیمت بازار آزاد و سبد بورس در یک تاریخ مشترک موجود نیست.');pricingDate=b.date;
 }else{
  const h=before(asset.id,pricingDate,0);if(h)matchedLocal={value:h.close,sourceDate:h.date,retrievedAt:cache(asset.id+':history')?.retrievedAt};b=before(worldId,pricingDate,3);fx=before('usd',pricingDate,3);
 }
 if(!b||asset.id!=='rebar'&&!fx)return unavailable('قیمت جهانی یا دلارِ منتشرشده تا تاریخ داخلی، با حداکثر سه روز فاصله، موجود نیست.');
 const bv=b.value??b.close,fv=asset.id==='rebar'?bv:bv*(fx.value??fx.close)*asset.factor;
 if(!Number.isFinite(fv)||fv<=0)return unavailable('ارزش مبنا قابل محاسبه نیست.');
 const inputs=[input(asset,matchedLocal),input(benchmark,b),...(fx?[input(fxAsset,fx)]:[])],differentDates=new Set(inputs.map(i=>i.date)).size>1;
 return {value:100*(matchedLocal.value/fv-1),fairValue:fv,domesticValue:matchedLocal.value,pricingDate,status:synchronized?'fresh':now-Date.parse(pricingDate+'T00:00:00+03:30')>86400000?'stale':'dated',mode,approximate:asset.id==='rebar',differentDates,inputs,
  formula:asset.id==='rebar'?'100 × (بازار آزاد سایز ۱۶ ÷ سبد بورس ۱۴ تا ۲۰ − 1)':asset.id==='mithqal'?'100 × (مثقال ایران ÷ (اونس طلا × دلار × 4.6083 × 0.705 ÷ 31.1034768) − 1)':asset.id==='gold18'?'100 × (گرم طلای ایران ÷ (اونس طلا × دلار × 0.75 ÷ 31.1034768) − 1)':asset.id==='silver'?'100 × (گرم نقره ایران ÷ (اونس نقره × دلار × 0.999 ÷ 31.1034768) − 1)':'100 × (قیمت ایران به ازای کیلوگرم ÷ (شاخص جهانیِ دلار بر تن × دلار آزاد ÷ 1000) − 1)',
  note:asset.id==='rebar'?'تقریبی: سایز ۱۶ در برابر سبد ۱۴ تا ۲۰ همان برند؛ هر دو بدون مالیات و حمل، در آخرین روز مشترک.':'برابری اسمی با شاخص جهانی؛ هزینهٔ حمل، مالیات، کارمزد، شرایط تسویه و تفاوت قرارداد و کیفیت تعدیل نشده‌اند. برای تعطیلی بازار جهانی، آخرین انتشارِ قبل از تاریخ داخلی حداکثر با سه روز فاصله استفاده می‌شود.'};
}
module.exports={commodities,benchmarks,rebarExchange,IME_URL,REBAR_URL,iranDay,persianParts,gregorian,quoteFromRows,imeHistory,ahanQuote,ahanHistory,premium};
