// Isolated accounts, genuine packaged prices and the pinned native runtime.
import assert from 'node:assert/strict';
import path from 'node:path';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
let session,browser,release;
try{
 session=await preview({backend:process.cwd(),front:path.resolve('../front'),build:!process.argv.includes('--reuse-build')});
 const api=async(url,operation)=>{const r=await fetch(session.origin+'/api'+url,{method:operation?'PUT':'GET',headers:{Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},...(operation?{body:JSON.stringify(operation)}:{})});assert.ok(r.ok,url);return r.json();};
 let board=await api('/chart-board');for(const section of [...board.sections])board=await api('/chart-board',{expectedRevision:board.revision,requestId:crypto.randomUUID(),operation:{type:'removeSection',sectionId:section.id}});await api('/chart-board',{expectedRevision:board.revision,requestId:crypto.randomUUID(),operation:{type:'addSection',columns:1,resource:'gold'}});
 for(const engine of ['chromium','webkit']){
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({viewport:{width:1440,height:1000},locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce',serviceWorkers:'block'}),i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>{if(!e.message.includes('ResizeObserver'))errors.push(e.message);});let requested=false;
  const gate=new Promise(r=>release=r);await page.route('**/api/models/default',async route=>{requested=true;await gate;await route.continue();});
  const started=Date.now();await page.goto(session.origin);await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});
  await page.waitForFunction(()=>document.querySelector('.native-chart-host')?.financialChart?.datafeed.describe().all.some(s=>s.source?.semanticRole==='target'&&s.bars.length>6000),null,{timeout:120000});
  assert.ok(requested,'forecast must start in parallel with price history');assert.equal(await page.locator('[data-sim-forecast-ready]').getAttribute('data-sim-forecast-ready'),'false');assert.ok(await page.getByText('در حال دریافت پیش‌بینی…',{exact:true}).isVisible());
  console.log(engine+': actual native archive painted before held forecast, '+(Date.now()-started)+' ms');release();release=null;
  await page.locator('[data-sim-forecast-ready=true]').waitFor({timeout:120000});await page.waitForFunction(()=>document.querySelector('.native-chart-host').financialChart.datafeed.describe().overlays.some(s=>s.source?.semanticRole==='prediction'&&s.bars.length>100),null,{timeout:120000});
  assert.deepEqual(errors,[]);await browser.close();browser=null;console.log('PASS '+engine+': actual-first load and full forecast preserved');
 }
}finally{release?.();await browser?.close();await session?.stop();}
