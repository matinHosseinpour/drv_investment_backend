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
 assert.equal(usd.settings.start,'1981-09-29');assert.equal(usd.calculationRevision,'full_history_1');
 assert.equal(usd.records.find(r=>r.predictions.USD_V4)?.targetDate,'1981-12-08');const gold=(await api('/models/default')).report,iran=await api('/iran-gold/default');assert.equal(gold.settings.start,'1979-12-26');assert.ok(gold.records.some(r=>r.targetDate<'2015-01-01'&&r.predictions['GPP-V24.0-8F']));assert.equal(iran.settings.start,'2008-01-21');assert.ok(iran.records.filter(r=>r.actual!==null&&r.predictions.IRAN_GOLD_V1).length>5200);
 const early=usd.records.filter(r=>r.originDate<'2023-01-01'&&r.predictions.USD_V4);
 assert.ok(early.length>100);assert.ok(early.every(r=>r.predictions.USD_V4.maxTrainingTarget<r.originDate));
 for(const id of ['eur','aed','usd_aed']){const result=await api('/markets/'+id+'/history');assert.equal(result.coverage.first,'2008-01-21');assert.equal(result.coverage.status,'partial');}
 for(const engine of (process.env.BROWSERS||'chromium,webkit').split(',')){
  for(const section of [...board.sections])await change({type:'removeSection',sectionId:section.id});
  for(const resource of ['gold','usd','gold18'])await change({type:'addSection',columns:1,resource});
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({viewport:{width:390,height:844},locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'}),i=session.cookie.indexOf('=');
  await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);page=await context.newPage();page.setDefaultTimeout(30000);page.on('pageerror',e=>console.log('Native page error',e.message.slice(0,300)));page.on('console',m=>{if(m.type()==='error')console.log('Native console error',m.text().slice(0,300));});
  await page.goto(session.origin);await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});
  for(const [id,year]of [['gold',1979],['usd',1981],['gold18',2008]]){
   const card=page.locator('[data-board-chart][data-resource='+id+']'),host=card.locator('.native-chart-host');await card.scrollIntoViewIfNeeded();await host.locator(':scope[data-ready=true]').waitFor({timeout:120000});if(['gold','usd'].includes(id))await card.locator('[data-sim-forecast-ready=true]').waitFor({timeout:120000});
   const state=()=>host.evaluate(e=>e.financialChart.getState());await page.waitForFunction(id=>document.querySelector('[data-resource="'+id+'"] .native-chart-host')?.financialChart?.getState().series.some(s=>s.semanticRole==='prediction'&&s.data.some(p=>Number.isFinite(p.close))),id,{timeout:120000});
   let before=await state();const first=before.series.find(s=>s.semanticRole==='target').data.find(p=>Number.isFinite(p.close));assert.equal(new Date(first.time).getUTCFullYear(),year,id+' full original loaded archive');console.log(engine,id,'loaded from',new Date(first.time).toISOString().slice(0,10));
   const row=card.locator('.native-custom-panel>.chart-color-key');assert.equal(await row.locator(':scope > *').count(),1,'only the core display group occupies this row');assert.equal(await row.getByRole('button',{name:'کل آرشیو',exact:true}).count(),0);assert.equal(await row.getByRole('button',{name:'پوشش آرشیو',exact:true}).count(),0);
   before=await state();assert.ok(before.series.find(s=>s.semanticRole==='target').data.length>5000);assert.equal(before.library,'TradingView Advanced Charts');await host.scrollIntoViewIfNeeded();
   if(id==='usd')await card.getByRole('button',{name:'نمایش قیمت واقعی',exact:true}).click();const from=id==='gold'?'2015-01-01':id==='usd'?'1982-01-01':'2009-01-01',to=id==='gold'?'2015-12-31':id==='usd'?'1982-12-31':'2009-12-31';await host.evaluate(async (e,{from,to})=>{const h=e.financialChart,c=h.nativeWidget.activeChart(),range={from:Date.parse(from)/1000,to:Date.parse(to)/1000};await c.setVisibleRange(range);const values=h.getState().series.filter(s=>s.semanticRole==='prediction').flatMap(s=>s.data.filter(p=>p.time>=range.from*1000&&p.time<=range.to*1000&&Number.isFinite(p.close)).map(p=>p.close));if(values.length<30)throw Error('Missing earlier forecast values');const scale=c.getPanes()[0].getMainSourcePriceScale();scale.setAutoScale(false);scale.setVisiblePriceRange({from:Math.min(...values)*.9,to:Math.max(...values)*1.1});},{from,to});await host.scrollIntoViewIfNeeded();console.log('Native exported',id,JSON.stringify(await host.evaluate(async(e,{from,to})=>{const d=await e.financialChart.nativeWidget.activeChart().exportData({from:Date.parse(from)/1000,to:Date.parse(to)/1000});return {columns:d.columns,first:d.data.slice(0,3),last:d.data.at(-1),rows:d.data.length};},{from,to})));await page.waitForFunction(id=>{const e=document.querySelector('[data-resource="'+id+'"] .native-chart-host'),doc=e.querySelector('iframe').contentDocument,parent=doc.querySelector('[data-qa-id="pane-top-canvas"]')?.parentElement;if(!parent)return false;let n=0;for(const canvas of parent.querySelectorAll('canvas')){const p=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;for(let i=0;i<p.length;i+=4)if(p[i+3]>100&&p[i+2]>180&&p[i+2]-p[i]>60&&p[i+2]-p[i+1]>30)n++;}return n>30;},id,{timeout:30000});if(id==='usd')await card.getByRole('button',{name:'نمایش قیمت واقعی',exact:true}).click();
  }
  for(const width of [320,1440]){await page.setViewportSize({width,height:844});const card=page.locator('[data-resource=usd]');await card.scrollIntoViewIfNeeded();await card.locator('.native-chart-host[data-ready=true]').waitFor({timeout:120000});const controls=card.getByRole('group',{name:'نمایش اجزای نمودار',exact:true});assert.equal(await controls.locator(':scope > *').count(),3);for(const button of await controls.getByRole('button').all()){const box=await button.boundingBox();assert.ok(box.height>=24&&box.height<=27,'compact controls remain usable');}const settings=controls.getByRole('button',{name:'هالهٔ پیش‌بینی',exact:true});await settings.click();await page.getByRole('dialog',{name:'هالهٔ پیش‌بینی',exact:true}).waitFor();await page.keyboard.press('Escape');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
  console.log('PASS '+engine+': native full archives and earlier forecast canvas pixels; only compact actual/prediction/halo controls at 320/390/1440 with working halo settings');
  await browser.close();browser=null;
 }
 }catch(error){
 if(page){const audit=await page.locator('.native-chart-host').evaluateAll(elements=>elements.map(e=>{const h=e.financialChart,s=h?.getState(),c=h?.nativeWidget.activeChart();return {market:s?.market,range:s?.visibleRange,stats:s?.stats,shown:s?.displayVisibility,scale:c?.getPanes()[0].getMainSourcePriceScale()?.getVisiblePriceRange(),first:s?.series?.map(x=>({role:x.semanticRole,first:x.data[0],last:x.data.at(-1),n:x.data.length}))};})).catch(e=>e.message);console.log('Native audit',JSON.stringify(audit));}
 await page?.screenshot({path:path.join(backend,'artifacts/archive-display-failure.png')}).catch(()=>{});throw error;
}finally{await browser?.close();await session?.stop();}
