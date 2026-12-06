// Each chart fits a desktop viewport; the full multi-chart board still scrolls.
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
let session,browser,page;
try{
 session=await preview({backend:process.cwd(),front:path.resolve('../front'),build:!process.argv.includes('--reuse-build')});
 const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},api=async(url,body)=>{const r=await fetch(session.origin+'/api'+url,{headers,...(body?{method:'PUT',body:JSON.stringify(body)}:{})});assert.ok(r.ok,url+' '+r.status);return r.json();};let board=await api('/chart-board');const change=async operation=>{board=await api('/chart-board');return board=await api('/chart-board',{expectedRevision:board.revision,requestId:crypto.randomUUID(),operation});};for(const section of [...board.sections])await change({type:'removeSection',sectionId:section.id});await change({type:'addSection',columns:1,resource:'gold'});await change({type:'addSection',columns:1,resource:'usd'});
 await mkdir('artifacts/desktop-chart-fit',{recursive:true});
 for(const engine of ['chromium','webkit']){
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});const context=await browser.newContext({viewport:{width:1366,height:768},locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce',serviceWorkers:'block'}),i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin}]);page=await context.newPage();await page.goto(session.origin);await page.locator('.native-chart-host[data-ready=true]').nth(1).waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});
  async function fit(){
   assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight>innerHeight+100),'board keeps normal vertical scrolling');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'no horizontal page overflow');
   for(const card of await page.locator('[data-board-chart][data-resource]').all()){
    await card.evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await card.locator('.native-chart-host[data-ready=true]').waitFor({timeout:120000});const box=await card.boundingBox(),header=await page.locator('.app-masthead').boundingBox(),plot=await card.locator('.native-chart-host').boundingBox();assert.ok(box.y>=header.height-1,'card clears sticky masthead');assert.ok(box.y+box.height<=await page.evaluate(()=>innerHeight)+1,'whole card fits the visible viewport');assert.ok(plot.height>180,'real native chart retains plotting room');
   }
  }
  for(const [width,height]of [[1024,600],[1366,768],[1440,900],[1920,1080]]){
   await page.setViewportSize({width,height});await fit();await page.locator('[data-resource=gold]').evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await page.screenshot({path:`artifacts/desktop-chart-fit/${engine}-${width}.png`});
  }
  await page.setViewportSize({width:1366,height:768});await page.locator('.theme-toggle').first().click();await fit();await page.getByRole('button',{name:'جمع‌کردن نوار کناری',exact:true}).click();await fit();
  await change({type:'setColumns',sectionId:board.sections[0].id,columns:2});await change({type:'addChart',sectionId:board.sections[0].id,resource:'eur'});await page.reload();await page.locator('.native-chart-host[data-ready=true]').first().waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});await fit();
  await change({type:'setColumns',sectionId:board.sections[0].id,columns:1});await page.reload();await page.locator('.native-chart-host[data-ready=true]').first().waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});await fit();
  for(const width of [390,320]){await page.setViewportSize({width,height:844});await page.locator('.native-chart-host[data-ready=true][data-mobile=true]').nth(2).waitFor({timeout:120000});assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight>innerHeight));assert.equal(await page.locator('[data-board-section]:visible').count(),2);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
  await change({type:'removeChart',chartId:board.sections[0].charts[1].id});await change({type:'setColumns',sectionId:board.sections[0].id,columns:1});
  console.log('PASS '+engine+': full cards at 1024/1366/1440/1920, 600px laptop height, both themes, collapsed sidebar, one/two columns, stacked charts and preserved mobile/page scroll');await browser.close();browser=null;
 }
}catch(error){await page?.screenshot({path:'artifacts/desktop-chart-fit/failure.png'}).catch(()=>{});throw error;}finally{await browser?.close();await session?.stop();}
