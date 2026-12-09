import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),core=require('../engine/simulator.cjs'),{openStore}=require('../tools/store.cjs'),policy=require('../engine/access.cjs');
const {SimulatorService,SimulatorController}=await import('../dist/simulator.js');
const dir=mkdtempSync(path.join(os.tmpdir(),'chart-currencies-')),db=openStore(dir),gold=new core.Simulator(db),usd=new core.Simulator(db,'usd'),now=Date.now();let seq=0;
const quote=(value=3000000)=>({error:false,quote:{value,sourceDate:day(0),timePrecision:'second',observedAt:new Date(now).toISOString(),retrievedAt:new Date(now).toISOString()}});
const day=(n)=>new Date(now+3.5*3600000+n*86400000).toISOString().slice(0,10);
function user(){const id='currency-'+(++seq);db.prepare('INSERT INTO users(id,username,email,name,password,role,created_at,disabled) VALUES(?,?,?,?,?,?,?,?)').run(id,id,null,id,'not-a-login','user',new Date(now).toISOString(),0);return id;}
function account(id=user(),feeBps=0,spreadBps=0){usd.create(id,{initialCash:'1000000000',feeBps,spreadBps,clientId:randomUUID()});return id;}
function trade(id,side,quantity,rate=3000000,extra={}){const q=usd.preview(id,{side,productId:'usd',unit:'dollar',quantity,...extra},quote(rate),null,now);return usd.fill(id,{quoteId:q.id,clientId:randomUUID()},quote(rate),now);}
const throws=(fn,code)=>assert.throws(fn,e=>e.code===code);
after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
test('dollar purchases, open profit and partial realized profit use whole IRR, gold stays USD',()=>{
 const id=account();gold.create(id,{initialCash:'10000',feeBps:0,spreadBps:0,clientId:randomUUID()});
 const buy=trade(id,'buy','100');assert.equal(buy.currency,'IRR');assert.equal(buy.total,'300000000');assert.equal(buy.fineGrams,null);
 let p=usd.portfolio(id,quote(3300000),now);assert.equal(p.wallet.cash,'700000000');assert.equal(p.positions[0].quantity,'100.00000000');assert.equal(p.wallet.totalPnl,'30000000');assert.equal(p.wallet.returnPct,3);
 assert.equal(trade(id,'sell','40',3300000).realizedPnl,'12000000');p=usd.portfolio(id,quote(3300000),now);assert.equal(p.wallet.realizedPnl,'12000000');assert.equal(p.wallet.unrealizedPnl,'18000000');assert.equal(p.wallet.equity,'1030000000');assert.equal(p.wallet.totalPnl,'30000000');
 usd.funds(id,{kind:'deposit',amount:'100000000',clientId:randomUUID()});usd.funds(id,{kind:'withdraw',amount:'50000000',clientId:randomUUID()});assert.equal(usd.portfolio(id,quote(3300000),now).wallet.totalPnl,'30000000');
 assert.equal(gold.wallet(id).cash_cents,'1000000');assert.equal(gold.portfolio(id,quote(3000),now).wallet.currency,'USD');assert.notEqual(usd.wallet(id).id,gold.wallet(id).id);
 throws(()=>usd.funds(id,{kind:'deposit',amount:'1.01',clientId:randomUUID()}),'INVALID_DECIMAL');
});
test('USD FIFO allocations conserve every rial including fees, fractional orders and sell-all',()=>{
 const id=account(undefined,10,50),buy=trade(id,'buy','100'),sell=trade(id,'sell','100');assert.equal(buy.total,'301801500');assert.equal(sell.total,'298201500');assert.equal(sell.realizedPnl,'-3600000');
 const other=account(undefined,17,9),first=trade(other,'buy','1.12345678',2789230),second=trade(other,'buy','2.3',3000000),a=trade(other,'sell','0.5',3300000),b=trade(other,'sell','2',3300000),c=trade(other,'sell','0',3300000,{all:true});
 const allocated=[a,b,c].flatMap(e=>e.allocations).reduce((sum,a)=>sum+BigInt(a.costCents),0n);assert.equal(allocated,BigInt(first.cashCents)+BigInt(second.cashCents));assert.equal(usd.positions(usd.wallet(other)).length,0);assert.equal(usd.portfolio(other,quote(3300000),now).wallet.totalPnl,String([a,b,c].reduce((n,e)=>n+BigInt(e.realizedCents),0n)));
 throws(()=>trade(other,'sell','1'),'INSUFFICIENT_ASSET');
});
test('cache conversion is exactly once from toman; a stale or changed USD quote cannot execute',()=>{
 const source=quote(300000),converted=core.rialQuote(source);assert.equal(source.quote.value,300000);assert.equal(converted.quote.value,3000000);assert.equal(converted.quote.sourceUnit,'IRT');assert.equal(core.quoteState(converted,now,'usd').unit,'IRR / USD');
 const id=account(),q=usd.preview(id,{side:'buy',productId:'usd',unit:'dollar',quantity:'10'},converted,null,now),body={quoteId:q.id,clientId:randomUUID()};throws(()=>usd.fill(id,body,quote(3000001),now),'PRICE_CHANGED');throws(()=>usd.fill(id,body,{...converted,error:true},now),'QUOTE_FETCH_FAILED');throws(()=>usd.fill(id,body,converted,now+46000),'QUOTE_EXPIRED');const one=usd.fill(id,body,converted,now);assert.equal(usd.fill(id,body,null,now+999999).id,one.id);assert.equal(usd.wallet(id).cash_cents,'970000000');
 throws(()=>usd.preview(id,{side:'buy',productId:'fine',unit:'ounce',quantity:'1'},converted,null,now),'INVALID_PRODUCT');
});
test('dollar fills retain the actual provider, even when it changes at the same price',()=>{
 const userId=account();
 const mainQuote=quote(300000);
 const fallbackQuote={...mainQuote,quote:{
  ...mainQuote.quote,
  source:'Alanchand',
  sourceUrl:'https://alanchand.com/currencies-price/usd',
 }};
 const preview=usd.preview(userId,{side:'buy',productId:'usd',unit:'dollar',quantity:'1'},core.rialQuote(mainQuote),null,now);
 assert.equal(preview.feed.source,'TGJU');
 assert.equal(preview.feed.sourceUrl,'https://www.tgju.org/profile/price_dollar_rl');
 const fill=usd.fill(userId,{quoteId:preview.id,clientId:randomUUID()},core.rialQuote(fallbackQuote),now);
 assert.equal(fill.feed.source,'TGJU');
 assert.equal(fill.executionFeed.source,'Alanchand');
 assert.equal(fill.executionFeed.sourceUrl,fallbackQuote.quote.sourceUrl);
 assert.equal(fill.executionFeed.value,3000000);
 assert.equal(fill.executionFeed.sourceValue,300000);
 assert.equal(fill.executionFeed.sourceUnit,'IRT');
 assert.equal(fill.executionFeed.conversionFactor,10);
 const stored=db.prepare('SELECT payload FROM sim_events WHERE id=?').get(fill.id);
 assert.deepEqual(JSON.parse(stored.payload).executionFeed,fill.executionFeed);
});
test('quotes and histories cannot cross an owner or asset boundary, even for the same login',()=>{
 const id=account(),other=account();gold.create(id,{initialCash:'10000',feeBps:0,spreadBps:0,clientId:randomUUID()});const q=usd.preview(id,{side:'buy',productId:'usd',unit:'dollar',quantity:'10'},quote(),null,now),body={quoteId:q.id,clientId:randomUUID()};throws(()=>gold.fill(id,body,quote(3000),now),'QUOTE_NOT_FOUND');throws(()=>usd.fill(other,body,quote(),now),'QUOTE_NOT_FOUND');
});
test('currency-specific permissions do not widen gold, analyst or custom roles',()=>{
 assert.deepEqual(policy.normalize(['usd.simulator.trade']),['usd.chart.read','usd.simulator.read','usd.simulator.trade']);assert.deepEqual(policy.effective(['usd.simulator.trade'],['usd.chart.read']),[]);assert.ok(!policy.presets.find(p=>p.id==='analyst').permissions.includes('usd.simulator.read'));
 const fake={summary:()=>true,create:()=>true,preview:()=>true,fill:()=>true,funds:()=>true,configure:()=>true,events:()=>true,detail:()=>true},controller=new SimulatorController(fake),req=(grants,asset='usd')=>({user:{role:'user',access:{permissions:policy.normalize(grants)}},query:{asset},body:{}});
 for(const name of ['summary','events','detail','create','preview','fill','funds','configure'])assert.throws(()=>controller[name](req(['gold.simulator.trade']),'1'),e=>e.getStatus()===403);
 assert.equal(controller.summary(req(['usd.simulator.read'])),true);assert.throws(()=>controller.create(req(['usd.simulator.read'])),e=>e.getStatus()===403);assert.equal(controller.create(req(['usd.simulator.trade'])),true);assert.throws(()=>controller.summary(req(['usd.simulator.trade'],'eur')),e=>e.getStatus()===400);
});
test('USD assessment freezes an issued USD forecast and uses exact USD close in IRR; revocation redacts it',()=>{
 const file=path.join(dir,'usd.json');writeFileSync(file,JSON.stringify({usd:[{date:day(-1),close:3600000},{date:day(0),close:9999999}]}));db.exec('CREATE TABLE usd_snapshots(id TEXT PRIMARY KEY,dataset_path TEXT,created_at TEXT);CREATE TABLE usd_issues(id TEXT PRIMARY KEY,scope TEXT,snapshot_id TEXT,selection_key TEXT,issued_at TEXT,issued_day TEXT,origin_date TEXT,payload TEXT);');db.prepare('INSERT INTO usd_snapshots VALUES(?,?,?)').run('usd-test',file,new Date(now).toISOString());db.prepare('INSERT INTO settings VALUES(?,?)').run('usd_active_snapshot','usd-test');
 const report={calculatedAtUTC:new Date(now-1000).toISOString(),fit:{maxTrainingTarget:day(-100)},originPrice:3000000,sourceAsOfDate:day(-1),records:[{date:day(1),predictions:{USD_V4:{price:3300000}}}]};db.prepare('INSERT INTO usd_issues VALUES(?,?,?,?,?,?,?,?)').run('usd-issued','global','usd-test','all',new Date(now-500).toISOString(),day(0),day(0),JSON.stringify(report));
 const service=new SimulatorService({sql:db,get:k=>db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value},{cachedQuote:id=>id==='usd'?quote(300000):quote(3000),cachedHistory:()=>null},{current:()=>null}),id=account(),u={id,role:'user',access:{permissions:policy.normalize(['usd.simulator.trade','usd.forecast.read'])}};
 const next=service.summary(u,'usd');assert.equal(next.feed.value,3000000);assert.equal(next.forecasts[0].issueId,'usd-issued');assert.equal(next.priceHistory.find(r=>r.date===day(-1)).value,3600000);
 const q=service.preview(u,{side:'buy',productId:'usd',unit:'dollar',quantity:'100',targetDate:day(1)},'usd'),filled=service.fill(u,{quoteId:q.id,clientId:randomUUID()},'usd').event;assert.equal(filled.forecast.originPrice,3000000);assert.equal(service.detail(u,String(filled.id),'usd').prediction[0].value,3300000);
 // A previously issued prediction, filled before its target, settles against that target's USD close.
 const past=now-4*86400000,frozen={issueId:'frozen-usd',originDate:day(-4),originPrice:3000000,targetDate:day(-1),price:3300000},oldQuote={...quote(),quote:{...quote().quote,observedAt:new Date(past).toISOString(),retrievedAt:new Date(past).toISOString()}},historical=usd.preview(id,{side:'buy',productId:'usd',unit:'dollar',quantity:'10'},oldQuote,frozen,past),event=usd.fill(id,{quoteId:historical.id,clientId:randomUUID()},oldQuote,past);service.settledVersion='';service.settle();const detail=service.detail(u,String(event.id),'usd');assert.equal(detail.evaluation.actual,3600000);assert.equal(detail.evaluation.expectedScenarioPnl,'3000000');assert.equal(detail.evaluation.actualScenarioPnl,'6000000');assert.equal(detail.evaluation.currency,'IRR');
 const restricted={...u,access:{permissions:policy.normalize(['usd.simulator.read','gold.forecast.read'])}};assert.equal(service.detail(restricted,String(event.id),'usd').forecast,undefined);assert.deepEqual(service.detail(restricted,String(event.id),'usd').prediction,[]);assert.equal(service.summary(restricted,'usd').accuracy,null);
});
test('legacy USD gold wallets migrate without rewriting ledger, lots, marks or foreign keys',()=>{
 const folder=mkdtempSync(path.join(os.tmpdir(),'chart-old-wallet-'));let store=openStore(folder);try{
 store.prepare('INSERT INTO users(id,username,email,name,password,role,created_at,disabled) VALUES(?,?,?,?,?,?,?,?)').run('legacy','legacy',null,'legacy','not-a-login','user',new Date(now).toISOString(),0);const e=new core.Simulator(store);e.create('legacy',{initialCash:'10000',feeBps:0,spreadBps:0,clientId:randomUUID()});const q=e.preview('legacy',{side:'buy',productId:'fine',unit:'ounce',quantity:'1'},quote(3000),null,now);e.fill('legacy',{quoteId:q.id,clientId:randomUUID()},quote(3000),now);e.mark('legacy',quote(3000),now);const before=JSON.stringify(store.prepare('SELECT * FROM sim_events').all()),wallet=e.wallet('legacy');
 store.pragma('foreign_keys=OFF');store.exec("CREATE TABLE old_wallets(id TEXT PRIMARY KEY,user_id TEXT NOT NULL UNIQUE REFERENCES users(id),currency TEXT NOT NULL CHECK(currency='USD'),cash_cents TEXT NOT NULL,deposits_cents TEXT NOT NULL,withdrawals_cents TEXT NOT NULL,realized_cents TEXT NOT NULL DEFAULT '0',fee_bps INTEGER NOT NULL,spread_bps INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL);INSERT INTO old_wallets SELECT id,user_id,currency,cash_cents,deposits_cents,withdrawals_cents,realized_cents,fee_bps,spread_bps,revision,created_at FROM sim_wallets;DROP TABLE sim_wallets;ALTER TABLE old_wallets RENAME TO sim_wallets;");store.close();store=openStore(folder);const current=new core.Simulator(store);assert.equal(current.wallet('legacy').id,wallet.id);assert.equal(current.wallet('legacy').cash_cents,'700000');assert.equal(current.portfolio('legacy',quote(3300),now).wallet.totalPnl,'300.00');assert.equal(JSON.stringify(store.prepare('SELECT * FROM sim_events').all()),before);assert.equal(store.prepare('SELECT count(*) n FROM sim_marks').get().n,1);assert.deepEqual(store.pragma('foreign_key_check'),[]);assert.equal(store.pragma('foreign_keys',{simple:true}),1);new core.Simulator(store,'usd').create('legacy',{initialCash:'1000000000',feeBps:0,spreadBps:0,clientId:randomUUID()});assert.equal(store.prepare('SELECT count(*) n FROM sim_wallets').get().n,2);
 }finally{store.close();rmSync(folder,{recursive:true,force:true});}
});
