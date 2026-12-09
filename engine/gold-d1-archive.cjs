'use strict';

const {BASELINE, CANDIDATE, FEATURES, REVISION, selection, calculate} = require('./gold-d1.cjs');
const factors = require('./gold-d1-factors.cjs');
const {addDays, validDate} = require('./gold-ridge-engine.js');

const FILE = 'gold-d1.json';
const SCHEMA = 'gold_d1_archive_1';
const nyClose = new Intl.DateTimeFormat('sv-SE', {
 timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
 hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

// Forecasting needs the completed origin, not a bar from the future target.
// The next weekday is a provisional date, not an asserted future observation.
// A genuinely observed next session supersedes that date (e.g. after a holiday).
function liveInput(input, now = new Date()) {
 if (!validDate(input.asOfDate)) throw Error('INVALID_D1_AS_OF');
 const local = nyClose.format(now);
 let scheduled = addDays(input.asOfDate, 1);
 while ([0, 6].includes(new Date(scheduled + 'T12:00:00Z').getUTCDay())) scheduled = addDays(scheduled, 1);
 const confirmed = input.nextSessionBasis !== 'scheduled' && input.nextSessionDate;
 const target = confirmed || scheduled;
 const valid = target > input.asOfDate && target <= addDays(input.asOfDate, 4) &&
  local >= input.asOfDate + ' 16:00' && local < target + ' 16:00';
 return {...input, nextSessionDate: valid ? target : null,
  nextSessionBasis: valid ? confirmed ? 'session_observed' : 'scheduled' : null};
}

function observedPrices(spotCloses, asOfDate) {
 return spotCloses.filter(row => validDate(row.date) && row.date <= asOfDate &&
  Number.isFinite(row.price) && row.price > 0 &&
  ![0, 6].includes(new Date(row.date + 'T12:00:00Z').getUTCDay()))
  .sort((a, b) => a.date.localeCompare(b.date))
  .map(({date, price}) => ({date, value: price}));
}

// Overlay published closes on a retained vintage without making them model inputs.
function settleArchive(archive, observations) {
 const byDate = new Map(archive.prices.map(row => [row.date, row]));
 for (const row of observations) {
  if (row.date > archive.asOfDate && !byDate.has(row.date)) byDate.set(row.date, row);
 }
 const prices = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
 const records = archive.records.map(row => {
  if (!row.issuedAt || row.actual !== null) return row;
  const close = prices.find(price => price.date > row.originDate);
  if (!close || close.date > addDays(row.originDate, 4)) return row;
  return {...row, targetDate: close.date, actual: close.value, ...(row.targetStatus ? {targetStatus: 'observed'} : {})};
 });
 if (archive.settlementOnly && prices.length === archive.prices.length &&
     records.every((row, i) => row === archive.records[i])) return archive;
 return {...archive, prices, records, settlementOnly: true};
}

function build(input,{includeFactors=true,readiness}={}) {
 if (!Array.isArray(input.featureIds) || input.featureIds.join(' ') !== FEATURES.join(' ')) {
  throw Error('INVALID_D1_FEATURE_ORDER');
 }
 const records = calculate(input, readiness);
 if (!records.length) throw Error('NO_D1_FORECASTS');
 const prices = observedPrices(input.spotCloses, input.asOfDate);
 const selected=selection(input.selectedFeatureIds);
 const observed=new Map(prices.map(r=>[r.date,r.value]));
 const candles=(input.spotCandles||[]).filter(r=>r.ohlcValid===true&&observed.get(r.date)===r.close&&
  [r.open,r.high,r.low,r.close].every(v=>Number.isFinite(v)&&v>0)&&r.high>=Math.max(r.open,r.close)&&r.low<=Math.min(r.open,r.close))
  .map(({date,open,high,low,close,sessionStart,sessionEnd,observedHours})=>({date,open,high,low,close,ohlcValid:true,sessionStart,sessionEnd,observedHours}));
 return {schemaVersion: SCHEMA, specificationRevision:REVISION, asOfDate: input.asOfDate, prices, candles, records,
  selection:selected,...(includeFactors?{factorSeries:factors.buildSeries(input)}:{})};
}

function chart(archive, now = new Date()) {
 if (!archive) return {status: 'unavailable', model: CANDIDATE, asOfDate: null, prices: [], candles:[], records: []};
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
  if (row.actual === null) continue;
  absoluteError += Math.abs(row.actual - row.price);
  stats.count++;
 }
 if (stats.count) stats.mae = absoluteError / stats.count;
 return {
  status: current ? 'current' : rows.length ? 'archive' : 'unavailable',
  model: archive.selection?.model||CANDIDATE,
  activeModel: current?.appliedModel ?? rows.at(-1)?.appliedModel ?? null,
  asOfDate: prices.at(-1)?.date ?? null,
  prices,
  candles:(archive.candles||[]).filter(row=>closed(row.date)),
  errorSummary: stats,
  specificationRevision:archive.specificationRevision||null,
  sourceId:archive.sourceId||null,
  researchStatus:'experimental_not_validated_for_production',
  records: rows.map(({originDate, targetDate, actual, price, appliedModel, targetStatus}) => ({
   originDate, targetDate, actual, price, appliedModel: appliedModel||BASELINE,
   ...(targetStatus ? {targetStatus} : {}),
  })),
 };
}

function factorContext(archive,ids,start,end,now=new Date()){
 const local=nyClose.format(now);
 return factors.context(archive,ids,start,end,date=>local>=date+' 16:00');
}
module.exports = {FILE, build, chart, factorContext, liveInput, observedPrices, settleArchive};
