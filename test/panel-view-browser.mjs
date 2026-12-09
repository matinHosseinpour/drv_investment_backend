import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
import {panelPreview} from '../tools/panel-preview.mjs';
const backend=fileURLToPath(new URL('..',import.meta.url)),front=path.resolve(backend,'../front'),require=createRequire(import.meta.url),{openStore}=require('../tools/store.cjs');
let session,browser,page,db;
const proof=[];
try{
 session=await preview({backend,front,build:!process.argv.includes('--reuse-build')});
 const seeded=await panelPreview(session);db=openStore(session.directory);await mkdir(path.join(backend,'artifacts'),{recursive:true});
 const request=async(cookie,url,method='GET',body,context)=>{const r=await fetch(session.origin+'/api'+url,{method,headers:{Cookie:cookie,Origin:session.origin,'Content-Type':'application/json',...(context?{'X-Panel-Context':context}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,...await r.json()};};
 const actorBoard=await request(session.cookie,'/chart-board');
 for(const engine of (process.env.PANEL_BROWSER?[process.env.PANEL_BROWSER]:['chromium','webkit'])){
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  for(const width of [1440,390]){
   const context=await browser.newContext({viewport:{width,height:width===390?844:1000},timezoneId:'Asia/Tehran',reducedMotion:'reduce',serviceWorkers:'block'}),i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);
   page=await context.newPage();page.setDefaultTimeout(60000);const errors=[],unexpectedWrites=[],navigations=new Set();
   page.on('request',r=>{if(r.isNavigationRequest()&&r.frame()===page.mainFrame())navigations.add(r);});page.on('requestfinished',r=>navigations.delete(r));page.on('requestfailed',r=>navigations.delete(r));
   // WebKit can report cancelled reads while the old document unloads, including
   // reads started after a navigation click. Exclude only that live navigation
   // interval; access-control errors on a settled page must still fail the test.
   page.on('pageerror',e=>{const unloadingRead=engine==='webkit'&&navigations.size>0&&e.message.startsWith('/'+new URL(session.origin).host+'/api/')&&e.message.endsWith(' due to access control checks.');if(!/ResizeObserver loop/.test(e.message)&&!unloadingRead)errors.push(e.message);});
   page.on('request',req=>{if(req.method()!=='GET'&&new URL(req.url()).pathname==='/api/chart-board')unexpectedWrites.push(req.method());});
   const cookie=async()=> (await context.cookies()).map(c=>c.name+'='+c.value).join('; ');
   const identity=async()=>request(await cookie(),'/auth/me');
   const enter=async(mode)=>{await page.goto(session.origin+'/?view=users');await page.locator('.app-splash').waitFor({state:'hidden'});await page.getByRole('button',{name:'نمایش پنل '+seeded.target.username,exact:true}).click();const modal=page.getByRole('dialog',{name:'نمایش پنل '+seeded.target.name,exact:true});await modal.getByRole('radio',{name:mode==='read'?'فقط خواندنی':'خواندن و نوشتن',exact:true}).check();await modal.getByRole('button',{name:'نمایش پنل',exact:true}).click();await page.locator('[data-panel-mode='+mode+']').waitFor();await page.locator('.app-splash').waitFor({state:'hidden'});};
   await enter('read');console.log('Entered read view:',engine,width);const read=await identity();assert.equal(read.user.id,seeded.target.id);assert.equal(read.user.panelView.actor.id,seeded.actor.id);assert.equal(read.user.panelView.mode,'read');
   assert.deepEqual((await request(await cookie(),'/chart-board')).sections,seeded.board.sections);
   await page.getByRole('button',{name:'افزودن نمودار',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'افزودن نمودار',exact:true}).isDisabled(),true);
   const host=page.locator('.native-chart-host').first();await host.locator(':scope[data-ready=true]').waitFor({timeout:180000});
   await page.waitForFunction(()=>document.querySelector('.native-chart-host')?.financialChart?.datafeed.describe().overlays.some(s=>s.source.semanticRole==='prediction'&&s.bars.length>100),null,{timeout:180000});
   assert.equal(await page.evaluate(()=>document.cookie.includes('gold_session=')||document.cookie.includes('gold_panel_actor=')),false);
   const readCookie=await cookie(),ctx=read.user.panelView.contextId;
   for(const [method,url,body] of [['PUT','/chart-board',{}],['PUT','/chart-workspaces/gold/layout',{}],['POST','/auth/mobile',{mobile:null}],['POST','/auth/password',{}],['POST','/chat/threads/x/read',{}],['POST','/chat/threads/x/messages',{}],['POST','/simulator/orders',{}],['POST','/calendar/events',{}],['POST','/admin/roles',{}],['PATCH','/admin/users/'+seeded.target.id,{}]]){
    const denied=await request(readCookie,url,method,body,ctx);assert.equal(denied.status,403,url);assert.equal(denied.code,'PANEL_READ_ONLY',url);
   }
   assert.deepEqual((await request(readCookie,'/chart-board')).sections,seeded.board.sections);assert.deepEqual(unexpectedWrites,[],'read-only never auto-saves the personal board');
   for(const route of ['/charts/usd','/?view=account','/?view=users','/calendar','/?view=chat','/factors/Y2']){await page.goto(session.origin+route);await page.locator('[data-panel-mode=read]').waitFor();assert.equal((await identity()).user.id,seeded.target.id);assert.ok(!page.url().includes('/login'));}
   await page.screenshot({path:path.join(backend,'artifacts',`panel-read-${engine}-${width}.png`)});
   await page.getByRole('button',{name:'بازگشت به پنل خودم',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('.panel-session-banner'));assert.equal((await identity()).user.id,seeded.actor.id);assert.equal((await context.cookies()).find(c=>c.name==='gold_session').value,session.cookie.slice(i+1));
   await enter('write');console.log('Entered write view:',engine,width);const write=await identity(),writeCookie=await cookie(),writeCtx=write.user.panelView.contextId;
   assert.equal(await page.getByRole('button',{name:'افزودن نمودار',exact:true}).isEnabled(),true);
   const stale=await request(writeCookie,'/chart-board','PUT',{},'own');assert.equal(stale.code,'PANEL_CONTEXT_CHANGED');
   let board=await request(writeCookie,'/chart-board');board=await request(writeCookie,'/chart-board','PUT',{requestId:randomUUID(),expectedRevision:board.revision,operation:{type:'addSection',columns:1,resource:'usd'}},writeCtx);assert.equal(board.status,200);assert.equal(board.sections.at(-1).charts[0].resource,'usd');
   assert.equal((await request(session.cookie,'/chart-board')).revision,actorBoard.revision);assert.equal((await request(seeded.own,'/chart-board')).revision,board.revision);
   const event=db.prepare("SELECT * FROM audit WHERE action='panel_action' AND json_extract(details,'$.path')='/api/chart-board' AND json_extract(details,'$.status')=200 ORDER BY id DESC LIMIT 1").get();assert.equal(event.actor_id,seeded.actor.id);assert.equal(JSON.parse(event.details).panelUserId,seeded.target.id);assert.equal(JSON.parse(event.details).panelMode,'write');
   // Undo only the temporary test section so every engine sees the same target.
   await request(writeCookie,'/chart-board','PUT',{requestId:randomUUID(),expectedRevision:board.revision,operation:{type:'removeSection',sectionId:board.sections.at(-1).id}},writeCtx);
   await page.getByRole('button',{name:'بازگشت به پنل خودم',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('.panel-session-banner'));
   const staleBack=await request(await cookie(),'/chart-board','PUT',{},writeCtx);assert.equal(staleBack.code,'PANEL_CONTEXT_CHANGED');
   assert.ok(!(await identity()).user.panelView);assert.ok(!(await context.cookies()).some(c=>c.name==='gold_panel_actor'));assert.deepEqual(errors,[]);
   // Expire the delegated session with its document closed so SSE cannot
   // recover it before the next direct navigation is tested.
   await enter('read');
   const expired=await identity(),expiredCookie=await cookie();
   await page.close();
   assert.equal(db.prepare('UPDATE sessions SET expires_at=? WHERE id=?')
    .run(new Date(Date.now()-1000).toISOString(),expired.session.id).changes,1);
   assert.equal((await request(expiredCookie,'/auth/me')).status,401);
   page=await context.newPage();
   await page.goto(session.origin+'/charts/usd',{waitUntil:'domcontentloaded'});
   await page.waitForFunction(()=>location.pathname==='/'&&!document.querySelector('.panel-session-banner')&&
    document.querySelector('[data-screen-ready=true]'),null,{timeout:20000});
   const recovered=await identity();
   assert.equal(recovered.user.id,seeded.actor.id);
   assert.equal(recovered.session.id,(await request(session.cookie,'/auth/me')).session.id);
   assert.ok(!(await context.cookies()).some(c=>c.name==='gold_panel_actor'));
   proof.push({engine,width,readOnly:true,writeTargetOnly:true,returnSameSession:true,expiredReload:true,allPages:true,audit:true});console.log(JSON.stringify(proof.at(-1)));await context.close();
  }
  await browser.close();browser=null;
 }
 // Grant changes invalidate children immediately, and cannot revive an old view.
 const start=await fetch(session.origin+'/api/auth/panel/start',{method:'POST',headers:{Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},body:JSON.stringify({userId:seeded.target.id,mode:'write'})});assert.equal(start.status,201);const child=start.headers.getSetCookie().find(c=>c.startsWith('gold_session='))?.split(';')[0];
 db.prepare("UPDATE user_access SET allow='[]' WHERE user_id=?").run(seeded.actor.id);assert.equal((await request(child,'/auth/me')).status,401);assert.equal((await request(seeded.own,'/auth/me')).status,200);
 console.log('Panel HTTP and browser security checks passed.');
}catch(e){await page?.screenshot({path:path.join(backend,'artifacts/panel-browser-failure.png')}).catch(()=>{});throw e;}finally{db?.close();await browser?.close();await session?.stop();}
