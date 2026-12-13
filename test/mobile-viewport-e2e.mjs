// Real WebKit/Chromium, simulated device safe insets (headless has no physical notch).
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
const backend=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),front=path.resolve(backend,'../front');
let session,browser;const results=[],errors=[];
async function ready(page){await page.locator('[data-screen-ready=true]').first().waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000}).catch(()=>{});}
async function plotted(page,scope) {
 const selector=scope+' [data-sim-chart=main] .native-chart-host[data-ready=true]';
 await page.locator(selector).waitFor({timeout:90000});
 await page.waitForFunction(selector=>document.querySelector(selector)?.financialChart?.getState().series.some(series=>
  series.semanticRole==='target'&&!series.colorKey&&series.data.some(point=>Number.isFinite(point.value??point.close))
 ),selector);
}
async function within(page,selector,insets){const b=await page.locator(selector).first().boundingBox();assert.ok(b,selector+' exists');assert.ok(b.x>=insets.left-1,selector+' clears left inset '+JSON.stringify(b));assert.ok(b.y>=insets.top-1,selector+' clears top inset '+JSON.stringify(b));const v=page.viewportSize();assert.ok(b.x+b.width<=v.width-insets.right+1,selector+' clears right inset '+JSON.stringify(b));assert.ok(b.y+b.height<=v.height-insets.bottom+1,selector+' clears bottom inset '+JSON.stringify(b));}
async function pinch(page, x, y) {
 const input=await page.context().newCDPSession(page);
 const points=(distance)=>[1,2].map((id,index)=>({id,x:x+(index ? distance : -distance),y}));
 await input.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[points(24)[0]]});
 await input.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points(24)});
 for(const distance of [30,39,50,62,74,86])await input.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:points(distance)});
 await input.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
 await input.detach();
}
async function verifyPinch(page){
 const plot=page.locator('[data-chart-detail=gold] [data-sim-chart=main] .native-chart-host[data-ready=true]');
 const pane=plot.frameLocator('iframe').locator('[data-qa-id="pane-top-canvas"]').first();
 await pane.scrollIntoViewIfNeeded();
 const box=await pane.boundingBox();
 assert.ok(box?.width>185);
 const chartSpan=()=>plot.evaluate(el=>{
  const range=el.financialChart.nativeWidget.activeChart().getVisibleRange();
  return range.to-range.from;
 });
 const start=await chartSpan();
 const x=box.x+box.width/2,y=Math.max(box.y+65,Math.min(box.y+box.height/2,page.viewportSize().height-90));
 await pinch(page,x,y);
 await page.waitForFunction(({start})=>{
  const node=document.querySelector('[data-chart-detail=gold] [data-sim-chart=main] .native-chart-host');
  const range=node?.financialChart?.nativeWidget.activeChart().getVisibleRange();
  return range && range.to-range.from<start;
 },{start});
 assert.equal(await page.evaluate(()=>visualViewport.scale),1,'A chart pinch must keep the browser zoom fixed');

 await page.evaluate(()=>scrollTo(0,0));
 const nav=await page.locator('.workspace-navigation').boundingBox();
 const chartAfter=await chartSpan();
 await pinch(page,nav.x+nav.width/2,nav.y+nav.height-18);
 await page.waitForFunction(()=>visualViewport.scale>1,{},{timeout:5000});
 assert.equal(await chartSpan(),chartAfter,'A pinch outside the plot must keep the chart range fixed');
}

try{
 session=await preview({backend,front,build:!process.argv.includes('--reuse-build')});
 const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},board=await fetch(session.origin+'/api/chart-board',{headers}).then(r=>r.json());const added=await fetch(session.origin+'/api/chart-board',{method:'PUT',headers,body:JSON.stringify({requestId:crypto.randomUUID(),expectedRevision:board.revision,operation:{type:'addSection',columns:1,resource:'gold'}})});assert.ok(added.ok);
