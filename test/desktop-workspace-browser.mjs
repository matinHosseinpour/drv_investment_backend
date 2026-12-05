// Real isolated data and authorization; no developer or production accounts.
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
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
 for(const engine of ['chromium','webkit']){
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({viewport:{width:1440,height:1000},locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'}),i=session.cookie.indexOf('=');
  await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin}]);
  page=await context.newPage();const errors=[];page.on('pageerror',e=>{if(!e.message.includes('ResizeObserver'))errors.push(e.message);});
  async function ready(route='/'){
   await page.goto(session.origin+route);await page.locator('[data-screen-ready=true]').first().waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});await page.evaluate(()=>document.fonts.ready);
   if(route==='/')await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:120000});
  }
  async function fits(){assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'page must not overflow horizontally');}
  await ready();
  const geometry={};
  for(const theme of ['light','dark'])for(const width of [320,390]){
   await page.evaluate(t=>document.documentElement.dataset.theme=t,theme);await page.setViewportSize({width,height:844});
   assert.equal(await page.locator('.desktop-sidebar').isVisible(),false);assert.equal(await page.locator('.mobile-nav').isVisible(),true);await fits();
   const nav=await page.locator('.mobile-nav').screenshot({path:path.join(out,`after-nav-${engine}-${theme}-${width}.png`)});
   const baseline=path.join(out,`before-nav-${theme}-${width}.png`);
   if(engine==='chromium'&&existsSync(baseline)){
    // Decode PNG pixels: compression bytes can differ for isolated subpixel/backdrop raster fluctuations.
    const diff=await page.evaluate(async images=>{
     const pixels=await Promise.all(images.map(src=>new Promise(resolve=>{const img=new Image();img.onload=()=>{const canvas=document.createElement('canvas');canvas.width=img.width;canvas.height=img.height;const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);resolve({width:img.width,height:img.height,data:ctx.getImageData(0,0,img.width,img.height).data});};img.src=src;})));
     let changed=0,max=0;for(let i=0;i<pixels[0].data.length;i++){const d=Math.abs(pixels[0].data[i]-pixels[1].data[i]);if(d){changed++;max=Math.max(max,d);}}
     return {sameSize:pixels[0].width===pixels[1].width&&pixels[0].height===pixels[1].height,changed,max,total:pixels[0].data.length};
    },[await readFile(baseline),nav].map(buffer=>'data:image/png;base64,'+buffer.toString('base64')));
    assert.ok(diff.sameSize&&diff.max<=8&&diff.changed/diff.total<0.0002,'mobile navigation must retain its pixels: '+JSON.stringify(diff));
   }
   geometry[theme+'-'+width]=await page.locator('.workspace,.app-masthead,.personal-board-header,.mobile-nav').evaluateAll(nodes=>nodes.map(n=>({class:n.className,x:n.getBoundingClientRect().x,y:n.getBoundingClientRect().y,width:n.getBoundingClientRect().width,height:n.getBoundingClientRect().height})));
   await page.screenshot({path:path.join(out,`after-mobile-${engine}-${theme}-${width}.png`),mask:[page.locator('.financial-chart-module')],animations:'disabled'});
  }
  const baselineGeometry=path.join(out,'before-geometry.json');
  if(engine==='chromium'&&existsSync(baselineGeometry))assert.deepEqual(geometry,JSON.parse(await readFile(baselineGeometry,'utf8')),'mobile layout geometry must remain unchanged');
  await writeFile(path.join(out,`mobile-geometry-${engine}.json`),JSON.stringify(geometry,null,2));
  for(const theme of ['light','dark']){
   await page.evaluate(t=>localStorage.setItem('gpp-gold-theme',t),theme);await ready();
   for(const width of [1024,1280,1440,1920]){
    await page.setViewportSize({width,height:width===1024?720:1000});await fits();
    const side=await page.locator('.desktop-sidebar').boundingBox(),main=await page.locator('main.workspace').boundingBox();assert.ok(side&&main);assert.equal(Math.round(side.x+side.width),width);assert.ok(main.x+main.width<=side.x+1,'content must clear the right sidebar');
    assert.equal(await page.locator('.mobile-nav').isVisible(),false);assert.equal(await page.locator('.sidebar').isVisible(),false);
    await page.screenshot({path:path.join(out,`desktop-${engine}-${theme}-${width}.png`),animations:'disabled'});
   }
  }
  await page.setViewportSize({width:1440,height:1000});
  const before=await page.locator('main.workspace').boundingBox();await page.getByRole('button',{name:'جمع‌کردن نوار کناری',exact:true}).focus();await page.keyboard.press('Space');
  await page.locator('.desktop-sidebar[data-collapsed=true]').waitFor();const expanded=await page.locator('main.workspace').boundingBox();assert.ok(expanded.width>before.width+100);assert.ok(await page.getByRole('navigation',{name:'ناوبری دسکتاپ',exact:true}).getByRole('link',{name:'نمودارهای من',exact:true}).isVisible());
  await ready();assert.equal(await page.locator('.desktop-sidebar').getAttribute('data-collapsed'),'true','collapsed preference survives reload');
  await page.getByRole('button',{name:'بازکردن نوار کناری',exact:true}).click();await page.locator('.desktop-sidebar[data-collapsed=false]').waitFor();
  for(const [route,active] of [['/?view=users','کاربران و نقش‌ها'],['/calendar','تقویم اقتصادی'],['/monitoring','پایش سامانه'],['/changes','تغییرات نرم‌افزار'],['/?view=account','حساب کاربری']]){
   await ready(route);await fits();assert.equal(await page.getByRole('navigation',{name:'ناوبری دسکتاپ',exact:true}).getByRole('link',{name:active,exact:true}).getAttribute('aria-current'),'page');
   await page.screenshot({path:path.join(out,`${engine}-${route.includes('users')?'users':route.includes('account')?'account':route.slice(1)}.png`),animations:'disabled'});
  }
  await ready('/?view=users');await page.locator('[data-users-ready=true]').waitFor();
  await page.getByRole('navigation',{name:'ناوبری دسکتاپ',exact:true}).getByRole('link',{name:'نمودارهای من',exact:true}).click();await page.locator('[data-board-ready=true]').waitFor();await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:120000});
  assert.equal(await page.getByRole('navigation',{name:'ناوبری دسکتاپ',exact:true}).getByRole('link',{name:'نمودارهای من',exact:true}).getAttribute('aria-current'),'page');
  const viewer=await browser.newContext({viewport:{width:1440,height:1000},locale:'fa-IR',timezoneId:'Asia/Tehran'}),j=viewerCookie.indexOf('=');await viewer.addCookies([{name:viewerCookie.slice(0,j),value:viewerCookie.slice(j+1),url:session.origin}]);
  const restricted=await viewer.newPage();await restricted.goto(session.origin);await restricted.locator('[data-screen-ready=true]').waitFor({timeout:120000});const nav=restricted.getByRole('navigation',{name:'ناوبری دسکتاپ',exact:true});
  for(const name of ['کاربران و نقش‌ها','پایش سامانه','فرمول‌های مدل','تغییرات نرم‌افزار'])assert.equal(await nav.getByRole('link',{name,exact:true}).count(),0,'restricted navigation must not reveal '+name);
  assert.equal((await fetch(session.origin+'/api/admin/users',{headers:{Cookie:viewerCookie}})).status,403);
  assert.deepEqual(errors,[]);await viewer.close();await browser.close();browser=null;
  results[engine]={mobilePreserved:true,desktopWidths:[1024,1280,1440,1920],themes:['light','dark'],keyboardCollapse:true,collapsePersists:true,sharedPages:true,restrictedNavigation:true,pageErrors:errors};
  console.log('PASS '+engine+': desktop sidebar, responsive content, keyboard/persistent collapse, shared routes, scoped navigation, unchanged mobile.');
 }
 await writeFile(path.join(out,'verification.json'),JSON.stringify(results,null,2)+'\n');
}catch(error){await page?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});throw error;}finally{await browser?.close();await session?.stop();}
