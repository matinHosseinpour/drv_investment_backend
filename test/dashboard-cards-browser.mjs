import assert from 'node:assert/strict';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';

const backend=fileURLToPath(new URL('../',import.meta.url));
const session=await preview({backend,front:path.resolve(backend,'../front'),build:!process.argv.includes('--reuse-build')});
const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'};
const capture=process.env.DASH_CAPTURE;
const screen=(page,name)=>capture?page.screenshot({path:path.join(capture,name+'.png')}):null;
const read=async(route)=>{
 const res=await fetch(session.origin+'/api'+route,{headers});
 assert.equal(res.status,200,route);return res.json();
};
async function isolation(){
 const username='cards_'+randomBytes(6).toString('hex'),password=randomBytes(24).toString('base64url');
 const api=(route,cookie='',body)=>fetch(session.origin+'/api'+route,{headers:{...headers,Cookie:cookie},method:body?'POST':'GET',body:body&&JSON.stringify(body)});
 assert.equal((await api('/dashboard-cards?ids=usd')).status,401);
 assert.equal((await api('/admin/users',session.cookie,{username,password,name:'تست کارت',roleIds:[],allow:['usd.chart.read']})).status,201);
 const auth=await api('/auth/login','',{username,password});
 assert.equal(auth.status,201);
 const cookie=auth.headers.get('set-cookie').split(';')[0];
 const board=await (await api('/chart-board',cookie)).json();
 assert.deepEqual(board.cardOptions.map(e=>e.id),['usd']);
 assert.equal((await api('/dashboard-cards?ids=usd',cookie)).status,200);
 for(const uri of ['/dashboard-cards?ids=usd,herat','/dashboard-cards/ayar/history','/dashboard-cards/herat/history']){
  assert.equal((await api(uri,cookie)).status,404);
 }
}
async function check(browser,width){
 const mobile=width<600,context=await browser.newContext({viewport:{width,height:mobile?844:920},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',reducedMotion:'reduce',timezoneId:'Asia/Tehran',colorScheme:width===320?'dark':'light'});
 const i=session.cookie.indexOf('=');
 await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true}]);
 const page=await context.newPage(),errors=[];
 page.on('pageerror',err=>errors.push(err.message));
 page.setDefaultTimeout(20000);
 await page.goto(session.origin+'/');
 await page.locator('[data-board-ready=true]').waitFor();
 await page.locator('.app-splash').waitFor({state:'hidden'});
 if(!mobile){
  assert.deepEqual((await read('/chart-board')).cards,[]);
  await page.locator('[data-dashboard-picker]').click();
  const picker=page.locator('.dash-picker[open]');
  await picker.getByRole('searchbox').fill('هرات');
  assert.equal(await picker.locator('[data-card-choice]').count(),1);
  await picker.getByRole('searchbox').fill('');
  await picker.getByRole('button',{name:'پیشنهادی'}).click();
  await picker.locator('[data-card-choice="btc_irr"]').click();
  await picker.getByRole('button',{name:/چیدمان/}).click();
  await picker.getByRole('button',{name:'بالا بردن دلار آزاد'}).click();
  await picker.locator('[data-save-cards]').click();
  await picker.waitFor({state:'hidden'});
  const board=await read('/chart-board');
  assert.equal(board.cards.length,16);
  assert.equal(board.cards[3],'usd');
  assert.equal(board.sections.length,0);
  await page.reload();
 }
 await page.locator('[data-dashboard-card=usd] .dash-value').waitFor();
 await page.locator('.app-splash').waitFor({state:'hidden'});
 assert.equal(await page.locator('[data-dashboard-card]').count(),16);
 await page.evaluate(()=>document.fonts.ready);
 await screen(page,'dashboard-'+width);
 const overflow=async()=>page.evaluate(()=>[...document.querySelectorAll('.dash-card,.dash-choices,.dash-detail,html')].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.dataset.asset,el.scrollWidth,el.clientWidth]));
 assert.deepEqual(await overflow(),[]);
 if(width===390){
  await page.locator('.dash-exchange').evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));
  await screen(page,'exchange-'+width);
  await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
 }
 const ids=['usd',...(width===1440?['ayar','gold18']:[])];
 for(const id of ids){
  const series=await read('/dashboard-cards/'+id+'/history');
  assert.ok(series.prices.length>=2,id);
  if(series.current.price&&!series.intraday&&series.current.precision!=='board'){
   assert.equal(series.prices.at(-1)[1],series.current.price,id);
   if(id==='ayar')assert.ok(series.prices.at(-2)[1]>series.current.price/2);
  }
  await page.locator('[data-dashboard-card='+id+']').click();
  const detail=page.locator('.dash-detail[open]'),host=detail.locator('.native-chart-host[data-ready=true]');
  await detail.waitFor();
  await host.waitFor({timeout:45000});
  const plotted=await host.evaluate(el=>el.financialChart.nativeWidget.activeChart().getVisibleRange());
  assert.ok(plotted.to>plotted.from);
  const bars=await host.evaluate(el=>el.financialChart.datafeed.describe().main.bars.length);
  assert.ok(bars>=2,id);
  await screen(page,id+'-'+width);
  assert.deepEqual(await overflow(),[]);
  if(await detail.locator('.dash-switch').count()){
   await detail.getByRole('button',{name:/حباب|فاصله با دلار/}).click();
   if(series.premium.length<2)await detail.locator('.dash-no-history').waitFor();
   else{
    await host.waitFor();
    assert.ok(await host.evaluate(el=>el.financialChart.datafeed.describe().main.bars.length>=2));
    await screen(page,id+'-premium-'+width);
   }
  }
  await detail.locator('header .wb-icon').first().click();
  await detail.waitFor({state:'hidden'});
 }
 await page.locator('[data-dashboard-picker]').click();
 await page.locator('.dash-picker[open]').waitFor();
 await screen(page,'picker-'+width);
 await page.keyboard.press('Escape');
 await page.locator('.dash-picker').waitFor({state:'hidden'});
 if(width===320){
  await page.locator('[data-dashboard-picker]').click();
  await page.getByRole('button',{name:'پاک کردن',exact:true}).click();
  await page.locator('[data-save-cards]').click();
  await page.locator('[data-dashboard-card]').first().waitFor({state:'detached'});
  assert.deepEqual((await read('/chart-board')).cards,[]);
 }
 assert.deepEqual(errors,[]);
 console.log('verified',width);
 await context.close();
}
try{
 await isolation();
 const chrome=await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
 try{await check(chrome,1440);}finally{await chrome.close();}
 const safari=await webkit.launch();
 try{for(const width of [390,320])await check(safari,width);}finally{await safari.close();}
}finally{await session.stop();}
