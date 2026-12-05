import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),core=require('../engine/simulator.cjs'),{openStore}=require('../tools/store.cjs'),policy=require('../engine/access.cjs');
const directory=mkdtempSync(path.join(os.tmpdir(),'chart-paper-'));process.env.STORAGE_DIR=directory;
const {SimulatorService}=await import('../dist/simulator.js');
const db=openStore(directory),engine=new core.Simulator(db),now=Date.now();let next=0;
const quote=(value=3000,at=now)=>({error:false,quote:{value,observedAt:new Date(at).toISOString(),retrievedAt:new Date(at).toISOString(),sourceDate:new Date(at+3.5*3600000).toISOString().slice(0,10),timePrecision:'second'}});
function wallet(feeBps=0,spreadBps=0){const user='paper-'+(++next);db.prepare('INSERT INTO users(id,username,email,name,password,role,created_at,disabled) VALUES(?,?,?,?,?,?,?,?)').run(user,user,null,user,'not-a-login-hash','user',new Date(now).toISOString(),0);engine.create(user,{initialCash:'10000',feeBps,spreadBps,clientId:randomUUID()});return user;}
function trade(user,side,quantity,spot=3000,extra={},at=now){const cached=quote(spot,at),q=engine.preview(user,{side,productId:'fine',unit:'ounce',quantity,...extra},cached,null,at);return engine.fill(user,{quoteId:q.id,clientId:randomUUID()},cached,at);}
const throws=(fn,code)=>assert.throws(fn,e=>e.code===code);
after(()=>{db.close();rmSync(directory,{recursive:true,force:true});});

