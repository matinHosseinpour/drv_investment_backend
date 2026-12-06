// Real retained public observations, an isolated database and random test users.
import assert from 'node:assert/strict';
import path from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
const backend=process.cwd(),front=path.resolve(backend,'../front');
process.env.CHART_RELEASE_GOLD_D1_DIR||=path.join(backend,'artifacts/d1-formula-preview');
let session,browser,page;
try{
 session=await preview({backend,front,build:!process.argv.includes('--reuse-build')});
 const api=async(route,body,method=body?'PUT':'GET')=>{const r=await fetch(session.origin+'/api'+route,{method,headers:{Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});assert.ok(r.ok,route+' '+r.status);return r.json();};
 let board=await api('/chart-board');board=await api('/chart-board',{expectedRevision:board.revision,requestId:randomUUID(),operation:{type:'addSection',columns:1,resource:'gold'}});
 const source=await api('/models/daily-close');assert.equal(source.status,'archive');assert.ok(source.records.length>200);assert.ok(source.factors.some(f=>f.id==='PHILC'&&f.inFormula));
 const catalogue=await api('/series');for(const id of ['PHILC','BS','BL','BC','IGLN','GCNY','FXECB'])assert.ok(catalogue.items.some(r=>r.id==='factor.gold.d1.'+id));
 const require=createRequire(import.meta.url),{openStore,passwordHash}=require('../tools/store.cjs'),db=openStore(session.directory),id=randomUUID(),username='daily_'+randomBytes(8).toString('hex'),password=randomBytes(32).toString('base64url');
 try{
  db.prepare('INSERT INTO users(id,username,name,password,role,created_at) VALUES(?,?,?,?,?,?)').run(id,username,'آزمون محدود روزانه',passwordHash(password),'user',new Date().toISOString());db.prepare('INSERT INTO user_roles VALUES(?,?)').run(id,'forecast-viewer');
  const login=await fetch(session.origin+'/api/auth/login',{method:'POST',headers:{Origin:session.origin,'Content-Type':'application/json'},body:JSON.stringify({username,password})});assert.ok(login.ok);const cookie=login.headers.get('set-cookie').split(';')[0];
  const request=(route,body)=>fetch(session.origin+'/api'+route,{method:body?'POST':'GET',headers:{Cookie:cookie,Origin:session.origin,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const clean=await(await request('/models/daily-close')).json();assert.ok(!('factors' in clean)&&!('selection' in clean)&&!('factorSeries' in clean));
  assert.equal((await request('/models/daily-close',{featureIds:['Y2'],sourceId:source.sourceId})).status,403);
  assert.equal((await request('/models/factors?profile=daily&ids=PHILC&start=2020-01-01&end=2026-12-06')).status,403);
  assert.equal((await request('/series/factor.gold.d1.PHILC/history')).status,403);
 }finally{db.close();}
 for(const name of (process.env.D1_BROWSER?[process.env.D1_BROWSER]:['chromium','webkit'])){
  // Each browser starts from the same default selection; the preceding run
  // deliberately saved a custom formula and plotted factor on this card.
  board=await api('/chart-board');board=await api('/chart-board',{expectedRevision:board.revision,requestId:randomUUID(),operation:{type:'replaceChart',chartId:board.sections[0].charts[0].id,resource:'gold'}});
  browser=name==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({viewport:{width:1440,height:1000},locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'}),i=session.cookie.indexOf('=');
  await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);
  page=await context.newPage();page.setDefaultTimeout(120000);const requests=[];page.on('request',r=>{if(r.method()==='POST')requests.push(new URL(r.url()).pathname);});
  await page.goto(session.origin+'/charts/gold');await page.locator('.native-chart-host[data-ready=true]').waitFor();await page.locator('.app-splash').waitFor({state:'hidden'});
  await page.frameLocator('.native-chart-host iframe').getByRole('button',{name:'افق پیش‌بینی اونس',exact:true}).click();await page.getByRole('combobox',{name:'انتخاب افق پیش‌بینی'}).selectOption('daily');await page.keyboard.press('Escape');
  await page.waitForFunction(()=>document.querySelector('.native-chart-host')?.financialChart?.datafeed.describe().overlays.some(s=>s.source?.displayName==='پیش‌بینی یک‌روزه'&&s.bars.length));
  assert.equal(await page.getByRole('button',{name:'استفاده از PHILC در فرمول',exact:true}).getAttribute('aria-pressed'),'true');
  const before=requests.length;await page.getByRole('button',{name:'نمایش نمودار PHILC',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.native-chart-host')?.financialChart?.datafeed.describe().all.some(s=>s.source?.name==='factor:PHILC'&&s.bars.length));
  assert.equal(requests.length,before,'plot changes must not launch a fit');
  const resultPromise=page.waitForResponse(r=>r.url().endsWith('/api/models/daily-close')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'استفاده از PHILC در فرمول',exact:true}).click();const selected=await(await resultPromise).json();
  assert.equal(selected.model,'V22-D1');assert.ok(selected.records.every(r=>r.appliedModel==='V22-D1'));
  assert.ok(!requests.some(p=>p.startsWith('/api/models/jobs/')),'the daily controls must not execute a five-month job');
  assert.ok((await api('/models/daily-close')).selection.featureIds.includes('PHILC'),'personal selection must preserve the published default');
  const customPromise=page.waitForResponse(r=>r.url().endsWith('/api/models/daily-close')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'استفاده از Y2 در فرمول',exact:true}).click();const custom=await(await customPromise).json();assert.ok(custom.selection.custom);assert.ok(!custom.selection.featureIds.includes('Y2'));
  assert.equal(await page.getByRole('button',{name:'نمایش نمودار PHILC',exact:true}).getAttribute('aria-pressed'),'true');
  for(const width of [390,320]){await page.setViewportSize({width,height:844});await page.locator('.native-chart-host[data-ready=true][data-mobile=true]').waitFor();assert.ok(await page.getByRole('button',{name:'نمایش نمودار PHILC',exact:true}).count());}
  for(const width of [1440,390,320]){
   await page.setViewportSize({width,height:844});
   await page.goto(session.origin+'/data/factor.gold.d1.PHILC');const factor=page.locator('[data-dataset-ready=true] .native-chart-host[data-ready=true]');await factor.waitFor();
   assert.ok((await factor.boundingBox())?.height>200,'standalone factor must retain a visible plot at '+width+'px');
   await page.waitForFunction(()=>document.querySelector('.native-chart-host')?.financialChart?.datafeed.describe().main.bars.length>100);
   await page.waitForFunction(()=>{const c=document.querySelector('.native-chart-host')?.financialChart?.nativeWidget.activeChart();return c?.dataReady(()=>{})&&c.getVisibleRange()?.from>0;});
  }
  const histories=[];page.on('request',r=>{if(r.url().includes('/factors'))histories.push(r.url());});
  await page.goto(session.origin+'/factors/PHILC?profile=daily');await page.locator('[data-screen-ready=true]').waitFor();assert.ok(await page.getByRole('heading',{name:'ناهم‌قیمتی لندن–COMEX با وقفه',exact:true}).count());assert.ok(histories.some(p=>p.includes('profile=daily')));assert.ok(!histories.some(p=>p.includes('/factors/forecast')));
  await page.screenshot({path:'artifacts/d1-formula-'+name+'-320.png'});await browser.close();browser=null;
  console.log('PASS '+name+': daily default on archived sessions, numerical series, independent formula/plot controls, subset refit, source chart/detail, mobile and RBAC.');
 }
} catch(e){await page?.screenshot({path:'artifacts/d1-formula-browser-failure.png'}).catch(()=>{});throw e;}finally{await browser?.close();await session?.stop();}
