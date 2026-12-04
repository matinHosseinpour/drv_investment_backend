// Synthetic quotes in an isolated QA database only; never release/production data.
import assert from 'node:assert/strict';
import path from 'node:path';import {createRequire} from 'node:module';
import {chromium,webkit,devices} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
const backend=path.resolve(import.meta.dirname,'..'),front=path.resolve(backend,'../front'),require=createRequire(import.meta.url);
let session,browser,db;
try{
 session=await preview({backend,front,build:process.env.REUSE_BUILD!=='true'});db=require('../tools/store.cjs').openStore(session.directory);
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const putQuote=(id,value)=>db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('market:'+id,JSON.stringify({error:false,quote:{value,sourceDate:today,observedAt:new Date().toISOString(),retrievedAt:new Date().toISOString(),timePrecision:'second'}}));
 const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'};let board=await (await fetch(session.origin+'/api/chart-board',{headers})).json();
 for(const resource of ['gold','gold','usd']){const r=await fetch(session.origin+'/api/chart-board',{method:'PUT',headers,body:JSON.stringify({expectedRevision:board.revision,requestId:crypto.randomUUID(),operation:{type:'addSection',columns:1,resource}})});assert.ok(r.ok);board=await r.json();}
 for(const engine of ['chromium','webkit']){
  putQuote('gold_world',3000);putQuote('usd',100000);
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context=await browser.newContext({...devices['iPhone 13'],viewport:{width:390,height:844},deviceScaleFactor:1,timezoneId:'Asia/Tehran'}),i=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));let requests=0;page.on('request',r=>{if(new URL(r.url()).pathname==='/api/markets/quotes')requests++;});
  await page.goto(session.origin);await page.locator('[data-board-ready=true]').waitFor({timeout:90000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000});
  await page.waitForFunction(()=>[...document.querySelectorAll('[data-module=financial-chart] .chart-canvas')].length===3&&[...document.querySelectorAll('[data-module=financial-chart] .chart-canvas')].every(e=>e.financialChart?.getState().series.some(s=>s.semanticRole==='target'&&!s.indicator&&s.data.length)),null,{timeout:90000});
  const before=requests;putQuote('gold_world',3010);putQuote('usd',100100);
  await page.waitForFunction(({today})=>[...document.querySelectorAll('[data-module=financial-chart]')].every(el=>{const value=el.dataset.financialMarket==='usd'?1001000:3010;return el.querySelector('.chart-canvas').financialChart.getState().series.some(s=>s.semanticRole==='target'&&!s.indicator&&s.data.some(p=>(typeof p.time==='string'?p.time:typeof p.time==='number'?new Date(p.time*1000).toISOString().slice(0,10):[p.time.year,String(p.time.month).padStart(2,'0'),String(p.time.day).padStart(2,'0')].join('-'))===today&&(p.value===value||p.close===value)));}),{today},{timeout:10000}).catch(async error=>{console.log(JSON.stringify(await page.evaluate(async()=>({quotes:await(await fetch('/api/markets/quotes')).json(),charts:[...document.querySelectorAll('[data-module=financial-chart]')].map(el=>({market:el.dataset.financialMarket,series:el.querySelector('.chart-canvas').financialChart.getState().series.filter(s=>s.semanticRole==='target').map(s=>({name:s.name,last:s.data.slice(-2)}))}))}))));throw error;});
  assert.ok(requests-before<=4,'three mounted charts must share one two-second request');assert.deepEqual(errors,[]);
  console.log('PASS '+engine+': shared live quotes update all three mobile charts and preserve USD/IRR units.');await context.close();await browser.close();browser=null;
 }
}finally{db?.close();await browser?.close();await session?.stop();}
