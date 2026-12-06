import assert from 'node:assert/strict';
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