test('one fine troy ounce is exactly 31.1034768g; USD cash books exact cents',()=>{
 const user=wallet(),filled=trade(user,'buy','1'),p=engine.portfolio(user,quote());assert.equal(typeof filled.id,'number');assert.equal(filled.total,'3000.00');assert.equal(filled.grossGrams,'31.103476800000');assert.equal(filled.fineGrams,'31.103476800000');assert.equal(p.wallet.cash,'7000.00');assert.equal(p.wallet.totalPnl,'0.00');assert.equal(p.positions[0].fineOunces,'1.000000000000');
});
test('grams and mithqal preserve selected purity, with conservative buy/sell cent rounding',()=>{
 const u=wallet();const g=trade(u,'buy','1',3110.34768,{productId:'gold18',unit:'gram'});assert.equal(g.total,'75.00');assert.equal(g.fineGrams,'0.750000000000');assert.equal(g.grossGrams,'1.000000000000');
 const m=trade(u,'buy','1',3110.34768,{productId:'gold705',unit:'mithqal'});assert.equal(m.total,'324.89');assert.equal(m.grossGrams,'4.608300000000');assert.equal(m.fineGrams,'3.248851500000');
 const sold=trade(u,'sell','0',3110.34768,{productId:'gold705',unit:'gram',all:true});assert.equal(sold.total,'324.88');assert.equal(sold.realizedPnl,'-0.01');assert.equal(engine.positions(engine.wallet(u)).filter(p=>p.productId==='gold705').length,0);
});
test('assumed commission and per-side spread are explicit and realized P&L includes both sides',()=>{
 const u=wallet(10,50),buy=trade(u,'buy','1'),sell=trade(u,'sell','1');assert.equal(buy.gross,'3015.00');assert.equal(buy.fee,'3.02');assert.equal(buy.total,'3018.02');assert.equal(sell.gross,'2985.00');assert.equal(sell.fee,'2.99');assert.equal(sell.total,'2982.01');assert.equal(sell.realizedPnl,'-36.01');const p=engine.portfolio(u,quote());assert.equal(p.wallet.totalPnl,'-36.01');assert.equal(p.wallet.realizedPnl,'-36.01');assert.equal(p.positions.length,0);
});
test('FIFO handles multiple intraday lots, partial sales, fees and a final exact sell-all',()=>{
 const u=wallet();const first=trade(u,'buy','1',1000),second=trade(u,'buy','1',2000),partial=trade(u,'sell','1.5',3000);assert.equal(partial.realizedPnl,'2500.00');assert.deepEqual(partial.allocations.map(a=>a.buyEvent),[first.id,second.id]);let p=engine.portfolio(u,quote());assert.equal(p.wallet.realizedPnl,'2500.00');assert.equal(p.positions[0].costBasis,'1000.00');assert.equal(p.positions[0].fineOunces,'0.500000000000');
 const last=trade(u,'sell','0',3000,{all:true,unit:'gram'});assert.equal(last.realizedPnl,'500.00');p=engine.portfolio(u,quote());assert.equal(p.wallet.cash,'13000.00');assert.equal(p.wallet.totalPnl,'3000.00');assert.equal(p.wallet.realizedPnl,'3000.00');assert.equal(p.wallet.costBasis,'0.00');
});
test('fractional lot allocations conserve every cent when all inventory is eventually sold',()=>{
 const u=wallet(17,9),buy=trade(u,'buy','3',2789.23,{unit:'gram'}),a=trade(u,'sell','1',3000,{unit:'gram'}),b=trade(u,'sell','1',3000,{unit:'gram'}),c=trade(u,'sell','0',3000,{unit:'mithqal',all:true});const allocated=[a,b,c].flatMap(e=>e.allocations).reduce((sum,a)=>sum+BigInt(a.costCents),0n);assert.equal(allocated,BigInt(buy.cashCents));assert.equal(engine.wallet(u).realized_cents,String([a,b,c].reduce((sum,e)=>sum+BigInt(e.realizedCents),0n)));assert.equal(engine.positions(engine.wallet(u)).length,0);
});
test('sub-cent orders cannot create cash by rounding or repeatedly selling dust',()=>{
 const u=wallet();trade(u,'buy','0.00000001');throws(()=>trade(u,'sell','0.00000001'),'ORDER_TOO_SMALL');assert.equal(engine.wallet(u).cash_cents,'999999');
});
test('duplicate submissions and retries after expiry never book another fill',()=>{
 const u=wallet(),q=engine.preview(u,{side:'buy',productId:'fine',unit:'ounce',quantity:'1'},quote(),null,now),body={quoteId:q.id,clientId:randomUUID()},one=engine.fill(u,body,quote(),now),again=engine.fill(u,{clientId:body.clientId,quoteId:q.id},null,now+99999999),other=engine.fill(u,{quoteId:q.id,clientId:randomUUID()},null,now+99999999);assert.equal(again.id,one.id);assert.equal(other.id,one.id);assert.equal(engine.wallet(u).cash_cents,'700000');throws(()=>engine.fill(u,{quoteId:'other',clientId:body.clientId},quote(),now),'IDEMPOTENCY_CONFLICT');
});
test('ownership, wallet revision, expiry, fresh data and unchanged prices are checked again at fill',()=>{
 const u=wallet(),outsider=wallet(),q=engine.preview(u,{side:'buy',productId:'fine',unit:'ounce',quantity:'1'},quote(),null,now),fill=()=>({quoteId:q.id,clientId:randomUUID()});throws(()=>engine.fill(outsider,fill(),quote(),now),'QUOTE_NOT_FOUND');throws(()=>engine.fill(u,fill(),quote(3001),now),'PRICE_CHANGED');throws(()=>engine.fill(u,fill(),quote(),now+46000),'QUOTE_EXPIRED');throws(()=>engine.fill(u,fill(),{...quote(),error:true},now),'QUOTE_FETCH_FAILED');engine.configure(u,{feeBps:0,spreadBps:0,revision:engine.wallet(u).revision});throws(()=>engine.fill(u,fill(),quote(),now),'WALLET_CHANGED');assert.equal(engine.wallet(u).cash_cents,'1000000');
});
test('orders cannot overdraft, short gold, forge fill prices or mix product inventories',()=>{
 const u=wallet();throws(()=>trade(u,'buy','4'),'INSUFFICIENT_CASH');throws(()=>trade(u,'sell','1'),'INSUFFICIENT_GOLD');trade(u,'buy','1');throws(()=>trade(u,'sell','1',3000,{productId:'gold18'}),'INSUFFICIENT_GOLD');throws(()=>engine.preview(u,{side:'buy',unit:'ounce',productId:'fine',quantity:'1',price:'1'},quote(),null,now),'INVALID_FIELDS');throws(()=>engine.preview(u,{side:'buy',unit:'ounce',productId:'fine',quantity:'-1'},quote(),null,now),'INVALID_DECIMAL');throws(()=>engine.preview(u,{side:'buy',unit:'ounce',productId:'fine',quantity:'1e2'},quote(),null,now),'INVALID_DECIMAL');
});
test('stale, day-only, unavailable and future timestamps cannot execute or create live equity marks',()=>{
 const u=wallet();trade(u,'buy','1');for(const cached of [null,quote(3000,now-300001),{...quote(),quote:{...quote().quote,retrievedAt:new Date(now-90001).toISOString()}},{...quote(),quote:{...quote().quote,timePrecision:'day'}},quote(3000,now+1)]){assert.equal(core.quoteState(cached,now).executable,false);assert.throws(()=>engine.preview(u,{side:'buy',unit:'ounce',productId:'fine',quantity:'1'},cached,null,now));engine.mark(u,cached,now);}assert.equal(db.prepare('SELECT count(*) n FROM sim_marks WHERE wallet_id=?').get(engine.wallet(u).id).n,0);assert.equal(engine.portfolio(u,quote(3000,now-400000),now).wallet.valuationStatus,'stale');
});
test('deposits and withdrawals are virtual cash flows, not profit; retries are idempotent',()=>{
 const u=wallet();trade(u,'buy','1',3000);const request={kind:'deposit',amount:'2500.12',clientId:randomUUID()};engine.funds(u,request);engine.funds(u,request);engine.funds(u,{kind:'withdraw',amount:'500',clientId:randomUUID()});const p=engine.portfolio(u,quote(3300));assert.equal(p.wallet.deposits,'12500.12');assert.equal(p.wallet.withdrawals,'500.00');assert.equal(p.wallet.totalPnl,'300.00');assert.equal(p.wallet.equity,'12300.12');throws(()=>engine.funds(u,{kind:'withdraw',amount:'99999',clientId:randomUUID()}),'INSUFFICIENT_CASH');
});
test('settled outcomes retain the issued forecast, exact close, direction and cost-adjusted counterfactual',()=>{
 const u=wallet(),forecast={issueId:'frozen-issue',price:3300,originGold:3000,targetDate:'2026-12-02'},q=engine.preview(u,{side:'buy',productId:'fine',unit:'ounce',quantity:'1'},quote(),forecast,now),fill=engine.fill(u,{quoteId:q.id,clientId:randomUUID()},quote(),now),row=db.prepare('SELECT * FROM sim_events WHERE id=?').get(fill.id);engine.settle(row,3600,'first-snapshot',new Date(now).toISOString());engine.settle(row,3500,'revised-snapshot',new Date(now+1000).toISOString());const actual=JSON.parse(db.prepare('SELECT payload FROM sim_evaluations WHERE event_id=?').get(fill.id).payload);assert.equal(actual.actual,3600);assert.equal(actual.actualSnapshotId,'first-snapshot');assert.equal(actual.directionCorrect,true);assert.ok(Math.abs(actual.absoluteErrorPct-100/12)<1e-10);assert.equal(actual.expectedScenarioPnl,'300.00');assert.equal(actual.actualScenarioPnl,'600.00');
});
test('simulator permissions are separate, dependency-safe and never silently added to existing analysts',()=>{
 assert.deepEqual(policy.normalize(['gold.simulator.trade']),['gold.chart.read','gold.simulator.read','gold.simulator.trade']);assert.deepEqual(policy.effective(['gold.simulator.trade'],['gold.chart.read']),[]);assert.ok(!policy.presets.find(p=>p.id==='analyst').permissions.includes('gold.simulator.trade'));assert.ok(policy.presets.find(p=>p.id==='simulator-trader').permissions.includes('gold.forecast.read'));assert.equal(policy.can({role:'user',access:{permissions:['gold.chart.read']}},'gold.simulator.read'),false);
});

