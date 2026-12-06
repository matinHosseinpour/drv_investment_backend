'use strict';

const {BASELINE, CANDIDATE, FEATURES, calculate} = require('./gold-d1.cjs');
const {validDate} = require('./gold-ridge-engine.js');

const FILE = 'gold-d1.json';
const SCHEMA = 'gold_d1_archive_1';
const nyClose = new Intl.DateTimeFormat('sv-SE', {
 timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
 hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function build(input) {
 if (!Array.isArray(input.featureIds) || input.featureIds.join(' ') !== FEATURES.join(' ')) {
  throw Error('INVALID_D1_FEATURE_ORDER');
 }
 const records = calculate(input);
 if (!records.length) throw Error('NO_D1_FORECASTS');
 const prices = input.spotCloses.filter(row => row.date <= input.asOfDate &&
  Number.isFinite(row.price) && row.price > 0 &&
  ![0, 6].includes(new Date(row.date + 'T12:00:00Z').getUTCDay()))
  .sort((a, b) => a.date.localeCompare(b.date))
  .map(({date, price}) => ({date, value: price}));
 return {schemaVersion: SCHEMA, asOfDate: input.asOfDate, prices, records};
}

function chart(archive, now = new Date()) {
 if (!archive) return {status: 'unavailable', model: CANDIDATE, asOfDate: null, prices: [], records: []};
 if (archive.schemaVersion !== SCHEMA || !validDate(archive.asOfDate) ||
     !Array.isArray(archive.records) || !Array.isArray(archive.prices)) throw Error('INVALID_D1_ARCHIVE');
 const local = nyClose.format(now);
 const closed = date => local >= date + ' 16:00';
 const prices = archive.prices.filter(row => closed(row.date));
 const rows = archive.records.filter(row => closed(row.originDate) &&
  (row.actual === null ? row.originDate === archive.asOfDate && !closed(row.targetDate) : closed(row.targetDate)));
 const current = rows.find(row => row.actual === null);
 const stats = {count: 0, mae: null};
 let absoluteError = 0;
 for (const row of rows) {
  if (row.actual === null || row.appliedModel !== CANDIDATE) continue;
  absoluteError += Math.abs(row.actual - row.price);
  stats.count++;
 }
 if (stats.count) stats.mae = absoluteError / stats.count;
 return {
  status: current ? 'current' : rows.length ? 'archive' : 'unavailable',
  model: CANDIDATE,
  activeModel: current?.appliedModel ?? null,
  asOfDate: prices.at(-1)?.date ?? null,
  prices,
  errorSummary: stats,
  records: rows.map(({originDate, targetDate, actual, price, appliedModel}) => ({
   originDate, targetDate, actual, price, appliedModel: appliedModel === CANDIDATE ? CANDIDATE : BASELINE,
  })),
 };
}

module.exports = {FILE, build, chart};
