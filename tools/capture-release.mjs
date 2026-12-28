import {execFileSync} from 'node:child_process';
import {readFile,mkdir,writeFile,rename,rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import {randomUUID,randomBytes} from 'node:crypto';
import {chromium,devices} from 'playwright';
import {preview} from './release-preview.mjs';
import {panelPreview} from './panel-preview.mjs';
const backend=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),front=path.resolve(backend,'../front'),require=createRequire(import.meta.url),engine=require('../engine/releases.cjs'),{coverage}=require('../engine/release-coverage.cjs');
export function source(repo,base,{working=false}={}){
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim();
 const dirty=execFileSync('git',['status','--porcelain'],{cwd:repo,encoding:'utf8'}).trim();if(dirty&&!working)throw Error('DIRTY_CHECKOUT');
 if(!/^[a-f0-9]{40}$/.test(base))throw Error('BASE_COMMIT_REQUIRED');
 execFileSync('git',['merge-base','--is-ancestor',base,head],{cwd:repo,stdio:'ignore'});
 const names=execFileSync('git',['diff','--name-only','--diff-filter=ACDMRT',base,working?'--':head],{cwd:repo,encoding:'utf8'}).trim().split('\n').filter(Boolean);
 if(working)names.push(...execFileSync('git',['ls-files','--others','--exclude-standard'],{cwd:repo,encoding:'utf8'}).trim().split('\n').filter(Boolean));
 return {head,files:[...new Set(names)]};
}
export async function capture({planFile,out,working=false,build=true}){
 const plan=JSON.parse(await readFile(planFile,'utf8')),a=source(front,plan.base.front,{working}),b=source(backend,plan.base.backend,{working}),changed=[...a.files.map(p=>({repo:'front',path:p})),...b.files.map(p=>({repo:'backend',path:p}))],required=coverage(changed,plan.coverageOverrides);
 if(!required.targets.length)throw Error('NO_CHANGES');
 if(!Array.isArray(plan.changes)||new Set(plan.changes.map(c=>c.target)).size!==plan.changes.length||required.targets.some(id=>!plan.changes.some(c=>c.target===id)))throw Error('RELEASE_NOTES_REQUIRED: '+required.targets.join(', '));
 if(plan.changes.some(c=>!engine.target(c.target)))throw Error('UNKNOWN_TARGET');
 const fingerprint=repo=>execFileSync('python3',[path.join(backend,'deploy/actions_release.py'),repo,...(working?['--working']:[])],{encoding:'utf8'}).trim();
 const sourceDigests={front:fingerprint(front),backend:fingerprint(backend)};
 let session,browser,panelFixture,chartChatReady=false;const images=[],manifest={schema:1,id:'release-'+plan.version,version:plan.version,title:plan.title,preview:working,sourceDigests,commits:{front:a.head,backend:b.head},base:plan.base,changes:[],requiredTargets:required.targets,coverage:required.files,capturedAt:new Date().toISOString()};
 try{
  session=await preview({backend,front,build,mockSms:plan.changes.some(c=>c.target==='price-alert')});
  const executable=process.env.BROWSER_EXECUTABLE_PATH||(['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium'].find(existsSync));
  browser=await chromium.launch({...(executable?{executablePath:executable}:{}),headless:true});
  const context=await browser.newContext({...devices['iPhone 13'],viewport:{width:390,height:844},deviceScaleFactor:1,locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'});
  const split=session.cookie.indexOf('=');await context.addCookies([{name:session.cookie.slice(0,split),value:session.cookie.slice(split+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);
  for(const change of plan.changes){
   const target=engine.target(change.target),panelCapture=target.action?.startsWith('panel-'),captureContext=(panelCapture||['anonymous','pwa-update'].includes(target.action))?await browser.newContext({...devices['iPhone 13'],viewport:{width:390,height:844},deviceScaleFactor:1,locale:'fa-IR',timezoneId:'Asia/Tehran',reducedMotion:'reduce'}):context,page=await captureContext.newPage();
   if(panelCapture){panelFixture||=await panelPreview(session);await captureContext.addCookies([{name:session.cookie.slice(0,split),value:session.cookie.slice(split+1),url:session.origin,httpOnly:true,sameSite:'Lax'}]);}
   const leverageAsset=target.action==='leverage-gold'?'gold':target.action==='leverage-usd'?'usd':null;
   const stockPreview=target.action==='iran-paper';
   if(leverageAsset||target.action==='gold-funds-paper'||stockPreview){
    const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'};
    const auth=await fetch(session.origin+'/api/auth/me',{headers});
    if(!auth.ok)throw Error('PAPER_PREVIEW_AUTH_FAILED');
    const {user}=await auth.json(),db=require('./store.cjs').openStore(session.directory);
    try{
     const row=db.prepare('SELECT allow FROM user_access WHERE user_id=?').get(user.id);
     const permission=stockPreview ? 'iran_stocks.trade' : leverageAsset ? leverageAsset+'.simulator.leverage' : 'gold_funds.trade';
     const grants=require('../engine/access.cjs').normalize([...JSON.parse(row?.allow||'[]'),permission]);
     db.prepare("INSERT INTO user_access(user_id,allow,deny) VALUES(?,?,'[]') ON CONFLICT(user_id) DO UPDATE SET allow=excluded.allow,revision=revision+1")
      .run(user.id,JSON.stringify(grants));
    }finally{db.close();}
    if(stockPreview&&target.id==='iran-paper-portfolio'){
     // Only the isolated release user. A stale or absent observation leaves an empty portfolio.
     const base=session.origin+'/api/iran-stocks/paper',symbol='فملی';
     const state=await fetch(base+'?symbol='+encodeURIComponent(symbol),{headers});
     if(!state.ok)throw Error('STOCK_PREVIEW_ACCOUNT_FAILED');
     const {quoteId}=await state.json();
     if(quoteId){
      const order=await fetch(base+'/orders',{method:'POST',headers,body:JSON.stringify({
       symbol,quoteId,side:'buy',quantity:'100',clientId:randomUUID(),
      })});
      if(!order.ok)throw Error('STOCK_PREVIEW_ORDER_FAILED');
     }
    }
    if(leverageAsset){
     const credit=await fetch(session.origin+'/api/leverage/'+leverageAsset+'/credit',{method:'POST',headers,
      body:JSON.stringify({clientId:randomUUID(),amountMinor:leverageAsset==='gold'?'500000':'1000000000'})});
     if(!credit.ok)throw Error('LEVERAGE_PREVIEW_CREDIT_FAILED');
    }
   }
   if(target.action==='paper-portfolio'){
    const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'};
    for(const [asset,initialCash] of [['gold','10000'],['usd','1000000000']]){
     const current=await fetch(session.origin+'/api/simulator/portfolio?asset='+asset,{headers});
     if(!current.ok)throw Error('PAPER_PORTFOLIO_PREVIEW_FAILED');
     if((await current.json()).wallet)continue;
     const setup=await fetch(session.origin+'/api/simulator/wallet?asset='+asset,{method:'POST',headers,
      body:JSON.stringify({initialCash,feeBps:10,spreadBps:5,clientId:randomUUID()})});
     if(!setup.ok)throw Error('PAPER_PORTFOLIO_PREVIEW_SETUP_FAILED');
    }
   }
   const adviceAsset=target.action==='simulator-advice-gold'?'gold':target.action==='simulator-advice-usd'?'usd':null;
   const boardResources={'support-report':['gold'],'iran-gold':['gold18'],istanbul:['usd_istanbul'],'usd-aed':['usd_aed'],'archive-coverage':['usd'],'daily-model-settings':['gold'],'financial-silver':['silver'],'financial-copper':['copper'],'support-button':[],'gold-halo':['gold'],'usd-halo':['usd'],chart:['gold'],horizons:['gold'],factors:['gold'],'gold-history':['gold'],'workbench-drawings':['gold'],'workbench-studies':['gold'],usd:['usd'],'usd-horizons':['usd'],'usd-factors':['usd'],'usd-history':['usd'],'chart-sections':['gold','usd'],'board-metals':['copper','rebar'],'personal-charts':[],'chart-picker':[],navigation:[],markets:['silver'],commodities:[],'market-chart':[]};
   if(['dashboard-cards','dashboard-overview','dashboard-usd'].includes(target.id))boardResources[target.id]=[];
   if(target.id.includes('simulator'))boardResources[target.id]=[target.id.startsWith('usd-')?'usd':'gold'];
   if(target.action==='gold-d1')boardResources[target.id]=['gold'];
   if(target.action==='native-candle-styles')boardResources[target.id]=['gold'];
   if(target.action==='daily-picker')boardResources[target.id]=[];
   if(target.action==='workspace-jump')boardResources[target.id]=['gold','usd'];
   if(Object.hasOwn(boardResources,target.id)){
    const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'};
    let board=await fetch(session.origin+'/api/chart-board',{headers}).then(r=>r.json());
    const change=async operation=>{const r=await fetch(session.origin+'/api/chart-board',{method:'PUT',headers,body:JSON.stringify({requestId:randomUUID(),expectedRevision:board.revision,operation})});if(!r.ok)throw Error('BOARD_PREVIEW_SETUP_FAILED');board=await r.json();};
    for(const row of [...board.sections])await change({type:'removeSection',sectionId:row.id});
    if(board.cards?.length)await change({type:'setCards',ids:[]});
    if(target.id==='dashboard-overview')await change({type:'setCards',ids:['gold18','usd','usdt','ayar','mithqal18','mithqal']});
    const assets=boardResources[target.id];if(assets.length){await change({type:'addSection',columns:assets.length===2?2:1,resource:assets[0]});if(assets[1])await change({type:'addChart',sectionId:board.sections[0].id,resource:assets[1]});}
   }

   // The markets capture must show a published market archive, not an empty board.
   // Show the actual conversation/composer, even in the empty isolated store.
   if(target.id.startsWith('chart-chat')&&!chartChatReady){
    // This fixture exists only in release-preview's disposable database.
    const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'};
    const local=async(route,body)=>{
     const response=await fetch(session.origin+'/api/chat/'+route,{headers,method:body?'POST':'GET',body:body&&JSON.stringify(body)});
     if(!response.ok)throw Error('CHART_CHAT_PREVIEW_FAILED');
     return response.json();
    };
    const username='chart_demo';
    const member=await fetch(session.origin+'/api/admin/users',{headers,method:'POST',body:JSON.stringify({name:'همکار آزمایشی',username,password:randomBytes(24).toString('base64url'),roleIds:['chat-member'],allow:['usd.chart.read']})});
    if(!member.ok)throw Error('CHART_MEMBER_PREVIEW_FAILED');
    const {users}=await local('directory?chartKey=usd&q='+username);
    for(const [title,text] of [['بازار ارز','نمودار هفتگی را هم بررسی کنیم.'],['تحلیل روزانه','بازهٔ امروز را روی نمودار مشخص کنیم.']]){
     const {id}=await local('groups',{title,memberIds:[users[0].id],chartKey:'usd'});
     await local('threads/'+id+'/messages',{text,clientId:randomUUID()});
    }
    chartChatReady=true;
   }
   if(target.id==='chat'){const r=await fetch(session.origin+'/api/chat/threads',{method:'POST',headers:{Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},body:'{}'});if(!r.ok)throw Error('CHAT_PREVIEW_SETUP_FAILED');}
   if(target.id.includes('simulator')){const asset=target.id.startsWith('usd-')?'usd':'gold',headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},current=await fetch(session.origin+'/api/simulator?asset='+asset,{headers}).then(r=>r.json());if(!current.wallet){const r=await fetch(session.origin+'/api/simulator/wallet?asset='+asset,{method:'POST',headers,body:JSON.stringify({initialCash:asset==='usd'?'1000000000':'10000',feeBps:10,spreadBps:5,clientId:randomUUID()})});if(!r.ok)throw Error('SIMULATOR_PREVIEW_SETUP_FAILED');}if(target.action?.startsWith('paper-orders-')){const snapshot=await fetch(session.origin+'/api/simulator?asset='+asset,{headers}).then(r=>r.json()),price=snapshot.priceHistory.at(-1)?.value;if(!price)throw Error('SIMULATOR_ARCHIVED_REFERENCE_MISSING');const r=await fetch(session.origin+'/api/simulator/pending-orders?asset='+asset,{method:'POST',headers,body:JSON.stringify({side:'buy',type:'limit',productId:asset==='usd'?'usd':'fine',unit:asset==='usd'?'dollar':'ounce',quantity:'1',limitPrice:Number(price).toFixed(6),clientId:randomUUID(),name:'سفارش آزمایشی از نرخ آرشیوی'})});if(!r.ok)throw Error('SIMULATOR_ORDER_PREVIEW_SETUP_FAILED');}}
   // Isolated UI lifecycle evidence: next patch metadata only, never business-data fixtures.
   if(target.action==='pwa-update'){const parts=plan.version.split('.').map(Number);parts[2]++;await page.route('**/app-version.json',route=>route.fulfill({json:{version:parts.join('.')}}));}
   if(['dashboard-permissions','users','user-create','roles','permissions','paper-permissions','leverage-permissions','user-access','user-profile','user-sessions','user-security','users-audit'].includes(target.id)){
    const headers={Cookie:session.cookie,Origin:session.origin,'Content-Type':'application/json'},existing=await fetch(session.origin+'/api/admin/users?search=release_member',{headers}).then(r=>r.json());
    if(!existing.users.length){const password=randomBytes(24).toString('base64url');for(const [username,name,blocked] of [['release_member','کاربر نمایشی',false],['release_paused','حساب نمایشی مسدود',true]]){const r=await fetch(session.origin+'/api/admin/users',{method:'POST',headers,body:JSON.stringify({username,name,password,roleIds:['viewer']})});if(!r.ok)throw Error('USER_PREVIEW_SETUP_FAILED');const {user}=await r.json();if(blocked)await fetch(session.origin+'/api/admin/users/'+user.id,{method:'PATCH',headers,body:JSON.stringify({disabled:true})});}await fetch(session.origin+'/api/auth/login',{method:'POST',headers:{Origin:session.origin,'Content-Type':'application/json'},body:JSON.stringify({username:'release_member',password})});}
   }
   await page.goto(session.origin+target.href,{waitUntil:'domcontentloaded'});
   await page.locator('[data-screen-ready=true]').first().waitFor({timeout:120000});await page.locator('.app-splash').waitFor({state:'hidden',timeout:30000}).catch(()=>{});
   await page.evaluate(()=>document.fonts.ready);
   if(leverageAsset)await page.locator(target.selector).getByRole('button',{name:'پیش‌نمایش ورود',exact:true}).waitFor();
   if(panelCapture){
    await page.locator('[data-users-ready=true]').waitFor();
    if(target.action!=='panel-list'){
     await page.getByRole('button',{name:'نمایش پنل '+panelFixture.target.username,exact:true}).click();
     const dialog=page.getByRole('dialog',{name:'نمایش پنل '+panelFixture.target.name,exact:true});await dialog.waitFor();
     if(target.action==='panel-read'){await dialog.getByRole('button',{name:'نمایش پنل',exact:true}).click();await page.locator('[data-panel-mode=read]').waitFor();await page.locator('.app-splash').waitFor({state:'hidden'});await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:180000});await page.locator('.panel-session-banner').scrollIntoViewIfNeeded();}
    }
   }
   if(Object.hasOwn(boardResources,target.id)){await page.locator('[data-board-ready=true]').waitFor();for(const asset of boardResources[target.id]){const card=page.locator('[data-board-chart][data-resource='+asset+']');await card.scrollIntoViewIfNeeded();if(['gold','usd'].includes(asset)){await card.locator('[data-sim-forecast-ready=true]').waitFor({timeout:120000});await page.waitForFunction(asset=>{const c=document.querySelector('[data-board-chart][data-resource='+asset+'] [data-sim-chart=main] > .financial-chart-module > .native-tradingview > .native-chart-stage > .native-chart-host');return c?.dataset.ready==='true'&&c?.financialChart?.getState().series.some(s=>s.semanticRole==='target'&&!s.colorKey&&s.data.some(p=>Number.isFinite(p.value??p.close)));},asset,{timeout:60000});}else if(asset==='gold18'){await card.locator('[data-iran-gold-ready=true] .native-chart-host[data-ready=true]').waitFor({timeout:120000});}else await card.locator('[data-observed-ready=true]').waitFor({timeout:30000});}}
   if(target.id.includes('simulator')){await page.locator('[data-trading-account]').waitFor({timeout:120000});await page.locator('[data-sim-forecast-ready=true]').waitFor({timeout:120000});await page.waitForFunction(()=>[...document.querySelectorAll('.sim-trading-desk .chart-canvas')].every(c=>c.financialChart?.getState().series.length),null,{timeout:60000});}
   if(['simulator','usd-simulator'].includes(target.id)&&changed.some(file=>file.repo==='front'&&file.path==='src/modules/financial-chart/NativeTradeQuotes.tsx')){
    const account=page.locator(target.selector);
    const close=account.getByRole('button',{name:'بستن پنل سفارش',exact:true});
    await close.click();
    await close.waitFor({state:'hidden'});
    await account.locator('.native-chart-host[data-ready=true]').waitFor();
   }
   if(target.id.startsWith('price-alert')){
    await page.locator('[data-sim-chart=main] .native-chart-host[data-ready=true]').first().waitFor({timeout:110000});
    if(target.id==='price-alert')await page.locator('.price-alert-sheet').getByRole('button',{name:'+1%',exact:true}).click();
    else {
     const canvas=page.locator(target.selector).first();
     await canvas.scrollIntoViewIfNeeded();
     await canvas.hover();
    }
   }
   if(target.id.startsWith('chart-chat')){
    await page.locator('[data-sim-chart=main] .native-chart-host[data-ready=true]').first().waitFor({timeout:110000});
    if(target.id==='chart-chat-create'){
     const form=page.locator(target.selector);
     await form.getByLabel('نام گروه').fill('مرور هفتگی');
     await form.locator('.chat-directory button').filter({hasText:'همکار آزمایشی'}).click();
    }else if(target.id!=='chart-chat-button'){
     const group=page.locator('.chart-chat-panel .chat-thread').filter({hasText:'تحلیل روزانه'});
     await group.waitFor();
     if(target.id==='chart-chat-settings'){
      await group.click();
      await page.getByLabel('تنظیمات گروه',{exact:true}).click();
      await page.locator('.chart-group-default').click();
      await page.locator('.chart-group-default[aria-pressed=true]').waitFor();
     }
    }
   }
   if(['chat-thread','chat-actions','chat-poll','chat-attachments'].includes(target.id)){
    await page.locator('.chat-thread').filter({hasText:'تحلیل روزانه'}).click();
    const composer=page.getByRole('textbox',{name:'متن پیام',exact:true});
    await composer.waitFor();
    if(target.id==='chat-poll'){
     await page.getByLabel('افزودن پیوست',{exact:true}).click();
     await page.getByRole('button',{name:'نظرسنجی',exact:true}).click();
     await page.getByLabel('پرسش').fill('جلسهٔ بعدی گروه چه زمانی باشد؟');
     await page.getByLabel('گزینه 1').fill('صبح');
     await page.getByLabel('گزینه 2').fill('بعدازظهر');
     await page.getByRole('button',{name:'ارسال نظرسنجی'}).click();
     await page.locator('.chat-ballot button').filter({hasText:'صبح'}).click();
     await page.locator('.chat-ballot [aria-pressed=true]').waitFor();
    }else if(target.id==='chat-attachments')await page.getByLabel('افزودن پیوست',{exact:true}).click();
    else{
     await page.locator('.chat-message-menu').first().click();
     if(target.id==='chat-thread'){
      await page.getByRole('button',{name:'پاسخ',exact:true}).click();
      await composer.fill('بازهٔ هفتگی را هم کنار آن می‌گذارم.');
      await composer.blur();
     }
    }
   }
   if(target.id==='chat'){
    if(!chartChatReady)await page.getByRole('textbox',{name:'متن پیام',exact:true}).waitFor();
    if(chartChatReady){
     if(await page.getByLabel('فهرست گفت‌وگوها',{exact:true}).isVisible())await page.getByLabel('فهرست گفت‌وگوها',{exact:true}).click();
     await page.locator('.chat-thread .chart-thread-info').first().waitFor();
    }
   }
   if(target.action==='more'){
    const menu=page.locator('.mobile-menu-dialog[open]');
    // ReleaseFocus opens this modal on the deep link. A second click races
    // with showModal and is blocked by the newly inert page underneath.
    const opened=await menu.waitFor({timeout:3500}).then(()=>true,()=>false);
    if(!opened&&!await menu.count())await page.getByRole('button',{name:'بازکردن منوی اصلی',exact:true}).click();
   }
   if(target.action==='workspace-search'){
    const search=page.getByRole('dialog',{name:'جست‌وجوی نماد و داده',exact:true});
    await search.getByRole('combobox',{name:'گروه داده'}).selectOption('بازارها');
    await search.getByRole('searchbox',{name:'نام نماد یا داده'}).fill('اونس');
    await search.locator('a[href="/data/gold"]').waitFor();
   }
   if(target.id==='workspace-detail'){
    const main=page.locator(target.selector+' [data-sim-chart=main] .native-chart-host[data-ready=true]');
    await main.waitFor({timeout:120000});
    await page.waitForFunction(selector=>document.querySelector(selector)?.financialChart?.getState().series.some(series=>
     series.semanticRole==='target'&&!series.colorKey&&series.data.some(point=>Number.isFinite(point.value??point.close))
    ),target.selector+' [data-sim-chart=main] .native-chart-host[data-ready=true]');
   }
   if(target.id==='dashboard-overview')await page.waitForFunction(()=>document.querySelectorAll('.dash-card .dash-value bdi').length===6&&[...document.querySelectorAll('.dash-card .dash-value bdi')].every(e=>/[0-9]/.test(e.textContent)));
   if(target.id==='dashboard-usd')await page.waitForFunction(()=>document.querySelector('.dash-detail .native-chart-host[data-ready=true]')?.financialChart?.datafeed.describe().main.bars.length>30);
   if(target.action==='workspace-jump')await page.getByRole('button',{name:'پرش به نمودار',exact:true}).click();
   if(target.action?.startsWith('paper-orders-'))await page.locator('.chart-paper-account').evaluate(el=>{el.open=true;});
   if(['permissions','paper-permissions','dashboard-permissions'].includes(target.action)){
    await page.getByRole('button',{name:'مدیریت release_member',exact:true}).click();
    if(target.action==='dashboard-permissions')await page.getByLabel('جست‌وجوی دسترسی',{exact:true}).fill('گواهی بورس کالا');
    await page.locator('.user-access-editor '+target.selector).waitFor();
   }
   if(target.action==='user-create'){await page.getByRole('button',{name:'افزودن کاربر جدید',exact:true}).click();await page.getByRole('dialog',{name:'افزودن کاربر جدید',exact:true}).getByRole('textbox',{name:'نام و نام خانوادگی',exact:true}).fill('مریم رضایی');await page.waitForFunction(()=>document.querySelector('.create-user-form input[name=username]')?.value==='maryam_rezaei');}
   else if(target.action?.startsWith('user-')){await page.getByRole('button',{name:'مدیریت release_member',exact:true}).click();const tab=target.action.slice(5);await page.getByRole('dialog',{name:'مدیریت release_member',exact:true}).getByRole('button',{name:({access:'دسترسی‌ها',profile:'اطلاعات حساب',sessions:'نشست‌ها',security:'امنیت حساب'})[tab],exact:true}).click();await page.locator('.admin-user-dialog [aria-busy=true]').waitFor({state:'hidden',timeout:15000}).catch(()=>{});}
   if(target.action==='users-audit')await page.getByRole('button',{name:'تاریخچهٔ مدیریت',exact:true}).click();
   if(target.id==='users')await page.locator('[data-users-ready=true]').waitFor();if(target.id==='roles')await page.locator('[data-users-ready=true]').waitFor();if(target.action==='user-access')await page.locator('.user-access-editor .permission-row').first().waitFor();if(target.action==='user-sessions')await page.locator('.session-grid[aria-busy=false]').waitFor();if(target.action==='users-audit')await page.locator('.admin-audit-list article').first().waitFor();
   if(target.id==='user-access'&&plan.changes.some(c=>c.target==='iran-paper')){
    await page.getByLabel('جست‌وجوی دسترسی',{exact:true}).fill('آزمایشی سهام ایران');
    await page.locator('[data-permission="iran_stocks.trade"]').waitFor();
   }
   if(target.id==='user-access'&&plan.changes.some(c=>c.target==='iran-technical')){
    await page.getByLabel('جست‌وجوی دسترسی',{exact:true}).fill('تکنیکال سهام ایران');
    await page.locator('[data-permission="iran_equities.chart.read"]').waitFor();
   }
   if(['dataset-detail','series-compare'].includes(target.action))await page.locator('[data-dataset-ready=true] .native-chart-host[data-ready=true]').waitFor({timeout:60000});
   if(target.action==='series-compare'){await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:60000});const frame=page.frameLocator('.native-chart-host iframe'),search=frame.getByPlaceholder('Search',{exact:true});if(!await search.isVisible())await frame.getByRole('button',{name:/Compare/}).click();await search.fill('دوساله');await frame.getByText('بازده اوراق 2ساله',{exact:false}).first().waitFor({timeout:30000});}
   if(['fund-flow','gold-options'].includes(target.action))await page.locator('[data-flow-ready=true]').first().waitFor({timeout:60000});
   if(target.action==='support-report'){await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:120000});await page.locator('.native-chart-host').scrollIntoViewIfNeeded();await page.locator('.bug-float').click();await page.locator('.bug-report-dialog[open] canvas').waitFor({timeout:30000});const c=page.locator('.bug-report-dialog canvas'),b=await c.boundingBox();if(!b)throw Error('REPORT_CANVAS_MISSING');await page.mouse.move(b.x+b.width*.2,b.y+b.height*.2);await page.mouse.down();await page.mouse.move(b.x+b.width*.7,b.y+b.height*.25,{steps:5});await page.mouse.up();await page.getByRole('button',{name:'کادر',exact:true}).click();await page.mouse.move(b.x+b.width*.2,b.y+b.height*.7);await page.mouse.down();await page.mouse.move(b.x+b.width*.7,b.y+b.height*.85,{steps:5});await page.mouse.up();await page.getByRole('textbox',{name:'متن گزارش',exact:true}).fill('شرح مشکل و ارسال تصویر و ویس در همین صفحه');}
   if(target.id.includes('simulator'))await page.locator('.paper-ticket-scroll').evaluateAll(elements=>elements.forEach(el=>{el.scrollTop=0;}));
   if(['archive-coverage','daily-model-settings'].includes(target.action))await page.locator('[data-sim-forecast-ready=true]').waitFor({timeout:120000});
   if(target.id==='markets')await page.waitForFunction(()=>document.querySelector('[data-board-chart][data-resource=silver] .native-chart-host')?.financialChart?.datafeed.describe().main.bars.length>30,null,{timeout:60000});
   if(target.action==='daily-picker'){if(!await page.locator('.personal-picker[open]').count())await page.getByRole('button',{name:'افزودن اولین نمودار',exact:true}).click();await page.getByRole('textbox',{name:'جست‌وجوی داده و عامل',exact:true}).fill('یک‌سشن');await page.locator('.series-picker').waitFor();}
   if(['factors','usd-factors'].includes(target.action)){
    const trigger=page.getByRole('button',{name:'عوامل نمودار',exact:true});
    const menu=page.getByRole('dialog',{name:'عوامل نمودار',exact:true});
    await trigger.scrollIntoViewIfNeeded();
    if(await trigger.getAttribute('aria-expanded')!=='true')await trigger.click();
    await menu.waitFor();
    if(target.action==='factors'&&changed.some(f=>f.path==='engine/gold-d1-factors.cjs')){
     await menu.getByRole('switch',{name:'نمایش نمودار PHILC',exact:true}).scrollIntoViewIfNeeded();
    }
   }
   if(target.action==='forecast-halo'){if(!await page.locator('.chart-popover.halo-settings').count())await page.getByRole('button',{name:'هالهٔ پیش‌بینی',exact:true}).click();const menu=page.getByRole('dialog',{name:'هالهٔ پیش‌بینی',exact:true});await menu.getByLabel('روش هاله',{exact:true}).selectOption('manual');await menu.getByLabel('فاصلهٔ پایین هاله',{exact:true}).fill(target.id==='usd-halo'?'30000':'30');await menu.getByLabel('فاصلهٔ بالای هاله',{exact:true}).fill(target.id==='usd-halo'?'70000':'70');}
   if(target.action==='usd-backtest')await page.getByRole('button',{name:'اجرای بک‌تست',exact:true}).click();
   if(target.action==='usd-revision')await page.getByRole('button',{name:'نمایش بازنگری‌ها',exact:true}).click();
   if(['gold-history','usd-history'].includes(target.action)){
    const history=page.locator('.prediction-history-modal[open]');
    await history.waitFor({state:'visible',timeout:35000});
    await history.locator('.prediction-history-summary, .empty, [role=alert]').first().waitFor();
    if(await history.locator('.prediction-history-summary').count()){
     await history.getByRole('button',{name:'همهٔ به‌روزرسانی‌ها',exact:true}).click();
     await history.locator('.native-chart-host[data-ready=true]').waitFor({timeout:60000});
    }
   }
   if(target.action==='market-chart')await page.getByRole('button',{name:'نمودار تاریخچهٔ دلار',exact:true}).click();
   if(target.action==='workbench-studies')await page.locator('[data-board-chart][data-resource=gold]').getByRole('button',{name:'اندیکاتورها',exact:true}).click();
   if(target.action==='workbench-drawings'){
    const chart=page.locator('[data-board-chart][data-resource=gold] .chart-canvas');await page.waitForFunction(()=>!!document.querySelector('[data-board-chart][data-resource=gold] .chart-canvas')?.financialChart?.drawings?.getManager());
    await chart.evaluate(el=>{const h=el.financialChart,rows=h.getState().series.find(s=>s.semanticRole==='target').data.filter(r=>Number.isFinite(r.value??r.close)),a=rows[Math.floor(rows.length*.6)],b=rows[Math.floor(rows.length*.8)],m=h.drawings.getManager();const id=m.add({kind:'trend-line',name:'خط روند شخصی',points:[{time:a.time,price:a.value??a.close},{time:b.time,price:b.value??b.close}],style:{color:'#7c3aed',width:2,lineStyle:'solid'}});m.select([id]);});
    await page.locator('[data-board-chart][data-resource=gold]').getByRole('button',{name:'درخت اشیای نمودار',exact:true}).click();
   }
   const keepSupportButton=['support-button','support-report','navigation'].includes(target.id);
   const captureReportMove=target.id==='chat'&&!chartChatReady&&changed.some(f=>f.repo==='front'&&f.path==='src/components/FloatingBugButton.tsx');
   const captureExport=changed.some(f=>f.repo==='front'&&f.path==='src/components/ChartExport.tsx')&&['chart','horizons','usd','backtest','gold-history'].includes(target.id);
   if(target.id==='backtest'){
    await page.getByRole('button',{name:'اجرای بک‌تست 63 جلسه‌ای',exact:true}).click();
    await page.locator('.backtest-panel [data-backtest-result]').waitFor({timeout:120000});
    await page.locator('.backtest-panel :is(.chart-canvas,.native-chart-host)[data-ready=true]').first().waitFor({timeout:120000});
   }
   if(['chart','horizons'].includes(target.id)&&changed.some(f=>f.path==='engine/gold-v24.cjs')){
    const host=page.locator('.native-chart-host[data-ready=true]').first();
    await host.waitFor({timeout:60000});
    await page.waitForFunction(()=>document.querySelector('.native-chart-host')?.financialChart?.datafeed.describe().overlays
     .some(s=>s.source.name==='پیش‌بینی آینده'&&s.bars.length),null,{timeout:60000});
    if(target.id==='horizons')await host.evaluate(async el=>{
     const h=el.financialChart,series=h.datafeed.describe().overlays.find(s=>s.source.name==='پیش‌بینی آینده');
     const end=series.bars.at(-1).time/1000;
     await h.setVisibleRange({from:end-155*86400,to:end});
    });
   }
   if(['chart','usd','iran-gold'].includes(target.id)&&changed.some(f=>f.repo==='front'&&f.path==='src/lib/forecast-display.mjs')){
    const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),{fiveMonthEnd}=await import('../../front/src/lib/forecast-display.mjs'),end=fiveMonthEnd(today);
    await page.waitForFunction(end=>document.querySelector('.native-chart-host')?.financialChart?.datafeed.describe().overlays.some(s=>s.source.semanticRole==='prediction'&&!s.source.forecastBandBoundary&&s.bars.some(p=>new Date(p.time).toISOString().slice(0,10)===end)),end,{timeout:120000});
    await page.locator('.native-chart-host').evaluate(async(el,{today,end})=>{const h=el.financialChart;await h.setVisibleRange({from:Date.parse(today)/1000-60*86400,to:Date.parse(end)/1000});h.selectDay(end);},{today,end});
   }
   if(target.action==='native-chart-tools'){
    await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout:60000});
    const frame=page.frameLocator('.native-chart-host iframe');
    const showDrawings=frame.getByRole('button',{name:'Show drawings toolbar',exact:true});
    if(await showDrawings.isVisible())await showDrawings.click();
    await frame.getByRole('button',{name:'Hide drawings toolbar',exact:true}).waitFor();
    await frame.getByRole('button',{name:/^trend ?line$|^brush$/i}).first().waitFor();
    await frame.locator(':is([data-name="date-ranges-menu"],[data-name="date-ranges-tabs"]):visible').first().waitFor();
   }
   if(target.action==='native-candle-styles'){
    const host=page.locator('.native-chart-host[data-ready=true]');
    await host.evaluate(async el=>{const h=el.financialChart,c=h.nativeWidget.activeChart(),bars=h.datafeed.describe().main.bars;if(!h.datafeed.describe().main.ohlc||bars.length<30)throw Error('GENUINE_CANDLES_REQUIRED');await c.setChartType(1);await h.setVisibleRange({from:bars.at(-30).time/1000,to:bars.at(-1).time/1000+86400});});
    const frame=page.frameLocator('.native-chart-host iframe'),entry=name=>frame.getByText(name,{exact:true}).locator('xpath=ancestor::div[@role="row"][1]');
    // Mobile uses a native bottom drawer, while desktop uses a treegrid. Wait
    // for the previous drawer to close before another real pointer selection.
    const close=async()=>{await host.evaluate(e=>e.financialChart.nativeWidget.closePopupsAndDialogs());await entry('Hollow candles').waitFor({state:'hidden'});await page.waitForTimeout(300);};
    const open=async name=>{for(let n=0;n<3;n++){if(await entry('Hollow candles').isVisible())return;await close();await frame.getByRole('button',{name,exact:true}).click();try{await entry('Hollow candles').waitFor({timeout:2000});return;}catch{await frame.getByRole('button',{name,exact:true}).press('ArrowDown');try{await entry('Hollow candles').waitFor({timeout:1500});return;}catch{}}}throw Error('NATIVE_STYLE_MENU_REQUIRED');};
    await open('Candles');await entry('Line').click();await frame.getByRole('button',{name:'Line',exact:true}).waitFor();await close();
    await open('Line');await entry('Candles').click();await frame.getByRole('button',{name:'Candles',exact:true}).waitFor();await close();await open('Candles');
   }
   if(target.action==='gold-funds')await page.locator('[data-fund-comparison] .native-chart-host[data-ready=true]').waitFor({timeout:60000});
   if(target.action==='gold-funds-paper'){
    await page.getByRole('combobox',{name:'صندوق برای معاملهٔ آزمایشی'}).selectOption('ayar');
    await page.locator('[data-gold-fund-paper][aria-busy=false]').getByRole('button',{name:'پیش‌نمایش',exact:true}).waitFor();
   }
   const area=page.locator(target.selector).first();await area.waitFor({state:'visible',timeout:60000});
   if(changed.some(f=>f.repo==='front'&&f.path==='src/components/ArchiveCoverage.tsx')&&
    ['chart','usd','iran-gold','markets','dataset-chart','iran-fund-flow','global-fund-flow'].includes(target.id)){
    for(const label of ['افق پیش‌بینی اونس','تنظیمات پیش‌بینی','پوشش آرشیو']){
     if(await page.getByRole('button',{name:label,exact:true}).count())throw Error('REMOVED_CHART_CONTROL_PRESENT');
     for(const frame of page.frames())if(frame!==page.mainFrame()&&await frame.getByRole('button',{name:label,exact:true}).count())throw Error('REMOVED_NATIVE_CONTROL_PRESENT');
    }
    if(['chart','usd','iran-gold'].includes(target.id)){
     const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),{fiveMonthEnd}=await import('../../front/src/lib/forecast-display.mjs'),end=fiveMonthEnd(today);
     await page.waitForFunction(end=>document.querySelector('.native-chart-host')?.financialChart?.datafeed.describe().overlays.some(s=>s.source.name==='پیش‌بینی آینده'&&s.bars.some(p=>new Date(p.time).toISOString().slice(0,10)===end)),end,{timeout:120000});
     await page.locator('.native-chart-host').evaluate((host,{today,end})=>host.financialChart.setVisibleRange({from:Date.parse(today)/1000-180*86400,to:Date.parse(end)/1000}),{today,end});
    }
   }
   if(adviceAsset){await page.locator('.sim-ideas-dialog[open]').waitFor();await page.locator('[data-ideas-ready=true]').waitFor({timeout:30000});}
   if(!adviceAsset&&!['factors','usd-factors'].includes(target.action))await area.scrollIntoViewIfNeeded();if(target.action==='gold-options')await area.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
   if(target.id.includes('simulator'))await page.locator('.paper-ticket-scroll').evaluateAll(elements=>elements.forEach(el=>{el.scrollTop=0;}));
   await page.addStyleTag({content:'*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}[data-capture-private]{visibility:hidden!important}'+(captureReportMove||keepSupportButton?'':'.bug-float{visibility:hidden!important}')});
   // Wait for plotted content when a chart is part of the selected area; never photograph its skeleton.
   if(await area.locator('.chart-canvas').count())await page.waitForFunction(selector=>{const e=document.querySelector(selector);return [...(e?.querySelectorAll('.chart-canvas')||[])].every(c=>c.dataset.ready==='true'&&c.financialChart?.getState().series.length);},target.selector,{timeout:60000});
   if(await area.locator('[role=alert]').count())throw Error('CAPTURE_AREA_ERROR: '+target.id);
   if(/[\u0660-\u0669\u06f0-\u06f9]/.test(await area.innerText()))throw Error('NON_LATIN_UI_DIGITS: '+target.id);
   if(captureExport){await area.getByRole('button',{name:'دانلود نمودار',exact:true}).first().click();const menu=page.getByRole('dialog',{name:'دانلود نمودار',exact:true});await menu.getByRole('button',{name:'تصویر PNG',exact:true}).click();await menu.getByRole('link',{name:'دانلود فایل',exact:true}).waitFor();}
   // Show the actual ready-to-drag camera when this global control changed.
   if(captureReportMove){const button=page.locator('.bug-float');const box=await button.boundingBox();if(!box)throw Error('REPORT_BUTTON_MISSING');await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.waitForFunction(()=>document.querySelector('.bug-float')?.dataset.moveReady==='true',null,{timeout:2000});}
   if(['chart','usd'].includes(target.id)&&changed.some(f=>f.repo==='front'&&f.path==='src/modules/financial-chart/native-comparisons.mjs')){
    // Both examples stay within the destination's existing factor grants.
    const resource=target.id==='usd'?'usd':'gold',id=resource==='usd'?'factor.usd.HeratUSD':'factor.gold.Y2',catalogue=await fetch(session.origin+'/api/series',{headers:{Cookie:session.cookie}}).then(r=>r.json()),entry=catalogue.items.find(e=>e.id===id);
    if(!entry)throw Error('COMPARISON_CAPTURE_SOURCE_MISSING');
    const card=page.locator('[data-board-chart][data-resource='+resource+']'),host=card.locator('.native-chart-host'),frame=host.frameLocator('iframe');await card.evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));
    await frame.getByRole('button',{name:'Compare symbols',exact:true}).click();await frame.getByPlaceholder('Search',{exact:true}).fill(entry.name);await frame.locator('#overlap-manager-root').getByText(entry.name,{exact:false}).first().click();await frame.getByText('Same % scale',{exact:true}).click();await page.keyboard.press('Escape');
    await page.waitForFunction(({resource,id})=>{const h=document.querySelector('[data-board-chart][data-resource='+resource+'] .native-chart-host')?.financialChart,c=h?.nativeWidget.activeChart();return h?.datafeed.externalEntries().some(s=>s.id===id&&s.bars.length>1)&&c?.getAllStudies().some(s=>s.name==='Compare'&&c.getStudyById(s.id).getInputValues().some(i=>h.datafeed.resolve(i.value)?.id===id));},{resource,id},{timeout:30000});
    await host.evaluate(async(e,id)=>{const h=e.financialChart;await h.sync();h.nativeWidget.closePopupsAndDialogs();const rows=h.datafeed.externalEntries().find(s=>s.id===id).bars,last=rows.at(-1)?.time/1000,first=rows[0]?.time/1000;if(!Number.isFinite(last)||first>=last)throw Error('COMPARISON_CAPTURE_HISTORY_MISSING');await h.setVisibleRange({from:Math.max(first,last-180*86400),to:last});},id);await page.waitForTimeout(500);
   }
   else if(['chart','usd'].includes(target.id)&&changed.some(f=>f.repo==='front'&&f.path==='src/modules/financial-chart/native-calendar.mjs')){
    const card=page.locator('[data-board-chart][data-resource='+ (target.id==='usd'?'usd':'gold')+']'),host=card.locator('.native-chart-host');
    await card.frameLocator('iframe').getByRole('button',{name:'رویدادهای نمودار',exact:true}).click();
    const menu=page.getByRole('dialog',{name:'رویدادهای نمودار',exact:true});await menu.getByRole('checkbox',{name:'نمایش رویدادهای گذشته',exact:true}).check();await page.keyboard.press('Escape');
    const calendar=await fetch(session.origin+'/api/calendar/events',{headers:{Cookie:session.cookie}}).then(r=>r.json()),dates=await host.evaluate(e=>e.financialChart.getState().series.find(s=>s.semanticRole==='target'&&!s.colorKey).data.map(p=>new Date(p.time).toISOString().slice(0,10))),event=(calendar.events||[]).filter(e=>e.importance==='high'&&!e.hidden&&!['cancelled','unlisted'].includes(e.status)&&dates.includes(e.date)).sort((a,b)=>a.date.localeCompare(b.date)).at(-1);
    if(!event)throw Error('CALENDAR_CAPTURE_PRICE_ANCHOR_MISSING');
    await host.evaluate((e,date)=>{const time=Date.parse(date+'T00:00:00Z')/1000;return e.financialChart.nativeWidget.activeChart().setVisibleRange({from:time-12*86400,to:time+5*86400});},event.date);
    await host.evaluate(e=>e.scrollIntoView({block:'end',behavior:'instant'}));
    await page.waitForTimeout(500);
   }
   else if(target.id==='chart'&&changed.some(f=>f.repo==='front'&&f.path==='src/components/ChartCalendar.tsx')){await page.locator('[data-board-chart][data-resource=gold]').frameLocator('iframe').getByRole('button',{name:'رویدادهای نمودار',exact:true}).click();await page.getByRole('dialog',{name:'رویدادهای نمودار',exact:true}).waitFor();}
   if(target.id==='gold-d1-factor-chart')await area.locator('.native-chart-host').evaluate(async el=>{
    const h=el.financialChart,chart=h.nativeWidget.activeChart(),bars=h.datafeed.describe().main.bars;
    if(bars.length<2)throw Error('D1_FACTOR_CAPTURE_HISTORY_MISSING');
    await Promise.race([chart.setVisibleRange({from:bars[0].time/1000,to:bars.at(-1).time/1000},{percentRightMargin:5}),new Promise((_,reject)=>setTimeout(()=>reject(Error('D1_FACTOR_CAPTURE_RANGE_TIMEOUT')),10000))]);
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
   });
   if(target.action==='panel-read')await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
   if(stockPreview)await area.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
   if(target.id==='iran-technical'){
    const plotted=await area.locator('.native-chart-host').evaluate(async el=>{
     const h=el.financialChart,chart=h.nativeWidget.activeChart(),main=h.datafeed.describe().main;
     const series=await chart.exportData({includeSeries:true}),last=series.data.at(-1),bar=main.bars.at(-1);
     return main.ohlc&&chart.chartType()===1&&last?.[0]===bar.time/1000&&
      [bar.open,bar.high,bar.low,bar.close].every((value,i)=>value===last[i+1])&&last.includes(bar.volume);
    });
    if(!plotted)throw Error('IRAN_EQUITY_OHLCV_MISMATCH');
    await area.locator('.ir-quote').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
   }
   if(target.action==='fund-flow'){
    await area.locator('.native-chart-host[data-ready=true]').first().waitFor({timeout:60000});
    await area.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
   }
   const screen=await page.screenshot({fullPage:false,type:'png',animations:'disabled'}),size=engine.pngSize(screen),id=target.id+'-mobile';
   if(captureReportMove)await page.mouse.up();
   images.push({id,target:target.id,...size,sha256:engine.sha(screen),data:screen.toString('base64')});manifest.changes.push({target:target.id,summary:change.summary,images:[id]});await page.close();if(captureContext!==context)await captureContext.close();console.log('Captured mobile area:',target.id);
  }
  if(sourceDigests.front!==fingerprint(front)||sourceDigests.backend!==fingerprint(backend))throw Error('SOURCE_CHANGED_DURING_CAPTURE');
  if(!working){if(source(front,plan.base.front).head!==a.head||source(backend,plan.base.backend).head!==b.head)throw Error('SOURCE_CHANGED_DURING_CAPTURE');}
  const bundle={manifest,images};engine.validate(bundle);await mkdir(path.dirname(out),{recursive:true,mode:0o700});await writeFile(out+'.tmp',JSON.stringify(bundle),{mode:0o600});await rename(out+'.tmp',out);console.log('Release bundle prepared:',out);return bundle;
 }finally{
  try {
   if(browser)await Promise.all(browser.contexts().map(c=>c.close().catch(()=>{})));
   await browser?.close();
  }finally{await session?.stop();await rm(out+'.tmp',{force:true});}
 }
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2);function value(flag,fallback){const i=args.indexOf(flag);return i<0?fallback:args[i+1];}
 capture({planFile:path.resolve(value('--plan',path.join(backend,'releases/next.json'))),out:path.resolve(value('--out',path.join(backend,'artifacts/release.json'))),working:args.includes('--preview'),build:!args.includes('--reuse-build')}).catch(e=>{console.error(String(e.message).split('\n')[0]);process.exitCode=1;});
}
