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
async function within(page,selector,insets){const b=await page.locator(selector).first().boundingBox();assert.ok(b,selector+' exists');assert.ok(b.x>=insets.left-1,selector+' clears left inset '+JSON.stringify(b));assert.ok(b.y>=insets.top-1,selector+' clears top inset '+JSON.stringify(b));const v=page.viewportSize();assert.ok(b.x+b.width<=v.width-insets.right+1,selector+' clears right inset '+JSON.stringify(b));assert.ok(b.y+b.height<=v.height-insets.bottom+1,selector+' clears bottom inset '+JSON.stringify(b));}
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
   const page=await context.newPage();page.on('pageerror',e=>errors.push(engine+': '+e.message));
   await page.goto(session.origin+'/login');await ready(page);await within(page,'.login-theme',safe);
   await page.locator('input').first().focus();assert.ok(await page.locator('input').first().evaluate(e=>parseFloat(getComputedStyle(e).fontSize)>=16));
   const i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);
   for(const route of ['/?section=more','/calendar','/monitoring','/changes','/?view=account']){
    await page.goto(session.origin+route);await ready(page);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),engine+route+' no horizontal page overflow');
    const main=page.locator('main.workspace').first();const box=await main.boundingBox();assert.ok(box);const sides=await main.evaluate(e=>{const s=getComputedStyle(e);return {left:parseFloat(s.paddingLeft),right:parseFloat(s.paddingRight)}});assert.ok(box.x+sides.left>=safe.left-1&&box.x+box.width-sides.right<=size.width-safe.right+1,route+' safe horizontal content');
    const padding=await main.evaluate(e=>parseFloat(getComputedStyle(e).paddingTop));assert.ok(padding>=safe.top+12,route+' safe top');
    await within(page,'.bug-float',safe);
    if(route.includes('more')){await within(page,'.more-sheet[open]',safe);await within(page,'.mobile-nav',safe).catch(e=>{if(!landscape)throw e;});}
   }
   await page.goto(session.origin+'/?view=forecast&section=chart');await ready(page);
   await page.getByRole('button',{name:'عوامل نمودار',exact:true}).click();await within(page,'.chart-popover',safe);await page.getByRole('button',{name:'بستن عوامل نمودار',exact:true}).click();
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
   results.push({engine,...size,safeInsets: safe,passed:true});console.log('PASS',engine,size.width+'×'+size.height);await context.close();
  }
  await browser.close();browser=null;
 }
 assert.deepEqual(errors,[]);await writeFile(path.join(backend,'artifacts/safe-area/result.json'),JSON.stringify({status:'passed',physicalIPhone:false,checks:results},null,2));
}finally{await browser?.close();await session?.stop();}
