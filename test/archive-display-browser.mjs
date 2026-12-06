// Isolated native runtime, real public archives, random preview account only.
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
const backend=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),front=path.resolve(backend,'../front');
let session,browser,page;
try{
 session=await preview({backend,front,build:process.env.REUSE_BUILD!=='true'});
 const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'};
 async function api(route,operation){const r=await fetch(session.origin+'/api'+route,{headers,...(operation?{method:'PUT',body:JSON.stringify(operation)}:{})});assert.ok(r.ok,route+' '+r.status);return r.json();}
 let board=await api('/chart-board');
 const change=async operation=>board=await api('/chart-board',{expectedRevision:board.revision,requestId:crypto.randomUUID(),operation});
 const usd=(await api('/usd-models/default')).report;
 assert.equal(usd.settings.start,'2000-01-01');assert.equal(usd.calculationRevision,'daily_origins_2');
 assert.ok(usd.records.some(r=>r.targetDate.startsWith('2000-')&&r.predictions.USD_V4===null));
 const early=usd.records.filter(r=>r.originDate<'2023-01-01'&&r.predictions.USD_V4);
 assert.ok(early.length>100);assert.ok(early.every(r=>r.predictions.USD_V4.maxTrainingTarget<r.originDate));
 for(const id of ['eur','aed','usd_aed']){const result=await api('/markets/'+id+'/history');assert.equal(result.coverage.first,'2008-01-21');assert.equal(result.coverage.status,'partial');}
 for(const engine of ['chromium','webkit']){
  for(const section of [...board.sections])await change({type:'removeSection',sectionId:section.id});
  for(const resource of ['gold','usd','eur'])await change({type:'addSection',columns:1,resource});
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({viewport:{width:390,height:844},locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'}),i=session.cookie.indexOf('=');
  await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);page=await context.newPage();page.setDefaultTimeout(30000);
  await page.goto(session.origin);await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});
  for(const [id,year]of [['gold',2000],['usd',2000],['eur',2008]]){
   const card=page.locator('[data-board-chart][data-resource='+id+']'),host=card.locator('.native-chart-host');await card.scrollIntoViewIfNeeded();await host.locator(':scope[data-ready=true]').waitFor({timeout:120000});if(['gold','usd'].includes(id))await card.locator('[data-sim-forecast-ready=true]').waitFor({timeout:120000});
   const state=()=>host.evaluate(e=>e.financialChart.getState());
   await page.waitForFunction(({id,year})=>new Date(document.querySelector('[data-resource="'+id+'"] .native-chart-host').financialChart.getState().visibleRange.from*1000).getUTCFullYear()===year,{id,year});let before=await state();assert.equal(new Date(before.visibleRange.from*1000).getUTCFullYear(),year,id+' full initial range');
   if(id==='gold'){
    // Reproduce a real older saved candle layout over today's close-only
    // archive. The native restore must become readable without deleting drawings.
    await host.evaluate(async e=>{const w=e.financialChart.nativeWidget,c=w.activeChart();await c.createShape({time:Date.parse('2020-01-03T00:00:00Z')/1000,price:1500},{shape:'horizontal_line',text:'archive restore QA'});const saved=await w.save();function visit(v){if(!v||typeof v!=='object')return;if(v.type==='MainSeries')v.state.style=1;for(const child of Object.values(v))visit(child);}visit(saved);w.load(saved);});
    await page.waitForFunction(()=>{const c=document.querySelector('[data-resource=gold] .native-chart-host').financialChart.nativeWidget.activeChart();return c.chartType()===2&&c.getAllShapes().length>0;},null,{timeout:30000});
   }
   const row=card.locator('.native-custom-panel>.chart-color-key');assert.equal(await row.locator(':scope > *').count(),1,'only the core display group occupies this row');assert.equal(await row.getByRole('button',{name:'کل آرشیو',exact:true}).count(),0);assert.equal(await row.getByRole('button',{name:'پوشش آرشیو',exact:true}).count(),0);
   before=await state();assert.ok(before.series.find(s=>s.semanticRole==='target').data.length>5000);assert.equal(before.library,'TradingView Advanced Charts');
  }
  for(const width of [320,1440]){await page.setViewportSize({width,height:844});const card=page.locator('[data-resource=usd]');await card.scrollIntoViewIfNeeded();await card.locator('.native-chart-host[data-ready=true]').waitFor({timeout:120000});const controls=card.getByRole('group',{name:'نمایش اجزای نمودار',exact:true});assert.equal(await controls.locator(':scope > *').count(),3);for(const button of await controls.getByRole('button').all()){const box=await button.boundingBox();assert.ok(box.height>=24&&box.height<=27,'compact controls remain usable');}const settings=controls.getByRole('button',{name:'هالهٔ پیش‌بینی',exact:true});await settings.click();await page.getByRole('dialog',{name:'هالهٔ پیش‌بینی',exact:true}).waitFor();await page.keyboard.press('Escape');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
  console.log('PASS '+engine+': native full archives and restored drawings; only compact actual/prediction/halo controls at 320/390/1440 with working halo settings');
  await browser.close();browser=null;
 }
}catch(error){await page?.screenshot({path:path.join(backend,'artifacts/archive-display-failure.png')}).catch(()=>{});throw error;}finally{await browser?.close();await session?.stop();}
