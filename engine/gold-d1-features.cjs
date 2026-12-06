'use strict';

const {Engine} = require('./gold-models-engine.js');
const {addDays, addMonths, asof} = require('./gold-ridge-engine.js');
const {FEATURES} = require('./gold-d1.cjs');

// Reuse the published factor definitions and lag rules in the active market
// snapshot. Reconstruct the terms whose inputs differ from the 5-month model.
function reconstruct(dataset, {asOfDate, dailyOhlc, cpi}) {
 const data = {
  ...dataset,
  referenceDate: addDays(asOfDate, 1),
  series: {...dataset.series, CPIAUCNS: cpi},
  v22Inputs: {...dataset.v22Inputs, goldOhlc: [
   ...dailyOhlc,
   ...(dataset.v22Inputs?.goldOhlc || []),
  ]},
  policy: {...dataset.policy, h0: 23.06209763211177},
 };
 if (data.featureIds.join(' ') !== FEATURES.join(' ')) throw Error('INVALID_D1_FEATURE_ORDER');
 const engine = new Engine(data, {excludeFlagged: true});
 const histories = new Map(engine.history.map(row => [row.date, row]));
 const two = new Map(data.series.DGS2), ten = new Map(data.series.DGS10);
 const rho = 2 ** (-1 / 63);
 let memory = 0;
 const rows = [];
 for (const [date, price] of engine.gold) {
  if (date > asOfDate) break;
  const six = asof(engine.gold, addMonths(date, -6), 7);
  const h = six ? Math.max(0, 100 * Math.log(price / six.value) - data.policy.h0) : null;
  memory = h === null ? 0 : Math.max(h, rho * memory);
  const row = histories.get(date);
  if (!row) continue;
  const prior = addMonths(date, -3);
  const previousTwo = asof(data.series.DGS2, prior, 7);
  const pastYieldDate = previousTwo?.date;
  const previousTen = ten.get(pastYieldDate);
  const twelve = asof(engine.gold, addMonths(date, -12), 7);
  const real = asof(data.series.DFII10, addDays(date, -2), 10);
  const values = [...row.values];
  values[2] = previousTwo ? two.get(date) - previousTwo.value : null;
  values[3] = Number.isFinite(previousTen) ? values[1] - (previousTen - previousTwo.value) : null;
  values[8] = h;
  values[10] = h === null ? null : memory - h;
  values[16] = twelve && real ? Math.max(0, 100 * Math.log(price / twelve.value)) * Math.max(0, real.value) : null;
  if (values.every(Number.isFinite)) rows.push({date, values});
 }
 return rows;
}

module.exports = {reconstruct};
