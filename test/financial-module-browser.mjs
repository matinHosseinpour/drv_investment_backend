// Real native TradingView runtime in an isolated database. Metal candles are QA
// fixtures only, never release screenshots or production market observations.
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {chromium,webkit,devices} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
import {emptyWorkspace} from '../../front/src/lib/chart-workbench.mjs';
const backend=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),front=path.resolve(backend,'../front'),require=createRequire(import.meta.url);
let session,browser,db;const errors=[];
async function nativeColors(host){return host.evaluate(e=>new Promise(resolve=>e.financialChart.nativeWidget.save(layout=>{const result={main:null,plots:[],bands:[]};function visit(v){if(!v||typeof v!=='object')return;if(v.type==='MainSeries')result.main={line:v.state.lineStyle.color,colorType:v.state.lineStyle.colorType,candle:v.state.candleStyle};if(v.type==='Study'&&v.metaInfo.id.startsWith('GPPSeries@'))result.plots.push({role:e.financialChart.datafeed.resolve(v.state.inputs.symbol)?.source.semanticRole,color:v.state.styles.plot.color});if(v.type==='Study'&&v.metaInfo.id.startsWith('GPPForecastBand@'))result.bands.push({lower:v.state.styles.lower.color,upper:v.state.styles.upper.color,fill:v.state.filledAreasStyle.halo.color,width:v.state.styles.lower.linewidth});for(const child of Object.values(v))visit(child);}visit(layout);resolve(result);})))}
async function assertNativeColors(page,host){
 const dark=await page.locator('html').getAttribute('data-theme')==='dark',target=dark?'#cbd5e1':'#334155';let state;
 for(let n=0;n<60;n++){state=await nativeColors(host);if(state.main?.line.toLowerCase()===target)break;await page.waitForTimeout(100);}
 assert.equal(state.main.line.toLowerCase(),target);assert.equal(state.main.colorType,'solid');
 for(const field of ['upColor','borderUpColor','wickUpColor'])assert.equal(state.main.candle[field].toLowerCase(),'#089981');
 for(const field of ['downColor','borderDownColor','wickDownColor'])assert.equal(state.main.candle[field].toLowerCase(),'#f23645');
 for(const plot of state.plots)if(['target','prediction'].includes(plot.role))assert.equal(plot.color.toLowerCase(),plot.role==='prediction'?'#2962ff':target);
 for(const band of state.bands)for(const field of ['lower','upper','fill'])assert.equal(band[field].toLowerCase(),'#2962ff');
 return state;
}

