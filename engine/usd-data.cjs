const {createHash}=require('node:crypto');
const market=require('./markets.cjs'),cadence=require('./data-cadence.cjs');
const {validDate}=require('./gold-ridge-engine.js');
const sources={
 usd:{url:'https://raw.githubusercontent.com/iran-market/iran-market.github.io/main/data/history/USD_IRR_FREE.json',source:'TGJU via Iran Market',unit:'toman',outputUnit:'IRR/USD'},
 aed:{url:'https://raw.githubusercontent.com/iran-market/iran-market.github.io/main/data/history/AED_IRR_FREE.json',source:'TGJU via Iran Market',unit:'toman',outputUnit:'IRR/AED'},
 herat:{url:'https://api.tgju.org/v1/market/indicator/summary-table-data/afghan_usd?lang=fa&order_col=timestamp&order_dir=desc&start=0&length=10000',source:'TGJU afghan_usd',unit:'IRR',outputUnit:'IRR/USD'},
 cpi:{url:'https://statisticsoftheworld.com/api/v1/series/IMF.CPI.IX.M?geo=IRN&limit=20000',source:'IMF CPI via Statistics of the World',unit:'index',outputUnit:'index'},
};
function iranMarket(raw,id,today){
 if(raw?.meta?.unit!=='toman'||raw.meta.symbol!==(id==='usd'?'USD_IRR_FREE':'AED_IRR_FREE')||raw.meta.next_cursor||!Array.isArray(raw.data))throw Error('INVALID_SOURCE_UNIT_OR_COVERAGE');
 const map=new Map();for(const r of raw.data){const date=r.t_tehran?.slice(0,10),close=Number(r.close);if(!validDate(date)||date>=today||!(close>0&&close<1e12)||r.origin!=='source')continue;
  const candle=[r.open,r.high,r.low].every(v=>typeof v==='number'&&v>0)&&r.low<=Math.min(r.open,close)&&r.high>=Math.max(r.open,close);
  map.set(date,{date,close:close*10,...(candle?{open:r.open*10,high:r.high*10,low:r.low*10}:{}),ohlcValid:candle,source:'TGJU via Iran Market',quality:r.quality||[]});
 }if(!map.size)throw Error('EMPTY_SERIES');return [...map.values()].sort((a,b)=>a.date.localeCompare(b.date));
}
function normalize(raw,id,today){
 if(id==='usd'||id==='aed')return iranMarket(raw,id,today);
 if(id==='herat'){const h=market.history(raw,Date.parse(today+'T12:00:00+03:30'),1);if(h.truncated)throw Error('INCOMPLETE_HISTORY');return h.rows.filter(r=>r.date<today).map(r=>({...r,source:'TGJU afghan_usd'}));}
 if(id==='cpi'){
  if(raw?.series?.id!=='IMF.CPI.IX.M'||raw.series.unit!=='index'||raw.truncated||!Array.isArray(raw.data))throw Error('INVALID_CPI_SERIES');
  const map=new Map();for(const r of raw.data)if(r.geo==='IRN'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(r.period)&&typeof r.value==='number'&&r.value>0&&!['U','B'].includes(r.obs_status)&&r.period<today.slice(0,7))map.set(r.period,{month:r.period,value:r.value,flag:r.obs_status||null});
  if(!map.size)throw Error('EMPTY_CPI');return [...map.values()].sort((a,b)=>a.month.localeCompare(b.month));
 }throw Error('INVALID_SOURCE');
}
function identity(data){return createHash('sha256').update(JSON.stringify({version:1,usd:data.usd,aed:data.aed,herat:data.herat,cpi:data.cpi,live:data.live||null})).digest('hex');}
async function collect(previous,today,fetchJSON){
 const data={...previous,live:null,retrievedAt:new Date().toISOString(),sources:[]};
 const results=await Promise.allSettled(Object.entries(sources).map(async([id,s])=>{const prior=previous.sources?.find(x=>x.id===id);if(previous[id]?.length&&prior?.lastAttemptAt&&!cadence.due('usd_'+id,prior))return {id,cached:true,metadata:prior};let raw,rows,provenance=s;
  try{raw=await fetchJSON(s.url);rows=normalize(raw,id,today);}catch(error){if(!['usd','aed'].includes(id))throw error;const symbol=id==='usd'?'price_dollar_rl':'price_aed',url='https://api.tgju.org/v1/market/indicator/summary-table-data/'+symbol+'?lang=fa&order_col=timestamp&order_dir=desc&start=0&length=10000';raw=await fetchJSON(url);const parsed=market.history(raw,Date.parse(today+'T12:00:00+03:30'),1);if(parsed.truncated)throw Error('INCOMPLETE_HISTORY');rows=parsed.rows.filter(r=>r.date<today).map(r=>({...r,source:'TGJU '+symbol}));provenance={...s,url,source:'TGJU '+symbol,unit:'IRR',fallbackUsed:true};}
  if(!rows.length||previous[id]?.length&&(rows.at(-1).date||rows.at(-1).month)<(previous[id].at(-1).date||previous[id].at(-1).month))throw Error('SOURCE_HISTORY_REGRESSED');
  if(provenance.fallbackUsed&&previous[id]?.length){const merged=new Map(previous[id].map(r=>[r.date,r]));for(const row of rows)merged.set(row.date,row);provenance={...provenance,archiveMerged:true,downloadRows:rows.length};rows=[...merged.values()].sort((a,b)=>a.date.localeCompare(b.date));}
  return {id,rows,provenance,sha256:createHash('sha256').update(JSON.stringify(raw)).digest('hex')};}));
 for(const [i,result]of results.entries()){const id=Object.keys(sources)[i],s=sources[id];if(result.status==='fulfilled'&&result.value.cached){data.sources.push({...result.value.metadata,cached:true});continue;}if(result.status==='fulfilled'){data[id]=result.value.rows;data.sources.push({id,...result.value.provenance,status:'fresh',...cadence.checked('usd_'+id,previous.sources?.find(x=>x.id===id),true),intervalMs:cadence.policy('usd_'+id).intervalMs,publication:cadence.policy('usd_'+id).publication,retrievedAt:data.retrievedAt,rows:data[id].length,observedThrough:data[id].at(-1)?.date||data[id].at(-1)?.month,sha256:result.value.sha256});}else data.sources.push({id,...s,status:previous[id]?.length?'stale':'unavailable',retrievedAt:previous.sources?.find(x=>x.id===id)?.retrievedAt||null,...cadence.checked('usd_'+id,previous.sources?.find(x=>x.id===id),false,Date.now(),'SOURCE_FETCH_OR_NORMALIZATION_FAILED'),intervalMs:cadence.policy('usd_'+id).intervalMs,publication:cadence.policy('usd_'+id).publication,rows:previous[id]?.length||0,observedThrough:previous[id]?.at(-1)?.date||previous[id]?.at(-1)?.month||null,code:'SOURCE_FETCH_OR_NORMALIZATION_FAILED'});}
 if(!data.usd?.length)throw Error('MISSING_USD_HISTORY');data.asOfDate=data.usd.at(-1).date;data.schema='gpp_usd_inputs_1';return data;
}
// Extend only outside the existing native-session span. Internal holiday/session
// gaps keep their original meaning; current-day quotes never become model labels.
function extendObserved(previous,histories,today){
 let next=previous;
 for(const id of ['usd','aed']){const source=histories[id];if(!source?.rows?.length)continue;const old=previous[id]||[],first=old[0]?.date||'9999-12-31',last=old.at(-1)?.date||'0000-01-01',extra=source.rows.filter(r=>r.date<today&&(r.date<first||r.date>last)&&Number.isFinite(r.close)&&r.close>0);if(!extra.length)continue;
  if(next===previous)next={...previous,sources:[...(previous.sources||[])]};
  const map=new Map(old.map(r=>[r.date,r]));for(const r of extra)if(!map.has(r.date))map.set(r.date,{...r,close:r.close*10,...(r.ohlcValid?{open:r.open*10,high:r.high*10,low:r.low*10}:{}),source:r.source||'Published market archive'});
  next[id]=[...map.values()].sort((a,b)=>a.date.localeCompare(b.date));next.sources.push({id:id+'_archive_extension',role:'supplemental_observed_history',unit:'IRT',outputUnit:'IRR',retrievedAt:source.retrievedAt,sourceUrls:source.archiveSources?.flatMap(s=>s.sourceUrls||[])||[],addedObservations:extra.length,policy:'Published closed dates outside the existing native-session span only. No interpolation, internal holiday filling or provisional model targets.'});
 }
 if(next!==previous)next.asOfDate=next.usd.at(-1).date;
 return next;
}
module.exports={sources,normalize,identity,collect,extendObserved};
