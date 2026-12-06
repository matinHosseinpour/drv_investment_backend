const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const tail=JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname,'../seed/model-history-tail.json.gz'))));
function extend(data,today=require('./live-origin.cjs').tehranDay()){
 let result=data;
 for(const [id,rows]of Object.entries(tail.series)){
  if(!['DGS2','DGS10','DFII10','DTWEXBGS','VIXCLS'].includes(id)||!Array.isArray(data.series[id]))continue;
  const map=new Map(data.series[id]),extra=rows.filter(([date,value])=>date<today&&Number.isFinite(value)&&!map.has(date));if(!extra.length)continue;
  if(result===data)result={...data,series:{...data.series},sources:[...(data.sources||[])],collectedHistoryTail:tail.retrievedAt};
  for(const [date,value]of extra)map.set(date,value);result.series[id]=[...map].sort((a,b)=>a[0].localeCompare(b[0]));
  result.sources.push({...tail.sources.find(s=>s.id===id),role:'supplemental_observed_history',addedObservations:extra.length,policy:'Published dated observations only; existing snapshot values preserved. Current retrieved archive, not original publication vintages.'});
 }
 const goldSource=require('./market-archive.cjs').archive().assets.gold_world;
 if(Array.isArray(data.gold)&&goldSource?.rows?.length){
  const prices=new Map(data.gold),extra=goldSource.rows.filter(r=>r.date<today&&!prices.has(r.date));
  if(extra.length){if(result===data)result={...data,series:{...data.series},sources:[...(data.sources||[])],collectedHistoryTail:tail.retrievedAt};for(const r of extra)prices.set(r.date,r.close);result.gold=[...prices].sort((a,b)=>a[0].localeCompare(b[0]));const last=result.gold.at(-1)[0];if(last>result.referenceDate){result.referenceDate=last;result.asOfDate=last;}const {rows,...provenance}=goldSource;result.sources.push({...provenance,role:'supplemental_observed_gold_history',addedObservations:extra.length});}
  if(data.v22Inputs){const candles=new Map((data.v22Inputs.goldOhlc||[]).map(r=>[r[0],r])),extraCandles=goldSource.rows.filter(r=>r.date<today&&r.ohlcValid&&!candles.has(r.date)&&Math.abs(prices.get(r.date)-r.close)<Math.max(1e-8,Math.abs(r.close)*1e-8));if(extraCandles.length){if(result===data)result={...data,series:{...data.series},sources:[...(data.sources||[])],collectedHistoryTail:tail.retrievedAt};for(const r of extraCandles)candles.set(r.date,[r.date,r.open,r.high,r.low,r.close]);result.v22Inputs={...data.v22Inputs,goldOhlc:[...candles.values()].sort((a,b)=>a[0].localeCompare(b[0]))};}}
 }
 if(result!==data){result.coverage={...data.coverage};for(const id of Object.keys(tail.series)){const rows=result.series[id];if(rows)result.coverage[id]={...data.coverage?.[id],rows:rows.length,first:rows[0]?.[0],last:rows.at(-1)?.[0]};}if(result.gold)result.coverage.gold={...data.coverage?.gold,rows:result.gold.length,first:result.gold[0]?.[0],last:result.gold.at(-1)?.[0]};}
 return require('./historical-inputs.cjs').extendShanghai(result,JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname,'../seed/sge-history.json.gz')))),today);
}
module.exports={extend};
