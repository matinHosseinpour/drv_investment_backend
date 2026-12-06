// Real retained observations; only availability is withheld to exercise recovery.
import assert from 'node:assert/strict';
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
const backend=fileURLToPath(new URL('..',import.meta.url)),front=path.resolve(backend,'../front');
process.env.CHART_RELEASE_GOLD_D1_DIR||=path.join(backend,'artifacts/candle-preview');
let session,browser,page;const errors=[];
try{
 session=await preview({backend,front,build:!process.argv.includes('--reuse-build')});
 const api=async(route,body)=>{const r=await fetch(session.origin+'/api'+route,{headers:{Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},method:body?'PUT':'GET',...(body?{body:JSON.stringify(body)}:{})});assert.ok(r.ok,route);return r.json();};
 let board=await api('/chart-board');board=await api('/chart-board',{expectedRevision:board.revision,requestId:randomUUID(),operation:{type:'addSection',columns:1,resource:'gold'}});
 const source=await api('/models/daily-close');assert.ok(source.candles.length>100);const prices=new Map(source.prices.map(p=>[p.date,p.value]));assert.ok(source.candles.every(c=>c.close===prices.get(c.date)));
 for(const engine of (process.env.CANDLE_BROWSER?[process.env.CANDLE_BROWSER]:['chromium','webkit'])){
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({viewport:{width:1440,height:1000},timezoneId:'Asia/Tehran',reducedMotion:'reduce',serviceWorkers:'block'}),i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true}]);
  page=await context.newPage();page.setDefaultTimeout(60000);page.on('pageerror',e=>{if(!/ResizeObserver loop/.test(e.message))errors.push(e.message);});
  let coverage=0;await page.route('**/api/models/daily-close',async route=>{await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({...source,candles:coverage?source.candles.slice(-coverage):[]})});});
  await page.goto(session.origin+'/charts/gold');await page.locator('.app-splash').waitFor({state:'hidden'});const host=page.locator('.native-chart-host');await host.locator(':scope[data-ready=true]').waitFor();
  const horizonFrame=page.frameLocator('.native-chart-host iframe');await horizonFrame.getByRole('button',{name:'افق پیش‌بینی اونس',exact:true}).click();await page.getByRole('combobox',{name:'انتخاب افق پیش‌بینی'}).selectOption('daily');await page.keyboard.press('Escape');await page.waitForFunction(()=>document.querySelector('.native-chart-host')?.financialChart?.datafeed.describe().main.source?.displayName==='بسته‌شدن اونس در نیویورک');await page.waitForFunction(()=>{const h=document.querySelector('.native-chart-host')?.financialChart;return h?.host.dataset.ready==='true'&&!h.datafeed.describe().main.ohlc;});await page.waitForTimeout(600);
  const frame=page.frameLocator('.native-chart-host iframe');
  await host.evaluate(async e=>{const c=e.financialChart.nativeWidget.activeChart();await c.setChartType(3);await c.createShape({time:Date.parse('2026-09-10')/1000,price:4000},{shape:'text',text:'Candle recovery QA'});await e.financialChart.setVisibleRange({from:Date.parse('2026-08-03')/1000,to:Date.parse('2026-09-25')/1000});window.__candleWidget=e.financialChart.nativeWidget;window.__candleRange=c.getVisibleRange();});
  // Late arrival must invalidate cached c-only capabilities and retain native state.
  coverage=50;await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForFunction(()=>{const h=document.querySelector('.native-chart-host')?.financialChart;return h?.host.dataset.ready==='true'&&h.nativeWidget!==window.__candleWidget&&h.datafeed.describe().main.ohlc;});
  assert.equal(await host.evaluate(e=>e.financialChart.nativeWidget.activeChart().chartType()),3,'selected Area survives late OHLC');
  assert.ok(await host.evaluate(e=>new Promise(resolve=>e.financialChart.nativeWidget.save(s=>resolve(JSON.stringify(s).includes('Candle recovery QA'))))),'drawing survives late OHLC');
  await page.waitForFunction(()=>{const h=document.querySelector('.native-chart-host')?.financialChart,r=h?.nativeWidget.activeChart().getVisibleRange();return r&&Math.abs(r.from-window.__candleRange.from)<=86400&&Math.abs(r.to-window.__candleRange.to)<=86400;},null,{timeout:15000});
  const partial=await host.evaluate(e=>{const h=e.financialChart,d=h.datafeed.describe();window.__candleWidget=h.nativeWidget;return {candles:d.main.bars.length,missing:d.missingCandles,closes:d.overlays.find(s=>s.source.semanticRole==='target').bars.length};});assert.equal(partial.candles,50);assert.ok(partial.missing>0&&partial.closes>1000);
  coverage=source.candles.length;await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForFunction(()=>document.querySelector('.native-chart-host')?.financialChart?.datafeed.describe().main.bars.length>1000);
  assert.ok(await host.evaluate(e=>e.financialChart.nativeWidget===window.__candleWidget),'partial/full coverage must not recreate widget');
  await host.evaluate(async e=>{await e.financialChart.sync();const c=e.financialChart.nativeWidget.activeChart();await new Promise(resolve=>{if(c.dataReady(resolve))resolve();});});await page.waitForTimeout(500);let current='Area';const types=[];
  async function menu(current){for(let n=0;n<3;n++){if(await frame.getByRole('treegrid').isVisible())return;await frame.getByRole('button',{name:current,exact:true}).click();try{await frame.getByRole('treegrid').waitFor({timeout:2000});return;}catch{await frame.getByRole('button',{name:current,exact:true}).press('ArrowDown');try{await frame.getByRole('treegrid').waitFor({timeout:1500});return;}catch{}await page.waitForTimeout(500);}}throw Error('Native style menu failed: '+current);}
  for(const name of ['Bars','Candles','Line']){
   console.log(engine,'native style',name);await menu(current);await frame.getByRole('treegrid').getByText(name,{exact:true}).last().click();await frame.getByRole('treegrid').waitFor({state:'hidden'});
   await frame.getByRole('button',{name,exact:true}).waitFor();const type=await host.evaluate(e=>e.financialChart.nativeWidget.activeChart().chartType());types.push({name,type});current=name;await page.waitForTimeout(500);
   await page.waitForFunction(()=>document.querySelector('.native-chart-host')?.financialChart?.nativeWidget.activeChart().dataReady(()=>{}));
  }
  assert.equal(new Set(types.map(s=>s.type)).size,3,'native display styles remain distinct after recovery');
  await host.evaluate(async e=>{const c=e.financialChart.nativeWidget.activeChart();await c.setChartType(1);await e.financialChart.setVisibleRange({from:Date.parse('2026-08-01')/1000,to:Date.parse('2026-10-01')/1000});});
  await page.screenshot({path:path.join(backend,'artifacts/candles-'+engine+'-desktop.png')});
  for(const width of [390,320,1440]){await page.setViewportSize({width,height:1000});await page.locator('.native-chart-host[data-ready=true][data-mobile='+String(width<=650)+']').waitFor();assert.equal(await host.evaluate(e=>e.financialChart.nativeWidget.activeChart().chartType()),1,'Candles survive responsive remount');assert.ok(await host.evaluate(e=>e.financialChart.datafeed.describe().main.ohlc));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
  // A line selection survives the owned autosave layout and a full page reload.
  const saved=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/api/chart-workspaces/')&&r.ok());await host.evaluate(e=>e.financialChart.nativeWidget.activeChart().setChartType(2));await saved;await page.waitForTimeout(400);await page.reload();await host.locator(':scope[data-ready=true]').waitFor();assert.equal(await host.evaluate(e=>e.financialChart.nativeWidget.activeChart().chartType()),2);
  // Switching model horizon must not pin the preceding horizon's OHLC source.
  await frame.getByRole('button',{name:'افق پیش‌بینی اونس',exact:true}).click();await page.getByRole('combobox',{name:'انتخاب افق پیش‌بینی'}).selectOption('monthly');await page.waitForFunction(()=>document.querySelector('.native-chart-host')?.financialChart?.getState().forecastEnd);await page.getByRole('combobox',{name:'انتخاب افق پیش‌بینی'}).selectOption('daily');await page.keyboard.press('Escape');await page.waitForFunction(()=>document.querySelector('.native-chart-host')?.financialChart?.getState().series[0].data.length>1000&&document.querySelector('.native-chart-host')?.financialChart?.datafeed.describe().main.ohlc);
  console.log('PASS '+engine+': '+JSON.stringify({styles:types,partial,lateOHLCLayout:true,responsive:[390,320,1440],reload:true,horizon:true}));assert.deepEqual(errors,[]);await browser.close();browser=null;
 }
 assert.deepEqual(errors,[]);
}catch(e){await page?.screenshot({path:path.join(backend,'artifacts/candle-browser-failure.png')}).catch(()=>{});throw e;}finally{await browser?.close();await session?.stop();}
