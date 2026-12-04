// Real archived prices in an isolated preview; no production users or services.
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {chromium,webkit,devices} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
const backend=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),front=path.resolve(backend,'../front');
let session,browser;const errors=[];
async function request(url,{body,method,cookie=session.cookie}={}){const r=await fetch(session.origin+'/api'+url,{method:method||(body?'POST':'GET'),headers:{Cookie:cookie,Origin:session.origin,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});assert.ok(r.ok,url+' '+r.status);return {data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
async function actor(allow){const username='single_'+randomBytes(6).toString('hex'),password=randomBytes(24).toString('base64url');await request('/admin/users',{body:{username,password,name:'تست نمای اصلی',roleIds:[],allow}});return (await request('/auth/login',{cookie:'',body:{username,password}})).cookie;}
async function context(cookie){const c=await browser.newContext({...devices['iPhone 13'],viewport:{width:390,height:844},deviceScaleFactor:1,locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'}),i=cookie.indexOf('=');await c.addCookies([{name:cookie.slice(0,i),value:cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);return c;}
async function ready(page,selector){await page.locator('[data-screen-ready=true]').first().waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000}).catch(()=>{});await page.locator(selector).scrollIntoViewIfNeeded();await page.locator(selector+' .chart-canvas[data-ready=true]').waitFor({timeout:90000});await page.waitForFunction(s=>{const h=document.querySelector(s+' .chart-canvas')?.financialChart;return h?.getState().series.some(v=>v.semanticRole==='prediction'&&v.data.some(p=>Number.isFinite(p.value)));},selector,{timeout:90000});}
async function assertSingle(page,selector){assert.equal(await page.locator('.horizon-card,.horizon-section,.sim-order-horizons,[data-horizon]').count(),0);assert.equal(await page.locator(selector).count(),1);const state=await page.locator(selector+' .chart-canvas').evaluate(el=>el.financialChart.getState());assert.ok(state.series.some(s=>s.semanticRole==='target'&&!s.colorKey&&s.data.length));assert.ok(state.series.some(s=>s.semanticRole==='prediction'&&s.data.length));assert.ok(state.bandVisible);assert.equal(await page.locator(selector).getByRole('button',{name:'تاریخچه پیش‌بینی',exact:true}).count(),1);}
try{
 session=await preview({backend,front,build:process.env.REUSE_BUILD!=='true'});await mkdir(path.join(backend,'artifacts/single-chart'),{recursive:true});
 // The server retains issued paths for simulator/advice/history; their cards are removed.
 await request('/models/horizons');await request('/usd-models/default');
 for(const asset of ['gold','usd'])await request('/simulator/wallet?asset='+asset,{body:{initialCash:asset==='gold'?'10000':'1000000000',feeBps:10,spreadBps:5,clientId:randomUUID()}});
 const reader=await actor(['gold.forecast.read','usd.forecast.read']);
 // Each user chooses the markets explicitly; root no longer auto-creates a gold dashboard.
 for(const cookie of [session.cookie,reader]){let board=(await request('/chart-board',{cookie})).data;for(const resource of ['gold','usd'])board=(await request('/chart-board',{cookie,method:'PUT',body:{requestId:randomUUID(),expectedRevision:board.revision,operation:{type:'addSection',columns:1,resource}}})).data;}

 for(const name of ['chromium','webkit']){
  browser=name==='webkit'?await webkit.launch():await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  for(const [role,cookie] of [['admin',session.cookie],['reader',reader]]){const c=await context(cookie),page=await c.newPage(),horizonRequests=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/\/models\/(jobs\/)?horizons(?:\?|$)/.test(r.url()))horizonRequests.push(r.url());});
   for(const [asset,url,selector] of [['gold','/','[data-board-chart][data-resource=gold]'],['usd','/charts/usd','[data-board-chart][data-resource=usd]']]){await page.goto(session.origin+url);await ready(page,selector);await assertSingle(page,selector);
    for(const width of [320,390,1280]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
    await page.setViewportSize({width:390,height:844});await page.locator(selector).scrollIntoViewIfNeeded();await page.screenshot({path:path.join(backend,`artifacts/single-chart/${name}-${role}-${asset}.png`)});
    await page.locator(selector).getByRole('button',{name:'تاریخچه پیش‌بینی',exact:true}).tap();await page.locator('.prediction-history-modal[open]').waitFor();await page.getByRole('button',{name:'بستن تاریخچه پیش‌بینی',exact:true}).tap();
   }
   assert.deepEqual(horizonRequests,[],'removed cards do not request horizon UI jobs');await c.close();
  }
  const c=await context(session.cookie),page=await c.newPage();page.on('pageerror',e=>errors.push(e.message));for(const asset of ['gold','usd']){await page.goto(session.origin+'/?view=simulator&simAsset='+asset);await page.locator('[data-sim-forecast-ready=true]').waitFor({timeout:90000});await ready(page,'.sim-order-main-chart');await assertSingle(page,'.sim-order-main-chart');assert.equal(await page.locator('.sim-trading-desk .chart-canvas').count(),1);assert.equal(await page.locator('.sim-order-main-chart').getByRole('button',{name:'خرید',exact:true}).count(),1);await page.locator('.sim-order-main-chart').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(backend,`artifacts/single-chart/${name}-simulator-${asset}.png`)});}await c.close();await browser.close();browser=null;
  console.log('PASS '+name+': gold/USD admin, scoped forecast viewer and simulator each retain one main chart with actuals, predictions, bands and history; no extra cards or horizon UI requests; mobile/desktop widths.');
 }
 assert.deepEqual(errors,[]);
}finally{await browser?.close();await session?.stop();}
