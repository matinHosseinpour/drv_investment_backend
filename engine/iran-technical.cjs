'use strict';
const {gzipSync,gunzipSync,createGunzip}=require('node:zlib');
const https=require('node:https');
const {Readable}=require('node:stream');
const {clean}=require('./iran-reports.cjs');
const base='https://webgw.tse.ir/InstrumentProvider/api/v1/';
const validId=id=>typeof id==='string'&&/^IRO[1357T][A-Z0-9]{4}00[01]1$/.test(id);
const archiveUrl=id=>base+'History/Archive/fa?InstrumentId='+id;
const hour=3600000,day=24*hour,limit=10*1024*1024;
const tehran=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'});
const positive=n=>Number.isSafeInteger(n)&&n>0;
const key=s=>clean(s).replace(/\s/g,'');
function identify(result,symbol){
 if(!Array.isArray(result?.items)||result.hasNextPage||result.totalCount>result.items.length)return null;
 const matches=result.items.filter(x=>key(x.instrument_Name)===key(symbol)&&validId(x.instrumentid)&&
  x.markettypeid==='NO'&&clean(x.subgroupname).includes('سهام عادی'));
 return matches.length===1?matches[0].instrumentid:null;
}
function history(raw,isin,now){
 if(!validId(isin)||!Array.isArray(raw)||!raw.length)throw Error('empty');
 const today=tehran.format(now),seen=new Map();
 let rejected=0;
 for(const r of raw){
  if(r?.instrumentid!==isin)throw Error('identity');
  const date=String(r.lasttradedate).slice(0,10);
  const {firstPrice:open,highvalue:high,lowvalue:low,lastprice:close,tradevolume:volume}=r;
  if(!/^\d{4}-\d\d-\d\d$/.test(date)||date.replaceAll('-','')!==String(r.devenrlc)||date>today||
     !Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||
     ![open,high,low,close,volume].every(positive)||low>Math.min(open,close)||high<Math.max(open,close)){
   rejected++;continue;
  }
  const bar={date,open,high,low,close,volume,ohlcValid:true,settlement:positive(r.closingprice)?r.closingprice:null,
   previous:positive(r.yesterdayPrice)?r.yesterdayPrice:null};
  if(seen.has(date)){
   if(JSON.stringify(seen.get(date))!==JSON.stringify(bar))throw Error('conflict');
   rejected++;
  }else seen.set(date,bar);
 }
 const rows=[...seen.values()].sort((a,b)=>a.date.localeCompare(b.date));
 if(!rows.length)throw Error('invalid');
 return {rows,rejected};
}
// Let the total timeout cover the TLS handshake too. No cookies or redirects.
function getArchive(url,{signal}){
 return new Promise((resolve,reject)=>{
  https.get(url,{signal,headers:{Accept:'application/json','Accept-Encoding':'gzip'}},res=>{
   const stream=res.headers['content-encoding']==='gzip'?res.pipe(createGunzip()):res;
   if(stream!==res){
    res.on('error',e=>stream.destroy(e));
    stream.on('close',()=>res.destroy());
   }
   resolve({ok:res.statusCode===200,status:res.statusCode,headers:new Headers(res.headers),body:Readable.toWeb(stream)});
  }).on('error',reject);
 });
}
async function download(url,request,signal,now){
 const response=await request(url,{redirect:'error',credentials:'omit',signal:AbortSignal.any([signal,AbortSignal.timeout(210000)])});
 const after=response.headers.get('retry-after');
 const retry=after?(/^\d+$/.test(after)?Number(after)*1000:Date.parse(after)-now()):0;
 const restricted=[401,403,429].includes(response.status)||/text\/html/i.test(response.headers.get('content-type')||'');
 if(!response.ok||restricted||!response.body||Number(response.headers.get('content-length'))>limit){
  await response.body?.cancel();
  throw Object.assign(Error('upstream'),{restricted,retry});
 }
 const parts=[];let length=0;
 for await(const part of response.body){
  if((length+=part.length)>limit)throw Error('size');
  parts.push(part);
 }
 const body=Buffer.concat(parts).toString('utf8').trim();
 if(body.startsWith('<'))throw Object.assign(Error('html'),{restricted:true});
 return JSON.parse(body);
}
const encode=value=>gzipSync(JSON.stringify(value));
const decode=value=>JSON.parse(gunzipSync(value).toString('utf8'));
// Only the dedicated worker contacts TSE. SQLite also fences concurrent processes
// and retains the shared hourly budget and Retry-After across service restarts.
function technical(db,seed,{request=getArchive,now=Date.now,signal=new AbortController().signal}={}){
 db.exec(`CREATE TABLE IF NOT EXISTS ir_technical(
  symbol TEXT PRIMARY KEY,name TEXT NOT NULL,isin TEXT,archive BLOB,received INTEGER,
  due INTEGER NOT NULL DEFAULT 0,failure TEXT,queued INTEGER);
 CREATE TABLE IF NOT EXISTS ir_tse_gate(
  id INTEGER PRIMARY KEY,next INTEGER,start INTEGER,used INTEGER,blocked INTEGER,errors INTEGER);
 INSERT OR IGNORE INTO ir_tse_gate VALUES(1,0,0,0,0,0);`);
 const issuer=db.prepare('SELECT name FROM ir_issuers WHERE symbol=?');
 const entry=db.prepare('SELECT * FROM ir_technical WHERE symbol=?');
 const gate=db.prepare('SELECT * FROM ir_tse_gate WHERE id=1');
 const put=db.prepare(`INSERT INTO ir_technical(symbol,name,isin,archive,received,due) VALUES(?,?,?,?,?,?)
 ON CONFLICT(symbol) DO UPDATE SET name=excluded.name,isin=excluded.isin,archive=excluded.archive,
 received=excluded.received,due=excluded.due,failure=NULL,queued=NULL`);
 const lookup=(symbol,name)=>{
  const match=seed.directory[symbol];
  return match?.name===name&&validId(match.id)?match.id:null;
 };
 db.transaction(()=>{
  for(const [symbol,snapshot] of Object.entries(seed.snapshots)){
   const name=issuer.get(symbol)?.name;
   if(!name||lookup(symbol,name)!==snapshot.isin||entry.get(symbol))continue;
   put.run(symbol,name,snapshot.isin,encode(snapshot.history),snapshot.received,snapshot.received+4*hour);
  }
 }).immediate();
 // Portfolio reads need only the last validated bar. Never retain full histories per holding.
 const metadata=db.prepare('SELECT symbol,name,isin,due,received,queued,failure FROM ir_technical WHERE symbol=?');
 const tails=new Map();
 function read(symbol,enabled,lastOnly=false){
  const name=issuer.get(symbol)?.name;
  if(!name)return null;
  let record=(lastOnly?metadata:entry).get(symbol);
  const time=now(),state=gate.get(),id=lookup(symbol,name);
  if(record?.name!==name||id&&record?.isin!==id){
   record={name,symbol,isin:id,due:0};
   if(enabled)put.run(symbol,name,id,null,null,0);
  }
  const paused=state.blocked>time;
  if(enabled&&!paused&&record.due<=time&&record.queued==null){
   db.prepare('UPDATE ir_technical SET queued=? WHERE symbol=? AND queued IS NULL').run(time,symbol);
   record.queued=time;
  }
  let data;
  if(lastOnly&&record.received){
   const tail=tails.get(symbol);
   if(tail?.received===record.received&&tail.isin===record.isin) data=tail;
   else record=entry.get(symbol);
  }
  if(!data){
   data=record.archive?decode(record.archive):{rows:[],rejected:0};
   if(lastOnly){
    data={received:record.received,isin:record.isin,rows:data.rows.slice(-1),rejected:data.rejected};
    if(record.received)tails.set(symbol,data);
   }
  }
  const {rows,rejected}=data;
  const latest=rows.at(-1)?.date;
  const status=!enabled?'offline':paused?'paused':record.queued!=null?'queued':record.failure||'ready';
  return {symbol,isin:record.isin,source:record.isin?archiveUrl(record.isin):null,rows,rejected,status,
   received:record.received||null,next:!enabled?null:Math.max(state.blocked,record.due,state.next),
   stale:!!latest&&(time-record.received>day||Date.parse(tehran.format(time))-Date.parse(latest)>3*day)};
 }
 const claim=db.transaction(()=>{
  const time=now(),g=gate.get();
  if(time<Math.max(g.next,g.blocked))return;
  const job=db.prepare(`SELECT q.* FROM ir_technical q JOIN ir_issuers i ON q.symbol=i.symbol AND q.name=i.name
   WHERE q.queued IS NOT NULL AND q.due<=? ORDER BY q.queued LIMIT 1`).get(time);
  if(!job)return;
  if(time>=g.start+hour){g.start=time;g.used=0;}
  if(g.used>=90){
   db.prepare('UPDATE ir_tse_gate SET blocked=? WHERE id=1').run(g.start+hour);return;
  }
  db.prepare('UPDATE ir_tse_gate SET next=?,start=?,used=? WHERE id=1').run(time+225000,g.start,g.used+1);
  return job;
 });
 async function tick(){
  const state=gate.get();
  if(signal.aborted||Math.max(state.next,state.blocked)>now())return;
  const job=claim.immediate();
  if(!job)return;
  const {symbol,name,isin}=job;
  const url=isin?archiveUrl(isin):base+'Instrument/ActiveInstruments/fa?PageNumber=1&PageSize=10&SimpleSearchText='+encodeURIComponent(symbol);
  let result,error;
  try{
   const raw=await download(url,request,signal,now);
   result=isin?history(raw,isin,now()):identify(raw,symbol);
   if(!result)throw Error('unknown');
   if(job.archive){
    const previous=decode(job.archive).rows;
    const dates=new Set(result.rows.map(row=>row.date));
    if(previous.some(row=>!dates.has(row.date)))throw Error('regression');
   }
  }catch(e){error=e;}
  if(signal.aborted)return;
  db.transaction(()=>{
   const time=now(),g=gate.get();
   const unavailable=error&&['unknown','empty'].includes(error.message);
   const errors=error&&!unavailable?Math.min(8,g.errors+1):0;
   const delay=errors?Math.min(4*hour,30000*2**(errors-1)):0;
   const pause=Math.max(error?.restricted?4*hour:0,Number.isFinite(error?.retry)?error.retry:0,errors>=3?delay:0);
   db.prepare('UPDATE ir_tse_gate SET next=?,blocked=?,errors=? WHERE id=1').run(time+Math.max(12000,delay),Math.max(g.blocked,time+pause),errors);
   const current=entry.get(symbol);
   if(current?.name!==name||current.isin!==isin)return;
   if(error){
    db.prepare('UPDATE ir_technical SET failure=?,due=?,queued=NULL WHERE symbol=?')
     .run(unavailable?'unavailable':'failed',time+Math.max(pause,unavailable?day:hour/2),symbol);
   }else if(!isin){
    db.prepare('UPDATE ir_technical SET isin=?,failure=NULL WHERE symbol=?').run(result,symbol);
   }else{
    const local=new Date(time+3.5*hour);
    const active=![4,5].includes(local.getUTCDay())&&local.getUTCHours()>=8&&local.getUTCHours()<16;
    put.run(symbol,name,isin,encode(result),time,time+(active?hour/2:4*hour));
   }
  }).immediate();
 }
 return {read,tick,latest:(symbol,enabled)=>read(symbol,enabled,true)};
}
module.exports={history,technical,identify,validId};
