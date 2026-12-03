// Real app and disposable accounts. VisualViewport events simulate an iOS keyboard;
// headless WebKit cannot open the native iPhone keyboard.
import assert from 'node:assert/strict';
import path from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
const backend=path.resolve(import.meta.dirname,'..'),front=path.resolve(backend,'../front');
let session,browser;const errors=[];
async function request(route,cookie,body){const r=await fetch(session.origin+'/api'+route,{method:body?'POST':'GET',headers:{Cookie:cookie,Origin:session.origin,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});assert.ok(r.ok,'QA API '+route+' '+r.status);return {body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
async function viewport(page,value){await page.evaluate(value=>window.setChatViewport(value),value);await page.waitForTimeout(100);}
async function bounds(page){return page.evaluate(()=>{const box=s=>{const r=document.querySelector(s)?.getBoundingClientRect();return r&&{top:r.top,bottom:r.bottom,left:r.left,right:r.right,height:r.height};};return {chat:box('.chat-layout'),composer:box('.chat-conversation .chat-compose-wrap'),input:box('.chat-composer textarea'),messages:box('.chat-messages'),camera:box('.bug-float'),locked:document.documentElement.dataset.chatKeyboard,nav:getComputedStyle(document.querySelector('.mobile-nav')).display,body:getComputedStyle(document.body).position};});}
async function assertDocked(page,{top,height,width}){
 await page.waitForFunction(()=>{const a=document.querySelector('.bug-float')?.getBoundingClientRect(),b=document.querySelector('.chat-conversation .chat-compose-wrap')?.getBoundingClientRect();return a&&b&&a.bottom<=b.top-5;},null,{timeout:4000});
 const b=await bounds(page);assert.equal(b.locked,'true');assert.equal(b.nav,'none');assert.equal(b.body,'fixed');assert.ok(b.chat.top>=top&&b.chat.bottom<=top+height+1,JSON.stringify(b));assert.ok(Math.abs(b.composer.bottom-(top+height))<2,JSON.stringify(b));assert.ok(b.input.top>=b.chat.top&&b.input.bottom<=b.composer.bottom);assert.ok(b.messages.height>=30);assert.ok(b.chat.left>=0&&b.chat.right<=width+1);assert.ok(b.camera.bottom<=b.composer.top-5,JSON.stringify(b));
}
try{
 session=await preview({backend,front,build:process.env.CHAT_REUSE_BUILD!=='true'});
 const username='chat_qa_'+randomBytes(6).toString('hex'),password=randomBytes(24).toString('base64url');
 await request('/admin/users',session.cookie,{username,password,name:'آزمایش چت موبایل',roleIds:[],allow:['gold.chart.read','chat.read']});
 const scoped=(await request('/auth/login','',{username,password})).cookie;
 for(const cookie of [session.cookie,scoped]){const thread=(await request('/chat/threads',cookie,{})).body;for(let i=0;i<12;i++)await request('/chat/threads/'+thread.id+'/messages',cookie,{text:'پیام آزمایشی '+i+'\nبرای بررسی اسکرول گفتگو',clientId:randomUUID()});}
 for(const name of (process.env.CHAT_BROWSER?[process.env.CHAT_BROWSER]:['webkit','chromium'])){
  browser=name==='webkit'?await webkit.launch():await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  for(const [scope,cookie] of [['full',session.cookie],['scoped',scoped]]){
   const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'}),i=cookie.indexOf('=');
   await context.addCookies([{name:cookie.slice(0,i),value:cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);
   await context.addInitScript(()=>{const v=window.visualViewport,state={};for(const key of ['height','width','offsetTop','offsetLeft','scale']){const read=Object.getOwnPropertyDescriptor(VisualViewport.prototype,key).get;Object.defineProperty(v,key,{get:()=>state[key]??read.call(v)});}window.setChatViewport=value=>{Object.assign(state,value);v.dispatchEvent(new Event('resize'));v.dispatchEvent(new Event('scroll'));};});
   const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(session.origin+'/?view=chat');await page.locator('[data-screen-ready=true]').first().waitFor({timeout:90000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});
   const input=page.getByRole('textbox',{name:'متن پیام',exact:true});await input.waitFor();await input.evaluate(el=>el.addEventListener('pointerdown',()=>window.chatBeforePointerY=scrollY,{capture:true}));await page.locator('.chat-messages').getByText('پیام آزمایشی 11',{exact:false}).waitFor();
   await page.addStyleTag({content:':root{--safe-top:59px;--safe-bottom:34px}'});
   for(const width of [390,320]){
    await page.setViewportSize({width,height:844});await viewport(page,{width,height:844,offsetTop:0,offsetLeft:0,scale:1});
    await input.scrollIntoViewIfNeeded();await page.waitForFunction(()=>{const a=document.querySelector('.bug-float').getBoundingClientRect(),b=document.querySelector('.chat-conversation .chat-compose-wrap').getBoundingClientRect();return a.bottom<=b.top-5;});await input.tap();const y=await page.evaluate(()=>window.chatBeforePointerY);await viewport(page,{height:390,offsetTop:70});await assertDocked(page,{width,top:70,height:390});
    await input.fill('متن پیام\n'.repeat(12));await assertDocked(page,{width,top:70,height:390});assert.ok((await input.boundingBox()).height<=111);
    await viewport(page,{height:330,offsetTop:115});await assertDocked(page,{width,top:115,height:330});
    await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.screenshot({path:path.join(backend,`artifacts/chat-keyboard-${name}-${scope}-${width}.png`)});
    await input.fill('ارسال در حالت کیبورد '+width+' '+name);await page.getByRole('button',{name:'ارسال پیام',exact:true}).tap();await page.locator('.chat-messages').getByText('ارسال در حالت کیبورد '+width+' '+name,{exact:true}).waitFor();
    await input.fill('پیش‌نویس محفوظ');await input.evaluate(e=>e.blur());await viewport(page,{height:844,offsetTop:0});await page.waitForFunction(()=>!document.documentElement.dataset.chatKeyboard);
    assert.equal(await input.inputValue(),'پیش‌نویس محفوظ');assert.notEqual((await bounds(page)).nav,'none');assert.notEqual((await bounds(page)).body,'fixed');assert.ok(Math.abs((await page.evaluate(()=>scrollY))-y)<3,JSON.stringify({before:y,after:await page.evaluate(()=>scrollY)}));
    // Closing a software keyboard while focus remains (Android Back) restores navigation.
    await input.tap();await viewport(page,{height:390,offsetTop:0});await page.waitForTimeout(800);await viewport(page,{height:844,offsetTop:0});await page.waitForFunction(()=>!document.documentElement.dataset.chatKeyboard);
    // Zoom alone must not trigger the keyboard layout.
    await input.evaluate(e=>e.blur());await viewport(page,{height:422,scale:2});assert.equal((await bounds(page)).locked,undefined);await viewport(page,{height:844,scale:1});
   }
   await page.setViewportSize({width:844,height:390});await page.addStyleTag({content:':root{--safe-top:0px;--safe-left:59px;--safe-right:59px}'});await viewport(page,{width:844,height:390,offsetTop:0});await input.tap();await viewport(page,{height:220});await assertDocked(page,{width:844,top:0,height:220});
   // Native sheets keep their focus protections and the camera remains available.
   await page.getByRole('button',{name:'منوی گفت‌وگو',exact:true}).tap();await page.getByRole('dialog',{name:'اطلاعات گفت‌وگو',exact:true}).waitFor();assert.ok(await page.locator('.bug-float').isVisible());await page.getByRole('button',{name:'بستن',exact:true}).tap();
   // Route/tab cleanup must release the document even with a reduced viewport.
   await page.evaluate(()=>document.querySelector('.mobile-nav button').click());await page.waitForFunction(()=>!document.documentElement.dataset.chatKeyboard);assert.notEqual(await page.evaluate(()=>getComputedStyle(document.body).position),'fixed');await context.close();
  }
  await browser.close();browser=null;console.log('PASS '+name+': full/scoped chat, 320/390px, panned keyboard, multiline/send/drafts, close/reopen, zoom, landscape, camera, modal and navigation cleanup.');
 }
 assert.deepEqual(errors,[]);
}finally{await browser?.close();await session?.stop();}
