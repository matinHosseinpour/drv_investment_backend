// Regression for native short-name restoration and accumulated app-owned studies.
// Uses only the isolated release preview and genuine archived source observations.
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
import {emptyWorkspace} from '../../front/src/lib/chart-workbench.mjs';
const backend=process.cwd(),front=path.resolve(backend,'../front');let session,browser;
try{
 session=await preview({backend,front,build:!process.argv.includes('--reuse-build')});
 const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},api=async(url,body)=>{const r=await fetch(session.origin+'/api'+url,{headers,method:body?'PUT':'GET',...(body?{body:JSON.stringify(body)}:{})});assert.ok(r.ok,`${url}: ${r.status}`);return r.json();};
 let board=await api('/chart-board');for(const row of [...board.sections])board=await api('/chart-board',{expectedRevision:board.revision,requestId:crypto.randomUUID(),operation:{type:'removeSection',sectionId:row.id}});await api('/chart-board',{expectedRevision:board.revision,requestId:crypto.randomUUID(),operation:{type:'addSection',columns:1,resource:'gold'}});
 await mkdir('artifacts/native-layout',{recursive:true});
 for(const engine of ['chromium','webkit']){
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({viewport:{width:1440,height:1000},locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'}),i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);const page=await context.newPage(),host=page.locator('.native-chart-host');
  const ready=async()=>{await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});};
  await page.goto(session.origin);await ready();
  await host.frameLocator('iframe').locator('[data-gpp-autosave]').uncheck();
  await host.evaluate(async e=>{const h=e.financialChart,c=h.nativeWidget.activeChart();if(!c.getAllStudies().some(s=>/Relative Strength|RSI/.test(s.name)))await c.createStudy('Relative Strength Index',false,false);const row=h.getState().series[0].data.at(-30);await c.createShape({time:row.time/1000,price:row.close},{shape:'text',text:'QA preserved native annotation'});});
  const fixture=await host.evaluate(e=>new Promise(resolve=>e.financialChart.nativeWidget.save(layout=>{
   let copied=0;function visit(v){if(!v||typeof v!=='object')return;if(Array.isArray(v.sources)){
    for(const source of [...v.sources])if(source.type==='Study'&&/^GPP(Series|ForecastBand)@/.test(source.metaInfo?.id)){
     if(source.metaInfo.id.startsWith('GPPForecastBand@'))source.state.styles.lower.linewidth=3;
     for(let n=0;n<2;n++){const duplicate=structuredClone(source);duplicate.id=crypto.randomUUID();v.sources.push(duplicate);copied++;}
     if(source.metaInfo.id.startsWith('GPPSeries@')&&!v.sources.some(s=>s.state?.inputs?.symbol==='GPP:GOLD_obsolete')){const stale=structuredClone(source);stale.id=crypto.randomUUID();stale.state.inputs.symbol='GPP:GOLD_obsolete';v.sources.push(stale);}
    }
   }for(const [key,child] of Object.entries(v))if(key!=='sources')visit(child);}
   visit(layout);resolve({layout,copied,surface:e.financialChart.getState().surface});
  })));
  assert.ok(fixture.copied>=6,'fixture contains actual accumulated native app sources');
  await api('/chart-workspaces/gold/new?surface='+encodeURIComponent(fixture.surface),{name:'Native duplicate regression '+engine,expectedRevision:0,payload:{...emptyWorkspace(),nativeTradingView:JSON.stringify(fixture.layout)}});
  async function audit(){
   const result=await host.evaluate(e=>{const h=e.financialChart,c=h.nativeWidget.activeChart(),d=h.datafeed.describe(),managed=c.getAllStudies().filter(s=>['سری سامانه','سری دادهٔ سامانه','GPP Series','هالهٔ خطا','هالهٔ خطای پیش‌بینی','GPP Forecast Band'].includes(s.name));return {expected:d.overlays.filter(s=>!s.source.forecastBandBoundary).length+(d.overlays.filter(s=>s.source.forecastBandBoundary).length===2?1:0),keys:managed.map(s=>{const values=c.getStudyById(s.id).getInputValues();return JSON.stringify(values.map(i=>[i.id,i.value]));}),names:c.getAllStudies().map(s=>s.name),shapes:c.getAllShapes().length,values:h.getState().stats.studyValues};});
   assert.ok(result.expected>=4);assert.equal(result.keys.length,result.expected,'exactly one native study for each app source/band');assert.equal(new Set(result.keys).size,result.keys.length);assert.ok(result.keys.every(k=>!k.includes('obsolete')));assert.equal(result.names.filter(n=>/Relative Strength|RSI/.test(n)).length,1);assert.ok(result.shapes>0);assert.ok(result.values>0);
   const saved=await host.evaluate(e=>new Promise(resolve=>e.financialChart.nativeWidget.save(state=>{let width;function visit(v){if(!v||typeof v!=='object')return;if(v.type==='Study'&&v.metaInfo?.id?.startsWith('GPPForecastBand@'))width=v.state.styles.lower.linewidth;for(const child of Object.values(v))visit(child);}visit(state);resolve({annotation:JSON.stringify(state).includes('QA preserved native annotation'),width});})));
   assert.ok(saved.annotation,'user annotation remains intact');assert.equal(saved.width,3,'surviving native non-color settings remain intact');
  }
  for(let n=0;n<2;n++){await page.reload();await ready();await audit();}
  // Loading a native layout in the existing widget must also discard stale IDs.
  await host.evaluate(async(e,layout)=>{const h=e.financialChart;await new Promise(resolve=>{const loaded=()=>{h.nativeWidget.unsubscribe('chart_loaded',loaded);resolve();};h.nativeWidget.subscribe('chart_loaded',loaded);h.nativeWidget.load(layout);});await h.sync();},fixture.layout);await audit();
  // Native create/paste events and overlapping refresh requests stay idempotent.
  await host.evaluate(async e=>{const h=e.financialChart,entry=h.datafeed.describe().overlays.find(s=>!s.source.forecastBandBoundary);await h.nativeWidget.activeChart().createStudy('سری دادهٔ سامانه',true,true,{symbol:entry.ticker});await Promise.all([h.sync(),h.sync(),h.sync()]);});await audit();
  for(const width of [390,320,1440]){
   await page.setViewportSize({width,height:width===1440?1000:844});await page.waitForFunction(width=>{const e=document.querySelector('.native-chart-host');return e?.dataset.ready==='true'&&e.dataset.mobile===String(width<=650);},width,{timeout:120000});await audit();
   for(const theme of ['light','dark']){await page.evaluate(theme=>{localStorage.setItem('gpp-gold-theme',theme);window.dispatchEvent(new StorageEvent('storage',{key:'gpp-gold-theme',newValue:theme}));},theme);await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);await audit();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.locator('.native-tradingview').screenshot({path:`artifacts/native-layout/${engine}-${width}-${theme}.png`});}
  }
  await browser.close();browser=null;console.log('PASS '+engine+': duplicated and obsolete saved native sources repaired; repeat reload, native load, create events, concurrent sync, mobile resize, both themes; RSI and user annotation preserved.');
 }
}finally{await browser?.close();await session?.stop();}
