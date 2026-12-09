import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import model from '../engine/gold-d1.cjs';
import archive from '../engine/gold-d1-archive.cjs';

const {BASELINE, CANDIDATE, FEATURES, forecastPrice, calculate} = model;
const close = (actual, expected, tolerance = 1e-8) =>
 assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≠ ${expected}`);

test('reproduces the June 26 worked example with the June, not the post-backtest, fit', () => {
 const featureVector = [
  4.09, 0.31, 0.25, -0.18, 407.439827381, -4.16827903715, -32.0744839504,
  -74.2002143769, 0, -2.35464839325, 8.41053300218, -1.74734517941, -153.604202574,
  0, 1, 58.497305844, 43.4060324677, 9.33384407495, 0.223755025607, 0.288206464559,
  6.66494547754, 33.92254199, 3.7400258401, -6.38807388575, 83.2701071864,
 ];
 const baseline = {
  intercept: -0.07443537810838285,
  slopes: [
   0.002786541243, -0.000109938978, -0.01190302934, 0.009427447844, 0.0002132124443,
   -5.016775140e-5, -0.0001701226116, 0.0001038182579, -0.002631685345, 0.001873766160,
   -0.001152982461, 0.0008892335620, 3.524132646e-5, -0.0007248667378, 0.01456862169,
   -7.794541808e-5, 0.0002498321757, 0.0002511269956, 0.003173147259, -0.0008852323222,
   -0.0001582849947, 9.736943149e-5, 0.0001513521690, -0.001903488416, 0.0001509592067,
  ],
 };
 const correction = {means: [-0.001538427818619], slopes: [0.054650294158323]};
 const output = forecastPrice(4071.69, featureVector, baseline, 0.054730954485260, correction);
 close(output.baselinePrice, 4073.61263256, 1e-6);
 close(output.price, 4073.73790370, 1e-6);
 close(output.correctionReturn, 0.003075138295014, 1e-12);
 assert.equal(output.appliedModel, CANDIDATE);
 assert.equal(forecastPrice(4071.69, featureVector, baseline, correction.means[0], correction).correctionReturn, 0);
 const fallback = forecastPrice(4071.69, featureVector, baseline, null, correction);
 assert.equal(fallback.price, output.baselinePrice);
 assert.equal(fallback.appliedModel, BASELINE);
});

function sample() {
 const dates = [];
 for (let day = Date.UTC(2018, 0, 1); dates.length < 1100; day += 86400000) {
  const date = new Date(day);
  if (date.getUTCDay() % 6) dates.push(date.toISOString().slice(0, 10));
 }
 const spotCloses = dates.map((date, i) => ({date, price: 1800 + i / 2 + 5 * Math.sin(i / 10)}));
 const featureRows = dates.map((date, i) => ({date, values: FEATURES.map((_, j) => Math.cos(i * (j + 1) / 17))}));
 const venues = spotCloses.map(({date, price}, i) => ({
  date, iglnClose: price / 60, iglnVolume: 100, londonSpot: price, shanghaiClose: price * 7 / 31.1034768,
  shanghaiSpot: price, cnyPerUsd: 7, gcClose: price * Math.exp(Math.sin(i / 13) / 100), gcVolume: 100,
 }));
 return {featureIds: FEATURES, featureRows, spotCloses, venues, eligibleDates: dates, asOfDate: dates.at(-1)};
}

test('freezes historical fits by origin month and falls back when a venue is missing', () => {
 const input = sample();
 const records = calculate(input);
 const first = records[0];
 assert.ok(first.trainingCount >= 750);
 assert.equal(first.appliedModel, BASELINE);
 assert.ok(records.some(row => row.appliedModel === CANDIDATE));
 for (const row of records) {
  assert.ok(row.maxTrainingTarget < row.trainingCutoff);
  assert.ok(!row.maxResidualTarget || row.maxResidualTarget < row.trainingCutoff);
  assert.ok(row.featureDate < row.originDate);
  assert.ok(row.targetDate > row.originDate);
 }
 const original = records.at(-1);
 const replayInput = {...input, asOfDate: original.originDate, nextSessionDate: original.targetDate};
 const replay = calculate(replayInput).at(-1);
 assert.deepEqual(replay, {...original, actual: null});
 const missingShanghai = replayInput.venues.map(row => row.date === replay.originDate ? {...row, shanghaiClose: null} : row);
 const fallback = calculate({...replayInput, venues: missingShanghai}).at(-1);
 assert.equal(fallback.appliedModel, BASELINE);
 assert.equal(fallback.price, replay.baselinePrice);
});

test('public projection fences unresolved targets by New York close and hides training inputs', () => {
 const input = sample();
 input.asOfDate = input.eligibleDates.at(-2);
 input.nextSessionDate = input.eligibleDates.at(-1);
 const stored = archive.build(input);
 const origin = input.asOfDate, target = input.nextSessionDate;
 // This fixture ends in March during US daylight saving time.
 assert.equal(archive.chart(stored, new Date(origin + 'T19:59:59Z')).status, 'archive');
 const active = archive.chart(stored, new Date(origin + 'T20:00:00Z'));
 assert.equal(active.status, 'current');
 assert.equal(active.records.at(-1).actual, null);
 assert.deepEqual(Object.keys(active.records.at(-1)).sort(), ['actual','appliedModel','originDate','price','targetDate']);
 assert.equal(active.prices.at(-1).date, origin);
 const expired = archive.chart(stored, new Date(target + 'T20:00:00Z'));
 assert.equal(expired.status, 'archive');
 assert.ok(expired.records.every(row => row.actual !== null));
 assert.equal(archive.chart(null).status, 'unavailable');
 assert.throws(() => archive.build({...input, featureIds: [...FEATURES].reverse()}), /INVALID_D1_FEATURE_ORDER/);
});

test('online forecast coverage can extend beyond the historical training mask', () => {
 const input = sample();
 const hiddenOrigin = input.eligibleDates.at(-2);
 const filtered = {...input, eligibleDates: input.eligibleDates.filter(date => date !== hiddenOrigin)};
 const matched = calculate(filtered);
 assert.ok(matched.every(row => row.originDate !== hiddenOrigin));
 const extended = calculate({...filtered, forecastAll:true});
 assert.equal(extended.at(-1).originDate, hiddenOrigin);
 assert.equal(extended.at(-1).trainingCount, matched.at(-1).trainingCount);
 assert.equal(extended.at(-1).residualCount, matched.at(-1).residualCount);
});

test('NY candles are presentation observations, fence at their actual close, and never change issued model results',()=>{
 const input=sample(),origin=input.spotCloses.at(-2),last=input.spotCloses.at(-1),price=origin.price;
 const candle={date:origin.date,open:price-2,high:price+3,low:price-4,close:price,ohlcValid:true};
 const plain=archive.build(input),withBars=archive.build({...input,spotCandles:[candle,{...candle,date:last.date,close:last.price,high:last.price+3},{...candle,date:input.spotCloses[20].date,close:0}]});
 assert.deepEqual(withBars.records,plain.records);
 assert.equal(withBars.candles.length,2);
 const visible=archive.chart(withBars,new Date(origin.date+'T20:00:00Z'));
 assert.deepEqual(visible.candles.map(r=>r.date),[origin.date]);
 assert.equal(visible.candles[0].close,visible.prices.at(-1).value);
 assert.deepEqual(archive.chart(plain).candles,[]);
});

test('London–COMEX follows the exact joint-day median, smoothing and lag, including missing Shanghai days',()=>{
 const input=sample();input.venues=input.venues.slice(0,160).map((v,i)=>({...v,iglnClose:v.iglnClose*(1+0.002*Math.sin(i/9)),...(i===105?{shanghaiClose:null}:{})}));
 const spots=new Map(input.spotCloses.map(r=>[r.date,r.price]));
 const {signals,series}=model.crossMarketSeries(input.venues,spots),joint=[];
 const median=values=>{const a=[...values].sort((a,b)=>a-b);return a.length%2?a[(a.length-1)/2]:(a[a.length/2-1]+a[a.length/2])/2;};
 for(let i=45;i<input.venues.length;i++){
  const v=input.venues[i];if(v.shanghaiClose===null)continue;
  const prior=input.venues.slice(Math.max(0,i-60),i).map(r=>r.iglnClose/r.londonSpot);
  const london=100*Math.log((v.iglnClose/v.londonSpot)/median(prior));
  joint.push({date:v.date,spread:london-100*Math.log(v.gcClose/spots.get(v.date))});
 }
 for(let k=27;k<joint.length;k++){
  const expected=[5,6,7].reduce((sum,lag)=>{const j=k-lag;return sum+joint[j].spread-median(joint.slice(j-20,j).map(r=>r.spread));},0)/3;
  close(signals.get(joint[k].date).value,expected,1e-10);
  assert.equal(signals.get(joint[k].date).gridComplete,k>=74);
 }
 assert.ok(!signals.has(input.venues[105].date));
 assert.equal(series.PHILC.find(r=>r[0]===input.venues[105].date)[1],null);
 const cutoff=input.venues[130].date,earlier=model.crossMarket(input.venues.filter(v=>v.date<=cutoff),spots);
 assert.deepEqual([...signals].filter(([date])=>date<=cutoff),[...earlier]);
});

test('custom daily subsets are actually refitted, keep the same training cohort and do not reuse the five-month coefficients',()=>{
 const input=sample(),all=calculate(input),only=calculate({...input,selectedFeatureIds:['Y2']}),row=only.at(-1);
 const training=[];
 for(let i=1;i<input.spotCloses.length-1;i++){
  const origin=input.spotCloses[i],target=input.spotCloses[i+1];
  if(target.date>=row.trainingCutoff)break;
  training.push({x:input.featureRows[i-1].values[0],y:100*Math.log(target.price/origin.price)});
 }
 const mean=key=>training.reduce((s,r)=>s+r[key],0)/training.length,mx=mean('x'),my=mean('y');
 const variance=training.reduce((s,r)=>s+(r.x-mx)**2,0)/training.length;
 const covariance=training.reduce((s,r)=>s+(r.x-mx)*(r.y-my),0)/training.length;
 const x=input.featureRows.find(r=>r.date===row.featureDate).values[0];
 close(row.price,row.originGold*Math.exp((my+covariance/(variance*5)*(x-mx))/100),1e-8);
 assert.equal(row.trainingCount,all.at(-1).trainingCount);
 assert.match(row.appliedModel,/^CUSTOM-D1-/);
 const baseline=calculate({...input,selectedFeatureIds:FEATURES}).at(-1);
 close(baseline.price,all.at(-1).baselinePrice);
 assert.equal(baseline.appliedModel,BASELINE);
 assert.throws(()=>calculate({...input,selectedFeatureIds:['DXY']}),/INVALID_D1_FACTORS/);
});

test('all daily factors and raw sources are available as permission-scoped chart data with honest gaps',()=>{
 const input=sample(),stored=archive.build(input);stored.sourceId='a'.repeat(64);
 const context=archive.factorContext(stored,['PHILC','BS','BL','BC','SGED1','IGLN','GCNY','FXECB','A'],input.spotCloses[0].date,input.asOfDate,new Date('2030-01-01T00:00:00Z'));
 assert.equal(context.snapshotId,stored.sourceId);
 assert.equal(context.series.length,9);
 assert.ok(context.series.find(s=>s.id==='PHILC').points.some(p=>p[1]===null));
 assert.ok(context.series.every(s=>s.points.every(p=>p[0]<=input.asOfDate)));
 assert.ok(context.series.find(s=>s.id==='PHILC').inFormula);
 assert.equal(context.series.find(s=>s.id==='IGLN').inFormula,false);
 assert.match(context.series.find(s=>s.id==='A').description,/CPIAUCSL/);
 assert.doesNotMatch(context.series.find(s=>s.id==='A').description,/CPIAUCNS/);
 const publicData=archive.chart(stored,new Date('2030-01-01T00:00:00Z'));
 assert.ok(!('factorSeries' in publicData)&&!('selection' in publicData));
 assert.throws(()=>archive.factorContext(stored,['notreal'],'2000-01-01','2030-01-01'),/INVALID_D1_FACTORS/);
});

test('issues the next scheduled close from a completed origin without requiring future prices or bars',()=>{
 const input={asOfDate:'2026-12-04',nextSessionDate:null};
 const weekend=archive.liveInput(input,new Date('2026-12-05T12:00:00Z'));
 assert.equal(weekend.nextSessionDate,'2026-12-07');
 assert.equal(weekend.nextSessionBasis,'scheduled');
 assert.equal(archive.liveInput(input,new Date('2026-12-04T20:59:59Z')).nextSessionDate,null);
 assert.equal(archive.liveInput(input,new Date('2026-12-07T21:00:00Z')).nextSessionDate,null);
 const holiday=archive.liveInput({...input,nextSessionDate:'2026-12-08'},new Date('2026-12-08T15:00:00Z'));
 assert.equal(holiday.nextSessionDate,'2026-12-08');
 assert.equal(holiday.nextSessionBasis,'session_observed');
 assert.equal(archive.liveInput(input,new Date('2026-12-09T15:00:00Z')).nextSessionDate,null,'stale prices must not create another future origin');
});

test('each target replays exactly from its own past, including after future prices and factors change',()=>{
 const input=sample(),rows=calculate(input);
 for(const original of [rows.at(-25),rows.at(-2),rows.at(-1)]){
  const replay=calculate({...input,asOfDate:original.originDate,nextSessionDate:original.targetDate}).at(-1);
  assert.deepEqual(replay,{...original,actual:null});
  const changed=calculate({...input,
   featureRows:input.featureRows.map(r=>r.date>=original.originDate?{...r,values:r.values.map(x=>x+1000)}:r),
   spotCloses:input.spotCloses.map(r=>r.date>=original.targetDate?{...r,price:r.price*2}:r),
   venues:input.venues.map(r=>r.date>original.originDate?{...r,gcClose:r.gcClose*5}:r),
  }).find(r=>r.originDate===original.originDate);
  assert.equal(changed.price,original.price);
  assert.equal(changed.baselineReturn,original.baselineReturn);
  assert.equal(changed.correctionReturn,original.correctionReturn);
  assert.equal(changed.featureDate,original.featureDate);
 }
});

test('a calendar correction preserves the issued forecast when the actual next close follows a holiday',()=>{
 const input=sample(),lastFriday=calculate(input).filter(r=>new Date(r.originDate+'T12:00:00Z').getUTCDay()===5).at(-1);
 const tuesday=new Date(Date.parse(lastFriday.originDate+'T12:00:00Z')+4*86400000).toISOString().slice(0,10);
 const issued={...lastFriday,actual:null,issuedAt:lastFriday.originDate+'T21:00:00Z',targetStatus:'scheduled'};
 const replay=calculate({...input,asOfDate:tuesday,
  spotCloses:[...input.spotCloses.filter(r=>r.date<=lastFriday.originDate),{date:tuesday,price:4100}],
  issued:[{...issued,targetDate:tuesday,price:issued.price+10},issued],
 }).at(-1);
 assert.equal(replay.targetDate,tuesday);
 assert.equal(replay.actual,4100);
 assert.equal(replay.price,issued.price);
 assert.equal(replay.issuedAt,issued.issuedAt);
 assert.equal(replay.targetStatus,'observed');
});

test('observed closes settle issued D1 forecasts even when factors cannot be used for training', t => {
 const input = sample();
 const origin = input.spotCloses.at(-32), target = input.spotCloses.at(-31);
 const issuanceInput = {...input, asOfDate: origin.date, nextSessionDate: target.date, nextSessionBasis: 'scheduled'};
 const issuedArchive = archive.build(issuanceInput);
 const sourceId = 'a'.repeat(64);
 const issued = issuedArchive.records.at(-1);
 issued.issuedAt = origin.date + 'T21:00:00Z';
 assert.equal(issued.originDate, origin.date);
 assert.equal(issued.actual, null);
 const settled = {...issued, actual: target.price, targetStatus: 'observed'};

 const cutoff = new Date(Date.parse(origin.date) - 8 * 86400000).toISOString().slice(0, 10);
 const missingRows = input.featureRows.map(row => row.date >= cutoff && row.date < origin.date
  ? {...row, values: [null, ...row.values.slice(1)]} : row);
 for (const reduced of [
  {...input, featureRows: missingRows},
  {...input, eligibleDates: input.eligibleDates.filter(date => date !== origin.date)},
 ]) {
  const replay = calculate({...reduced, issued: [issued]});
  assert.deepEqual(replay.find(row => row.originDate === origin.date), settled);
  assert.ok(replay.some(row => row.trainingCutoff > issued.trainingCutoff));
  assert.deepEqual(replay.filter(row => row.originDate !== origin.date), calculate(reduced));
 }
 assert.deepEqual(calculate({...input, featureRows: [], issued: [issued]}), [settled]);
 const pending = calculate({...issuanceInput, featureRows: [], nextSessionDate: null, issued: [issued]});
 assert.deepEqual(pending, [issued]);

 const dir = mkdtempSync(path.join(tmpdir(), 'chart-d1-settlement-'));
 t.after(() => rmSync(dir, {recursive: true, force: true}));
 const online = path.join(dir, 'gold-d1-online');
 const snapshot = path.join(dir, 'snapshot.json');
 const collector = path.join(dir, 'fixture-collector');
 mkdirSync(online);
 writeFileSync(snapshot, JSON.stringify({series: {}}));
 writeFileSync(collector, '#!/bin/sh\nexit 0\n', {mode: 0o700});
 const initial = {...issuedArchive, sourceId, profile: 'online_reconstruction'};
 const archiveFile = path.join(dir, archive.FILE);
 const inputFile = path.join(online, 'input-' + sourceId + '.json');
 const observations = path.join(online, 'observations.json');
 const pinned = JSON.stringify({...issuanceInput, sourceId});
 writeFileSync(archiveFile, JSON.stringify(initial));
 writeFileSync(inputFile, pinned);
 const update = {
  ...input, asOfDate: target.date, venues: [], sources: {}, cpi: [], dailyOhlc: [],
  spotCloses: [{date: origin.date, price: origin.price + 100}, target],
 };
 writeFileSync(observations, JSON.stringify(update));
 const refresh = fileURLToPath(new URL('../tools/refresh-gold-d1.cjs', import.meta.url));
 execFileSync(process.execPath, [refresh, snapshot, dir, collector]);
 const readArchive = () => JSON.parse(readFileSync(archiveFile, 'utf8'));
 const replayed = readArchive();
 assert.ok(initial.records.length > 1);
 assert.deepEqual(replayed.records, [...initial.records.slice(0, -1), settled]);
 assert.deepEqual(replayed.prices, [...initial.prices, {date: target.date, value: target.price}]);
 assert.deepEqual(replayed.factorSeries, initial.factorSeries);
 assert.deepEqual(replayed.candles, initial.candles);
 assert.equal(replayed.sourceId, sourceId);
 assert.equal(replayed.asOfDate, initial.asOfDate);
 assert.equal(readFileSync(inputFile, 'utf8'), pinned);
 assert.equal(archive.chart(replayed, new Date(target.date + 'T22:00:00Z')).records.at(-1).actual, target.price);
 const condition = () => JSON.parse(readFileSync(path.join(online, 'status.json'), 'utf8')).condition;
 assert.equal(condition(), 'macro_unavailable');
 writeFileSync(observations, JSON.stringify({...update, cpi: [['2021-12-01', 100]],
  sources: {cpi: {error: 'source_unavailable'}}}));
 execFileSync(process.execPath, [refresh, snapshot, dir, collector]);
 assert.deepEqual(readArchive(), replayed);
 assert.equal(condition(), 'macro_unavailable');

 // Supply reconstructed synthetic features to isolate the publication gate.
 const fixture = path.join(dir, 'reconstructed.cjs');
 const featuresModule = fileURLToPath(new URL('../engine/gold-d1-features.cjs', import.meta.url));
 writeFileSync(fixture, 'require(' + JSON.stringify(featuresModule) + ').reconstruct = (_, input) => input.dailyOhlc;');
 const rebuild = rows => {
  writeFileSync(observations, JSON.stringify({
   ...update, cpi: [['2021-12-01', 100]], dailyOhlc: rows,
   spotCloses: input.spotCloses.filter(row => row.date <= target.date),
  }));
  execFileSync(process.execPath, ['--require', fixture, refresh, snapshot, dir, collector]);
 };
 rebuild(missingRows.filter(row => row.date < origin.date));
 assert.equal(condition(), 'insufficient_training');
 assert.deepEqual(readArchive(), replayed);
 const priorOrigin = initial.records.at(-25).originDate;
 const priorCutoff = new Date(Date.parse(priorOrigin) - 8 * 86400000).toISOString().slice(0, 10);
 rebuild(input.featureRows.filter(row => row.date < priorCutoff || row.date >= priorOrigin));
 assert.equal(condition(), 'insufficient_training');
 assert.deepEqual(readArchive(), replayed);
 rebuild(input.featureRows);
 const recovered = readArchive();
 assert.equal(condition(), 'ready');
 assert.notEqual(recovered.sourceId, sourceId);
 assert.ok(!recovered.settlementOnly);
 assert.deepEqual(recovered.records.find(row => row.originDate === origin.date), settled);
 assert.equal(readFileSync(inputFile, 'utf8'), pinned);
});