try{
 session=await preview({backend,front,build:process.env.REUSE_BUILD!=='true'});db=require('../tools/store.cjs').openStore(session.directory);
 function seedMetals(){for(const id of ['silver','copper']){const rows=Array.from({length:120},(_,i)=>({date:new Date(Date.parse('2026-07-01T00:00:00Z')+i*86400000).toISOString().slice(0,10),close:100000+i*300,open:100000+i*300-100,high:100000+i*300+200,low:100000+i*300-200,ohlcValid:id==='copper'}));db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('market:'+id+':history',JSON.stringify({rows,retrievedAt:new Date().toISOString(),method:'Synthetic integration QA fixture; never a published market archive.',truncated:false}));}}
 const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},api=async(route,body)=>{const r=await fetch(session.origin+'/api'+route,{headers,method:body?'PUT':'GET',...(body?{body:JSON.stringify(body)}:{})});assert.ok(r.ok);return r.json();};

 for(const title of ['QA calendar first','QA calendar second']){const r=await fetch(session.origin+'/api/calendar/events',{method:'POST',headers,body:JSON.stringify({title,date:'2026-09-10',importance:'high',category:'employment',country:'US',description:'Isolated browser QA fixture.'})});assert.ok(r.ok);}
 await mkdir(path.join(backend,'artifacts/native-tradingview'),{recursive:true});
 for(const engine of ['chromium','webkit']){
  db.prepare('DELETE FROM settings WHERE key=?').run('market:silver:history');
  let board=await api('/chart-board');
  for(const section of [...board.sections])board=await api('/chart-board',{expectedRevision:board.revision,requestId:crypto.randomUUID(),operation:{type:'removeSection',sectionId:section.id}});
  board=await api('/chart-board',{expectedRevision:board.revision,requestId:crypto.randomUUID(),operation:{type:'addSection',columns:1,resource:'silver'}});
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({...devices['iPhone 13'],viewport:{width:390,height:844},deviceScaleFactor:1,locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'}),i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);
  const page=await context.newPage();page.on('pageerror',e=>{if(e.message==='ResizeObserver loop completed with undelivered notifications.')return;errors.push(e.message);});await page.goto(session.origin);await page.locator('[data-board-ready=true]').waitFor({timeout:90000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});
  // Incoming display prose is normalized without changing protected input/identity values.
  await page.evaluate(()=>{const box=document.createElement('section');box.id='latin-qa';box.innerHTML='<span title="\u06f1\u06f2">\u06f1\u06f2 / \u0663\u0664</span><input type="password"><div contenteditable="true"></div>';box.dataset.identity='\u06f1\u06f2';box.querySelector('input').value='\u06f1\u06f2';box.querySelector('div').textContent='\u06f1\u06f2';document.body.append(box);});
  await page.waitForFunction(()=>document.querySelector('#latin-qa span')?.textContent==='12 / 34');
  assert.deepEqual(await page.locator('#latin-qa').evaluate(e=>({label:e.querySelector('span').title,input:e.querySelector('input').value,editable:e.querySelector('div').textContent,id:e.dataset.identity})),{label:'12',input:'\u06f1\u06f2',editable:'\u06f1\u06f2',id:'\u06f1\u06f2'});await page.locator('#latin-qa').evaluate(e=>e.remove());
  // An empty published history must settle into the native no-data chart.
  await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:30000});
  assert.equal((await page.locator('.native-chart-host').evaluate(e=>e.financialChart.getState())).series[0].data.length,0);
  assert.equal(await page.locator('.chart-skeleton-overlay').count(),0,'no endless skeleton for an empty symbol');
  seedMetals();await page.reload();
  await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:30000});
  for(const id of ['gold','usd','silver','copper']){
   const module=page.locator('[data-module=financial-chart]');if(await module.getAttribute('data-financial-market')!==id){await module.locator('.native-chart-host').evaluate((e,id)=>{void e.financialChart.nativeWidget.activeChart().setSymbol('GPPDATA:'+id);},id);}
   const host=page.locator('[data-financial-market='+id+'] .native-chart-host');await host.waitFor({state:'visible',timeout:30000});await page.waitForFunction(()=>document.querySelector('[data-module=financial-chart] .native-chart-host')?.dataset.ready==='true',null,{timeout:120000});await host.evaluate(e=>e.financialChart.nativeWidget.activeChart().dataReady());
   await assertNativeColors(page,host);let state=await host.evaluate(e=>e.financialChart.getState());assert.equal(state.library,'TradingView Advanced Charts');assert.match(state.version,/CL v/);assert.ok(state.series.some(s=>s.semanticRole==='target'&&s.data.length));assert.equal(await module.locator('.wb-drawing-rail,.terminal-footer,.indicator-toggle').count(),0,'no replacement drawing/indicator UI');
   const frame=page.frameLocator('[data-module=financial-chart] .native-chart-host iframe');assert.equal(await frame.getByRole('button',{name:'Indicators & Strategies',exact:true}).count(),1);assert.ok(await host.evaluate(e=>e.financialChart.nativeWidget.getStudiesList().length)>100,'full native indicator catalogue');
   if(['gold','usd'].includes(id)){assert.equal(await module.locator('.chart-factor-switches').count(),1);await page.waitForFunction(()=>document.querySelector('[data-module=financial-chart] .native-chart-host')?.financialChart.getState().stats.studyValues>0,null,{timeout:30000});state=await host.evaluate(e=>e.financialChart.getState());const actual=state.series.find(s=>s.kind==='candlestick')||state.series.find(s=>s.semanticRole==='target');assert.ok(state.visibleRange.to>actual.data.at(-1).time/1000,'forecast extends native timescale without future actuals');}
   else assert.equal(await module.locator('.chart-factor-switches').count(),0);
   if(id==='gold'){
    const auditText=await frame.locator('body').innerText();assert.doesNotMatch(auditText,/[\u0660-\u0669\u06f0-\u06f9]/);assert.doesNotMatch(auditText,/\d+\.\d+/,'native price, study and change-percent readouts have no fraction');assert.doesNotMatch(await page.locator('body').innerText(),/[\u0660-\u0669\u06f0-\u06f9]/);
    const marks=await host.evaluate(e=>new Promise(resolve=>e.financialChart.datafeed.feed.getTimescaleMarks({},Date.parse('2026-09-10T00:00:00Z')/1000,Date.parse('2026-09-10T00:00:00Z')/1000,resolve,'1D')));
    assert.equal(marks.length,1,'one calendar circle for a day with multiple events');assert.ok(marks[0].tooltip.includes('QA calendar first'));assert.ok(marks[0].tooltip.includes('QA calendar second'));
    const layout=await host.evaluate(e=>new Promise(resolve=>e.financialChart.nativeWidget.save(resolve)));
    function oldColors(v){if(!v||typeof v!=='object')return;if(v.type==='MainSeries'){v.state.candleStyle.upColor=v.state.candleStyle.downColor='#2563eb';v.state.lineStyle.color='#2563eb';}if(v.type==='Study'&&v.metaInfo.id.startsWith('GPPForecastBand@')){v.state.styles.lower.color=v.state.styles.upper.color=v.state.filledAreasStyle.halo.color='#dc2626';v.state.styles.lower.linewidth=3;}for(const child of Object.values(v))oldColors(child);}oldColors(layout);
    const surface=await host.evaluate(e=>e.financialChart.getState().surface),saved=await api('/chart-workspaces/gold/new?surface='+encodeURIComponent(surface),{name:'Legacy color QA',expectedRevision:0,payload:{...emptyWorkspace(),nativeTradingView:JSON.stringify(layout)}});
    const previous=await api('/chart-workspaces/gold?surface='+encodeURIComponent(surface));
    // The just-written legacy layout is the newest owned layout for this card.
    assert.equal(previous.layouts[0].id,saved.id);await page.reload();await host.locator('iframe').waitFor();await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:60000});
    assert.equal((await assertNativeColors(page,host)).bands[0].width,3,'recoloring preserves non-color native settings');
    for(const theme of ['dark','light']){if(await page.locator('html').getAttribute('data-theme')!==theme)await page.evaluate(theme=>{localStorage.setItem('gpp-gold-theme',theme);window.dispatchEvent(new StorageEvent('storage',{key:'gpp-gold-theme',newValue:theme}));},theme);await assertNativeColors(page,host);}
   }

   if(id==='silver'){assert.equal(state.series[0].kind,'line');assert.ok(state.series[0].data.every(r=>!('open' in r)&&!('volume' in r)),'no invented candles or volume');}
   for(const width of [320,390,844,1440]){await page.setViewportSize({width,height:1000});await page.waitForFunction(width=>{const e=document.querySelector('[data-module=financial-chart] .native-chart-host');return e?.dataset.ready==='true'&&e?.dataset.mobile===String(width<=650);},width,{timeout:120000});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));const current=await host.evaluate(e=>e.financialChart.getState());assert.ok(current.series[0].data.length);const managed=await host.evaluate(e=>{const c=e.financialChart.nativeWidget.activeChart();return c.getAllStudies().filter(s=>['سری دادهٔ سامانه','سری سامانه','GPP Series'].includes(s.name)).map(s=>c.getStudyById(s.id).getInputValues().find(i=>i.id==='symbol')?.value);});assert.ok(managed.length>0||!['gold','usd'].includes(id),'restored native studies are actually inspected');assert.equal(new Set(managed).size,managed.length,'no duplicate managed source plots after native resize/restore');if(width<=650){assert.equal(await frame.getByRole('button',{name:'Hide Drawings Toolbar',exact:true}).count(),0);assert.equal(await frame.getByRole('button',{name:'Timezone',exact:true}).count(),0);}}
   await page.setViewportSize({width:390,height:844});await page.waitForFunction(()=>{const e=document.querySelector('[data-module=financial-chart] .native-chart-host');return e?.dataset.ready==='true'&&e?.dataset.mobile==='true';},null,{timeout:120000});await module.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(backend,'artifacts/native-tradingview',engine+'-'+id+'.png')});
  }
  // Use the vendor's own searchable Indicators dialog and calculations.
  const host=page.locator('.native-chart-host'),frame=page.frameLocator('.native-chart-host iframe');await frame.getByRole('button',{name:'Indicators & Strategies',exact:true}).click();await frame.getByPlaceholder('Search',{exact:true}).fill('Relative Strength Index');await frame.getByText('Relative Strength Index',{exact:true}).click();await page.keyboard.press('Escape');await page.waitForFunction(()=>document.querySelector('.native-chart-host').financialChart.nativeWidget.activeChart().getAllStudies().some(s=>/Relative Strength|RSI/.test(s.name)),null,{timeout:30000});
  const autoSaveControl=host.frameLocator('iframe').locator('[data-gpp-autosave]');await autoSaveControl.uncheck();let autoWrites=0;const writes=request=>{if(request.method()==='PUT'&&request.url().includes('/chart-workspaces/copper/'))autoWrites++;};page.on('request',writes);
  await host.evaluate(async e=>{const h=e.financialChart,c=h.nativeWidget.activeChart();await c.dataReady();const rows=h.getState().series[0].data,p=rows.at(-20);await c.createShape({time:p.time/1000,price:p.close},{shape:'text',text:'QA native note'});});
  await page.waitForTimeout(1800);assert.equal(autoWrites,0,'AutoSave off must not write native drawing changes');await autoSaveControl.check();

  const surface=await host.evaluate(e=>e.financialChart.getState().surface);let saved=false;for(let n=0;n<40;n++){const list=await api('/chart-workspaces/copper?surface='+encodeURIComponent(surface));if(list.layouts.length){const row=await api('/chart-workspaces/copper/'+list.layouts[0].id+'?surface='+encodeURIComponent(surface));if(row.payload.nativeTradingView?.includes('QA native note')){saved=true;break;}}await page.waitForTimeout(250);}assert.ok(saved,'native drawings and studies save through scoped workspace API');page.off('request',writes);
  await page.reload();await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:120000});assert.ok(await host.evaluate(e=>new Promise(resolve=>e.financialChart.nativeWidget.save(state=>resolve(JSON.stringify(state).includes('QA native note'))))),'native drawing survives reload');
  assert.ok((await host.evaluate(e=>e.financialChart.nativeWidget.activeChart().getAllStudies())).some(s=>/Relative Strength|RSI/.test(s.name)));
  await page.locator('[data-module=financial-chart]').getByRole('button',{name:'دانلود نمودار',exact:true}).click();await page.getByRole('dialog',{name:'دانلود نمودار',exact:true}).getByRole('button',{name:'تصویر PNG',exact:true}).click();await page.getByRole('link',{name:'دانلود فایل',exact:true}).waitFor({timeout:30000});
  // The shared renderer used by simulators/history/backtests follows the same rule.
  const wallet=await api('/simulator?asset=gold');if(!wallet.wallet){const r=await fetch(session.origin+'/api/simulator/wallet?asset=gold',{method:'POST',headers,body:JSON.stringify({initialCash:'10000',feeBps:10,spreadBps:5,clientId:crypto.randomUUID()})});assert.ok(r.ok);}
  await page.goto(session.origin+'/?view=simulator');const shared=page.locator('.sim-order-main-chart .chart-canvas');await shared.locator('canvas').first().waitFor();await page.locator('.sim-order-main-chart .chart-canvas[data-ready=true]').waitFor({timeout:60000});
  for(const theme of ['dark','light']){if(await page.locator('html').getAttribute('data-theme')!==theme)await page.locator('.theme-toggle').first().click();await page.waitForFunction(theme=>document.querySelector('.sim-order-main-chart .chart-canvas').financialChart.getState().colorPolicy.target===(theme==='dark'?'#cbd5e1':'#334155'),theme);const state=await shared.evaluate(e=>e.financialChart.getState());for(const series of state.series.filter(s=>!s.colorKey)){assert.equal(series.options.color,series.semanticRole==='prediction'?'#2962ff':series.semanticRole==='interval'?state.colorPolicy.interval:state.colorPolicy.target);if(series.semanticRole==='prediction')assert.match(series.options.topColor,/rgba\(41,98,255,/);}}
  const area=page.locator('.sim-order-main-chart');await area.getByRole('button',{name:'نوع نمایش نمودار',exact:true}).click();await page.getByRole('dialog',{name:'نوع نمایش نمودار',exact:true}).getByRole('button',{name:'کندلی',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.sim-order-main-chart .chart-canvas').financialChart.getState().series.some(s=>s.kind==='candlestick'));
  const candle=(await shared.evaluate(e=>e.financialChart.getState())).series.find(s=>s.kind==='candlestick');assert.equal(candle.options.upColor,'#089981');assert.equal(candle.options.downColor,'#f23645');assert.equal(candle.options.wickUpColor,'#089981');assert.equal(candle.options.wickDownColor,'#f23645');
  assert.deepEqual(errors,[]);await context.close();await browser.close();browser=null;console.log('PASS '+engine+': genuine native runtime, four markets, empty-source readiness, shared colors and restored layouts, one calendar circle per day, Latin integer readouts and protected inputs, real-source gaps, mobile controls, full indicator picker, native RSI, scoped drawing persistence and PNG export.');
 }
}finally{db?.close();await browser?.close();await session?.stop();}
