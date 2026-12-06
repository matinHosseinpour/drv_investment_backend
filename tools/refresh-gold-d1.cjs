'use strict';

const {createHash, randomUUID} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} = require('node:fs');
const path = require('node:path');
const {build, FILE} = require('../engine/gold-d1-archive.cjs');
const {CANDIDATE, FEATURES} = require('../engine/gold-d1.cjs');
const {reconstruct} = require('../engine/gold-d1-features.cjs');

function read(file, fallback) {
 try { return JSON.parse(readFileSync(file, 'utf8')); }
 catch (error) {
  if (error.code === 'ENOENT') return fallback;
  throw error;
 }
}

function write(file, value) {
 const temporary = file + '.' + randomUUID() + '.tmp';
 try {
  writeFileSync(temporary, JSON.stringify(value), {flag: 'wx', mode: 0o600});
  renameSync(temporary, file);
 } finally { rmSync(temporary, {force: true}); }
}

function main(snapshot, output, python) {
 const directory = path.join(output, 'gold-d1-online');
 const statusFile = path.join(directory, 'status.json');
 const dataset = read(snapshot);
 mkdirSync(directory, {recursive: true, mode: 0o700});
 const shanghai = path.join(directory, 'shanghai.json');
 write(shanghai, dataset.series.SGE_Au9999 || []);
 execFileSync(python, [path.join(__dirname, '../collector/gold_d1_online.py'), '--directory', directory, '--shanghai', shanghai],
  {stdio: ['ignore', 'pipe', 'pipe'], timeout: 240_000});
 const input = read(path.join(directory, 'observations.json'));
 const {asOfDate, spotCloses, eligibleDates, sources, dailyOhlc, cpi, venues, nextSessionDate} = input;
 const previous = read(statusFile, {});
 const archive = read(path.join(output, FILE), null);
 const status = {
  checkedAt: new Date().toISOString(),
  asOfDate,
  observations: spotCloses.length,
  eligible: eligibleDates.length,
  sources,
  condition: !asOfDate ? 'spot_unavailable' : eligibleDates.length < 750 ? 'collecting_history' : !cpi.length ? 'macro_unavailable' : 'calculating',
 };
 if (status.condition !== 'calculating') {
  write(statusFile, status);
  return status;
 }
 const featureRows = reconstruct(dataset, {asOfDate, dailyOhlc, cpi});
 const identity = createHash('sha256').update(JSON.stringify(['online-1',featureRows, spotCloses, eligibleDates, venues, nextSessionDate])).digest('hex');
 if (identity === previous.identity && archive) {
  const unchanged = {...status, identity, condition: previous.condition, adjusted: previous.adjusted, predictions: previous.predictions};
  write(statusFile, unchanged);
  return unchanged;
 }
 const forecast = {
  featureIds: FEATURES, featureRows, spotCloses, eligibleDates, venues, asOfDate, nextSessionDate, forecastAll:true,
  issued: archive?.profile === 'online_reconstruction' ? archive.records.filter(row => row.issuedAt) : [],
 };
 let outputArchive;
 try { outputArchive = build(forecast); }
 catch (error) {
  if (error.message !== 'NO_D1_FORECASTS') throw error;
  const incomplete = {...status, condition: 'insufficient_training', completeFeatures: featureRows.length};
  write(statusFile, incomplete);
  return incomplete;
 }
 outputArchive.profile = 'online_reconstruction';
 for (const row of outputArchive.records) {
  if (row.actual === null && !row.issuedAt) row.issuedAt = status.checkedAt;
 }
 const adjusted = outputArchive.records.filter(row => row.appliedModel === CANDIDATE).length;
 write(path.join(output, FILE), outputArchive);
 const complete = {...status, identity, condition: 'ready', adjusted, predictions: outputArchive.records.length};
 write(statusFile, complete);
 return complete;
}

try {
 const [snapshot, output, python] = process.argv.slice(2);
 if (!snapshot || !output || !python) throw Error('MISSING_GOLD_D1_ARGUMENTS');
 const {condition, asOfDate, observations, eligible, predictions, adjusted} = main(snapshot, output, python);
 console.log(JSON.stringify({condition, asOfDate, observations, eligible, predictions, adjusted}));
} catch (error) {
 console.error(error.status !== undefined ? 'D1_COLLECTOR_FAILED' : error.message);
 process.exitCode = 1;
}
