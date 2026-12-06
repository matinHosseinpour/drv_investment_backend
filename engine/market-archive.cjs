const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
let seed;
function archive(){return seed??=JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname,'../seed/iran-market-history.json.gz'))));}
function coverage(rows,start='2000-01-01'){
 const dates=[...new Set(rows.filter(r=>Number.isFinite(Array.isArray(r)?r[1]:r.close??r.value)).map(r=>Array.isArray(r)?r[0]:r.date).filter(d=>d>=start))].sort();
 return {requestedStart:start,first:dates[0]||null,last:dates.at(-1)||null,observations:dates.length,status:!dates.length?'unavailable':dates[0]>start?'partial':'available',missingBefore:dates[0]>start?{from:start,through:require('./gold-ridge-engine.js').addDays(dates[0],-1)}:null,policy:'Native observations only; no interpolation, estimated annual rates, fabricated candles or pre-inception values. Observation date does not prove original publication availability.'};
}
function fullCoverage(rows){const dates=rows.filter(r=>Number.isFinite(Array.isArray(r)?r[1]:r.close??r.value)).map(r=>Array.isArray(r)?r[0]:r.date).filter(Boolean).sort();return {...coverage(rows,dates[0]||'2000-01-01'),scope:'all_stored_observations'};}
// Supplemental archives fill dates only. Existing stored observations win.
function merge(id,current){
 const document=archive(),sources=[document.assets[id],...(id==='usd'?[document.assets.usd_pre2011]:[]),document.assets[id+'_supplement'],...(id==='usd'?[document.assets.usd_long_history]:[])].filter(Boolean),map=new Map();
 for(const source of [...sources].reverse())for(const row of source.rows)map.set(row.date,row);
 for(const row of current?.rows||[])map.set(row.date,row);
 const rows=[...map.values()].sort((a,b)=>a.date.localeCompare(b.date));
 return {...(sources[0]||{}),...current,rows,coverage:coverage(rows),archiveSources:sources.map(({rows,...s})=>s),retrievedAt:current?.retrievedAt||document.retrievedAt,method:'Published original source prices in the explicit asset unit; supplemental archives fill missing dates only. No synthetic observations.'};
}
module.exports={archive,coverage,fullCoverage,merge};
