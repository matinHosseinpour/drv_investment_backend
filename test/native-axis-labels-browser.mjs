// Exercise the installed chart library in an isolated account using the published USD archive.
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium,webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';

const backend=fileURLToPath(new URL('../',import.meta.url));
const session=await preview({backend,front:path.resolve(backend,'../front'),build:!process.argv.includes('--reuse-build')});
const screenshot=async(page,name)=>{
 if(process.env.AXIS_CAPTURE)await page.screenshot({path:path.join(process.env.AXIS_CAPTURE,name+'.png')});
};
async function check(browser,width){
 const mobile=width<600;
 const context=await browser.newContext({viewport:{width,height:mobile?844:920},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',reducedMotion:'reduce',timezoneId:'Asia/Tehran',colorScheme:mobile?'light':'dark'});
 const i=session.cookie.indexOf('=');
 await context.addCookies([{name:session.cookie.slice(0,i),value:session.cookie.slice(i+1),url:session.origin,httpOnly:true}]);
 const page=await context.newPage(),errors=[];
 page.on('pageerror',err=>errors.push(err.message));
 await page.goto(session.origin+'/?section=dashboard-usd');
 const dialog=page.locator('.dash-detail[open]'),host=dialog.locator('.native-chart-host[data-ready=true]');
 await host.waitFor({timeout:60000});
 await page.locator('.app-splash').waitFor({state:'hidden'});
 const close=await host.evaluate(el=>el.financialChart.datafeed.describe().main.bars.at(-1).close);
 const full=Math.trunc(close).toLocaleString('en-US');
 assert.ok((await dialog.locator('.terminal-readout').innerText()).includes(full));
 // Observe fillText in the actual chart iframe after its digit adapter has been installed.
 await host.evaluate(el=>{
  const win=el.querySelector('iframe').contentWindow;
  const proto=win.CanvasRenderingContext2D.prototype,draw=proto.fillText;
  el.labelLog=[];
  proto.fillText=function(text,...args){
   const rect=this.canvas.getBoundingClientRect();
   if(rect.width>0&&rect.width<150&&rect.height>100&&rect.left>win.innerWidth/2&&/[0-9]/.test(String(text))){
    el.labelLog.push(String(text).replace(/[\u200e\u200f]/g,''));
   }
   return draw.call(this,text,...args);
  };
 });
 const labels=async(from,to)=>{
  await host.evaluate((el,range)=>{
   el.labelLog.length=0;
   const chart=el.financialChart.nativeWidget.activeChart();
   const axis=chart.getPanes().find(item=>item.hasMainSeries()).getMainSourcePriceScale();
   axis.setAutoScale(false);
   axis.setVisiblePriceRange(range);
  },{from,to});
  await page.waitForFunction(()=>document.querySelector('.dash-detail .native-chart-host')?.labelLog?.length>=3,null,{timeout:8000});
  return host.evaluate(el=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve([...new Set(el.labelLog)])))));
 };
 const normal=await labels(1000000,3200000);
 console.log('normal',width,normal);
 assert.ok(normal.filter(text=>/^\d+(?:\.\d{1,2})?M$/.test(text)).length>=3);
 assert.ok(normal.every(text=>!text.includes(',000')));
 await screenshot(page,'normal-'+width);
 const tight=await labels(2800000,2802000);
 console.log('zoom',width,tight);
 assert.ok(tight.filter(text=>/^2\.80\d+M$/.test(text)).length>=3);
 assert.equal(await host.evaluate(el=>el.financialChart.datafeed.describe().main.bars.at(-1).close),close);
 assert.ok((await dialog.locator('.terminal-readout').innerText()).includes(full));
 await screenshot(page,'zoom-'+width);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 assert.deepEqual(errors,[]);
 await context.close();
}
try{
 for(const [engine,width] of [[chromium,1440],[webkit,390]]){
  const browser=await engine.launch(engine===chromium?{executablePath:process.env.BROWSER_EXECUTABLE_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'}:{});
  try{await check(browser,width);}finally{await browser.close();}
 }
}finally{await session.stop();}
