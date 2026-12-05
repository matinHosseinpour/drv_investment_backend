// Explicit import of the public Alanchand EUR/AED archive. The existing
// provider observations remain authoritative; this archive fills dates only.
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib'),crypto=require('node:crypto');
const source=require('../engine/iran-market-sources.cjs');
const folder=process.argv[2];if(!folder)throw Error('PUBLIC_ARCHIVE_DIRECTORY_REQUIRED');
const file=path.join(__dirname,'../seed/iran-market-history.json.gz'),document=JSON.parse(zlib.gunzipSync(fs.readFileSync(file))),now=Date.now(),today=source.tehranDate(now);
for(const id of ['eur','aed']){
 const bytes=fs.readFileSync(path.join(folder,'alanchand-'+id+'.json')),raw=JSON.parse(bytes),parsed=source.alanchandRows(raw.price,now),rows=parsed.rows.filter(r=>r.date>='1999-01-01'&&r.date<today);
 if(!rows.length)throw Error('EMPTY_CURRENCY_ARCHIVE');
 document.assets[id+'_supplement']={id:id+'_supplement',rows,source:'Alanchand',sourceUrls:['https://alanchand.com/currencies-price/archive/'+id],sourceUnit:'IRT',unit:'IRT',divisor:1,retrievedAt:new Date(now).toISOString(),rawSha256:crypto.createHash('sha256').update(bytes).digest('hex'),publicationAvailability:'not_original_vintage',archiveNote:'Provider compiles pre-2022 history from external public archives. Original issue timestamps are unavailable.',providerFullyRetrieved:true,requestedWindowReached:rows[0].date<='1999-01-01',earliestProviderDate:rows[0].date,method:'Published native archive dates and prices in toman. No cross-rate substitution, interpolation or generated candles.',coverage:{first:rows[0].date,last:rows.at(-1).date,observations:rows.length,requestedStart:'2000-01-01',warmupStart:'1999-01-01'}};
 console.log(JSON.stringify({id,coverage:document.assets[id+'_supplement'].coverage}));
}
fs.writeFileSync(file+'.tmp',zlib.gzipSync(JSON.stringify(document)));fs.renameSync(file+'.tmp',file);
