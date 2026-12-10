import assert from 'node:assert/strict';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';

const session=await preview({backend:process.cwd(),front:path.resolve('../front'),build:!process.argv.includes('--reuse-build')});
console.log('Isolated forecast viewport preview ready');
const addCookie=async(context,cookie)=>{
 const i=cookie.indexOf('=');
 await context.addCookies([{name:cookie.slice(0,i),value:cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);
};

async function sharedViewport(browser,engine,cookie){
 const context=await browser.newContext({viewport:{width:engine==='chromium'?1280:390,height:900},timezoneId:'Asia/Tehran',serviceWorkers:'block'});
 try{
  await addCookie(context,cookie);
  const page=await context.newPage(),host=page.locator('.access-workspace .chart-canvas[data-ready=true]').first();
  await page.goto(session.origin+'/?view=sources',{waitUntil:'domcontentloaded'});
  await host.waitFor({timeout:30000});
  await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});
  await host.evaluate(element=>{
   const chart=element.financialChart.nativeChart;
   chart.timeScale().setVisibleRange({from:'2025-02-01',to:'2025-04-01'});
   const scale=chart.panes()[0].priceScale(chart.options().leftPriceScale.visible?'left':'right');
   const old=scale.getVisibleRange();
   scale.setVisibleRange({from:old.from-40,to:old.to+80});
   window.originalChart=chart;
  });
  const viewport=()=>host.evaluate(element=>{
   const chart=element.financialChart.nativeChart,scale=chart.panes()[0].priceScale(chart.options().leftPriceScale.visible?'left':'right');
   return [chart.timeScale().getVisibleRange(),chart.timeScale().getVisibleLogicalRange(),scale.getVisibleRange(),scale.options().autoScale];
  });
  // The library applies its programmatic range on the next render. Wait
  // until the zoom is visible and the app has persisted it before reopening.
  await page.waitForFunction(()=>{
   const chart=document.querySelector('.access-workspace .chart-canvas')?.financialChart?.nativeChart;
   const range=chart?.timeScale().getVisibleRange();
   return range?.from==='2025-02-01'&&range.to==='2025-04-01'&&Object.keys(localStorage)
    .filter(key=>key.startsWith('gpp-lightweight-viewport-v1:'))
    .some(key=>JSON.parse(localStorage.getItem(key))?.anchor===range.to);
  });
  const before=await viewport();
  const polled=page.waitForResponse(response=>response.url().endsWith('/api/models/prices')&&response.ok());
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await polled;
  await page.waitForTimeout(350);
  assert.deepEqual(await viewport(),before);
  assert.ok(await host.evaluate(element=>element.financialChart.nativeChart===window.originalChart));
  await page.reload({waitUntil:'domcontentloaded'});
  await host.waitFor({timeout:30000});
  await page.waitForFunction(()=>{
   const chart=document.querySelector('.access-workspace .chart-canvas')?.financialChart?.nativeChart;
   const range=chart?.timeScale().getVisibleRange();
   return range?.from==='2025-02-01'&&range.to==='2025-04-01';
  },null,{timeout:6000});
  assert.deepEqual(await viewport(),before);
  console.log('PASS '+engine+': the limited account chart keeps its viewport through background refresh and reopening.');
 }finally{await context.close();}
}

