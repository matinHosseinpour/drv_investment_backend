// Isolated preview only: temporary DB, random credentials in memory, no production data.
import {spawn} from 'node:child_process';
import {mkdtemp,rm,readFile,mkdir,writeFile,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
export async function preview({backend,front,build=true,mockSms=false}){
 const directory=await mkdtemp(path.join(tmpdir(),'chart-release-')),children=[],origin='http://127.0.0.1:3315',api='http://127.0.0.1:3415',token=randomBytes(32).toString('base64url'),password=randomBytes(32).toString('base64url'),next=createRequire(path.join(front,'package.json')).resolve('next/dist/bin/next');
 // Capture endpoints never run collectors or read the developer's storage/.env secrets.
 const env={PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,PYTHON_BIN:path.join(backend,'.venv/bin/python'),CHART_ISOLATED_PREVIEW:process.env.CHART_PREVIEW_INSTALLED_RUNTIME==='true'?'false':'true',NODE_ENV:'test',AUTO_REFRESH:'false',APP_ORIGIN:origin,COOKIE_SECURE:'false',STORAGE_DIR:directory,BOOTSTRAP_TOKEN:token,HOST:'127.0.0.1',PORT:'3415',API_INTERNAL_URL:api,NEXT_DIST_DIR:'.next-release'};
 function start(exe,args,cwd){const p=spawn(exe,args,{cwd,env,stdio:['ignore','pipe','pipe']});children.push(p);if(process.env.CHART_PREVIEW_DEBUG==='true')for(const stream of [p.stdout,p.stderr])stream.on('data',chunk=>{for(const line of chunk.toString().split('\n'))if(/ERROR|TypeError|RangeError|^\s+at /.test(line))process.stderr.write(line+'\n');});p.stdout.resume();p.stderr.resume();return p;}
 async function run(exe,args,cwd){const p=start(exe,args,cwd);await new Promise((resolve,reject)=>{p.once('error',()=>reject(Error('PREVIEW_PROCESS_FAILED')));p.once('exit',code=>code===0?resolve():reject(Error('PREVIEW_BUILD_FAILED')));});}
 async function stop(){for(const p of children)if(p.exitCode===null)p.kill('SIGTERM');await Promise.all(children.map(p=>p.exitCode!==null?null:new Promise(resolve=>{p.once('exit',resolve);setTimeout(()=>{if(p.exitCode===null)p.kill('SIGKILL');resolve();},3000).unref();})));await rm(directory,{force:true,recursive:true});}
 async function wait(url){for(let i=0;i<240;i++){try{const r=await fetch(url);if(r.ok)return;}catch{}await pause(500);}throw Error('PREVIEW_NOT_READY');}
 try{
  // Refuse to claim an existing unrelated process as this isolated preview.
  const {createServer}=await import('node:net');for(const port of [3315,3415])await new Promise((resolve,reject)=>{const s=createServer();s.once('error',()=>reject(Error('PREVIEW_PORT_BUSY')));s.listen(port,'127.0.0.1',()=>s.close(resolve));});
  await run('npm',['run','build'],backend);if(build)await run(process.execPath,[next,'build'],front);
  if(process.env.CHART_RELEASE_GOLD_D1_DIR){
   const source=process.env.CHART_RELEASE_GOLD_D1_DIR;
   const archive=JSON.parse(await readFile(path.join(source,'gold-d1.json'),'utf8'));
   if(archive.profile!=='online_reconstruction'||!archive.records.some(row=>row.actual>0&&row.appliedModel==='V23-D1-LC'))throw Error('GOLD_D1_PREVIEW_DATA_REQUIRED');
   await writeFile(path.join(directory,'gold-d1.json'),JSON.stringify(archive));
   const status=JSON.parse(await readFile(path.join(source,'gold-d1-online','status.json'),'utf8'));
   await mkdir(path.join(directory,'gold-d1-online'));
   await writeFile(path.join(directory,'gold-d1-online','status.json'),JSON.stringify(status));
   if(archive.sourceId){const name='input-'+archive.sourceId+'.json';await copyFile(path.join(source,'gold-d1-online',name),path.join(directory,'gold-d1-online',name));}
  }
  // Prime the same server publication job against disposable repository archives.
  // This is a separate step, so no browser request can trigger a model fit.
  await run(process.execPath,['-e',`
   const {NestFactory}=require('@nestjs/core');
   const {AppModule}=require('./dist/main.js');
   const {ForecastScheduler}=require('./dist/forecast-scheduler.js');
   (async()=>{
    const app=await NestFactory.createApplicationContext(AppModule,{logger:false});
    try { await app.get(ForecastScheduler).publishDue(); }
    finally { await app.close(); }
   })().catch(()=>{process.exitCode=1;});
  `],backend);
  start(process.execPath,[mockSms?'test/alert-preview.cjs':'dist/main.js'],backend);await wait(api+'/api/health');
  const r=await fetch(api+'/api/auth/setup',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({name:'نمایش آزمایشی انتشار',username:'release_preview',password,bootstrapToken:token})});if(!r.ok)throw Error('PREVIEW_AUTH_FAILED');
  // Reuse the repository's published historical USD archive in the isolated market chart.
  // Convert documented IRR prices to the market cache's IRT unit; do not create a live quote.
  const archived=JSON.parse(await readFile(path.join(backend,'seed/usd-models.json'),'utf8')),db=createRequire(path.join(backend,'package.json'))('./tools/store.cjs').openStore(directory);
  try{const iran=JSON.parse(await readFile(path.join(backend,'seed/economic-calendar-iran.json'),'utf8'));for(const entry of iran.events)db.prepare('INSERT OR IGNORE INTO calendar_events(id,source_id,payload,retrieved_at) VALUES(?,?,?,?)').run(entry.event.id,entry.event.sourceId,JSON.stringify(entry.event),entry.retrievedAt);const rows=archived.usd.map(row=>({...row,close:row.close/10,...(row.ohlcValid?{open:row.open/10,high:row.high/10,low:row.low/10}:{})}));db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('market:usd:history',JSON.stringify(createRequire(path.join(backend,'package.json'))('./engine/market-archive.cjs').merge('usd',{rows,retrievedAt:archived.retrievedAt,truncated:false,method:'Published repository TGJU archive; IRR prices divided by 10 for IRT display. No live quote is fabricated.'})));}finally{db.close();}
  const cookie=r.headers.get('set-cookie')?.split(';')[0];if(!cookie)throw Error('PREVIEW_AUTH_FAILED');
  start(process.execPath,[next,'start','--hostname','127.0.0.1','--port','3315'],front);await wait(origin+'/login');
  return {origin,directory,cookie,stop};
 }catch(e){await stop();throw e;}
}
