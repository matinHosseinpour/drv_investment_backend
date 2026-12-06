// Inspect the actual native model and painted chart, including legacy layouts.
// Published archives and a temporary account only; no production user state.
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
import {emptyWorkspace} from '../../front/src/lib/chart-workbench.mjs';
let session,browser,page;
try{
 session=await preview({backend:process.cwd(),front:path.resolve('../front'),build:!process.argv.includes('--reuse-build')});
 const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},api=async(url,body)=>{const r=await fetch(session.origin+'/api'+url,{headers,...(body?{method:'PUT',body:JSON.stringify(body)}:{})});assert.ok(r.ok,url+' '+r.status);return r.json();};
 let board=await api('/chart-board');const change=async operation=>board=await api('/chart-board',{expectedRevision:board.revision,requestId:crypto.randomUUID(),operation});for(const s of [...board.sections])await change({type:'removeSection',sectionId:s.id});await change({type:'addSection',columns:1,resource:'gold'});
 await mkdir('artifacts/native-appearance',{recursive:true});
 for(const engine of ['chromium','webkit']){
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({viewport:{width:1440,height:900},timezoneId:'Asia/Tehran',reducedMotion:'reduce',serviceWorkers:'block'}),i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin}]);page=await context.newPage();page.setDefaultTimeout(30000);
  const host=page.locator('.native-chart-host');
  const ready=async()=>{await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});await page.locator('[data-sim-forecast-ready=true]').waitFor({timeout:120000});};
  const save=()=>host.evaluate(e=>new Promise(resolve=>e.financialChart.nativeWidget.save(resolve)));
  const painted=()=>page.waitForFunction(async()=>{const h=document.querySelector('.native-chart-host')?.financialChart;if(!h)return false;const c=h.nativeWidget.activeChart(),ids=c.getAllStudies().filter(s=>{const a=c.getStudyById(s.id),input=a.getInputValues().find(i=>i.id==='symbol');return a.isVisible()&&h.datafeed.resolve(input?.value)?.source?.semanticRole==='prediction';}).map(s=>s.id);if(!ids.length)return false;try{const data=await c.exportData({includeSeries:false,includedStudies:ids});return data.data.some(r=>Array.from(r).slice(1).some(Number.isFinite));}catch{return false;}},null,{timeout:60000});
  async function audit(){
   await page.waitForFunction(()=>new Promise(resolve=>document.querySelector('.native-chart-host').financialChart.nativeWidget.save(s=>resolve(s.charts[0].chartProperties.paneProperties.vertGridProperties.color===(document.documentElement.dataset.theme==='dark'?'#252d3b':'#e5e7eb')))));
   const state=await save(),sources=state.charts[0].panes.flatMap(p=>p.sources),main=sources.find(s=>s.type==='MainSeries'),lines=sources.filter(s=>s.metaInfo?.id?.startsWith('GPPSeries@')),properties=state.charts[0].chartProperties;
   assert.equal(main.state.lineStyle.linewidth,1);assert.ok(lines.length>=2);assert.ok(lines.every(s=>s.state.styles.plot.linewidth===1));assert.equal(properties.scalesProperties.fontSize,12);assert.equal(properties.paneProperties.vertGridProperties.style,1);assert.equal(properties.paneProperties.crossHairProperties.width,1);
   const auto=host.frameLocator('iframe').locator('[data-gpp-autosave]');assert.equal(await auto.evaluate(e=>getComputedStyle(e.parentElement).fontSize),'12px');assert.equal(await auto.evaluate(e=>getComputedStyle(e).width),'14px');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await painted();
  }
  await page.goto(session.origin);await ready();await painted();await host.frameLocator('iframe').locator('[data-gpp-autosave]').uncheck();await audit();console.log(engine+': thin strokes contain real plotted forecast values');
  const fixture=await save();for(const chart of fixture.charts){chart.chartProperties.scalesProperties.fontSize=18;chart.chartProperties.paneProperties.vertGridProperties.color='#111111';for(const source of chart.panes.flatMap(p=>p.sources)){if(source.type==='MainSeries')source.state.lineStyle.linewidth=4;if(source.metaInfo?.id?.startsWith('GPPSeries@'))source.state.styles.plot.linewidth=4;}}
  const surface=await host.evaluate(e=>e.financialChart.getState().surface),layouts=await api('/chart-workspaces/gold?surface='+encodeURIComponent(surface)),old=layouts.layouts[0],stored=old?await api('/chart-workspaces/gold/'+old.id+'?surface='+encodeURIComponent(surface)):null;
  await api('/chart-workspaces/gold/'+(old?.id||'new')+'?surface='+encodeURIComponent(surface),{name:'Isolated legacy stroke layout',expectedRevision:stored?.revision||0,payload:{...emptyWorkspace(),nativeTradingView:JSON.stringify(fixture)}});
  await page.reload();await ready();await audit();console.log(engine+': saved 4px lines migrate to 1px with finite forecasts');
  for(const [width,height]of [[390,844],[320,844],[1440,900]]){
   await page.setViewportSize({width,height});await page.waitForFunction(width=>{const e=document.querySelector('.native-chart-host');return e?.dataset.ready==='true'&&e.dataset.mobile===String(width<=650);},width,{timeout:120000});
   for(const theme of ['light','dark']){if(await page.locator('html').getAttribute('data-theme')!==theme)await page.locator('.theme-toggle').first().click();await audit();await host.screenshot({path:`artifacts/native-appearance/${engine}-${width}-${theme}.png`});}
  }
  console.log('PASS '+engine+': 1px observed/forecast strokes, faint native grid, compact toolbar, restored legacy layout, light/dark, desktop and 320/390px mobile');await browser.close();browser=null;
 }
}catch(error){await page?.screenshot({path:'artifacts/native-appearance/failure.png'}).catch(()=>{});throw error;}finally{await browser?.close();await session?.stop();}
