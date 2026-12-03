// Real rendered axis bounds, including native Canvas text ink; no production users.
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdir,writeFile} from 'node:fs/promises';
import {webkit,chromium} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
const backend=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),front=path.resolve(backend,'../front');
let session,browser;const checks=[],errors=[];
async function geometry(chart){return chart.evaluate(el=>{
 const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,width:r.width,right:r.right,height:r.height};},host=rect(el),rows=[...el.querySelectorAll('.tv-lightweight-charts tr')].filter(r=>r.children.length===3&&r.querySelector('canvas')).map(r=>[...r.children].map(rect)),ink=[];
 for(const row of el.querySelectorAll('.tv-lightweight-charts tr'))for(const td of [row.firstElementChild,row.lastElementChild])for(const canvas of td?.querySelectorAll('canvas')||[]){const d=canvas.axisInk;if(d)for(const text of d.texts)ink.push({...text,canvasWidth:canvas.width});}
 return {host,rows,ink,state:el.financialChart.getState().geometry};
 });}
async function verify(chart,label){
 await chart.page().evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));const g=await geometry(chart);assert.ok(g.state.autoSize,label+' native autosize');assert.ok(g.rows.length>0&&g.ink.length>0,label+' measured axis labels');
 for(const [left,pane,right]of g.rows){assert.ok(Math.abs(left.x-g.host.x)<1.1,label+' axis starts at chart edge');assert.ok(Math.abs(pane.x-left.right)<1.1,label+' plot follows left axis');assert.ok(Math.abs(right.x-pane.right)<1.1,label+' right axis follows plot');assert.ok(Math.abs(right.right-g.host.right)<2.1,label+' columns fit host');}
 assert.ok(Math.abs(g.rows[0][0].width-g.state.left)<2.1,label+' native left axis width');assert.ok(Math.abs(g.rows[0][1].width-g.state.plot)<2.1,label+' native plot width');
 for(const text of g.ink){assert.ok(text.left>=-1,label+' full label starts inside axis '+JSON.stringify(text));assert.ok(text.right<=text.canvasWidth+1,label+' full label ends inside axis '+JSON.stringify(text));}
 assert.ok(await chart.page().evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),label+' no page overflow');checks.push(label);return g;
}
try{
 session=await preview({backend,front,build:!process.argv.includes('--reuse-build')});await mkdir(path.join(backend,'artifacts/chart-axis'),{recursive:true});
 for(const engine of ['webkit','chromium']){
  browser=await(engine==='webkit'?webkit.launch():chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'}));
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:3,locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'}),i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);
  await context.addInitScript(()=>{
   let frame=0;const next=()=>{frame++;requestAnimationFrame(next);};requestAnimationFrame(next);
   const fill=CanvasRenderingContext2D.prototype.fillText;CanvasRenderingContext2D.prototype.fillText=function(text,x,y,...args){const td=this.canvas.closest('.chart-canvas td'),row=td?.parentElement,side=td===row?.firstElementChild?'left':td===row?.lastElementChild?'right':null;
    if(side&&/[۰-۹0-9]/.test(String(text))){const m=this.measureText(text),t=this.getTransform(),record={text:String(text),left:(x-m.actualBoundingBoxLeft)*t.a+t.e,right:(x+m.actualBoundingBoxRight)*t.a+t.e};if(this.canvas.axisInk?.frame!==frame)this.canvas.axisInk={frame,texts:[]};this.canvas.axisInk.texts.push(record);}
    return fill.call(this,text,x,y,...args);
   };
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(engine+': '+e.message));
  for(const asset of ['gold','usd']){
   await page.goto(session.origin+(asset==='gold'?'/?section=chart':'/charts/usd'));await page.locator('[data-screen-ready=true]').first().waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000}).catch(()=>{});const panel=page.locator(asset==='gold'?'.plot-panel':'.usd-main-chart').first(),chart=panel.locator('.chart-canvas');await chart.locator('canvas').first().waitFor();await page.locator('.horizon-card:not(.forecast-skeleton)').last().waitFor();
   await panel.getByRole('button',{name:'عوامل نمودار',exact:true}).click();await page.getByRole('checkbox',{name:'نمایش نمودار '+(asset==='gold'?'Y2':'AEDgap'),exact:true}).check();await page.getByRole('button',{name:'بستن عوامل نمودار',exact:true}).click();await page.waitForFunction(selector=>document.querySelector(selector)?.financialChart?.getState().geometry?.right>0,asset==='gold'?'.plot-panel .chart-canvas':'.usd-main-chart .chart-canvas');
   await panel.getByRole('button',{name:'اندیکاتورها',exact:true}).click();await page.getByRole('button',{name:'RSI',exact:true}).click();await page.getByRole('button',{name:'بستن اندیکاتورها',exact:true}).click();await page.waitForFunction(selector=>document.querySelector(selector)?.financialChart?.getState().panes.length>1,asset==='gold'?'.plot-panel .chart-canvas':'.usd-main-chart .chart-canvas');
   for(const width of [320,390,430,844,390]){
    await page.setViewportSize({width,height:width===844?390:844});await page.waitForFunction(selector=>{const e=document.querySelector(selector),g=e?.financialChart?.getState().geometry;return g&&Math.abs(g.left+g.plot+g.right-e.clientWidth)<=1},asset==='gold'?'.plot-panel .chart-canvas':'.usd-main-chart .chart-canvas');await verify(chart,engine+' '+asset+' '+width+' two axes + RSI');
   }
   await chart.click({position:{x:90,y:100}});await panel.getByRole('button',{name:'بزرگ‌نمایی نمودار',exact:true}).click();await verify(chart,engine+' '+asset+' selected + zoom');
   await page.locator('.theme-toggle').first().click();await verify(chart,engine+' '+asset+' dark theme');await page.locator('.theme-toggle').first().click();
   await panel.getByRole('button',{name:'نمایش تلویزیون',exact:true}).click();await panel.waitFor({state:'visible'});await verify(chart,engine+' '+asset+' television');await panel.getByRole('button',{name:'خروج از نمایش تلویزیون',exact:true}).click();await verify(chart,engine+' '+asset+' exit television');
   await panel.scrollIntoViewIfNeeded();await panel.screenshot({path:path.join(backend,`artifacts/chart-axis/${engine}-${asset}-fixed.png`)});
   const horizons=page.locator('.horizon-card:not(.forecast-skeleton) .chart-canvas');for(let h=0;h<await horizons.count();h++)await verify(horizons.nth(h),engine+' '+asset+' horizon '+h);
   const png=await chart.evaluate(e=>e.financialChart.getDataURL());assert.ok(png.startsWith('data:image/png;base64,'),'native PNG preserved');
  }
  await browser.close();browser=null;
 }
 assert.deepEqual(errors,[]);await writeFile(path.join(backend,'artifacts/chart-axis/result.json'),JSON.stringify({status:'passed',physicalIPhone:false,checks},null,2));console.log('PASS',checks.length,'axis layout and real Canvas ink checks in WebKit and Chromium');
}finally{await browser?.close();await session?.stop();}