const today=require('../engine/live-origin.cjs').tehranDay(),add=n=>new Date(Date.parse(today+'T12:00:00Z')+n*86400000).toISOString().slice(0,10),file=path.join(directory,'paper-snapshot.json');writeFileSync(file,JSON.stringify({gold:[[add(-2),3000],[add(-1),3600],[today,9000]],goldFlaggedDates:[]}));const snapshot={id:'paper-snapshot',dataset_path:file};db.prepare('INSERT INTO snapshots(id,dataset_path,created_at,status,summary) VALUES(?,?,?,?,?)').run(snapshot.id,file,new Date(now-100000).toISOString(),'complete','{}');const database={sql:db,get:key=>db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value,set:(key,value)=>db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key,value)},market={cachedQuote:()=>quote(),cachedHistory:()=>null},service=new SimulatorService(database,market,{current:()=>snapshot});
function issue(id,at,origin=add(-1),target=add(1),value=3300){db.prepare('INSERT INTO forecast_issues VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,'global',snapshot.id,'key',at,today,at,origin,'V22','[]',0,'fingerprint',origin,3000,'{}','{}',at,'live_output');db.prepare('INSERT INTO forecast_values VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,target,1,value,3000,3600,100,origin,origin,null);}
test('only already-issued live forecasts can be attached; clients cannot provide a prediction or past execution date',()=>{
 const u=wallet(),user={id:u,role:'user',access:{permissions:['gold.chart.read','gold.simulator.read','gold.simulator.trade','gold.forecast.read']}};issue('published',new Date(now-1000).toISOString());issue('future',new Date(now+3600000).toISOString(),today,add(1),9999);const summary=service.summary(user);assert.equal(summary.forecasts[0].issueId,'published');const q=service.preview(user,{side:'buy',productId:'fine',unit:'ounce',quantity:'1',targetDate:add(1)});assert.equal(q.forecast.price,3300);assert.equal(q.forecast.issueId,'published');assert.throws(()=>service.preview(user,{side:'buy',productId:'fine',unit:'ounce',quantity:'1',targetDate:add(-1)}),e=>e.getStatus()===400);assert.throws(()=>service.preview(user,{side:'buy',productId:'fine',unit:'ounce',quantity:'1',price:1}),e=>e.getStatus()===400);
});
test('server history is owner-scoped and forecast access revocation redacts every frozen prediction',()=>{
 const u=wallet(),v=wallet(),user={id:u,role:'user',access:{permissions:['gold.forecast.read']}},q=service.preview(user,{side:'buy',productId:'fine',unit:'ounce',quantity:'1',targetDate:add(1)}),filled=service.fill(user,{quoteId:q.id,clientId:randomUUID()}).event;assert.ok(service.detail(user,String(filled.id)).forecast);const restricted={id:u,role:'user',access:{permissions:[]}},detail=service.detail(restricted,String(filled.id));assert.equal(detail.forecast,undefined);assert.equal(detail.evaluation,undefined);assert.deepEqual(detail.prediction,[]);assert.equal(service.summary(restricted).accuracy,null);assert.throws(()=>service.detail({id:v,role:'admin'},String(filled.id)),e=>e.getStatus()===404);
});
test('today is never settled; missing exact target closes are not replaced with the next trading day',()=>{
 const u=wallet(),past=now-4*86400000;for(const targetDate of [today,add(-3)]){const f={issueId:'old-issued',price:3300,originGold:3000,targetDate},q=engine.preview(u,{side:'buy',productId:'fine',unit:'ounce',quantity:'0.1'},quote(3000,past),f,past);engine.fill(u,{quoteId:q.id,clientId:randomUUID()},quote(3000,past),past);}service.settledVersion='';service.settle();const items=service.events({id:u,role:'user',access:{permissions:['gold.forecast.read']}}).events.filter(e=>e.forecast);assert.equal(items.find(e=>e.forecast.targetDate===today).evaluation.status,'pending');assert.equal(items.find(e=>e.forecast.targetDate===add(-3)).evaluation.status,'missing_close');
});
test('new model issues never rewrite a fill, and repeated trades count once in accuracy',()=>{
 const u=wallet(),forecast={issueId:'same-issued-model',price:3300,originGold:3000,targetDate:add(-1),originDate:add(-2)},past=now-4*86400000;
 for(let i=0;i<2;i++){const q=engine.preview(u,{side:'buy',productId:'fine',unit:'ounce',quantity:'0.1'},quote(3000,past),forecast,past);engine.fill(u,{quoteId:q.id,clientId:randomUUID()},quote(3000,past),past);}
 service.settledVersion='';const user={id:u,role:'user',access:{permissions:['gold.forecast.read']}},summary=service.summary(user);assert.equal(summary.accuracy.evaluatedForecasts,1);assert.equal(summary.accuracy.directionSamples,1);assert.equal(summary.accuracy.directionSuccessPct,100);assert.ok(summary.events.filter(e=>e.kind==='buy').every(e=>e.forecast.price===3300));
});
test('flagged target closes remain unassessable rather than becoming false successes',()=>{
 const u=wallet(),past=now-4*86400000,q=engine.preview(u,{side:'buy',productId:'fine',unit:'ounce',quantity:'0.1'},quote(3000,past),{issueId:'flagged',price:3300,originGold:3000,targetDate:add(-1)},past);engine.fill(u,{quoteId:q.id,clientId:randomUUID()},quote(3000,past),past);
 const flaggedFile=path.join(directory,'flagged.json');writeFileSync(flaggedFile,JSON.stringify({gold:[[add(-1),3300]],goldFlaggedDates:[add(-1)]}));const flaggedService=new SimulatorService(database,market,{current:()=>({id:'flagged',dataset_path:flaggedFile})});flaggedService.settle();assert.equal(flaggedService.events({id:u,role:'admin'}).events[0].evaluation.status,'missing_close');
});
test('background preparation reuses a daily snapshot; trading and reading never start a fit',async()=>{
 let fits=0;const models={current:()=>snapshot,prepareHorizons:async()=>{fits++;await new Promise(r=>setTimeout(r,5));}},background=new SimulatorService(database,market,models);background.onApplicationBootstrap();await Promise.all([background.prepareForecast(),background.prepareForecast()]);assert.equal(fits,1);
 const u=wallet(),user={id:u,role:'admin'},preview=background.preview(user,{side:'buy',productId:'fine',unit:'ounce',quantity:'1'});background.fill(user,{quoteId:preview.id,clientId:randomUUID()});background.summary(user);background.funds(user,{kind:'deposit',amount:'1',clientId:randomUUID()});await background.prepareForecast();assert.equal(fits,1);await background.onModuleDestroy();
});
test('wallet balances, exact lots and ledger survive opening another database connection',()=>{
 const u=wallet(10,5);trade(u,'buy','0.12345678',3000,{productId:'bar9999',unit:'mithqal'});const reopened=openStore(directory);try{const nextEngine=new core.Simulator(reopened);assert.deepEqual(nextEngine.portfolio(u,quote()),engine.portfolio(u,quote()));assert.equal(reopened.prepare('SELECT COUNT(*) n FROM sim_events WHERE wallet_id=?').get(nextEngine.wallet(u).id).n,2);assert.deepEqual(reopened.prepare('PRAGMA foreign_key_check').all(),[]);}finally{reopened.close();}
});
