// Only the disposable loopback release preview receives accounts or messages.
import assert from 'node:assert/strict';
import path from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';

const backend=fileURLToPath(new URL('../',import.meta.url));
const session=await preview({backend,front:path.resolve(backend,'../front'),build:!process.argv.includes('--reuse-build')});
const screen=(page,name)=>process.env.CHAT_CAPTURE?page.screenshot({path:path.join(process.env.CHAT_CAPTURE,name+'.png')}):null;
async function api(route,cookie,body){
 const res=await fetch(session.origin+'/api'+route,{headers:{Cookie:cookie,Origin:session.origin,'Content-Type':'application/json'},method:body?'POST':'GET',body:body&&JSON.stringify(body)});
 assert.ok(res.ok,route+' '+res.status);return res;
}
async function member(name,allow){
 const username='chat_'+randomBytes(6).toString('hex'),password=randomBytes(24).toString('base64url');
 await api('/admin/users',session.cookie,{username,password,name,roleIds:['chat-member'],allow});
 const res=await api('/auth/login','',{username,password});
 return res.headers.get('set-cookie').split(';')[0];
}
async function check(browser,width){
 const mobile=width<600,ctx=await browser.newContext({viewport:{width,height:mobile?844:920},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',reducedMotion:'reduce',timezoneId:'Asia/Tehran',colorScheme:mobile?'light':'dark'});
 const i=session.cookie.indexOf('=');
 await ctx.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true}]);
 const name='عضو آزمایشی '+width,group='بررسی روزانه '+width;
 const cookie=await member(name,['usd.chart.read']);
 await member('فقط طلا '+width,['gold.chart.read']);
 const page=await ctx.newPage(),errors=[];
 page.setDefaultTimeout(18000);
 page.on('pageerror',err=>errors.push(err.message));
 try{
  await page.goto(session.origin+'/data/usd',{waitUntil:'domcontentloaded'});
  const main=page.locator('[data-sim-chart=main]').first(),host=main.locator('.native-chart-host[data-ready=true]'),button=main.locator('.chart-chat-launch');
  await host.waitFor({timeout:110000});await page.locator('.app-splash').waitFor({state:'hidden'});
  await button.scrollIntoViewIfNeeded();
  await host.evaluate(el=>window.initialChart=el.financialChart);
  await screen(page,'chart-'+width);
  await button.click();
  const panel=main.locator('.chart-chat-panel[open]');
  await panel.waitFor();
  assert.equal(await panel.getAttribute('data-docked'),String(!mobile));
  if(mobile){
   // The same account's desktop choice follows it to its mobile client.
   await panel.locator('.chat-header h2').filter({hasText:'بررسی روزانه 1440'}).waitFor();
   await panel.getByLabel('فهرست گفت‌وگوها').click();
  }
  await panel.getByText('گروه جدید',{exact:true}).click();
  const form=page.locator('dialog.chat-modal[open]');
  await form.getByLabel('نام گروه').fill(group);
  const candidate=form.locator('.chat-directory button').filter({hasText:name});
  await candidate.waitFor();
  assert.equal(await form.getByText('فقط طلا '+width).count(),0);
  await candidate.click();await screen(page,'create-'+width);
  await form.locator('.chat-modal-submit').click();
  const composer=panel.getByLabel('متن پیام',{exact:true});
  await composer.fill('بررسی محدودهٔ قیمت');
  await panel.getByLabel('ارسال پیام',{exact:true}).click();
  await panel.locator('.chat-conversation').getByText('بررسی محدودهٔ قیمت',{exact:true}).first().waitFor();
  const list=async key=>(await (await api('/chat/threads?chartKey='+key,cookie)).json()).threads;
  const [thread]=await list('usd');assert.equal(thread.name,group);assert.equal(thread.unread,1);
  assert.equal(thread.canManage,false);
  await api('/chat/threads/'+thread.id+'/messages',cookie,{text:'نمودار امروز را دیدم.',clientId:randomUUID()});
  await panel.locator('.chat-conversation').getByText('نمودار امروز را دیدم.',{exact:true}).first().waitFor();
  await screen(page,'group-'+width);
  if(!mobile){
   const plot=await host.locator('iframe').boundingBox(),side=await panel.boundingBox();
   assert.ok(plot.x+plot.width<=side.x+1,'chart scale must remain visible beside chat');
  }
  await panel.getByLabel('تنظیمات گروه').click();
  await form.locator('.chart-group-default').click();
  await form.locator('.chart-group-default[aria-pressed=true]').waitFor();
  await screen(page,'settings-'+width);
  assert.equal((await list('usd'))[0].preferred,false);
  await form.getByLabel('بستن',{exact:true}).click();
  await panel.getByLabel('فهرست گفت‌وگوها').click();
  await panel.locator('.chat-thread').filter({hasText:group}).waitFor();
  await screen(page,'list-'+width);
  await panel.getByLabel('بستن چت نمودار').click();
  await api('/chat/threads/'+thread.id+'/messages',cookie,{text:'یک پیام جدید',clientId:randomUUID()});
  await button.locator('b').waitFor();
  await button.click();await panel.locator('.chat-conversation').getByText('یک پیام جدید',{exact:true}).first().waitFor();
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.querySelector('textarea').getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom));
  if(mobile){
   await composer.focus();
   await page.evaluate(()=>{
    const v=window.visualViewport;
    for(const [key,value] of Object.entries({height:390,offsetTop:70}))Object.defineProperty(v,key,{value,configurable:true});
    v.dispatchEvent(new Event('resize'));
   });
   await page.waitForFunction(()=>{
    const input=document.querySelector('.chart-chat-panel textarea').getBoundingClientRect();
    const support=document.querySelector('.bug-float').getBoundingClientRect();
    return input.bottom<=460&&input.top>70&&support.bottom<input.top;
   },null,{timeout:5000});
   await screen(page,'keyboard-'+width);
   await page.evaluate(()=>{const v=window.visualViewport;delete v.height;delete v.offsetTop;v.dispatchEvent(new Event('resize'));});
  }
  await composer.focus();await page.keyboard.press('Escape');
  await panel.waitFor({state:'hidden'});
  assert.ok(await host.evaluate(el=>window.initialChart===el.financialChart&&el.financialChart.datafeed.describe().main.bars.length>30));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  if(mobile){
   await page.goto(session.origin+'/?section=dashboard-usd',{waitUntil:'domcontentloaded'});
   const detail=page.locator('.dash-detail[open]');
   await detail.locator('.native-chart-host[data-ready=true]').waitFor({timeout:60000});
   await detail.locator('.chart-chat-launch').click();
   await detail.locator('.chart-chat-panel .chat-header h2').filter({hasText:group}).waitFor();
   await detail.getByLabel('بستن چت نمودار').click();
   assert.ok(await detail.isVisible());
  }
  assert.deepEqual(errors,[]);
  console.log('chart chat passed',width);
 }catch(e){await screen(page,'failure-'+width);console.log('errors',errors.slice(0,3),'alerts',await page.locator('[role=alert]').allTextContents());throw e;}
 finally{await ctx.close();}
}
try{
 for(const [engine,width] of [[chromium,1440],[webkit,390]]){
  const browser=await engine.launch(engine===chromium?{executablePath:process.env.BROWSER_EXECUTABLE_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'}:{});
  try{await check(browser,width);}finally{await browser.close();}
 }
}finally{await session.stop();}
