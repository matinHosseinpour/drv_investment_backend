const market=require('./markets.cjs');
// Fetch bounded pages instead of silently treating the newest 10,000 rows as
// the whole archive. Parsing, source units and candle validation stay shared.
async function history(instrument,fetchJSON,{now=Date.now(),divisor=10,pageSize=10000,maximumRows=50000}={}){
 if(!/^[a-zA-Z0-9_-]+$/.test(instrument)||!Number.isInteger(pageSize)||pageSize<1||pageSize>10000)throw Error('INVALID_MARKET_HISTORY_REQUEST');
 let received=0,total=null,rejected=0;const points=new Map(),pages=[],seenPages=new Set();
 while(total===null||received<total){
  if(received>=maximumRows)throw Error('MARKET_HISTORY_LIMIT');
  const url='https://api.tgju.org/v1/market/indicator/summary-table-data/'+instrument+'?'+new URLSearchParams({lang:'fa',order_col:'timestamp',order_dir:'desc',start:String(received),length:String(Math.min(pageSize,maximumRows-received))}),raw=await fetchJSON(url),count=Number(raw?.recordsTotal);
  if(!Number.isSafeInteger(count)||count<1||count>maximumRows||total!==null&&count!==total||!Array.isArray(raw?.data)||!raw.data.length||raw.data.length>pageSize||received+raw.data.length>count)throw Error('INCOMPLETE_MARKET_HISTORY');
  const signature=require('node:crypto').createHash('sha256').update(JSON.stringify(raw.data)).digest('hex');if(seenPages.has(signature))throw Error('REPEATED_MARKET_HISTORY_PAGE');seenPages.add(signature);total=count;const parsed=market.history(raw,now,divisor);for(const row of parsed.rows)if(!points.has(row.date))points.set(row.date,row);rejected+=parsed.rejected;received+=raw.data.length;pages.push({url,rows:raw.data.length});
 }
 const rows=[...points.values()].sort((a,b)=>a.date.localeCompare(b.date));return {rows,rejected,invalidCandles:rows.filter(r=>!r.ohlcValid).length,totalReported:total,fetchedRecords:received,truncated:false,pages,retrievedAt:new Date(now).toISOString()};
}
module.exports={history};
