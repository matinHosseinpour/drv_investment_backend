'use strict';
const {createHash,randomUUID}=require('node:crypto');
const {gzipSync,gunzipSync}=require('node:zlib');
const {clean,key,parse,validDate,ReportError}=require('./iran-reports.cjs');
const {analyze}=require('./iran-analysis.cjs');
const {overview}=require('./iran-overview.cjs');
const PERIOD=4*3600_000, GAP=6000, LIMIT=12*1024*1024;
const base='https://www.codal.ir';
const PARSER_REVISION=3;
const MAX_CACHE=96*1024*1024;
function storedNotice(row){
 return notice({TracingNo:row.id,Symbol:row.symbol,CompanyName:row.name,Title:row.title,PublishDateTime:row.published,Url:row.url});
}
function notice(row){
 const id=row.TracingNo,symbol=clean(row.Symbol),title=clean(row.Title),published=clean(row.PublishDateTime);
 if(typeof row.Url!=='string'||row.Url.length>700||!Number.isSafeInteger(id)||id<=0||!symbol||symbol.length>100||!title||title.length>700||
  !validDate(published.slice(0,10))||!/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d$/.test(published))return null;
 let u;
 try{u=new URL(row.Url||'/',base);}catch{return null;}
 if(u.origin!==base||u.username||u.password||!/^\/Reports\/[a-z]+\.aspx$/i.test(u.pathname))return null;
 const serial=u.searchParams.get('LetterSerial');
 if(!/^[A-Za-z0-9+/=_-]{8,180}$/.test(serial||''))return null;
 const type=Number(u.searchParams.get('let'))||0;
 if([20,2020].includes(type)&&(u.pathname!=='/Reports/Decision.aspx'||[...u.searchParams].some(([k,v])=>
  k!=='LetterSerial'&&(!['rt','ct','ft','let'].includes(k)||!/^-?\d{1,6}$/.test(v)))))return null;
 const sheets=type===58?[-1]:type===8?[4]:type===6?[1,0,9]:[20,2020].includes(type)?[-1]:[];
 return {id,symbol,title,name:clean(row.CompanyName).slice(0,160),published,type,serial,url:u.href,
  sheets:row.HasHtml===false||row.IsEstimate||/شرکت فرعی|\(شرکت /.test(title)?[]:sheets};
}
function reportUrl(n,sheet){
 const params=new URLSearchParams({LetterSerial:n.serial});
 if(sheet>=0)params.set('sheetId',sheet);
 if([20,2020].includes(n.type)){
  const link=new URL(n.url);
  if(link.origin!==base||link.pathname!=='/Reports/Decision.aspx')throw Error('path');
  return link.href;
 }
 return base+'/Reports/'+(n.type===58?'MonthlyActivity':'InterimStatement')+'.aspx?'+params;
}
function urlFor(job){
 if(job.directory)return 'https://search.codal.ir/api/search/v1/companies';
 if(job.notice)return reportUrl(job.notice,job.sheet);
 const params=new URLSearchParams({PageNumber:String(job.page),search:'true'});
 if(job.symbol)params.set('Symbol',job.symbol);
 if(job.letter)params.set('LetterType',String(job.letter));
 return 'https://search.codal.ir/api/search/v2/q?'+params;
}
function extract(html,n,sheet){
 const {grids,...fact}=parse(html,n,sheet);
 return {...fact,id:n.id,sheet,symbol:n.symbol,name:n.name,title:n.title,published:n.published,
  url:reportUrl(n,sheet),digest:createHash('sha256').update(html).digest('hex'),grids};
}
function exchange(db,seed=[],issuers=[]){
 db.exec(`
 CREATE TABLE IF NOT EXISTS ir_issuers(symbol TEXT PRIMARY KEY,name TEXT,isic TEXT,industry INTEGER,market INTEGER,sector INTEGER);
 CREATE TABLE IF NOT EXISTS ir_state(k TEXT PRIMARY KEY,v INTEGER);
 CREATE TABLE IF NOT EXISTS ir_jobs(k TEXT PRIMARY KEY,body TEXT,priority INTEGER,due INTEGER,tries INTEGER DEFAULT 0);
 CREATE INDEX IF NOT EXISTS ir_due ON ir_jobs(priority,due);
 CREATE INDEX IF NOT EXISTS ir_retry_due ON ir_jobs(due) WHERE tries>0;
 CREATE TABLE IF NOT EXISTS ir_notices(id INTEGER PRIMARY KEY,symbol TEXT,name TEXT,published TEXT,title TEXT,url TEXT,via TEXT);
 CREATE INDEX IF NOT EXISTS ir_n_symbol ON ir_notices(symbol,published);
 CREATE TABLE IF NOT EXISTS ir_facts(id INTEGER,sheet INTEGER,symbol TEXT,isic TEXT,day TEXT,kind TEXT,data TEXT,via TEXT,PRIMARY KEY(id,sheet));
 CREATE INDEX IF NOT EXISTS ir_f_symbol ON ir_facts(symbol,day);
 CREATE INDEX IF NOT EXISTS ir_isic ON ir_facts(isic,symbol);
 CREATE TABLE IF NOT EXISTS ir_grids(id INTEGER,sheet INTEGER,data BLOB,PRIMARY KEY(id,sheet));
 CREATE TABLE IF NOT EXISTS ir_issues(id INTEGER,sheet INTEGER,reason TEXT,PRIMARY KEY(id,sheet));
 CREATE TABLE IF NOT EXISTS ir_recovery(id INTEGER,sheet INTEGER,revision INTEGER,attempted INTEGER,attempts INTEGER,
  original TEXT,resolved INTEGER,PRIMARY KEY(id,sheet));
 CREATE TABLE IF NOT EXISTS ir_rejected(id INTEGER,sheet INTEGER,html BLOB,digest TEXT,PRIMARY KEY(id,sheet));
 CREATE TABLE IF NOT EXISTS ir_quotes(name TEXT,day TEXT,id INTEGER,data TEXT,via TEXT,PRIMARY KEY(name,day,id));
 `);
 const get=k=>db.prepare('SELECT v FROM ir_state WHERE k=?').get(k)?.v||0;
 const set=(k,v)=>db.prepare('INSERT OR REPLACE INTO ir_state VALUES(?,?)').run(k,v);
 function put(k,job,priority,due=0){
  db.prepare('INSERT INTO ir_jobs(k,body,priority,due) VALUES(?,?,?,?) ON CONFLICT(k) DO UPDATE SET priority=min(priority,excluded.priority)').run(k,JSON.stringify(job),priority,due);
 }
 function directory(items){
  if(!Array.isArray(items)||items.length>20000)throw Error('directory');
  const rows=items.filter(r=>r.t===1&&[0,1,2].includes(r.st)&&r.sy&&r.n);
  if(rows.length<500)throw Error('directory');
  db.exec('DELETE FROM ir_issuers');
  const add=db.prepare('INSERT OR REPLACE INTO ir_issuers VALUES(?,?,?,?,?,?)');
  for(const r of rows)add.run(clean(r.sy),clean(r.n),clean(r.i),r.IG,r.st,r.RT);
 }
 if(issuers.length&&!db.prepare('SELECT 1 FROM ir_issuers LIMIT 1').get())db.transaction(directory)(issuers);
 function record(n,via){
  return db.prepare("INSERT INTO ir_notices VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET symbol=excluded.symbol,name=excluded.name,title=excluded.title,url=excluded.url,published=excluded.published,via=excluded.via WHERE ir_notices.via!='server' AND excluded.via='server'")
   .run(n.id,n.symbol,n.name,n.published,n.title,n.url,via).changes;
 }
 // An issue stays visible until the exact ticket and sheet pass validation.
 function resolved(id,sheet,now){
  if(db.prepare('DELETE FROM ir_issues WHERE id=? AND sheet=?').run(id,sheet).changes){
   db.prepare('DELETE FROM ir_rejected WHERE id=? AND sheet=?').run(id,sheet);
   db.prepare('UPDATE ir_recovery SET resolved=? WHERE id=? AND sheet=?').run(now,id,sheet);
  }
 }
 function save(row,via,now=Date.now()){
  const {grids,...fact}=row;
  const {id,sheet,symbol,isic,date,kind,holdings}=fact;
  const inserted=db.prepare("INSERT INTO ir_facts VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id,sheet) DO UPDATE SET symbol=excluded.symbol,isic=excluded.isic,day=excluded.day,kind=excluded.kind,data=excluded.data,via=excluded.via WHERE ir_facts.via!='server' AND excluded.via='server'")
   .run(id,sheet,symbol,isic||null,date,kind,JSON.stringify(fact),via).changes;
  if(!inserted)return;
  if(grids)db.prepare('INSERT OR REPLACE INTO ir_grids VALUES(?,?,?)').run(id,sheet,gzipSync(JSON.stringify(grids)));
  if(holdings){
   db.prepare('DELETE FROM ir_quotes WHERE id=?').run(id);
   for(const h of holdings)if(h.cap>0&&h.market>0){
    db.prepare('INSERT OR IGNORE INTO ir_quotes VALUES(?,?,?,?,?)').run(key(h.name),date,id,JSON.stringify({...h,id,date,symbol,url:fact.url}),via);
   }
  }
  resolved(id,sheet,now);
 }
 if(seed.length&&!get('seed2'))db.transaction(()=>{
  for(const fact of seed){record(fact,'server');save(fact,'server');}
  set('seed2',1);
 })();
 // Retry each previous parser generation once. Use the original queue and
 // revalidate URLs from the index. Never issue a new request for cached HTML.
 if(get('repairVersion')<PARSER_REVISION)db.transaction(()=>{
  const rows=db.prepare(`SELECT i.sheet,i.reason,n.* FROM ir_issues i JOIN ir_notices n USING(id)
   ORDER BY row_number() OVER (PARTITION BY i.reason,i.sheet ORDER BY i.rowid),i.rowid`).all();
  for(const row of rows){
   const {id,sheet}=row,n=storedNotice(row);
   if(!n?.sheets.includes(sheet))continue;
   db.prepare('INSERT OR IGNORE INTO ir_recovery VALUES(?,?,1,NULL,0,?,NULL)').run(id,sheet,row.reason);
   if(!db.prepare('SELECT 1 FROM ir_rejected WHERE id=? AND sheet=?').get(id,sheet)){
    put('report:'+id+':'+sheet,{notice:n,sheet},3);
   }
  }
  set('repairVersion',PARSER_REVISION);
 })();
 function processReport(job,body,via,now,tries,cached=false){
  const {notice:n,sheet}=job;
  let row;
  try{row=extract(body,n,sheet);}
  catch(e){
   if(!(e instanceof ReportError||e instanceof SyntaxError))throw e;
   if(!body.includes('var datasource')&&!body.includes('ucAssemblyPRetainedEarning')&&tries<2)throw Error('document');
   const reason=e instanceof ReportError?e.message:'json';
   db.prepare('INSERT OR REPLACE INTO ir_issues VALUES(?,?,?)').run(n.id,sheet,reason);
   db.prepare(`INSERT INTO ir_recovery VALUES(?,?,?,?,1,?,NULL) ON CONFLICT(id,sheet)
    DO UPDATE SET attempted=excluded.attempted,attempts=attempts+1,revision=excluded.revision,resolved=NULL`)
    .run(n.id,sheet,PARSER_REVISION,now,reason);
   if(!cached&&via==='server'){
    db.prepare('DELETE FROM ir_rejected WHERE id=? AND sheet=?').run(n.id,sheet);
    if(body.includes('var datasource')||body.includes('ucAssemblyPRetainedEarning')){
     const blob=gzipSync(body,{level:1});
     let bytes=db.prepare('SELECT coalesce(sum(length(html)),0) n FROM ir_rejected').get().n;
     const oldest=db.prepare('SELECT rowid,length(html) size FROM ir_rejected ORDER BY rowid LIMIT 1');
     while(bytes+blob.length>MAX_CACHE&&bytes>0){
      const entry=oldest.get();
      db.prepare('DELETE FROM ir_rejected WHERE rowid=?').run(entry.rowid);
      bytes-=entry.size;
     }
     db.prepare('INSERT INTO ir_rejected VALUES(?,?,?,?)').run(n.id,sheet,blob,createHash('sha256').update(body).digest('hex'));
    }
   }
   return;
  }
  save(row,via,now);
 }
 // One offline replay per worker tick. No network call or change to the
 // shared cooldown, even if a second worker or a device currently has a lease.
 const replay=db.transaction((now=Date.now())=>{
  const entry=db.prepare(`SELECT n.*,c.sheet,c.html,c.digest FROM ir_rejected c
   JOIN ir_recovery r USING(id,sheet) JOIN ir_notices n USING(id)
   WHERE r.revision<? AND r.resolved IS NULL ORDER BY c.rowid LIMIT 1`).get(PARSER_REVISION);
  if(!entry)return false;
  const n=storedNotice(entry),{sheet,id}=entry;
  db.prepare('UPDATE ir_recovery SET revision=? WHERE id=? AND sheet=?').run(PARSER_REVISION,id,sheet);
  if(!n?.sheets.includes(sheet))return true;
  let body;
  try{body=gunzipSync(entry.html,{maxOutputLength:LIMIT}).toString('utf8');}catch{}
  if(!body||createHash('sha256').update(body).digest('hex')!==entry.digest){
   db.prepare('DELETE FROM ir_rejected WHERE id=? AND sheet=?').run(id,sheet);
   put('report:'+id+':'+sheet,{notice:n,sheet},3);
  }else processReport({notice:n,sheet},body,'server',now,2,true);
  return true;
 });
 function schedule(now){
  if(get('next')<=now){
   put('directory',{directory:true},1);
   put('refresh',{refresh:true,page:1,since:get('watermark')},0);
   set('next',now+PERIOD);
  }
  if(!get('bootstrapDone'))put('bootstrap',{bootstrap:true,page:get('bootstrap')||1,letter:58},4);
  if(!get('financialDone'))put('financial',{financial:true,page:get('financial')||1,letter:6},4);
  if(!get('historyDone'))put('history',{history:true,page:get('cursor')||1},4);
 }
 function index(job,body,via,now){
  const {Letters:letters,Page:pages,IsAttacker}=JSON.parse(body);
  if(IsAttacker||!Array.isArray(letters)||letters.length>100||!Number.isInteger(pages)||pages<0||pages>200000||
     (!letters.length&&!job.symbol&&job.page===1))throw Error('index');
  const batch=letters.map(notice).filter(Boolean);
  if(letters.length&&!batch.length)throw Error('index');
  // A symbol lookup also needs historical payouts. Keep only the latest
  // filing per fiscal year for the four years displayed in the overview.
  const assemblies=new Set();
  for(const n of batch){
   if(job.symbol&&job.letter===20){
    const year=n.title.match(/1[34]\d\d\/\d\d\/\d\d/)?.[0];
    if(key(job.symbol)!==key(n.symbol)||!year||!n.sheets.length||![20,2020].includes(n.type)||assemblies.has(year)||assemblies.size>=4)continue;
    assemblies.add(year);
   }
   if(job.symbol&&key(job.symbol)!==key(n.symbol))continue;
   if(issuers.length&&!db.prepare('SELECT 1 FROM ir_issuers WHERE symbol=?').get(n.symbol))continue;
   const fresh=record(n,via);
   if(!fresh&&!job.symbol&&via!=='server')continue;
   for(const sheet of n.sheets){
    if(!job.symbol&&db.prepare('SELECT 1 FROM ir_issues WHERE id=? AND sheet=?').get(n.id,sheet))continue;
    const present=db.prepare('SELECT via FROM ir_facts WHERE id=? AND sheet=?').get(n.id,sheet);
    if(present&&(present.via==='server'||via!=='server'))continue;
    if(via==='server'){
     db.prepare('DELETE FROM ir_jobs WHERE k=?').run('verify:report:'+n.id+':'+sheet);
     db.prepare('UPDATE ir_jobs SET body=? WHERE k=?').run(JSON.stringify({notice:n,sheet}),'report:'+n.id+':'+sheet);
    }
    put('report:'+n.id+':'+sheet,{notice:n,sheet},job.symbol?2:job.refresh?3:6);
   }
  }
  const more=letters.length&&job.page<pages;
  if(job.refresh){
   const head=job.head||Number(batch[0]?.published.replace(/\D/g,''));
   const oldest=Number(batch.at(-1)?.published.replace(/\D/g,''));
   if(more&&job.since&&oldest>=job.since)put('refresh',{...job,head,page:job.page+1},0);
   else{
    if(via==='server')set('watermark',Math.max(head,get('watermark')));
    set('checked',now);set('fromClient',via==='server'?0:1);
   }
  }else if(job.financial){
   if(more&&job.page<90)set('financial',job.page+1);
   else set('financialDone',1);
  }else if(job.bootstrap){
   if(more&&job.page<60)set('bootstrap',job.page+1);
   else set('bootstrapDone',1);
  }else if(job.history){
   if(more)set('cursor',job.page+1);
   else set('historyDone',1);
  }
 }
 // A single flight for both routes. A page cannot submit a URL or a calculation.
 let lease=null;
 function take(via,now=Date.now()){
  if(lease?.until>now||now<get('after')||now<get('leasedUntil'))return null;
  if(lease){lease=null;set('after',now+GAP);return null;}
  if(via!=='server'&&now>=get('fallback'))return null;
  // A single broken response must not freeze unrelated filings for 15
  // minutes if there is no participating browser. Only probe with a real
  // queued task, sharing the same lease, retry limits and global cooldown.
  if(via==='server'&&now<get('fallback')&&now<get('probe'))return null;
  schedule(now);
  const phase=get('phase')%5;
  // Do not starve either the archive or reports while a new listing is being paginated.
  const row=db.prepare("SELECT * FROM ir_jobs WHERE due<=? AND (? OR (k!='directory' AND k NOT LIKE 'verify:%')) ORDER BY priority,due,rowid LIMIT 1").get(now,via==='server'?1:0);
  if(!row)return null;
  const verify=via==='server'&&phase===1&&row.priority===4&&db.prepare('SELECT * FROM ir_jobs WHERE priority=5 AND due<=? LIMIT 1').get(now);
  // Newly discovered jobs have due=0. Without a turn of their own, past-due
  // retries sort behind an ever-growing archive. Keep verification server-only.
  const retry=phase===2&&row.priority>=4&&db.prepare(`SELECT * FROM ir_jobs
   WHERE tries>0 AND due<=? AND priority>=4 AND (? OR (k!='directory' AND k NOT LIKE 'verify:%'))
   ORDER BY due,rowid LIMIT 1`).get(now,via==='server'?1:0);
  const chosen=retry||verify||(row.priority===4&&phase!==0?db.prepare('SELECT * FROM ir_jobs WHERE due<=? AND priority=6 ORDER BY priority,due,rowid LIMIT 1').get(now)||row:row);
  const job=JSON.parse(chosen.body);
  set('phase',phase+1);set('leasedUntil',now+120000);
  lease={...chosen,job,via,token:randomUUID(),until:now+120000,chunks:[]};
  return {token:lease.token,url:urlFor(job),limit:job.notice||job.directory?LIMIT:256*1024};
 }
 const exclusive=db.transaction(take);
 const claim=(via,now)=>exclusive.immediate(via,now);
 function complete(via,token,body,error=0,retry=0,now=Date.now()){
  if(!lease||lease.token!==token||lease.via!==via||now>=lease.until)throw Error('lease');
  const {k,job,tries}=lease;
  lease=null;set('leasedUntil',0);set('after',now+GAP);
  if(body&&(/"IsAttacker"\s*:\s*true/i.test(body)||/<title[^>]*>\s*(?:تأیید کاربر|تایید کاربر|captcha|access denied)/i.test(body))){
   error=403;set('fallback',0);
  }
  try{
   if(error||!body||Buffer.byteLength(body)>(job.notice||job.directory?LIMIT:256*1024))throw Error('transport');
   db.transaction(()=>{
    db.prepare('DELETE FROM ir_jobs WHERE k=?').run(k);
    if(job.directory)directory(JSON.parse(body));
    else if(!job.notice)index(job,body,via,now);
    else{
     processReport(job,body,via,now,tries);
     if(via!=='server')put('verify:'+k,{...job,verify:true},5,now+PERIOD);
    }
   })();
   if(via==='server'){
    set('fallback',0);set('probe',0);set('outages',0);
   }
   set('failed',0);
  }catch{
   set('failed',get('failed')+1);
   const blocked=error===429||error===403||retry>0;
   const fallback=!blocked&&via==='server'&&(error===-1||error===502||error===503||get('failed')>=3);
   if(fallback){
    const outages=Math.min(5,get('outages')+1);
    set('outages',outages);
    set('fallback',now+15*60_000);
    set('probe',now+Math.min(15*60_000,60000*2**(outages-1)));
   }
   const pause=blocked?Math.max(retry,PERIOD):fallback&&tries===0?GAP:Math.min(PERIOD,30000*2**Math.min(tries,9));
   if(blocked)set('fallback',0);
   if(blocked||get('failed')>=3&&!fallback)set('after',now+pause);
   db.prepare('UPDATE ir_jobs SET due=?,tries=tries+1 WHERE k=?').run(now+pause,k);
   return false;
  }
  return true;
 }
 function upload(via,{token,chunk,index,last,error,retry},now=Date.now()){
  if(!lease||token!==lease.token||lease.via!==via||lease.until<=now)throw Error('lease');
  if(error)return complete(via,token,null,Number(error)||-1,Math.max(0,Math.min(86400000,Number(retry)||0)),now);
  if(index!==lease.chunks.length||index>=180||typeof chunk!=='string'||chunk.length>28000||!/^[a-z0-9+/=]+$/i.test(chunk))throw Error('chunk');
  lease.chunks.push(Buffer.from(chunk,'base64'));
  if(!last)return true;
  let html;
  try{html=gunzipSync(Buffer.concat(lease.chunks),{maxOutputLength:LIMIT}).toString('utf8');}catch{throw Error('gzip');}
  return complete(via,token,html,0,0,now);
 }
 function prioritize(symbol,now=Date.now()){
  if(issuers.length&&!db.prepare('SELECT 1 FROM ir_issuers WHERE symbol=?').get(symbol))throw Error('symbol');
  if(!/^[\u0621-\u063a\u0641-\u064a\u067e\u0686\u0698\u06a9\u06af\u06cc0-9 ]{2,32}$/.test(symbol))throw Error('symbol');
  if(get('lookup:'+symbol)>now-PERIOD)return;
  if(db.prepare('SELECT count(*) n FROM ir_jobs WHERE priority<=2').get().n>150)throw Error('busy');
  set('lookup:'+symbol,now);
  for(const letter of [0,58,6,20])put('symbol:'+symbol+':'+letter,{symbol,page:1,letter},1);
 }
 function list(){
  const checked=get('checked');
  const failures=db.prepare(`SELECT i.id,i.sheet,n.symbol,n.url,i.reason,r.attempted,
   EXISTS(SELECT 1 FROM ir_jobs j WHERE j.k='report:'||i.id||':'||i.sheet OR j.k='verify:report:'||i.id||':'||i.sheet) queued
   FROM ir_issues i JOIN ir_notices n USING(id) LEFT JOIN ir_recovery r USING(id,sheet)
   ORDER BY i.rowid DESC LIMIT 50`).all();
  return {items:db.prepare('SELECT c.*,max(f.day) day,count(f.id) reports FROM ir_issuers c LEFT JOIN ir_facts f ON f.symbol=c.symbol GROUP BY c.symbol ORDER BY day DESC,reports DESC,c.market,c.symbol').all(),
   failures,recovered:db.prepare('SELECT count(*) n FROM ir_recovery WHERE resolved IS NOT NULL').get().n,
   checked:checked||null,next:get('next')||null,stale:!checked||Date.now()-checked>PERIOD,provisional:!!get('fromClient'),
   probe:get('probe')||null,fallback:get('fallback')>Date.now(),paused:get('after')>Date.now()+GAP?get('after'):null,
   pending:db.prepare('SELECT count(*) n FROM ir_jobs').get().n,retrying:db.prepare('SELECT count(*) n FROM ir_jobs WHERE tries>0').get().n,
   issues:db.prepare('SELECT count(*) n FROM ir_issues').get().n,
   pages:get('cursor')?get('cursor')-1:0,historyDone:!!get('historyDone')};
 }
 function grids(id,sheet){
  const r=db.prepare('SELECT data FROM ir_grids WHERE id=? AND sheet=?').get(id,sheet);
  return r?JSON.parse(gunzipSync(r.data)):null;
 }
 function detail(symbol){
  const rows=db.prepare('SELECT data,via FROM ir_facts WHERE symbol=? ORDER BY day DESC LIMIT 480').all(symbol).map(r=>({...JSON.parse(r.data),provisional:r.via!=='server'}));
  const issuer=db.prepare('SELECT * FROM ir_issuers WHERE symbol=?').get(symbol);
  const quotes=issuer||rows.length?db.prepare('SELECT data,via FROM ir_quotes WHERE name=? ORDER BY day DESC,id DESC LIMIT 200').all(key(issuer?.name||rows[0].name)).map(r=>({...JSON.parse(r.data),provisional:r.via!=='server'})):[];
  const byDay=new Map();
  for(const quote of quotes){
   const q=byDay.get(quote.date);
   if(!q||q.provisional&&!quote.provisional)byDay.set(quote.date,quote);
   else if(q.provisional===quote.provisional&&q.cap!==quote.cap)q.cap=null;
  }
  const notices=db.prepare('SELECT n.*,group_concat(i.reason) issue FROM ir_notices n LEFT JOIN ir_issues i ON i.id=n.id WHERE n.symbol=? GROUP BY n.id ORDER BY published DESC LIMIT 120').all(symbol).map(({via,...r})=>({...r,provisional:via!=='server'}));
  const analysis=analyze(rows,[...byDay.values()]);
  return {symbol,issuer,notices,...analysis,overview:overview(analysis,rows,id=>grids(id,1))};
 }
 function group(symbol){
  const primary=db.prepare("SELECT day, json_extract(data,'$.table') AS template FROM ir_facts WHERE symbol=? AND kind='sales' ORDER BY day DESC,(via='server') DESC,id DESC LIMIT 1").get(symbol);
  if(!primary)return {peers:[],industry:[]};
  const entries=db.prepare(`WITH ranked AS (
   SELECT f.symbol,f.day AS date,f.via!='server' AS provisional,json_extract(f.data,'$.current') AS current,
     json_extract(f.data,'$.cumulative') AS cumulative,json_extract(f.data,'$.months') AS months,
     json_extract(f.data,'$.table') AS "table",json_extract(f.data,'$.url') AS url,
     row_number() OVER (PARTITION BY f.symbol,f.day ORDER BY (f.via='server') DESC,f.id DESC) AS seq
   FROM ir_issuers i JOIN ir_facts f ON f.symbol=i.symbol WHERE i.industry=(SELECT industry FROM ir_issuers WHERE symbol=?)
     AND f.kind='sales' AND f.day BETWEEN ? AND ?)
   SELECT * FROM ranked WHERE seq=1 AND "table"=? ORDER BY date DESC,current DESC`)
   .all(symbol,(Number(primary.day.slice(0,4))-2)+'/01/01',primary.day,primary.template);
  const totals=new Map();
  for(const r of entries){
   if(!totals.has(r.date))totals.set(r.date,{date:r.date,current:0,count:0,provisional:false});
   const total=totals.get(r.date);
   total.current+=r.current;total.count++;total.provisional||=!!r.provisional;
  }
  return {peers:entries.filter(r=>r.date===primary.day),industry:[...totals.values()]};
 }
 return {list,detail,group,claim,complete,upload,prioritize,replay,grids};
}
module.exports={exchange,extract,notice,urlFor,reportUrl,PERIOD,GAP,LIMIT};
