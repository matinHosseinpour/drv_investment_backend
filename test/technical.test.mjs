import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),dir=mkdtempSync(path.join(tmpdir(),'chart-technical-'));
process.env.STORAGE_DIR=dir;
const {Db}=await import('../dist/db.js'),{TechnicalService}=await import('../dist/technical.js'),{MarketsService}=await import('../dist/markets.js');
const health=require('../engine/data-health.cjs'),core=require('../engine/technical-core.cjs'),db=new Db();
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const rows=Array.from({length:100},(_,i)=>({date:new Date(Date.parse(today)-((100-i)*86400000)).toISOString().slice(0,10),close:100+i+Math.sin(i),open:100+i,high:103+i,low:97+i,ohlcValid:true}));
const dataset=path.join(dir,'snapshot.json');writeFileSync(dataset,JSON.stringify({gold:rows.map(r=>[r.date,r.close]),v22Inputs:{goldOhlc:rows.map(r=>[r.date,r.open,r.high,r.low,r.close])},coverage:{Y2:{rows:100,first:rows[0].date,last:rows.at(-1).date}}}));
db.sql.prepare('INSERT INTO snapshots VALUES(?,?,?,?,?,?)').run('test-snapshot',dataset,null,new Date().toISOString(),'ready','{}');
let active=db.sql.prepare('SELECT * FROM snapshots WHERE id=?').get('test-snapshot');
const histories=new Map(),quotes=new Map(),assets=['gold_world','usd','silver','copper'].map(id=>({id,name:id,unit:'test-unit',source:'test-provider',sourceUrl:'https://example.org/market'}));
const markets={catalogue:()=>assets,cachedHistory:id=>histories.get(id),cachedQuote:id=>quotes.get(id),operational:()=>({enabled:false,heartbeat:null,quoteIntervalMs:30000,historyIntervalMs:3600000,quotesRunning:false,historiesRunning:0})};
const service=new TechnicalService(db,markets,{current:()=>active},{status:()=>({status:'not_started'})});
const user=permissions=>({id:'scoped-user',role:'user',access:{permissions}});
after(()=>{db.onApplicationShutdown();rmSync(dir,{force:true,recursive:true});});
test('RSI uses full published closes while volume studies remain explicitly unavailable',()=>{
 const result=service.forUser(user(['gold.chart.read']),'gold','test-snapshot');
 assert.equal(result.coverage.validCandles,100);assert.equal(result.coverage.volumeObservations,0);
 assert.equal(result.rsi14.date,rows.at(-1).date);assert.ok(Math.abs(result.rsi14.value-core.rsi(rows.map(r=>r.close),14).at(-1))<1e-10);
 assert.equal(result.capabilities.find(c=>c.type==='ichimoku').status,'ready');
 assert.equal(result.capabilities.find(c=>c.type==='mfi').code,'MISSING_VOLUME');assert.equal(result.capabilities.length,34);
 assert.throws(()=>service.forUser(user(['usd.chart.read']),'gold'),e=>e.getStatus()===403);
 assert.throws(()=>service.forUser(user(['gold.chart.read']),'usd'),e=>e.getStatus()===403);
});
test('provider revisions stay coherent with snapshots and a live quote never invents OHLC or volume',()=>{
 const revised=rows.map((r,i)=>i===0?{...r,close:r.close+.5}:r);histories.set('gold_world',{rows:revised,retrievedAt:new Date().toISOString()});
 quotes.set('gold_world',{quote:{sourceDate:today,value:999,observedAt:new Date().toISOString()}});
 const result=service.series('gold','test-snapshot');assert.equal(result.rows[0].close,rows[0].close);assert.equal(result.coverage.revisedProviderBars,1);
 const live=result.rows.at(-1);assert.equal(live.date,today);assert.equal(live.provisional,true);assert.equal(live.ohlcValid,false);assert.equal(live.high,undefined);assert.equal(live.volume,undefined);assert.equal(result.rsi14.date,rows.at(-1).date);
 assert.equal(result.capabilities.find(c=>c.type==='ichimoku').status,'partial');assert.equal(result.capabilities.find(c=>c.type==='ichimoku').trailingValidObservations,0);
 quotes.clear();histories.clear();
});
test('genuine exchange volume enables OBV/VWMA without pretending a weighted mean is OHLC',()=>{
 histories.set('copper',{rows:rows.map(r=>({date:r.date,close:r.close,volumeKg:250})),retrievedAt:new Date().toISOString()});
 const result=service.series('copper');assert.equal(result.capabilities.find(c=>c.type==='obv').status,'ready');assert.equal(result.capabilities.find(c=>c.type==='vwma').status,'ready');assert.equal(result.capabilities.find(c=>c.type==='mfi').code,'MISSING_OHLC');assert.equal(result.coverage.validCandles,0);
});
test('monitoring scopes series, factor coverage, events and server internals to the caller',()=>{
 health.record(db.sql,{sourceId:'usd',phase:'history',status:'failed',code:'HTTP_403'});health.record(db.sql,{sourceId:'silver',phase:'history',status:'failed',code:'ETIMEDOUT'});health.record(db.sql,{sourceId:'DGS2',phase:'download',status:'failed',code:'HTTP_429'});
 const result=service.monitor(user(['usd.chart.read','monitor.read']));assert.deepEqual(result.series.map(s=>s.asset.id),['usd']);assert.deepEqual(result.checks.map(c=>c.source_id),['usd']);assert.deepEqual(result.events.map(c=>c.source_id),['usd']);assert.deepEqual(result.factors,[]);assert.equal(result.server,null);
 const admin=service.monitor({id:'admin-test',role:'admin'});assert.ok(admin.server.uptimeSeconds>0);assert.ok(admin.factors.length);assert.equal(JSON.stringify(admin).includes(dataset),false);assert.equal(JSON.stringify(admin).includes('dataset_path'),false);
});
test('invalid model snapshots do not take down monitoring and are recorded without private paths',()=>{
 const saved=active;active={...active,dataset_path:path.join(dir,'unavailable-private-file')};
 try{const result=service.monitor({id:'admin-test',role:'admin'});assert.ok(result.checks.some(c=>c.source_id==='model_snapshot'&&c.code==='INVALID_SNAPSHOT'));assert.deepEqual(result.factors,[]);assert.equal(JSON.stringify(result).includes('unavailable-private-file'),false);}finally{active=saved;}
});
test('sanitized ingestion records retain last success, count failures and report recovery',()=>{
 assert.equal(health.errorCode(Error('HTTP_403')),'HTTP_403');assert.equal(health.errorCode({cause:{code:'CERT_HAS_EXPIRED'}}),'CERT_HAS_EXPIRED');assert.equal(health.errorCode(Error('private-provider-response-body')),'PROVIDER_UNAVAILABLE');
 health.record(db.sql,{sourceId:'test-source',phase:'history',status:'ok',observedThrough:today,rows:100});health.record(db.sql,{sourceId:'test-source',phase:'history',status:'failed',code:'ETIMEDOUT'});
 let result=db.sql.prepare('SELECT * FROM ingestion_checks WHERE id=?').get('test-source:history');assert.equal(result.attempts,2);assert.equal(result.failures,1);assert.equal(result.observations,100);assert.ok(result.last_success_at);
 health.record(db.sql,{sourceId:'test-source',phase:'history',status:'ok'});result=db.sql.prepare('SELECT * FROM ingestion_checks WHERE id=?').get('test-source:history');assert.equal(result.code,null);assert.equal(result.failures,1);
});
test('disabled market scheduler still persists a readable heartbeat without making network calls',async()=>{
 const previous=process.env.NODE_ENV;process.env.NODE_ENV='test';const m=new MarketsService(db);try{await m.tick();assert.match(m.operational().heartbeat,/^\d{4}-\d{2}-\d{2}T/);assert.equal(m.operational().enabled,false);}finally{await m.onModuleDestroy();if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;}
});

test('a fallback provider quote is an observed close and cannot borrow another provider OHLC or volume',()=>{
 histories.set('usd',{rows:[{date:today,open:99,high:110,low:90,close:100,volume:20,ohlcValid:true,source:'test-provider'}],retrievedAt:new Date().toISOString()});
 try{quotes.set('usd',{quote:{sourceDate:today,value:105,source:'test-provider',observedAt:new Date().toISOString()}});assert.equal(service.series('usd').rows.at(-1).ohlcValid,true);quotes.set('usd',{quote:{sourceDate:today,value:105,source:'Alanchand',observedAt:new Date().toISOString()}});const live=service.series('usd').rows.at(-1);assert.equal(live.close,105);assert.equal(live.source,'Alanchand');assert.equal(live.ohlcValid,false);assert.equal(live.open,undefined);assert.equal(live.volume,undefined);assert.equal(live.provisional,true);}finally{histories.delete('usd');quotes.delete('usd');}
});