try{
 const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'};
 const board=async operation=>{
  const url=session.origin+'/api/chart-board';
  const current=await fetch(url,{headers}).then(r=>r.json());
  if(!operation)return current;
  const changed=await fetch(url,{method:'PUT',headers,body:JSON.stringify({expectedRevision:current.revision,requestId:crypto.randomUUID(),operation})});
  assert.ok(changed.ok);
 };
 for(const row of (await board()).sections)await board({type:'removeSection',sectionId:row.id});
 await board({type:'addSection',columns:1,resource:'gold'});
 const username='viewport_fixture',password=randomBytes(24).toString('base64url');
 const created=await fetch(session.origin+'/api/admin/users',{method:'POST',headers,
  body:JSON.stringify({username,password,name:'Viewport fixture',permissions:['gold.chart.read','gold.forecast.read']})});
 assert.ok(created.ok);
 const login=await fetch(session.origin+'/api/auth/login',{method:'POST',headers:{Origin:session.origin,'Content-Type':'application/json'},
  body:JSON.stringify({username,password})});
 assert.ok(login.ok);
 const limitedCookie=login.headers.get('set-cookie').split(';')[0];
 for(const engine of (process.env.VIEWPORT_BROWSER?[process.env.VIEWPORT_BROWSER]:['chromium','webkit'])){
  const browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  console.log('Checking '+engine);
  try{
   const context=await browser.newContext({viewport:{width:engine==='webkit'?390:1440,height:940},timezoneId:'Asia/Tehran',serviceWorkers:'block'});
   await addCookie(context,session.cookie);
   const page=await context.newPage(),host=page.locator('.native-chart-host');
   page.setDefaultTimeout(45000);
   const ready=async()=>{
    await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:90000});
    await page.locator('[data-sim-forecast-ready=true]').waitFor({timeout:90000});
    await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});
   };
   const viewport=()=>host.evaluate(element=>{
    const handle=element.financialChart,chart=handle.nativeWidget.activeChart(),time=chart.getTimeScale();
    const prices=chart.getPanes().find(pane=>pane.hasMainSeries()).getMainSourcePriceScale();
    return {range:chart.getVisibleRange(),spacing:time.barSpacing(),offset:time.rightOffset(),prices:prices.getVisiblePriceRange(),auto:prices.isAutoScale(),width:time.width(),height:chart.getPanes()[0].getHeight()};
   });
   let publication=0,publishedAt='',probes=0,corrected=false;
   const correctedDay='2025-03-03';
   const prepare=async(route,endpoint,change)=>{
    try{
     const response=await fetch(session.origin+'/api/models/'+endpoint,{headers,signal:AbortSignal.timeout(15000)});
     const body=await response.json();
     change(body);
     await route.fulfill({status:response.status,json:body});
    }catch{await route.abort().catch(()=>{});}
   };
   await page.route('**/api/models/metadata',route=>prepare(route,'metadata',body=>{
    if(publication&&body.publications?.default)body.publications.default.publishedAt=publishedAt;
   }));
   await page.route('**/api/models/forecast-publication',route=>prepare(route,'forecast-publication',body=>{
    const value=publication;
    if(value&&body.report)for(const row of body.report.records||[])for(const point of Object.values(row.predictions||{}))
     if(Number.isFinite(point?.price))point.price+=value;
    probes++;
   }));
   await page.route('**/api/models/prices',route=>prepare(route,'prices',body=>{
    if(!corrected)return;
    const row=body.points?.find(point=>point.date===correctedDay);
    if(row)row.value+=17;
   }));
   await page.goto(session.origin,{waitUntil:'domcontentloaded'});
   await ready();
   console.log(engine+' chart and model rendered');
   await host.frameLocator('iframe').locator('[data-gpp-autosave]').uncheck();
   await host.evaluate(async element=>{
    const chart=element.financialChart.nativeWidget.activeChart();
    await chart.setVisibleRange({from:Date.UTC(2025,1,1)/1000,to:Date.UTC(2025,3,1)/1000},{rejectByTimeout:5000});
    const time=chart.getTimeScale();
    time.setBarSpacing(time.barSpacing()*1.081);
    time.setRightOffset(time.rightOffset()-0.35);
    const scale=chart.getPanes().find(pane=>pane.hasMainSeries()).getMainSourcePriceScale();
    const prices=scale.getVisiblePriceRange();
    scale.setAutoScale(false);
    scale.setVisiblePriceRange({from:prices.from*0.99,to:prices.to*1.03});
    window.nativeViewportAudit={widget:element.financialChart.nativeWidget,resets:0};
    const reset=window.nativeViewportAudit.widget.resetCache.bind(window.nativeViewportAudit.widget);
    window.nativeViewportAudit.widget.resetCache=()=>{window.nativeViewportAudit.resets++;reset();};
   });
   await page.waitForTimeout(300);
   const before=await viewport(),count=probes;
   assert.ok(count,'initial prepared publication response');
   const sample=await host.evaluate(async element=>{
    const handle=element.financialChart,chart=handle.nativeWidget.activeChart();
    for(const row of chart.getAllStudies()){
     const study=chart.getStudyById(row.id),input=study.getInputValues().find(i=>i.id==='symbol');
     const entry=handle.datafeed.resolve(input?.value),range=chart.getVisibleRange();
     if(entry?.source?.semanticRole!=='prediction'||!entry.bars.some(bar=>bar.time/1000>=range.from&&bar.time/1000<=range.to))continue;
     const result=await chart.exportData({includeSeries:false,includedStudies:[row.id]});
     const point=result.data.find(value=>value[0]>=range.from&&value[0]<=range.to&&Number.isFinite(value[1]));
     if(point)return {id:row.id,time:point[0],value:point[1]};
    }
    return null;
   });
   assert.ok(sample,'a native prediction is painted inside the zoomed view');
   publication=113;publishedAt=new Date().toISOString();
   const refreshed=page.waitForResponse(response=>response.url().endsWith('/api/models/forecast-publication')&&response.ok());
   await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
   await refreshed;
   const changed=()=>page.evaluate(async sample=>{
    const handle=document.querySelector('.native-chart-host')?.financialChart;
    if(!handle)return false;
    try{
     const result=await handle.nativeWidget.activeChart().exportData({includeSeries:false,includedStudies:[sample.id]});
     return result.data.some(row=>row[0]===sample.time&&Math.abs(row[1]-sample.value-113)<0.000001);
    }catch{}
    return false;
   },sample);
   let painted=false;
   for(let attempt=0;attempt<30&&!painted;attempt++){
    painted=await changed();
    if(!painted)await page.waitForTimeout(200);
   }
   assert.ok(painted,'new publication reached the painted native study');
   assert.ok(probes>count);
   assert.deepEqual(await viewport(),before);
   assert.deepEqual(await host.evaluate(element=>[element.financialChart.nativeWidget===window.nativeViewportAudit.widget,window.nativeViewportAudit.resets,element.parentElement.getAttribute('aria-busy')]),[true,0,'false']);
   const saved=await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('gpp-native-viewport:'))
    .map(key=>JSON.parse(localStorage.getItem(key))[0]));
   assert.ok(saved.some(view=>view?.range?.from===before.range.from&&view.range.to===before.range.to),JSON.stringify({want:before.range,saved}));
   await page.reload({waitUntil:'domcontentloaded'});
   await ready();
   const reopened=await viewport();
   assert.deepEqual(reopened.range,before.range,JSON.stringify({before,reopened,saved}));
   assert.equal(reopened.auto,false);
   // The native API quantizes the manual range to the rendered price axis.
   const pricePerPixel=(before.prices.to-before.prices.from)/before.height;
   assert.ok(Math.abs(reopened.prices.from-before.prices.from)<pricePerPixel);
   assert.ok(Math.abs(reopened.prices.to-before.prices.to)<pricePerPixel);
   assert.ok(Math.abs(reopened.spacing-before.spacing)<0.01,JSON.stringify({before,reopened}));
   assert.ok(Math.abs(reopened.offset-before.offset)<0.02,JSON.stringify({before,reopened}));
   const close=await host.evaluate((element,day)=>element.financialChart.datafeed.describe().main.source.data.find(row=>row.value[0]===day)?.value[1],correctedDay);
   assert.ok(Number.isFinite(close));
   corrected=true;
   const newPrice=page.waitForResponse(response=>response.url().endsWith('/api/models/prices')&&response.ok());
   await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
   await newPrice;
   await page.waitForFunction(({day,close,range})=>{
    const handle=document.querySelector('.native-chart-host')?.financialChart;
    const point=handle?.datafeed.describe().main.source.data.find(row=>row.value[0]===day);
    const current=handle?.nativeWidget.activeChart().getVisibleRange();
    return point?.value[1]===close+17&&current?.from===range.from&&current?.to===range.to;
   },{day:correctedDay,close,range:before.range});
   assert.equal(await host.evaluate(element=>element.parentElement.getAttribute('aria-busy')),'false');
   console.log('PASS '+engine+': forecast repaint preserves widget, visible range, spacing, offset and manual price scale after reopening.');
   await context.close();
   await sharedViewport(browser,engine,limitedCookie);
  }finally{await browser.close();}
 }
}finally{await session.stop();}
