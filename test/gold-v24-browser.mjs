import assert from 'node:assert/strict';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {chromium} from 'playwright';
import {preview} from '../tools/release-preview.mjs';

const session=await preview({backend:process.cwd(),front:path.resolve('../front'),build:!process.argv.includes('--reuse-build')});
let browser;
try{
 const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
 browser=await chromium.launch({headless:true,executablePath:existsSync(chrome)?chrome:undefined});
 const context=await browser.newContext({viewport:{width:1280,height:850},timezoneId:'Asia/Tehran',serviceWorkers:'block'});
 const split=session.cookie.indexOf('=');
 await context.addCookies([{name:session.cookie.slice(0,split),value:session.cookie.slice(split+1),url:session.origin,httpOnly:true}]);
 const get=async route=>{
  const response=await context.request.get(session.origin+'/api/'+route);
  assert.equal(response.status(),200,route);
  return response.json();
 };
 const {report,horizons}=await get('models/forecast-publication'),model='GPP-V24.0-8F';
 assert.equal(report.selection.modelId,model);
 assert.equal(horizons.records.length,63);
 assert.deepEqual(report.endpoints.map(e=>e.id),['1D','5D','1M','2M','3M']);
 const factors=await get('models/factors/forecast?profile=v24&ids=K,B,J');
 assert.deepEqual(factors.series.map(s=>s.id),['K','B','J']);
 for(const path of ['factor.gold.IK','factor.gold.v24.K','factor.gold.v24.B']){
  const history=await get('series/'+path+'/history');
  assert.ok(history.points.some(([,p])=>Number.isFinite(p)));
 }
 const page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(session.origin+'/data/gold');
 await page.waitForFunction(()=>document.querySelector('.native-chart-host[data-ready=true]')?.financialChart?.datafeed.describe().overlays
  .some(s=>s.source.name==='پیش‌بینی آینده'&&s.bars.length),null,{timeout:60000});
 const bars=await page.locator('.native-chart-host').first().evaluate(el=>el.financialChart.datafeed.describe().overlays
  .find(s=>s.source.name==='پیش‌بینی آینده').bars.map(b=>[new Date(b.time).toISOString().slice(0,10),b.close]));
 const expected=horizons.records.at(-1);
 assert.ok(bars.some(([day,p])=>day===expected.date&&Math.abs(p-expected.predictions[model].price)<1e-6));
 console.log('TradingView future series',bars.length,'last date',expected.date);
 await page.getByRole('button',{name:'عوامل نمودار',exact:true}).click();
 await page.locator('[data-factor-id=K]').waitFor();
 assert.equal(await page.locator('[data-factor-id] [role=switch][aria-checked=true]').count(),8);
 await page.setViewportSize({width:390,height:844});
 await page.goto(session.origin+'/?view=models');
 const guide=page.locator('.final-gold-model');
 await guide.waitFor();
 assert.equal(await guide.locator('tbody tr').count(),5);
 assert.match(await guide.innerText(),/GPP-V24/);
 await page.goto(session.origin+'/?view=backtest');
 await page.getByRole('button',{name:'اجرای بک‌تست 63 جلسه‌ای'}).click();
 await page.locator('[data-backtest-result]').waitFor({timeout:60000});
 assert.match(await page.locator('[data-backtest-result]').innerText(),/63/);
 assert.deepEqual(errors,[]);
 await context.close();
 console.log('Verified published V24 factors, all five endpoints, mobile guide and fixed-origin backtest.');
}finally{
 await Promise.all([session.stop(),browser?.close()]);
}
