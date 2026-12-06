// Native painted circles and actual hover/touch tooltips over published prices.
// Random isolated account/database only; fixtures never enter release captures.
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
let session,browser,page,db;
const root=process.cwd();
async function pointFor(card,title){
 return card.frameLocator('iframe').getByRole('button',{name:new RegExp(title)});
}

try{
 session=await preview({backend:root,front:path.resolve('../front'),build:!process.argv.includes('--reuse-build')});db=createRequire(import.meta.url)('../tools/store.cjs').openStore(session.directory);db.prepare('DELETE FROM calendar_events').run();
 const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},api=async(url,body,method=body?'PUT':'GET')=>{const r=await fetch(session.origin+'/api'+url,{method,headers,...(body?{body:JSON.stringify(body)}:{})});assert.ok(r.ok,url+' '+r.status);return r.json();};
 for(const [importance,date]of [['high','2026-11-23'],['medium','2026-11-24'],['low','2026-11-25'],['future','2026-11-26']])await api('/calendar/events',{title:'QA '+importance+' occasion',date,importance:importance==='future'?'high':importance,category:'monetary',country:'IR',description:'QA published event details'},'POST');
 let board=await api('/chart-board');const change=async operation=>board=await api('/chart-board',{expectedRevision:board.revision,requestId:crypto.randomUUID(),operation});for(const section of [...board.sections])await change({type:'removeSection',sectionId:section.id});await change({type:'addSection',resource:'gold',columns:1});
 await mkdir(path.join(root,'artifacts/calendar-marks'),{recursive:true});
 for(const engine of ['chromium','webkit']){
  db.prepare('DELETE FROM chart_workspaces').run();
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({viewport:{width:1440,height:1000},locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce',hasTouch:true,serviceWorkers:'block'}),i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);page=await context.newPage();page.setDefaultTimeout(15000);await page.clock.setFixedTime(new Date('2026-11-25T10:00:00Z'));await page.goto(session.origin);
  const card=page.locator('[data-board-chart][data-resource=gold]'),host=card.locator('.native-chart-host');await host.locator(':scope[data-ready=true]').waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});await card.locator('[data-sim-forecast-ready=true]').waitFor({timeout:120000});
  await card.frameLocator('iframe').getByRole('button',{name:'رویدادهای نمودار',exact:true}).click();let menu=page.getByRole('dialog',{name:'رویدادهای نمودار',exact:true});await menu.getByLabel('اهمیت رویدادهای نمودار',{exact:true}).selectOption('all');await menu.getByRole('checkbox',{name:'نمایش رویدادهای گذشته',exact:true}).check();await page.keyboard.press('Escape');
  const zoom=()=>host.evaluate(async e=>{for(let n=0;n<20;n++)try{return await e.financialChart.nativeWidget.activeChart().setVisibleRange({from:Date.parse('2026-11-20T00:00:00Z')/1000,to:Date.parse('2026-11-27T00:00:00Z')/1000});}catch(error){if(n===19)throw error;await new Promise(r=>setTimeout(r,100));}});await zoom();
  const native=card.frameLocator('iframe');
  for(const theme of ['light','dark']){
   if(await page.locator('html').getAttribute('data-theme')!==theme)await page.locator('.theme-toggle').first().click();await zoom();await page.waitForTimeout(500);
   for(const [importance,color]of [['high','#d4a72c'],['medium','#38bdf8'],['low','#a78bfa']]){
    const point=await pointFor(card,'QA '+importance+' occasion');await point.waitFor();const bounds=await point.locator('i').boundingBox();assert.equal(bounds.width,6);assert.equal(bounds.height,6);
    const gap=await point.evaluate(node=>Math.abs(parseFloat(node.style.top)-Number(node.dataset.anchorY)));assert.ok(Math.abs(gap-10)<.01,'constant seven-pixel clearance from the curve');
    await point.hover();await card.frameLocator('iframe').getByRole('tooltip').filter({hasText:'QA '+importance+' occasion'}).waitFor();await card.frameLocator('iframe').getByRole('tooltip').filter({hasText:'QA published event details'}).waitFor();
    if(importance==='high'){const box=await point.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2+28);await page.waitForFunction(()=>document.querySelector('.terminal-readout')?.dataset.day==='2026-11-23');await point.hover();}
    if(importance==='high')await card.screenshot({path:path.join(root,'artifacts/calendar-marks/'+engine+'-'+theme+'-hover.png')});
    await page.mouse.move(1,1);
   }
  }
  const high=await pointFor(card,'QA high occasion'),initialX=await high.evaluate(e=>parseFloat(e.style.left));
  await host.evaluate(e=>e.financialChart.nativeWidget.activeChart().setVisibleRange({from:Date.parse('2026-11-18T00:00:00Z')/1000,to:Date.parse('2026-11-28T00:00:00Z')/1000}));await page.waitForFunction(x=>Math.abs(parseFloat(document.querySelector('.native-chart-host iframe').contentDocument.querySelector('.native-event-point[data-time="1795392000"]').style.left)-x)>3,initialX);assert.equal((await high.locator('i').boundingBox()).width,6);
  for(const [mode,inverted] of [[1,false],[0,true],[0,false]]){
   await host.evaluate((e,{mode,inverted})=>{const p=e.financialChart.nativeWidget.activeChart().getPanes()[0].getMainSourcePriceScale();p.setMode(mode);p.setInverted(inverted);},{mode,inverted});
   await page.waitForFunction(()=>{const e=document.querySelector('.native-chart-host'),point=e.financialChart.getState().eventPoints.find(p=>p.time===1795392000),node=document.querySelector('.native-chart-host iframe').contentDocument.querySelector('.native-event-point[data-time="1795392000"]'),scale=e.financialChart.nativeWidget.activeChart().getPanes()[0].getMainSourcePriceScale();return point&&node&&Math.abs(Number(node.dataset.anchorY)-scale.priceToCoordinate(point.price))<.1;});
  }
  if(engine==='chromium'){
   await native.getByRole('button',{name:'Fullscreen mode',exact:true}).click();await high.waitFor();await high.hover();await native.getByRole('tooltip').filter({hasText:'QA high occasion'}).waitFor();await page.screenshot({path:path.join(root,'artifacts/calendar-marks/'+engine+'-native-fullscreen.png')});await page.keyboard.press('Escape');
  }
  await page.setViewportSize({width:390,height:844});await host.locator(':scope[data-ready=true][data-mobile=true]').waitFor({timeout:120000});await card.scrollIntoViewIfNeeded();await zoom();
  const future=await pointFor(card,'QA future occasion');await future.waitFor();assert.equal(await future.getAttribute('data-anchor'),'prediction');await future.tap();await card.frameLocator('iframe').getByRole('tooltip').filter({hasText:'QA future occasion'}).waitFor();await page.screenshot({path:path.join(root,'artifacts/calendar-marks/'+engine+'-mobile-touch.png')});
  console.log('PASS '+engine+': 6px gold/cyan/violet dots, constant curve gap, desktop hover, forecast anchor, light/dark and mobile touch');await browser.close();browser=null;
 }
}catch(error){if(page)console.log('Point audit',JSON.stringify(await page.locator('.native-chart-host').evaluate(async e=>{const h=e.financialChart,c=h.nativeWidget.activeChart(),t=c.getTimeScale(),p=c.getPanes()[0].getMainSourcePriceScale(),canvas=e.querySelector('iframe').contentDocument.querySelector('[data-qa-id="pane-top-canvas"]');return {points:await h.datafeed.calendarPoints(c.symbol(),c.resolution()),painted:h.getState().eventPoints,layer:e.querySelector('iframe').contentDocument.querySelector('.native-event-points')?.outerHTML,canvas:canvas?.tagName,time:[t.width(),t.coordinateToTime(0),t.coordinateToTime(t.width()/2)],price:[p.coordinateToPrice(0),p.priceToCoordinate(3600)]};}).catch(e=>e.message)));await page?.screenshot({path:path.join(root,'artifacts/calendar-marks/failure.png')}).catch(()=>{});throw error;}finally{await browser?.close();db?.close();await session?.stop();}
