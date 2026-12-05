// Public provider records only. Do not interpolate gaps or synthesize OHLC.
const dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'});
function tehranDate(time){const parts=Object.fromEntries(dayFormat.formatToParts(new Date(time)).map(p=>[p.type,p.value]));return `${parts.year}-${parts.month}-${parts.day}`;}
function alanchandRows(data,now=Date.now()){
 if(!Array.isArray(data)||data.length>30000)throw Error('INVALID_ALANCHAND_HISTORY');
 const map=new Map();let rejected=0;
 for(const row of data){const time=Number(row.timestamp)*1000,value=row.price;if(!Number.isFinite(time)||time<Date.parse('1970-01-01')||time>now+5*60000||!Number.isFinite(value)||value<=0||value>1e14){rejected++;continue;}const date=tehranDate(time);if(map.has(date)&&Date.parse(map.get(date).sourceObservedAt)>time)continue;map.set(date,{date,close:value,ohlcValid:false,source:'Alanchand',sourceObservedAt:new Date(time).toISOString()});}
 return {rows:[...map.values()].sort((a,b)=>a.date.localeCompare(b.date)),rejected,sourceUnit:'IRT',method:'Provider-published prices in toman on Tehran dates. No interpolation, generated candles or cross-rate substitution.'};
}
function alanchandQuote(html,now=Date.now(),instrument='usd_istanbul'){
 const title=(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]||'').replace(/<[^>]+>/g,'');if(!title.includes(instrument==='usd'?'دلار آمریکا':'دلار استانبول')||!html.includes('تومان'))throw Error('CURRENCY_INSTRUMENT_MISMATCH');
 const json=html.match(/const fullPriceData\s*=\s*(\[[\s\S]*?\]);/);if(!json)throw Error('MISSING_ISTANBUL_QUOTES');
 const parsed=alanchandRows(JSON.parse(json[1]),now),last=parsed.rows.at(-1);if(!last)throw Error('MISSING_ISTANBUL_QUOTES');
 return {value:last.close,sourceDate:last.date,observedAt:last.sourceObservedAt,retrievedAt:new Date(now).toISOString(),timePrecision:'second',source:'Alanchand',sourceUrl:'https://alanchand.com/currencies-price/'+(instrument==='usd'?'usd':'usd-ist')};
}
function archiveToken(html){const token=html.match(/'X-CSRF-Token':\s*"([^"\r\n]{1,250})"/);if(!token)throw Error('ARCHIVE_TOKEN_UNAVAILABLE');return token[1];}
module.exports={tehranDate,alanchandRows,alanchandQuote,archiveToken};
