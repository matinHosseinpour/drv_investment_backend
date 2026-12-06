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
async function dot(host,hex){
 return host.evaluate((element,hex)=>{
  const doc=element.querySelector('iframe').contentDocument,rgb=hex.match(/\w\w/g).map(s=>parseInt(s,16));
  for(const canvas of doc.querySelectorAll('canvas')){
   const context=canvas.getContext('2d');if(!context||!canvas.width||!canvas.height)continue;
   const box=canvas.getBoundingClientRect();if(!box.width||!box.height)continue;
   const data=context.getImageData(0,0,canvas.width,canvas.height).data,points=[];
   for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++){const i=(y*canvas.width+x)*4;if(data[i]===rgb[0]&&data[i+1]===rgb[1]&&data[i+2]===rgb[2]&&data[i+3]===255)points.push([x,y]);}
   if(points.length<10)continue;
   const x=points.reduce((s,p)=>s+p[0],0)/points.length,y=points.reduce((s,p)=>s+p[1],0)/points.length,frame=element.querySelector('iframe').getBoundingClientRect();
   return {x:frame.x+box.x+x*box.width/canvas.width,y:frame.y+box.y+y*box.height/canvas.height,width:(Math.max(...points.map(p=>p[0]))-Math.min(...points.map(p=>p[0])))*box.width/canvas.width};
  }
  return null;
 },hex.slice(1));
}
try{
 session=await preview({backend:root,front:path.resolve('../front'),build:!process.argv.includes('--reuse-build')});db=createRequire(import.meta.url)('../tools/store.cjs').openStore(session.directory);db.prepare('DELETE FROM calendar_events').run();
 const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},api=async(url,body,method=body?'PUT':'GET')=>{const r=await fetch(session.origin+'/api'+url,{method,headers,...(body?{body:JSON.stringify(body)}:{})});assert.ok(r.ok,url+' '+r.status);return r.json();};
 for(const [importance,date]of [['high','2026-11-23'],['medium','2026-11-24'],['low','2026-11-25']])await api('/calendar/events',{title:'QA '+importance+' occasion',date,importance,category:'monetary',country:'IR',description:'QA published event details'},'POST');
 let board=await api('/chart-board');const change=async operation=>board=await api('/chart-board',{expectedRevision:board.revision,requestId:crypto.randomUUID(),operation});for(const section of [...board.sections])await change({type:'removeSection',sectionId:section.id});await change({type:'addSection',resource:'gold',columns:1});
 await mkdir(path.join(root,'artifacts/calendar-marks'),{recursive:true});
 for(const engine of ['chromium','webkit']){
  db.prepare('DELETE FROM chart_workspaces').run();
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({viewport:{width:1440,height:1000},locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce',hasTouch:true,serviceWorkers:'block'}),i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);page=await context.newPage();page.setDefaultTimeout(15000);await page.clock.setFixedTime(new Date('2026-11-25T10:00:00Z'));await page.goto(session.origin);
  const card=page.locator('[data-board-chart][data-resource=gold]'),host=card.locator('.native-chart-host');await host.locator(':scope[data-ready=true]').waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});await card.locator('[data-sim-forecast-ready=true]').waitFor({timeout:120000});
  await card.frameLocator('iframe').getByRole('button',{name:'رویدادهای نمودار',exact:true}).click();let menu=page.getByRole('dialog',{name:'رویدادهای نمودار',exact:true});await menu.getByLabel('اهمیت رویدادهای نمودار',{exact:true}).selectOption('all');await menu.getByRole('checkbox',{name:'نمایش رویدادهای گذشته',exact:true}).check();await page.keyboard.press('Escape');
  const zoom=()=>host.evaluate(e=>e.financialChart.nativeWidget.activeChart().setVisibleRange({from:Date.parse('2026-11-20T00:00:00Z')/1000,to:Date.parse('2026-11-27T00:00:00Z')/1000}));await zoom();
  const native=card.frameLocator('iframe');
  for(const theme of ['light','dark']){
   if(await page.locator('html').getAttribute('data-theme')!==theme)await page.locator('.theme-toggle').first().click();await zoom();await page.waitForTimeout(500);
   for(const [importance,color]of [['high','#d4a72c'],['medium','#38bdf8'],['low','#a78bfa']]){
    let point;for(let n=0;n<40&&!point;n++){point=await dot(host,color);if(!point)await page.waitForTimeout(100);}assert.ok(point,engine+' '+theme+' painted '+importance+' circle');assert.ok(point.width<=20,'dot stays small on close zoom');
    await page.mouse.move(point.x,point.y);await native.getByText('QA '+importance+' occasion',{exact:false}).last().waitFor();await native.getByText('QA published event details',{exact:false}).last().waitFor();
    if(importance==='high')await card.screenshot({path:path.join(root,'artifacts/calendar-marks/'+engine+'-'+theme+'-hover.png')});
    await page.mouse.move(1,1);
   }
  }
  await page.setViewportSize({width:390,height:844});await host.locator(':scope[data-ready=true][data-mobile=true]').waitFor({timeout:120000});await card.scrollIntoViewIfNeeded();await zoom();
  let point;for(let n=0;n<40&&!point;n++){point=await dot(host,'#d4a72c');if(!point)await page.waitForTimeout(100);}assert.ok(point);await page.touchscreen.tap(point.x,point.y);await native.getByText('QA high occasion',{exact:false}).last().waitFor();await page.screenshot({path:path.join(root,'artifacts/calendar-marks/'+engine+'-mobile-touch.png')});
  console.log('PASS '+engine+': real painted gold/cyan/violet circles, desktop hover, light/dark, mobile touch and zoom');await browser.close();browser=null;
 }
}catch(error){await page?.screenshot({path:path.join(root,'artifacts/calendar-marks/failure.png')}).catch(()=>{});throw error;}finally{await browser?.close();db?.close();await session?.stop();}
