import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import core from '../engine/gold-intraday.cjs';
import {MarketsController} from '../dist/markets.js';

const row=(openTime, fields={})=>({openTime,open:90,high:110,low:80,close:100,volume:0,tickVolume:10,isOpen:false,...fields});
const payload=(interval,bars)=>({symbol:'XAUUSD',interval,bars});
const now=Date.parse('2026-12-09T10:06:30Z');

test('Biquote preserves only closed, aligned and genuine price bars with unfilled gaps',async()=>{
 const good=[
  row('2026-12-09T10:05:00Z'),
  row('2026-12-09T10:02:00.000Z'),
 ];
 let requested;
 const data=new core.GoldIntraday(async url=>{
  requested=new URL(url);
  return payload('1m',[
   ...good,
   row('2026-12-09T10:05:00Z'),
   row('2026-12-09T10:04:00Z',{isOpen:true}),
   row('2026-12-09T10:03:00Z',{high:85}),
   row('2026-12-09T10:06:00Z'),
   row('2026-12-09T10:01:00Z',{tickVolume:0}),
   row('2026-12-09T10:01:01Z'),
   row('2026-11-31T10:00:00Z'),
  ]);
 },()=>now);
 const report=await data.history('1',true);
 assert.equal(requested.href,'https://biquote.io/api/XAUUSD/ohlc?interval=1m&limit=300');
 assert.equal(report.status,'ready');
 assert.equal(report.source,'Biquote');
 assert.equal(report.priceBasis,'indicative_mid');
 assert.deepEqual(report.bars,good.slice().reverse().map(({openTime,open,high,low,close})=>({time:Date.parse(openTime),open,high,low,close})));
});

test('hourly and minute histories have independent request windows and reject mismatched instruments',async()=>{
 const requests=[];
 const data=new core.GoldIntraday(async url=>{
  const parsed=new URL(url);
  requests.push(parsed.search);
  return parsed.searchParams.get('interval')==='1h'
   ?payload('1h',[row('2026-12-09T09:00:00Z')])
   :{...payload('1m',[row('2026-12-09T10:05:00Z')]),symbol:'XAGUSD'};
 },()=>now);
 const [minute,hour]=await Promise.all([data.history('1',true),data.history('60',true)]);
 assert.deepEqual(requests,['?interval=1m&limit=300','?interval=1h&limit=168']);
 assert.equal(minute.status,'unavailable');
 assert.deepEqual(minute.bars,[]);
 assert.equal(hour.status,'ready');
 assert.equal(hour.bars[0].time,Date.parse('2026-12-09T09:00:00Z'));
});

test('concurrent readers share a refresh and an outage preserves old bars without early retries',async()=>{
 let clock=now,calls=0;
 const data=new core.GoldIntraday(async()=>{
  calls++;
  if(calls===2)throw Error('HTTP_429');
  return payload('1m',[row(calls===1?'2026-12-09T10:05:00Z':'2026-12-09T10:06:00Z')]);
 },()=>clock);
 const [original,concurrent]=await Promise.all([data.history('1',true),data.history('1',true)]);
 assert.equal(calls,1);
 assert.deepEqual(original,concurrent);
 clock+=30_000;
 await data.history('1',true);
 await data.drain();
 const stale=await data.history('1',true);
 assert.equal(stale.status,'stale');
 assert.equal(stale.retrievedAt,original.retrievedAt);
 assert.deepEqual(stale.bars,original.bars);
 clock+=59_999;
 await data.history('1',true);
 assert.equal(calls,2);
 clock+=1;
 await data.history('1',true);
 await data.drain();
 const recovered=await data.history('1',true);
 assert.equal(recovered.status,'ready');
 assert.equal(recovered.bars[0].time,Date.parse('2026-12-09T10:06:00Z'));
});

test('a process restart serves the last valid window while Biquote refreshes and refuses an older window',async()=>{
 let clock=now,reply;
 const persisted=new Map();
 const cache={load:key=>persisted.get(key),save:(key,value)=>persisted.set(key,value)};
 const original=new core.GoldIntraday(async()=>payload('1m',[row('2026-12-09T10:05:00Z')]),()=>clock,cache);
 const first=await original.history('1',true);
 clock+=180_000;
 const restarted=new core.GoldIntraday(()=>new Promise(resolve=>{reply=resolve;}),()=>clock,cache);
 const stale=await restarted.history('1',true);
 assert.equal(stale.status,'stale');
 assert.deepEqual(stale.bars,first.bars);
 assert.equal(stale.retrievedAt,first.retrievedAt);

 reply(payload('1m',[row('2026-12-09T10:04:00Z')]));
 await restarted.drain();
 assert.deepEqual((await restarted.history('1',true)).bars,first.bars);
 assert.equal(persisted.get('1').retrievedAt,first.retrievedAt);
});

test('the chart endpoint demands gold access and accepts only its two exact resolution strings',async()=>{
 const calls=[];
 const controller=new MarketsController({goldIntradayHistory:async resolution=>{calls.push(resolution);return resolution}});
 const request=permissions=>({user:{role:'user',access:{permissions}}});
 await assert.rejects(controller.goldIntraday('1',request(['usd.chart.read'])),error=>error.getStatus()===403);
 for(const resolution of [undefined,1,'5','1h',['1','60']]){
  await assert.rejects(controller.goldIntraday(resolution,request(['gold.chart.read'])),error=>error.getStatus()===400);
 }
 assert.equal(await controller.goldIntraday('1',request(['gold.chart.read'])),'1');
 assert.equal(await controller.goldIntraday('60',request(['gold.chart.read'])),'60');
 assert.deepEqual(calls,['1','60']);
});
