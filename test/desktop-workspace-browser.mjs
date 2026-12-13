// Real isolated data and authorization; no developer or production accounts.
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';

const backend=path.resolve(import.meta.dirname,'..'),front=path.resolve(backend,'../front'),out=path.join(backend,'artifacts/desktop-redesign');
let session,browser,page;
try{
 await mkdir(out,{recursive:true});session=await preview({backend,front,build:process.env.REUSE_BUILD!=='true'});
 const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'};
 let board=await fetch(session.origin+'/api/chart-board',{headers}).then(r=>r.json());
 async function change(operation){const r=await fetch(session.origin+'/api/chart-board',{headers,method:'PUT',body:JSON.stringify({expectedRevision:board.revision,requestId:crypto.randomUUID(),operation})});assert.ok(r.ok);board=await r.json();}
 for(const section of [...board.sections])await change({type:'removeSection',sectionId:section.id});
 await change({type:'addSection',columns:1,resource:'gold'});
 const password=randomBytes(24).toString('base64url');
 const created=await fetch(session.origin+'/api/admin/users',{headers,method:'POST',body:JSON.stringify({username:'desktop_viewer',name:'کاربر آزمایشی محدود',password,roleIds:['forecast-viewer']})});assert.ok(created.ok);
 const login=await fetch(session.origin+'/api/auth/login',{headers:{Origin:session.origin,'Content-Type':'application/json'},method:'POST',body:JSON.stringify({username:'desktop_viewer',password})});assert.ok(login.ok);
 const viewerCookie=login.headers.get('set-cookie')?.split(';')[0];assert.ok(viewerCookie);
 const results={};
 for(const engine of (process.env.DESKTOP_BROWSER?[process.env.DESKTOP_BROWSER]:['chromium','webkit'])){
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({viewport:{width:1440,height:1000},locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'}),i=session.cookie.indexOf('=');
  await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin}]);
  page=await context.newPage();const errors=[];
  let navigating=false,quotesReceived=false;
  async function follow(action){navigating=true;try{await action();}finally{navigating=false;}}
  page.on('response',response=>{if(response.ok()&&response.url()===session.origin+'/api/markets/quotes')quotesReceived=true;});
  page.on('pageerror',error=>{
   if(error.message==='ResizeObserver loop completed with undelivered notifications.')return;
   const cancelledQuote=engine==='webkit'&&navigating&&quotesReceived&&
    error.message==='/'+new URL(session.origin).host+'/api/markets/quotes due to access control checks.';
   if(!cancelledQuote)errors.push(error.message);
  });
  async function ready(route='/'){
   await follow(()=>page.goto(session.origin+route));await page.locator('[data-screen-ready=true]').first().waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});await page.evaluate(()=>document.fonts.ready);
   if(route==='/')await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:120000});
  }
  async function fits(){assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'page must not overflow horizontally');}
  await ready();
  const geometry={};
  for(const theme of ['light','dark'])for(const width of [320,390]){
   await page.evaluate(t=>document.documentElement.dataset.theme=t,theme);await page.setViewportSize({width,height:844});
   assert.equal(await page.getByRole('navigation',{name:'ناوبری اصلی',exact:true}).isVisible(),false);assert.equal(await page.locator('.mobile-nav').count(),0);assert.equal(await page.locator('.mobile-menu-trigger').isVisible(),true);await fits();
   await page.getByRole('button',{name:'بازکردن منوی اصلی',exact:true}).click();await page.locator('.mobile-menu-dialog[open]').waitFor();await page.locator('.mobile-menu-dialog').screenshot({path:path.join(out,`after-nav-${engine}-${theme}-${width}.png`)});await page.keyboard.press('Escape');
   geometry[theme+'-'+width]=await page.locator('.workspace,.app-masthead,.personal-board-header,.mobile-menu-trigger').evaluateAll(nodes=>nodes.map(n=>({class:n.className,x:n.getBoundingClientRect().x,y:n.getBoundingClientRect().y,width:n.getBoundingClientRect().width,height:n.getBoundingClientRect().height})));
   await page.screenshot({path:path.join(out,`after-mobile-${engine}-${theme}-${width}.png`),mask:[page.locator('.financial-chart-module')],animations:'disabled'});
  }
  await writeFile(path.join(out,`mobile-geometry-${engine}.json`),JSON.stringify(geometry,null,2));
  for(const theme of ['light','dark']){
   await page.evaluate(t=>localStorage.setItem('gpp-gold-theme',t),theme);await ready();
   for(const width of [1024,1280,1440,1920]){
    await page.setViewportSize({width,height:width===1024?720:1000});await fits();
    const bar=await page.locator('.workspace-navigation').boundingBox(),main=await page.locator('main.workspace').boundingBox();
    assert.ok(bar&&main);assert.equal(Math.round(bar.width),width);assert.equal(Math.round(main.width),width);
    assert.ok(main.y>=bar.y+bar.height-1,'the chart workspace must start below the shared navigation');
    assert.equal(await page.locator('.mobile-nav').count(),0);assert.equal(await page.locator('.mobile-menu-trigger').isVisible(),false);assert.equal(await page.locator('.sidebar').isVisible(),false);
    await page.screenshot({path:path.join(out,`desktop-${engine}-${theme}-${width}.png`),animations:'disabled'});
   }
  }
  await page.setViewportSize({width:1440,height:1000});
  const account=page.getByRole('button',{name:'حساب و سامانه',exact:true});
  await account.focus();await page.keyboard.press('Space');
  await page.getByRole('dialog',{name:'حساب و سامانه',exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog',{name:'حساب و سامانه',exact:true}).waitFor({state:'hidden'});
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='حساب و سامانه');
  for(const [route,active,group] of [
   ['/?view=users','مدیریت کاربران','حساب و سامانه'],
   ['/calendar','تقویم اقتصادی','ابزارهای تحلیل'],
   ['/monitoring','پایش سامانه','حساب و سامانه'],
   ['/changes','تغییرات نرم‌افزار','حساب و سامانه'],
   ['/?view=account','حساب کاربری','حساب و سامانه'],
  ]){
   await ready(route);await fits();
   await page.getByRole('button',{name:group,exact:true}).click();
   const panel=page.getByRole('dialog',{name:group,exact:true});
   assert.equal(await panel.getByRole('link',{name:active,exact:true}).getAttribute('aria-current'),'page');
   await page.keyboard.press('Escape');await panel.waitFor({state:'hidden'});
   await page.screenshot({path:path.join(out,`${engine}-${route.includes('users')?'users':route.includes('account')?'account':route.slice(1)}.png`),animations:'disabled'});
  }
  await ready('/?view=users');await page.locator('[data-users-ready=true]').waitFor();
  await follow(()=>page.getByRole('navigation',{name:'ناوبری اصلی',exact:true}).getByRole('link',{name:'نمودارهای من',exact:true}).click());await page.locator('[data-board-ready=true]').waitFor();await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:120000});
  assert.equal(await page.getByRole('navigation',{name:'ناوبری اصلی',exact:true}).getByRole('link',{name:'نمودارهای من',exact:true}).getAttribute('aria-current'),'page');
  const viewer=await browser.newContext({viewport:{width:1440,height:1000},locale:'fa-IR',timezoneId:'Asia/Tehran'}),j=viewerCookie.indexOf('=');await viewer.addCookies([{name:viewerCookie.slice(0,j),value:viewerCookie.slice(j+1),url:session.origin}]);
  const restricted=await viewer.newPage();await restricted.goto(session.origin);await restricted.locator('[data-screen-ready=true]').waitFor({timeout:120000});
  await restricted.getByRole('button',{name:'حساب و سامانه',exact:true}).click();
  const restrictedMenu=restricted.getByRole('dialog',{name:'حساب و سامانه',exact:true});
  await restrictedMenu.waitFor();
  for(const name of ['مدیریت کاربران','پایش سامانه','تغییرات نرم‌افزار'])assert.equal(await restrictedMenu.getByRole('link',{name,exact:true}).count(),0,'restricted navigation must not reveal '+name);
  assert.equal((await fetch(session.origin+'/api/admin/users',{headers:{Cookie:viewerCookie}})).status,403);
  assert.deepEqual(errors,[]);await viewer.close();await browser.close();browser=null;
  results[engine]={mobileHamburger:true,desktopWidths:[1024,1280,1440,1920],themes:['light','dark'],keyboardNavigation:true,activeLocation:true,sharedPages:true,restrictedNavigation:true,pageErrors:errors};
  console.log('PASS '+engine+': desktop bar, responsive content, keyboard navigation, active links, scoped menus and compact mobile navigation.');
 }
 await writeFile(path.join(out,'verification.json'),JSON.stringify(results,null,2)+'\n');
}catch(error){await page?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});throw error;}finally{await browser?.close();await session?.stop();}