await mkdir(path.join(backend,'artifacts/safe-area'),{recursive:true});
 for(const engine of ['webkit','chromium']){
  browser=await (engine==='webkit'?webkit.launch():chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'}));
  for(const size of [{width:320,height:740},{width:390,height:844},{width:430,height:932},{width:844,height:390}]){
   const landscape=size.width>size.height,safe={top:landscape?0:59,right:landscape?59:0,bottom:landscape?21:34,left:landscape?59:0};
   const context=await browser.newContext({viewport:size,isMobile:true,hasTouch:true,locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'});
   await context.addInitScript(safe=>{document.addEventListener('DOMContentLoaded',()=>{for(const [k,v]of Object.entries(safe))document.documentElement.style.setProperty('--safe-'+k,v+'px');});},safe);
   const page=await context.newPage();
   const cancelled=new Set(),checkErrors=[];
   let fundLayoutRequests=0;
   page.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/chart-workspaces/gold_funds'))fundLayoutRequests++;});
   let navigating=false,quotesReceived=false;
   async function follow(action){
    navigating=true;
    try{await action();}finally{navigating=false;}
   }
   const go=route=>follow(()=>page.goto(session.origin+route));
   page.on('response',response=>{
    if(response.ok()&&response.url()===session.origin+'/api/markets/quotes')quotesReceived=true;
   });
   page.on('requestfailed',request=>{
    if(/cancelled|aborted/i.test(request.failure()?.errorText||''))cancelled.add(request.url());
   });
   page.on('pageerror',error=>{
    if(error.message==='ResizeObserver loop completed with undelivered notifications.')return;
    checkErrors.push({message:error.message,navigating});
   });
   await go('/login');await ready(page);await within(page,'.login-theme',safe);
   await page.locator('input').first().focus();assert.ok(await page.locator('input').first().evaluate(e=>parseFloat(getComputedStyle(e).fontSize)>=16));
   const i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);
   for(const route of ['/?section=more','/calendar','/monitoring','/changes','/?view=account','/gold-funds','/paper-portfolio']){
    await go(route);await ready(page);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),engine+route+' no horizontal page overflow');
    const main=page.locator('main.workspace').first();const box=await main.boundingBox();assert.ok(box);const sides=await main.evaluate(e=>{const s=getComputedStyle(e);return {left:parseFloat(s.paddingLeft),right:parseFloat(s.paddingRight)}});assert.ok(box.x+sides.left>=safe.left-1&&box.x+box.width-sides.right<=size.width-safe.right+1,route+' safe horizontal content');
    await within(page,'.workspace-navigation .mobile-menu-trigger',safe);
    await within(page,'.workspace-search-trigger',safe);
    await within(page,'.bug-float',safe);
    if(route==='/gold-funds')await page.locator('[data-fund-comparison] .native-chart-host[data-ready=true]').waitFor({timeout:30000});
    if(route.includes('more')){
     await within(page,'.mobile-menu-dialog[open]',safe);
     await within(page,'.mobile-menu-dialog[open] header button',safe);
     await plotted(page,'[data-board-chart][data-resource=gold]');
    }
   }
   await page.getByRole('button',{name:'جست‌وجوی نماد و داده',exact:true}).tap();
   await within(page,'.workspace-search-dialog[open]',safe);
   const search=page.getByRole('searchbox',{name:'نام نماد یا داده'});
   await search.fill('اونس');
   assert.ok(await search.evaluate(el=>parseFloat(getComputedStyle(el).fontSize)>=16),'Search should not trigger iOS input magnification');
   await follow(async()=>{
    await page.locator('.workspace-search-dialog a[href="/data/gold"]').tap();
    await page.waitForURL('**/data/gold');
   });
   await ready(page);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),engine+' chart detail fits');
   await plotted(page,'[data-chart-detail=gold]');
   await within(page,'.workspace-detail-back',safe);
   await page.getByRole('button',{name:'هالهٔ پیش‌بینی',exact:true}).tap();
   await within(page,'.chart-popover.halo-settings',safe);
   await page.getByRole('button',{name:'بستن هالهٔ پیش‌بینی',exact:true}).tap();
   if(engine==='chromium'&&size.width===390){
    await verifyPinch(page);
    console.log('PASS pinch separation on mobile Chromium');
    await go('/?view=forecast&section=chart');await ready(page);
   }
   // Native dialog geometry uses the same boundary regardless of the owning feature.
   for(const cls of ['market-modal','chart-indicator-dialog','jalali-calendar','prediction-history-modal','calendar-edit-dialog','release-picture','chat-modal','pwa-dialog']){
    await page.evaluate(cls=>{const d=document.createElement('dialog');d.className=cls;d.innerHTML='<header><button>بستن</button></header><div style="height:1200px">محتوا</div>';d.dataset.viewportTest='true';document.body.append(d);d.showModal();},cls);
    await within(page,'dialog[data-viewport-test]',safe);await page.evaluate(()=>document.querySelector('[data-viewport-test]').remove());
   }
   if(size.width===390){
    await page.locator('.bug-float').click();await page.locator('.bug-report-dialog[open]').waitFor();await within(page,'.bug-report-dialog>header',safe);await within(page,'.bug-float',safe);
    await page.screenshot({path:path.join(backend,`artifacts/safe-area/${engine}-editor.png`)});await page.getByRole('button',{name:'بستن گزارش',exact:true}).click();
    // Simulate Safari keyboard/pan measurements for native sheets, no real keyboard claim.
    await page.evaluate(()=>{const r=document.documentElement;r.style.setProperty('--app-visual-height','340px');r.style.setProperty('--app-visual-top','80px');r.dataset.keyboard='true';const d=document.createElement('dialog');d.className='chat-modal';d.innerHTML='<header>چت</header><div style="height:1200px"><input /></div>';d.dataset.viewportTest='true';document.body.append(d);d.showModal();});
    const b=await page.locator('[data-viewport-test]').boundingBox();assert.ok(b.y>=139&&b.y+b.height<=420,'keyboard panel fits panned viewport');await page.evaluate(()=>document.querySelector('[data-viewport-test]').remove());
   }
   await context.close();
   assert.equal(fundLayoutRequests,0,'Fund comparison must not request chart-workspace access');
   for(const {message,navigating} of checkErrors){
    const sameOriginCancellation=[...cancelled].some(url=>url.startsWith(session.origin+'/')&&
     message==='/'+url.split('://')[1]+' due to access control checks.');
    const quotesDuringNavigation=engine==='webkit'&&navigating&&quotesReceived&&
     message==='/'+new URL(session.origin).host+'/api/markets/quotes due to access control checks.';
    if(!sameOriginCancellation&&!quotesDuringNavigation)errors.push(engine+': '+message);
   }
   results.push({engine,...size,safeInsets: safe,passed:true});console.log('PASS geometry and interactions',engine,size.width+'×'+size.height);
  }
  await browser.close();browser=null;
 }
 assert.deepEqual(errors,[]);await writeFile(path.join(backend,'artifacts/safe-area/result.json'),JSON.stringify({status:'passed',physicalIPhone:false,checks:results},null,2));
}finally{await browser?.close();await session?.stop();}
