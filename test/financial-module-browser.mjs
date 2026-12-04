// Isolated UI integration. Metal candles are explicitly synthetic QA fixtures, never release data.
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {chromium,webkit,devices} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
const backend=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),front=path.resolve(backend,'../front'),require=createRequire(import.meta.url);
let session,browser,db;const errors=[];
try{
 session=await preview({backend,front,build:process.env.REUSE_BUILD!=='true'});
 db=require('../tools/store.cjs').openStore(session.directory);
 for(const id of ['silver','copper']){const rows=Array.from({length:120},(_,i)=>({date:new Date(Date.parse('2026-07-01T12:00:00Z')+i*86400000).toISOString().slice(0,10),close:100000+i*300,open:100000+i*300-100,high:100000+i*300+200,low:100000+i*300-200,ohlcValid:id==='copper'}));db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('market:'+id+':history',JSON.stringify({rows,retrievedAt:new Date().toISOString(),method:'Synthetic integration QA fixture; never a published market archive.',truncated:false}));}
 const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'};
 const api=async(route,body)=>{const r=await fetch(session.origin+'/api'+route,{headers,method:body?'PUT':'GET',...(body?{body:JSON.stringify(body)}:{})});assert.ok(r.ok);return r.json();};
 let board=await api('/chart-board');board=await api('/chart-board',{expectedRevision:board.revision,requestId:crypto.randomUUID(),operation:{type:'addSection',columns:1,resource:'gold'}});
 await mkdir(path.join(backend,'artifacts/financial-module'),{recursive:true});
 for(const engine of ['chromium','webkit']){
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({...devices['iPhone 13'],viewport:{width:390,height:844},deviceScaleFactor:1,locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'}),i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(session.origin);await page.locator('[data-board-ready=true]').waitFor({timeout:90000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});
  for(const id of ['gold','usd','silver','copper']){
   const module=page.locator('[data-module=financial-chart]');if(await module.getAttribute('data-financial-market')!==id){await module.getByRole('button',{name:'انتخاب نماد نمودار',exact:true}).tap();await page.getByRole('dialog',{name:'انتخاب نماد نمودار',exact:true}).getByRole('button',{name:({gold:'اونس طلا XAU / USD',usd:'دلار آمریکا / ریال USD / IRR',silver:'نقره Ag',copper:'مس Cu'})[id],exact:true}).tap();}
   await page.locator('[data-financial-market='+id+'] .chart-canvas[data-ready=true]').waitFor({timeout:90000});await page.waitForFunction(()=>{const s=document.querySelector('[data-module=financial-chart] .chart-canvas')?.financialChart?.getState();return s?.series.some(r=>r.semanticRole==='target'&&!r.indicator&&r.data.length);},null,{timeout:90000});
   await module.locator('.chart-stage[aria-busy=false]').waitFor({timeout:90000});
   const canvas=module.locator('.chart-canvas');await page.waitForFunction(()=>document.querySelector('[data-module=financial-chart] .chart-canvas')?.financialChart?.getState().rightPriceScale.visible);let state=await canvas.evaluate(e=>e.financialChart.getState());assert.equal(state.leftPriceScale.visible,false);assert.equal(state.rightPriceScale.visible,true);
   const panel=module.getByRole('group',{name:'کنترل‌ها و اطلاعات اختصاصی نمودار',exact:true});assert.equal(await panel.locator('.wb-drawing-rail').count(),1);assert.equal(await panel.locator('.terminal-footer').count(),1);assert.equal(await panel.locator('.chart-canvas').count(),0);assert.equal(await module.locator('.wb-frame button').count(),0);
   if(['gold','copper'].includes(id)){if(engine==='webkit'&&id==='copper'){await module.getByRole('button',{name:'نوع نمایش نمودار',exact:true}).tap();await page.getByRole('dialog',{name:'نوع نمایش نمودار',exact:true}).getByRole('button',{name:'کندلی',exact:true}).tap();}await page.waitForFunction(()=>document.querySelector('[data-module=financial-chart] .chart-canvas')?.financialChart?.getState().series.some(s=>s.kind==='candlestick'));}
   if(id==='silver'){assert.ok(state.series.filter(s=>!s.indicator).every(s=>s.kind==='line'),'no invented silver candles');assert.ok((await module.innerText()).includes('کندل'));}
   for(const width of [320,390,844,1440]){await page.setViewportSize({width,height:900});await canvas.scrollIntoViewIfNeeded();const geometry=await canvas.evaluate(e=>({width:e.clientWidth,...e.financialChart.getState().geometry}));assert.ok(geometry.plot>40);assert.ok(geometry.left+geometry.plot+geometry.right<=geometry.width+2,JSON.stringify(geometry));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
   await page.setViewportSize({width:390,height:844});await module.scrollIntoViewIfNeeded();await page.evaluate(()=>{document.documentElement.dataset.theme='light';localStorage.setItem('gpp-gold-theme','light');});await page.screenshot({path:path.join(backend,'artifacts/financial-module',engine+'-'+id+'.png')});if(id==='gold'&&engine==='chromium'){await page.setViewportSize({width:1440,height:1000});await module.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(backend,'artifacts/financial-module/desktop-gold.png')});}
  }
  const module=page.locator('[data-module=financial-chart]');await module.getByRole('button',{name:'مقیاس لگاریتمی',exact:true}).tap();await page.waitForFunction(()=>document.querySelector('[data-module=financial-chart] .chart-canvas').financialChart.getState().rightPriceScale.mode===1);await module.getByRole('button',{name:'مقیاس درصدی',exact:true}).tap();await page.waitForFunction(()=>document.querySelector('[data-module=financial-chart] .chart-canvas').financialChart.getState().rightPriceScale.mode===2);
  await module.getByRole('button',{name:'نوع نمایش نمودار',exact:true}).tap();await page.getByRole('dialog',{name:'نوع نمایش نمودار',exact:true}).getByRole('button',{name:'خطی',exact:true}).tap();await page.waitForFunction(()=>document.querySelector('[data-module=financial-chart] .chart-canvas').financialChart.getState().series.find(s=>!s.indicator).kind==='line');
  // Pinning exact-date values must leave the native cursor and drag gestures live.
  await page.setViewportSize({width:1440,height:1000});const canvas=module.locator('.chart-canvas');await canvas.scrollIntoViewIfNeeded();const box=await canvas.boundingBox(),geometry=await canvas.evaluate(e=>e.financialChart.getState().geometry),x=box.x+geometry.left+geometry.plot*.45,y=box.y+90;
  await canvas.evaluate(e=>{const h=e.financialChart;h.nativeChart.subscribeCrosshairMove(p=>{h.qaCrosshair=p.point?.x??null;});});await page.mouse.click(x,y);
  const pinned=await canvas.evaluate(e=>({selection:e.financialChart.getState().selection,crosshair:e.financialChart.nativeChart.options().crosshair}));assert.equal(pinned.selection.pinned,true);assert.equal(pinned.crosshair.vertLine.visible,true);assert.equal(pinned.crosshair.horzLine.visible,true);
  const before=await canvas.evaluate(e=>e.financialChart.qaCrosshair);await page.mouse.move(x+55,y+20);const after=await canvas.evaluate(e=>e.financialChart.qaCrosshair);assert.ok(Math.abs(after-before)>20,'native crosshair moves after click');assert.equal(await canvas.evaluate(e=>e.financialChart.getState().selection.day),pinned.selection.day);
  const from=await canvas.evaluate(e=>e.financialChart.getState().visibleRange.from);await page.mouse.down();await page.mouse.move(x+125,y+20,{steps:10});await page.mouse.up();assert.notEqual(await canvas.evaluate(e=>e.financialChart.getState().visibleRange.from),from);assert.equal(await canvas.evaluate(e=>e.financialChart.getState().selection.day),pinned.selection.day);
  await module.locator('.chart-canvas').evaluate(e=>{const h=e.financialChart,s=h.getState().series.find(s=>!s.indicator),p=s.data.filter(r=>Number.isFinite(r.value));h.drawings.getManager().add({kind:'trend-line',name:'QA module line',points:[{time:p[20].time,price:p[20].value},{time:p[60].time,price:p[60].value}],style:{color:'#7c3aed',width:2,lineStyle:'solid'}});});
  await page.waitForFunction(()=>!document.querySelector('[data-module=financial-chart] .terminal-autosave')?.textContent?.includes('در حال ذخیره'));
  for(let n=0;n<40;n++){const r=await api('/chart-workspaces/copper?surface='+encodeURIComponent('board-'+board.sections[0].charts[0].id+':نمودار مس:main'));if(r.layouts.length)break;await page.waitForTimeout(100);}
  await page.reload();await page.locator('[data-financial-market=copper] .chart-canvas[data-ready=true]').waitFor({timeout:90000});await page.waitForFunction(()=>document.querySelector('[data-module=financial-chart] .chart-canvas')?.financialChart?.drawings?.getManager()?.drawings().some(d=>d.name==='QA module line'),null,{timeout:30000});
  assert.equal(await module.getByRole('button',{name:'عوامل نمودار',exact:true}).count(),0,'module has no model dependencies for observed markets');
  await context.close();await browser.close();browser=null;console.log('PASS '+engine+': all four instruments, real-data contracts, OHLC gaps, right axis at four widths, log/percent, line display, scoped autosave and persisted drawings.');
 }
 assert.deepEqual(errors,[]);
}finally{db?.close();await browser?.close();await session?.stop();}
