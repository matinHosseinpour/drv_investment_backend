'use strict';

const LAGS = [0, 1, 2, 3];

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function byDate(rows) {
  const result = new Map();
  for (const row of rows) {
    if (!validDate(row.date) || result.has(row.date)) throw new TypeError('Invalid or duplicate price date');
    result.set(row.date, row);
  }
  return result;
}

const positive = value => Number.isFinite(value) && value > 0;
const nonnegative = value => Number.isFinite(value) && value >= 0;

function sessionReturns(closes) {
  return closes.map((close, index) => {
    const previous = closes[index - 1];
    return positive(close) && positive(previous) ? Math.log(close) - Math.log(previous) : null;
  });
}

function fundSeries(fund, sessions) {
  const lookup = byDate(fund.rows);
  const rows = sessions.map(date => lookup.get(date));
  const traded = rows.filter(row => row && row.volumeUnits !== 0 &&
    (positive(row.close) || positive(row.adjustedClose)));
  // Use one basis throughout, including across corporate actions.
  const adjusted = traded.length > 0 && traded.every(row => positive(row.adjustedClose));
  const field = adjusted ? 'adjustedClose' : 'close';
  const returns = sessionReturns(rows.map(row => row?.volumeUnits === 0 ? null : row?.[field]));
  return {
    id: fund.id,
    rows,
    priceBasis: adjusted ? 'adjusted_close' : 'unadjusted_close',
    excludedReturnDates: rows.filter(row => row?.excludeReturn === true).map(row => row.date),
    returns: returns.map((value, index) => rows[index]?.excludeReturn === true ? null : value),
  };
}

function correlation(pairs) {
  const count = pairs.length;
  if (count < 15) return null;
  let xTotal = 0, yTotal = 0;
  for (const [x, y] of pairs) {
    xTotal += x;
    yTotal += y;
  }
  const xMean = xTotal / count, yMean = yTotal / count;
  let xx = 0, yy = 0, xy = 0;
  for (const [x, y] of pairs) {
    const dx = x - xMean, dy = y - yMean;
    xx += dx * dx;
    yy += dy * dy;
    xy += dx * dy;
  }
  return xx > 0 && yy > 0 ? Math.max(-1, Math.min(1, xy / Math.sqrt(xx * yy))) : null;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const center = Math.floor(sorted.length / 2);
  return (sorted[center] + sorted[Math.ceil(sorted.length / 2) - 1]) / 2;
}

function summarizeFund(series, index, samples, policy) {
  const lags = LAGS.map(lag => {
    const r = correlation(samples.map(sample => [sample.gold[lag], sample.funds[index]]));
    return { lag, samples: samples.length, correlation: r, rSquared: r === null ? null : r ** 2 };
  });
  const ranked = lags.filter(row => row.correlation !== null)
    .sort((a, b) => b.correlation - a.correlation || a.lag - b.lag);
  const [best, runnerUp] = ranked;
  let status = 'ready';
  if (samples.length < policy.minimumSamples) status = 'insufficient_samples';
  else if (ranked.length !== LAGS.length) status = 'unusable_returns';
  else if (best.correlation < policy.minimumCorrelation) status = 'weak_correlation';
  else if (best.correlation - runnerUp.correlation <= policy.ambiguityMargin) status = 'ambiguous_lag';

  const volume = samples.map(sample => series.rows[sample.index].volumeUnits).filter(nonnegative);
  const tradedValue = samples.map(sample => series.rows[sample.index].tradeValueIrr).filter(nonnegative);
  const medianVolumeUnits = median(volume);
  const medianTradeValueIrr = median(tradedValue);
  const warnings = [];
  if (status !== 'ready') warnings.push(status);
  if (series.priceBasis === 'unadjusted_close') warnings.push('unadjusted_close');
  if (series.excludedReturnDates.length) warnings.push('excluded_returns');
  if (!samples.length || volume.length < samples.length || tradedValue.length < samples.length) {
    warnings.push('incomplete_liquidity_data');
  }
  if (medianVolumeUnits !== null && medianVolumeUnits < policy.minimumMedianVolumeUnits) {
    warnings.push('low_trading_volume');
  }
  if (medianTradeValueIrr !== null && medianTradeValueIrr < policy.minimumMedianTradeValueIrr) {
    warnings.push('low_trading_value');
  }

  return {
    id: series.id,
    priceBasis: series.priceBasis,
    excludedReturnDates: series.excludedReturnDates,
    status,
    warnings,
    bestObservedLag: best?.lag ?? null,
    reactionLag: status === 'ready' ? best.lag : null,
    lags,
    liquidity: {
      volumeSamples: volume.length, medianVolumeUnits,
      valueSamples: tradedValue.length, medianTradeValueIrr,
    },
  };
}

/**
 * Compare funds on identical completed exchange sessions and target dates.
 * The caller supplies the session calendar, the benchmark's positive closing
 * prices, and one row per fund/session with published close, optional verified
 * adjustedClose, volumeUnits and tradeValueIrr. Set excludeReturn on a date with
 * an unresolved closing-price discontinuity. Missing sessions stay missing.
 * Lag k compares a fund return at t with a gold return at t-k. Pearson r keeps
 * the direction; r² is the fit of a univariate regression with an intercept.
 */
function compareGoldFundsReaction({
  sessions, benchmark, funds, minimumSamples = 60, minimumCorrelation = 0.30,
  ambiguityMargin = 0.03, minimumMedianVolumeUnits = 100_000, minimumMedianTradeValueIrr = 1_000_000_000,
}) {
  if (!Number.isInteger(minimumSamples) || minimumSamples < 15 ||
      !positive(minimumCorrelation) || minimumCorrelation > 1 ||
      !nonnegative(ambiguityMargin) || ambiguityMargin > 1 ||
      !nonnegative(minimumMedianVolumeUnits) ||
      !nonnegative(minimumMedianTradeValueIrr)) throw new TypeError('Invalid comparison policy');
  if (sessions.some(date => !validDate(date)) || new Set(sessions).size !== sessions.length) {
    throw new TypeError('Invalid or duplicate session date');
  }
  if (!funds.length || funds.some(fund => typeof fund.id !== 'string' || !fund.id) ||
      new Set(funds.map(fund => fund.id)).size !== funds.length) throw new TypeError('Invalid fund identifiers');

  const dates = [...sessions].sort();
  const gold = byDate(benchmark);
  const goldReturns = sessionReturns(dates.map(date => gold.get(date)?.close));
  const series = funds.map(fund => fundSeries(fund, dates));
  const samples = [];
  for (let index = 4; index < dates.length; index += 1) {
    const gold = LAGS.map(lag => goldReturns[index - lag]);
    const funds = series.map(fund => fund.returns[index]);
    if (gold.every(Number.isFinite) && funds.every(Number.isFinite)) samples.push({ index, gold, funds });
  }

  const policy = {
    minimumSamples, minimumCorrelation, ambiguityMargin, minimumMedianVolumeUnits, minimumMedianTradeValueIrr,
  };
  return {
    policy,
    sessionCount: dates.length,
    sampleDates: samples.map(sample => dates[sample.index]),
    funds: series.map((fund, index) => summarizeFund(fund, index, samples, policy)),
  };
}

module.exports = { compareGoldFundsReaction };
