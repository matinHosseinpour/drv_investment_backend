'use strict';

const {addDays, validDate} = require('./gold-ridge-engine.js');

const BASELINE = 'V22-D1';
const CANDIDATE = 'V23-D1-LC';
const FEATURES = Object.freeze('Y2 S U V Q Q3 Q6 E H C D F T J I Z M O SP2 SP11 X BD9 A IK IM'.split(' '));
const DEFAULT_FEATURES = Object.freeze([...FEATURES, 'PHILC']);
const REVISION = 'gpp-v23-d1-2026-12-07-2';
const GRAMS_PER_OUNCE = 31.1034768;
const isPrice = value => Number.isFinite(value) && value > 0;
const monthStart = date => date.slice(0, 7) + '-01';
const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const weekday = date => ![0, 6].includes(new Date(date + 'T12:00:00Z').getUTCDay());
function median(values) {
 const sorted = [...values].sort((a, b) => a - b);
 const middle = Math.floor(sorted.length / 2);
 return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Each market input is already aligned to its session close and local trading date.
function crossMarketSeries(venues, spotPrices) {
 const ratios = new Map(), joint = [], series = {};
 const append = (id,date,value) => (series[id] ??= []).push([date,Number.isFinite(value)?value:null]);
 for (const v of venues) {
  if (!weekday(v.date)) continue;
  const spot = spotPrices.get(v.date);
  const ratio = isPrice(v.iglnClose) && isPrice(v.iglnVolume) && isPrice(v.londonSpot)
   ? v.iglnClose / v.londonSpot : null;
  if (isPrice(ratio)) ratios.set(v.date, ratio);
  const prior = [];
  for (let d = addDays(v.date, -1), n = 0; n < 60; d = addDays(d, -1)) {
   if (!weekday(d)) continue;
   n++;
   if (ratios.has(d)) prior.push(ratios.get(d));
  }
  const shanghai = [v.shanghaiClose,v.cnyPerUsd,v.shanghaiSpot].every(isPrice)
   ? 100 * (Math.log(GRAMS_PER_OUNCE) + Math.log(v.shanghaiClose) - Math.log(v.cnyPerUsd) - Math.log(v.shanghaiSpot)) : null;
  const london = isPrice(ratio)&&prior.length>=45 ? 100*(Math.log(ratio)-Math.log(median(prior))) : null;
  const comex = [v.gcClose,v.gcVolume,spot].every(isPrice) ? 100*(Math.log(v.gcClose)-Math.log(spot)) : null;
  for(const [id,key] of Object.entries({SGED1:'shanghaiClose',FXECB:'cnyPerUsd',IGLN:'iglnClose',IGLNVOL:'iglnVolume',GCNY:'gcClose',GCVOL:'gcVolume',SPOTS:'shanghaiSpot',SPOTL:'londonSpot'}))append(id,v.date,isPrice(v[key])?v[key]:null);
  append('SPOTNY',v.date,isPrice(spot)?spot:null);
  for(const [id,value] of [['BS',shanghai],['BL',london],['BC',comex]])append(id,v.date,value);
  const complete=[shanghai,london,comex].every(Number.isFinite);
  for(const [id,value] of [['DSL',complete?shanghai-london:null],['DSC',complete?shanghai-comex:null],['DLC',complete?london-comex:null]])append(id,v.date,value);
  if(complete)joint.push({date:v.date,spread:london-comex});
 }
 const spread = joint.map(row => row.spread);
 const deviations = spread.map((value, i) => i >= 20 ? value - median(spread.slice(i - 20, i)) : null);
 const signals = new Map(joint.flatMap((row, i) => {
  if (i < 27) return [];
  // The longest warm-up is Dev60 (at least 50 observations), followed by
  // a complete 20-observation mean ending five joint dates before issuance.
  return [[row.date, {value: average(deviations.slice(i - 7, i - 4)), gridComplete: i >= 74}]];
 }));
 series.PHILC=venues.filter(v=>weekday(v.date)).map(v=>[v.date,signals.get(v.date)?.value??null]);
 return {signals,series};
}
function crossMarket(venues,spotPrices){return crossMarketSeries(venues,spotPrices).signals;}

function selection(ids=DEFAULT_FEATURES){
 if(!Array.isArray(ids)||ids.length>DEFAULT_FEATURES.length||new Set(ids).size!==ids.length||ids.some(id=>!DEFAULT_FEATURES.includes(id)))throw Error('INVALID_D1_FACTORS');
 const featureIds=DEFAULT_FEATURES.filter(id=>ids.includes(id)),baselineIds=FEATURES.filter(id=>ids.includes(id));
 const custom=baselineIds.length!==FEATURES.length;
 const suffix=custom?require('node:crypto').createHash('sha256').update(baselineIds.join('|')).digest('hex').slice(0,12):null;
 return {featureIds,baselineIds,correction:featureIds.includes('PHILC'),custom,baseline:custom?'CUSTOM-D1-'+suffix:BASELINE,model:custom?'CUSTOM-D1-'+suffix+(featureIds.includes('PHILC')?'-LC':''):featureIds.includes('PHILC')?CANDIDATE:BASELINE};
}

function ridge(rows, penalty) {
 const n = rows.length, k = rows[0].x.length;
 const means = Array.from({length: k}, (_, j) => average(rows.map(row => row.x[j])));
 const scales = means.map((mean, j) => {
  const scale = Math.sqrt(average(rows.map(row => (row.x[j] - mean) ** 2)));
  return scale <= 1e-12 ? 1 : scale;
 });
 const meanY = average(rows.map(row => row.y));
 const matrix = Array.from({length: k}, () => new Float64Array(k));
 const rhs = new Float64Array(k);
 for (const row of rows) {
  const z = row.x.map((value, j) => (value - means[j]) / scales[j]);
  for (let j = 0; j < k; j++) {
   rhs[j] += z[j] * (row.y - meanY) / n;
   for (let i = 0; i <= j; i++) matrix[j][i] += z[j] * z[i] / n;
  }
 }
 // Positive ridge penalty makes the covariance matrix positive definite.
 const lower = Array.from({length: k}, () => new Float64Array(k));
 const intermediate = new Float64Array(k), weights = new Float64Array(k);
 for (let j = 0; j < k; j++) {
  for (let i = 0; i <= j; i++) {
   let value = matrix[j][i] + (i === j ? penalty : 0);
   for (let p = 0; p < i; p++) value -= lower[j][p] * lower[i][p];
   lower[j][i] = i === j ? Math.sqrt(value) : value / lower[i][i];
  }
  let value = rhs[j];
  for (let i = 0; i < j; i++) value -= lower[j][i] * intermediate[i];
  intermediate[j] = value / lower[j][j];
 }
 for (let j = k - 1; j >= 0; j--) {
  let value = intermediate[j];
  for (let i = j + 1; i < k; i++) value -= lower[i][j] * weights[i];
  weights[j] = value / lower[j][j];
 }
 const slopes = Array.from(weights, (value, j) => value / scales[j]);
 return {meanY, means, slopes, intercept: meanY - dot(slopes, means)};
}

const dot = (coefficients, values) => coefficients.reduce((sum, coefficient, j) => sum + coefficient * values[j], 0);
const toPrice = (price, logReturn) => price * Math.exp(logReturn / 100);
function forecastPrice(price, values, baseline, feature, correction) {
 const baselineReturn = baseline.intercept + dot(baseline.slopes, values);
 const adjusted = Number.isFinite(feature) && correction !== null;
 const correctionReturn = adjusted ? correction.slopes[0] * (feature - correction.means[0]) : 0;
 return {
  baselinePrice: toPrice(price, baselineReturn),
  price: toPrice(price, baselineReturn + correctionReturn),
  baselineReturn,
  correctionReturn,
  appliedModel: adjusted ? CANDIDATE : BASELINE,
 };
}

function ordered(rows) {
 if (!Array.isArray(rows) || rows.some(row => !validDate(row?.date))) throw Error('INVALID_D1_DATES');
 const result = [...rows].sort((a, b) => a.date.localeCompare(b.date));
 if (result.some((row, i) => result[i - 1]?.date === row.date)) throw Error('DUPLICATE_D1_DATE');
 return result;
}

function replayPublished(published, targetDate, actual, nextSessionBasis) {
 if (!isPrice(published.price) || !isPrice(published.baselinePrice)) throw Error('INVALID_D1_PRICE');
 return {...published, targetDate, actual,
  ...(published.targetStatus ? {targetStatus: actual === null ? nextSessionBasis || published.targetStatus : 'observed'} : {}),
 };
}

// eligibleDates is the complete-case session mask from the historical reference.
// The prediction uses only a genuine NY close, even when the target is unresolved.
function calculate({
 featureRows, spotCloses, venues = [], eligibleDates, asOfDate,
 nextSessionDate = null, issued = [], forecastAll = false,
 selectedFeatureIds, nextSessionBasis,
}, readiness) {
 const selected=selection(selectedFeatureIds),indices=selected.baselineIds.map(id=>FEATURES.indexOf(id));
 if (readiness) readiness.anchorReady = false;
 if (!validDate(asOfDate)) throw Error('INVALID_D1_AS_OF');
 if (!Array.isArray(eligibleDates) || eligibleDates.some(date => !validDate(date))) throw Error('INVALID_D1_ELIGIBILITY');
 if (nextSessionDate !== null && (!validDate(nextSessionDate) || !weekday(nextSessionDate) ||
     nextSessionDate <= asOfDate || nextSessionDate > addDays(asOfDate, 4))) throw Error('INVALID_D1_NEXT_SESSION');
 const features = ordered(featureRows).filter(row => Array.isArray(row.values) &&
  row.values.length === FEATURES.length && row.values.every(Number.isFinite));
 const spots = ordered(spotCloses).filter(row => row.date <= asOfDate && weekday(row.date) && isPrice(row.price));
 const eligible = new Set(eligibleDates);
 const previous = new Map(issued.filter(row=>(row.selectionKey||DEFAULT_FEATURES.join(','))===selected.featureIds.join(',')).map(row => [row.originDate + ':' + row.targetDate, row]));
 const issuedByOrigin = new Map([...previous.values()].filter(row=>row.issuedAt).map(row=>[row.originDate,row]));
 // Live eligibility is supplied only once the final anchor bar has been published.
 if (nextSessionDate && spots.at(-1)?.date !== asOfDate) throw Error('MISSING_D1_ANCHOR');
 const market = crossMarket(ordered(venues).filter(row => row.date <= asOfDate), new Map(spots.map(row => [row.date, row.price])));
 const training = [], residuals = [], records = [];
 let featureIndex = -1, month = null, fit = null, correction = null, baselineCount = 0, residualCount = 0;
 for (let i = 0; i < spots.length; i++) {
  const origin = spots[i], next = spots[i + 1];
  const issuedRow = issuedByOrigin.get(origin.date);
  const targetDate = next?.date ?? nextSessionDate;
  const latestTarget = addDays(origin.date, 4);
  const actual = next?.price ?? null;
  // Replay issued prices separately from the training and new-forecast gates.
  // Retain a pending issue until a genuine close can settle it.
  if (issuedRow) {
   const issuedTarget = !next && issuedRow.actual != null ? issuedRow.targetDate : targetDate ?? issuedRow.targetDate;
   if (issuedTarget <= latestTarget) {
    records.push(replayPublished(issuedRow, issuedTarget, actual ?? issuedRow.actual ?? null, nextSessionBasis));
   }
  }
  const canForecast = targetDate && targetDate <= latestTarget;
  const checkAnchor = readiness && origin.date === asOfDate;
  if (!canForecast && !checkAnchor) continue;
  const trainingEligible = eligible.has(origin.date);
  if (!trainingEligible && !forecastAll) continue;
  const latestFeature = addDays(origin.date, -1);
  while (features[featureIndex + 1]?.date <= latestFeature) featureIndex++;
  const row = features[featureIndex];
  if (!row || row.date < addDays(latestFeature, -7)) continue;
  const currentMonth = monthStart(origin.date);
  if (month !== currentMonth) {
   month = currentMonth;
   while (training[baselineCount]?.targetDate < month) baselineCount++;
   while (residuals[residualCount]?.targetDate < month) residualCount++;
   fit = baselineCount >= 750 ? ridge(training.slice(0, baselineCount), 4) : null;
   correction = residualCount >= 200 ? ridge(residuals.slice(0, residualCount), 1) : null;
  }
  if (checkAnchor) readiness.anchorReady = fit !== null;
  if (!canForecast) continue;
  const y = actual === null ? null : 100 * (Math.log(actual) - Math.log(origin.price));
  if (y !== null && trainingEligible) training.push({targetDate, x: indices.map(index=>row.values[index]), y});
  if (!fit) continue;
  const signal = market.get(origin.date);
  const published = issuedRow || previous.get(origin.date + ':' + targetDate);
  const output = published || forecastPrice(origin.price, indices.map(index=>row.values[index]), fit, selected.correction?signal?.value:null, correction);
  if(!published)output.appliedModel=output.appliedModel===CANDIDATE?selected.model:selected.baseline;
  if (!isPrice(output.price) || !isPrice(output.baselinePrice)) throw Error('INVALID_D1_PRICE');
  if (y !== null && trainingEligible && signal?.gridComplete) {
   residuals.push({targetDate, x: [signal.value], y: y - output.baselineReturn});
  }
  if (issuedRow) continue;
  records.push(published ? replayPublished(published, targetDate, actual, nextSessionBasis) : {
   originDate: origin.date, targetDate, featureDate: row.date, originGold: origin.price, actual,
   ...output, trainingCutoff: month, trainingCount: baselineCount, residualCount,
   selectionKey:selected.featureIds.join(','),
   maxTrainingTarget: training[baselineCount - 1].targetDate,
   maxResidualTarget: residualCount ? residuals[residualCount - 1].targetDate : null,
   ...(actual === null && nextSessionBasis ? {targetStatus: nextSessionBasis} : {}),
  });
 }
 return records;
}

module.exports = {BASELINE, CANDIDATE, FEATURES, DEFAULT_FEATURES, REVISION, selection, crossMarket, crossMarketSeries, calculate, forecastPrice};
