import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {randomBytes,randomUUID} from 'node:crypto';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
const backend=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),front=path.resolve(backend,'../front'),require=createRequire(import.meta.url),e=require('../engine/releases.cjs'),{openStore}=require('../tools/store.cjs');
const bundle=JSON.parse(await readFile(path.join(backend,'artifacts/changelog-preview.json'),'utf8')),errors=[];let session,browser;
async function request(route,{cookie=session.cookie,method='GET',body}={}){const r=await fetch(session.origin+'/api'+route,{method,headers:{Cookie:cookie,Origin:session.origin,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const type=r.headers.get('content-type')||'';return {status:r.status,body:type.includes('json')?await r.json():null,cookie:r.headers.get('set-cookie')?.split(';')[0]};}
async function context(browser,cookie,width=390){const c=await browser.newContext({viewport:{width,height:844},isMobile:true,hasTouch:true,locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'}),i=cookie.indexOf('=');await c.addCookies([{name:cookie.slice(0,i),value:cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);return c;}
async function ready(page){await page.locator('[data-screen-ready=true]').waitFor({timeout:90000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000}).catch(()=>{});}
try{
 session=await preview({backend,front,build:false});
 const db=openStore(session.directory);try{const fixture=structuredClone(bundle);fixture.manifest.preview=false;fixture.manifest.title='تاریخچهٔ تصویری تغییرات نرم‌افزار';e.publish(db,fixture,{verified:true,...fixture.manifest.commits});}finally{db.close();}
 // Deep links use the user's explicitly saved chart cards, never an auto-created dashboard.
 let board=(await request('/chart-board')).body;for(const resource of ['gold','usd'])board=(await request('/chart-board',{method:'PUT',body:{requestId:randomUUID(),expectedRevision:board.revision,operation:{type:'addSection',columns:1,resource}}})).body;
 assert.equal((await request('/changes',{cookie:''})).status,401);assert.equal((await request('/changes/'+bundle.manifest.id+'/images/changes-mobile',{cookie:''})).status,401);
 const passwords=new Map();async function create(username,allow){const password=randomBytes(24).toString('base64url');passwords.set(username,password);assert.equal((await request('/admin/users',{method:'POST',body:{username,password,name:'کاربر آزمایشی',roleIds:[],allow}})).status,201);const r=await request('/auth/login',{method:'POST',cookie:'',body:{username,password}});assert.equal(r.status,201);return r.cookie;}
 const allowed=await create('changes_reader',['changes.read','gold.chart.read']),denied=await create('changes_denied',['gold.chart.read']);
 assert.equal((await request('/changes',{cookie:denied})).status,403);assert.equal((await request('/changes/'+bundle.manifest.id+'/images/users-mobile',{cookie:allowed})).status,404);assert.equal((await request('/changes?before=bad',{cookie:allowed})).status,400);
 const admin=(await request('/auth/me')).body.user;
 const expectedTargets=bundle.manifest.changes.filter(change=>e.visible(admin,change.target)).map(change=>change.target);
 const adminRelease=(await request('/changes')).body.releases[0];
 assert.deepEqual(adminRelease.changes.map(change=>change.target),expectedTargets);
 const limited=(await request('/changes',{cookie:allowed})).body;assert.ok(limited.releases[0].changes.every(c=>!['users','chart','permissions'].includes(c.target)));
 browser=await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 const adminContext=await context(browser,session.cookie),page=await adminContext.newPage();page.on('pageerror',err=>errors.push(err.message));
 await page.goto(session.origin+'/?section=more');await ready(page);await page.locator('.mobile-menu-dialog[open]').waitFor();await page.locator('.mobile-menu-dialog').getByRole('link',{name:'تغییرات نرم‌افزار',exact:true}).click();await page.waitForURL('**/changes');await ready(page);assert.equal(await page.locator('.release-change').count(),expectedTargets.length);
 const shots=page.locator('.release-shot img');for(let i=0;i<await shots.count();i++){await shots.nth(i).scrollIntoViewIfNeeded();await shots.nth(i).evaluate(img=>img.decode());assert.equal(await shots.nth(i).evaluate(img=>img.naturalWidth),390);}await page.evaluate(()=>scrollTo(0,0));
 await mkdir(path.join(backend,'artifacts'),{recursive:true});
 for(const width of [390,320])for(const theme of ['light','dark']){await page.setViewportSize({width,height:844});await page.evaluate(t=>{localStorage.setItem('gpp-gold-theme',t);document.documentElement.dataset.theme=t;},theme);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:path.join(backend,`artifacts/changes-${width}-${theme}.png`),fullPage:true});}
 await page.locator('.release-shot').first().click();await page.getByRole('dialog',{name:'تصویر تغییر نرم‌افزار'}).waitFor();await page.getByRole('button',{name:'بستن تصویر',exact:true}).click();
 await page.setViewportSize({width:390,height:844});
 if(bundle.manifest.changes.some(c=>c.target==='chart')){await page.locator('.release-change a[href$="section=chart"]').first().click();await page.waitForURL('**section=chart');await ready(page);await page.locator('[data-board-chart][data-resource=gold].release-focus').waitFor();assert.ok(await page.locator('[data-board-chart][data-resource=gold]').evaluate(n=>n.getBoundingClientRect().top<80));}
 if(bundle.manifest.changes.some(c=>c.target==='permissions')){await page.goto(session.origin+'/changes');await ready(page);await page.locator('.release-change a[href$="section=permissions"]').click();await page.waitForURL('**section=permissions');await page.locator('.admin-users-section.release-focus').waitFor();assert.ok(await page.locator('.admin-users-section').evaluate(n=>n.getBoundingClientRect().top<innerHeight));}
 if(expectedTargets.includes('usd-simulator')){
  const destination=e.target('usd-simulator');
  await page.goto(session.origin+'/changes');await ready(page);
  await page.locator('.release-change a[href="'+destination.href+'"]').click();
  await page.waitForURL(session.origin+destination.href);
  await page.locator('[data-board-chart][data-resource=usd] '+destination.selector).waitFor();

  const dollarCookie=await create('usd_paper_reader',['usd.chart.read','usd.simulator.read']);
  const dollarBoard=(await request('/chart-board',{cookie:dollarCookie})).body;
  assert.equal((await request('/chart-board',{cookie:dollarCookie,method:'PUT',body:{
   requestId:randomUUID(),expectedRevision:dollarBoard.revision,operation:{type:'addSection',columns:1,resource:'usd'},
  }})).status,200);
  const dollarContext=await context(browser,dollarCookie),dollarPage=await dollarContext.newPage();
  await dollarPage.goto(session.origin+destination.href);await ready(dollarPage);
  await dollarPage.locator('[data-board-chart][data-resource=usd] '+destination.selector).waitFor();
  await dollarPage.getByText('دسترسی این حساب فقط برای مشاهده است.',{exact:true}).waitFor();
  assert.equal(await dollarPage.getByRole('button',{name:'ساخت حساب آزمایشی',exact:true}).count(),0);
  assert.equal(await dollarPage.locator('[data-trading-account=gold]').count(),0);
  await dollarPage.getByRole('button',{name:'بازکردن منوی اصلی',exact:true}).click();
  assert.ok(await dollarPage.locator('.mobile-menu-dialog').getByRole('link',{name:'پرتفوی آزمایشی',exact:true}).isVisible());
  assert.equal((await request('/simulator',{cookie:dollarCookie})).status,403);
  assert.equal((await request('/simulator?asset=usd',{cookie:dollarCookie})).status,200);
  await dollarContext.close();
 }

 for(const id of ['gold-history','usd-history'])if(bundle.manifest.changes.some(c=>c.target===id)){
  const destination=e.target(id);await page.goto(session.origin+'/changes');await ready(page);await page.locator('.release-change a[href="'+destination.href+'"]').click();await page.waitForURL('**section='+id);await page.locator('.prediction-history-modal[open]').waitFor({timeout:90000});await page.locator('.prediction-history-modal .chart-canvas[data-ready=true]').waitFor();assert.equal(await page.locator('.prediction-history-frequency button[aria-pressed=true]').textContent(),'روزانه');await page.getByRole('button',{name:'بستن تاریخچه پیش‌بینی',exact:true}).click();
 }

 const userContext=await context(browser,allowed),userPage=await userContext.newPage();await userPage.goto(session.origin);await ready(userPage);await userPage.getByRole('button',{name:'بازکردن منوی اصلی',exact:true}).click();assert.ok(await userPage.locator('.mobile-menu-dialog').getByRole('link',{name:'تغییرات نرم‌افزار',exact:true}).isVisible());await userPage.goto(session.origin+'/changes');await ready(userPage);assert.equal(await userPage.locator('.release-change').count(),limited.releases[0].changes.length);
 const denyContext=await context(browser,denied),denyPage=await denyContext.newPage();await denyPage.goto(session.origin);await ready(denyPage);await denyPage.getByRole('button',{name:'بازکردن منوی اصلی',exact:true}).click();assert.equal(await denyPage.locator('.mobile-menu-dialog').getByRole('link',{name:'تغییرات نرم‌افزار',exact:true}).count(),0);await denyPage.goto(session.origin+'/changes');assert.ok(await denyPage.getByText('دسترسی تغییرات نرم‌افزار برای این حساب فعال نیست.').isVisible());
 assert.deepEqual(errors,[]);await browser.close();browser=await webkit.launch();const safariContext=await context(browser,allowed,390),safari=await safariContext.newPage();await safari.goto(session.origin+'/changes');await ready(safari);await safari.locator('.release-shot').first().click();await safari.getByRole('dialog',{name:'تصویر تغییر نرم‌افزار'}).waitFor();await safari.getByRole('button',{name:'بستن تصویر',exact:true}).click();assert.ok(await safari.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 console.log('PASS changelog: mobile 320/390, light/dark, Safari, screenshots, deep links, permissions, private images and navigation');
 await writeFile(path.join(backend,'artifacts/changes-browser-result.json'),JSON.stringify({status:'passed',checks:['320/390 light/dark','WebKit','mobile capture','More navigation','exact chart deep link','scoped read/deny','private image auth'],productionDeployed:false},null,2));
}finally{await browser?.close();await session?.stop();}
