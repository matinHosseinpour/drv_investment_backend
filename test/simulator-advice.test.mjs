import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
const require=createRequire(import.meta.url),core=require('../engine/simulator.cjs'),{advise}=require('../engine/simulator-advice.cjs'),{openStore}=require('../tools/store.cjs'),policy=require('../engine/access.cjs'),{tehranDay}=require('../engine/live-origin.cjs');
const {SimulatorService,SimulatorController}=await import('../dist/simulator.js');
const folder=mkdtempSync(path.join(os.tmpdir(),'chart-advice-')),db=openStore(folder),now=Date.now(),today=tehranDay(new Date(now)),day=n=>new Date(Date.parse(today+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);let seq=0;
const quote=(value=3000,at=now)=>({error:false,quote:{value,timePrecision:'second',sourceDate:today,observedAt:new Date(at).toISOString(),retrievedAt:new Date(at).toISOString()}});
const prediction=(price=3300,lower=3200,upper=3400)=>({issueId:'issued',modelId:'V22',issuedAt:new Date(now-1000).toISOString(),originDate:today,sourceAsOfDate:day(-1),targetDate:day(1),price,lower,upper,calibrationSamples:100});
const request=(more={})=>({productId:'fine',unit:'ounce',quantity:'1',targetDate:day(1),...more});
function account(asset='gold',fee=10,spread=50){const user='advice-'+(++seq);db.prepare('INSERT INTO users(id,username,email,name,password,role,created_at,disabled) VALUES(?,?,?,?,?,?,?,?)').run(user,user,null,user,'not-a-login','user',new Date(now).toISOString(),0);const engine=new core.Simulator(db,asset);engine.create(user,{initialCash:asset==='usd'?'1000000000':'10000',feeBps:fee,spreadBps:spread,clientId:randomUUID()});return {user,engine};}
const count=()=>['sim_events','sim_lots','sim_quotes'].map(t=>db.prepare('SELECT count(*) n FROM '+t).get().n);
after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});
test('advice includes both fees/spreads and exact ledger rounding, without creating any order or quote',()=>{
 const {user,engine}=account(),before=count(),a=advise(engine,user,request(),quote(),prediction(),now);assert.deepEqual(count(),before);assert.equal(a.action,'buy');assert.equal(a.buy.cost,'3018.02');assert.equal(a.buy.netPnl.central,'262.19');assert.equal(a.buy.netPnl.lower,'162.79');assert.equal(a.currency,'USD');
 const q=engine.preview(user,{side:'buy',productId:'fine',unit:'ounce',quantity:'1'},quote(),null,now);assert.equal(q.total,a.buy.cost);const target=core.spotMicros(a.buy.breakEvenPrice),atoms=BigInt(q.fineAtoms),net=spot=>engine.price(atoms,spot,'sell',10,50).cash;assert.ok(net(target)>=BigInt(q.cashCents));assert.ok(net(target-1n)<BigInt(q.cashCents));
});
test('small gross rises do not become buy recommendations when round-trip costs or the historical band cross break-even',()=>{
 const {user,engine}=account();assert.equal(advise(engine,user,request(),quote(),prediction(3020,3010,3030),now).action,'wait');assert.equal(advise(engine,user,request(),quote(),prediction(3300,2900,3500),now).action,'wait');
 const biased=advise(engine,user,request(),quote(),prediction(2900,3200,3400),now);assert.equal(biased.status,'ready');assert.equal(biased.action,'wait','a biased band cannot override the negative central scenario');
 const poor=advise(engine,user,request({quantity:'100'}),quote(),prediction(),now);assert.equal(poor.reason,'INSUFFICIENT_CASH');assert.equal(poor.buy.available,false);
});
test('holding and selling compare future net proceeds with net sale now; original FIFO cost is a separate realized P&L',()=>{
 const {user,engine}=account(),q=engine.preview(user,{side:'buy',productId:'fine',unit:'ounce',quantity:'1'},quote(1000),null,now);engine.fill(user,{quoteId:q.id,clientId:randomUUID()},quote(1000),now);
 const all=request({all:true});delete all.quantity;const before=count(),up=advise(engine,user,all,quote(),prediction(),now),down=advise(engine,user,all,quote(),prediction(2700,2600,2800),now);
 assert.deepEqual(count(),before);assert.equal(up.action,'hold');assert.equal(down.action,'sell');assert.equal(down.holding.sellNow,'2982.01');assert.equal(down.holding.realizedPnlIfSold,'1976.00');assert.ok(Number(down.holding.holdAdvantage.upper)<0);
 const empty=account();assert.equal(advise(empty.engine,empty.user,request(),quote(),prediction(2700,2600,2800),now).reason,'INSUFFICIENT_POSITION');
});
test('gold purity/mithqal use the same atoms as trades; USD scenarios use whole rials with no currency mixing',()=>{
 const {user,engine}=account(),body=request({productId:'gold705',unit:'mithqal',quantity:'1.23456789'}),a=advise(engine,user,body,quote(),prediction(),now),q=engine.preview(user,{...body,side:'buy'},quote(),null,now);assert.equal(a.buy.cost,q.total);
 const u=account('usd'),usdBody={productId:'usd',unit:'dollar',quantity:'100',targetDate:day(1)},d=advise(u.engine,u.user,usdBody,quote(3000000),prediction(3300000,3200000,3400000),now);
 assert.equal(d.currency,'IRR');assert.equal(d.buy.cost,'301801500');assert.equal(d.buy.netPnl.central,'26220150');assert.ok(Object.values(d.buy.netPnl).every(v=>/^-?\d+$/.test(v)));assert.equal(new core.Simulator(db).wallet(u.user),null);
});
test('stale/future/missing input blocks advice; missing calibration is partial and never fabricated',()=>{
 const {user,engine}=account();for(const f of [null,{...prediction(),issuedAt:new Date(now+1).toISOString()},{...prediction(),originDate:day(1)},{...prediction(),targetDate:today}]){const a=advise(engine,user,request(),quote(),f,now);assert.equal(a.status,'unavailable');assert.equal(a.action,'wait');assert.equal(a.forecast,null);}
 assert.equal(advise(engine,user,request(),quote(3000,now-300001),prediction(),now).status,'unavailable');
 for(const f of [{...prediction(),lower:null},{...prediction(),calibrationSamples:29},{...prediction(),upper:NaN}]){const a=advise(engine,user,request(),quote(),f,now);assert.equal(a.status,'partial');assert.equal(a.action,'wait');assert.equal(a.buy.netPnl.lower,null);assert.notEqual(a.buy.netPnl.central,null);}
 assert.throws(()=>advise(engine,user,request({price:1}),quote(),prediction(),now),e=>e.code==='INVALID_FIELDS');
 assert.throws(()=>advise(engine,user,request({quantity:'1e2'}),quote(),prediction(),now),e=>e.code==='INVALID_DECIMAL');
});
test('service advice requires asset-specific simulator and forecast access, selects server-issued data, and freezes quote advice',()=>{
 const {user,engine}=account(),file=path.join(folder,'gold.json');writeFileSync(file,JSON.stringify({gold:[[day(-1),3000]],goldFlaggedDates:[]}));const snapshot={id:'advice-snapshot',dataset_path:file};db.prepare('INSERT INTO snapshots(id,dataset_path,created_at,status,summary) VALUES(?,?,?,?,?)').run(snapshot.id,file,new Date(now-100000).toISOString(),'complete','{}');
 db.prepare('INSERT INTO forecast_issues VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('server-issued','global',snapshot.id,'key',new Date(now-1000).toISOString(),today,new Date(now-1000).toISOString(),today,'V22','[]',0,'fingerprint',day(-1),3000,'{}','{}',new Date(now-1000).toISOString(),'live_output');
 db.prepare('INSERT INTO forecast_values VALUES(?,?,?,?,?,?,?,?,?,?)').run('server-issued',day(1),1,3300,3200,3400,100,today,today,null);
 const service=new SimulatorService({sql:db,get:k=>db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value},{cachedQuote:()=>quote(),cachedHistory:()=>null},{current:()=>snapshot}),person=grants=>({id:user,role:'user',access:{permissions:policy.normalize(grants)}}),reader=person(['gold.simulator.read','gold.forecast.read']),controller=new SimulatorController(service),req={user:reader,query:{},body:request()};
 const before=count(),a=controller.advice(req);assert.equal(a.forecast.issueId,'server-issued');assert.deepEqual(count(),before);assert.throws(()=>controller.preview(req),e=>e.getStatus()===403);
 for(const grants of [['gold.simulator.read'],['gold.forecast.read'],['usd.simulator.read','usd.forecast.read']])assert.throws(()=>controller.advice({...req,user:person(grants)}),e=>e.getStatus()===403);
 assert.throws(()=>controller.advice({...req,body:{...request(),forecast:{price:1}}}),e=>e.getStatus()===400);
 const trader=person(['gold.simulator.trade','gold.forecast.read']),q=service.preview(trader,{...request(),side:'buy'});assert.equal(q.advice.forecast.issueId,q.forecast.issueId);assert.equal(q.advice.buy.cost,q.total);const event=service.fill(trader,{quoteId:q.id,clientId:randomUUID()}).event;assert.ok(event.advice);const restricted=person(['gold.simulator.read']);assert.equal(service.detail(restricted,String(event.id)).advice,undefined);
});
