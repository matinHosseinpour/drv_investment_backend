'use strict';

const symbol = 'XAUUSD';
const source = 'Biquote';
const endpoint = 'https://biquote.io/api/XAUUSD/ohlc';
const windows = new Map([
  ['1', { interval: '1m', duration: 60_000, limit: 300, refreshAfter: 30_000 }],
  ['60', { interval: '1h', duration: 3_600_000, limit: 168, refreshAfter: 60_000 }],
]);
const retryAfter = 60_000;

function parseClosedBars(payload, window, now) {
  if (payload?.symbol !== symbol || payload.interval !== window.interval ||
      !Array.isArray(payload.bars) || payload.bars.length > window.limit + 1) {
    throw Error('INVALID_GOLD_INTRADAY_RESPONSE');
  }
  const byTime = new Map();
  for (const row of payload.bars) {
    if (row?.isOpen !== false || typeof row.openTime !== 'string' || !row.openTime.endsWith('Z')) continue;
    const time = Date.parse(row.openTime);
    if (!Number.isFinite(time) || time <= 0 || time % window.duration || time + window.duration > now) continue;
    if (new Date(time).toISOString().replace('.000Z','Z') !== row.openTime.replace(/\.0+Z$/,'Z')) continue;
    const {open, high, low, close, tickVolume} = row;
    if (![open, high, low, close].every(price => Number.isFinite(price) && price > 0) ||
        high < Math.max(open, close) || low > Math.min(open, close) ||
        !Number.isInteger(tickVolume) || tickVolume <= 0 || byTime.has(time)) continue;
    byTime.set(time, {time, open, high, low, close});
  }
  const bars = [...byTime.values()].sort((a,b) => a.time - b.time).slice(-window.limit);
  if (!bars.length) throw Error('EMPTY_GOLD_INTRADAY_RESPONSE');
  return bars;
}

class GoldIntraday {
  constructor(fetchJson, now = Date.now, cache = {}) {
    this.fetchJson = fetchJson;
    this.now = now;
    this.cache = cache;
    this.states = new Map();
  }

  async history(resolution, enabled) {
    const window = windows.get(resolution);
    if (!window) throw Error('INVALID_GOLD_INTRADAY_RESOLUTION');
    let state = this.states.get(resolution);
    if (!state) {
      const saved = this.cache.load?.(resolution);
      state = {bars: saved?.bars ?? [], retrievedAt: saved?.retrievedAt ?? null, request: null, nextAttempt: 0, failed: false};
      this.states.set(resolution, state);
    }
    if (enabled && !state.request && this.now() >= state.nextAttempt) {
      state.request = this.refresh(resolution, state, window).finally(() => { state.request = null; });
    }
    if (!state.bars.length) await state.request;
    const last = state.bars.at(-1);
    const stale = last && (state.failed || this.now() - (last.time + window.duration) > 2 * window.duration);
    return {
      symbol, resolution, unit: 'USD / troy ounce', source, priceBasis: 'indicative_mid',
      status: !last ? 'unavailable' : stale ? 'stale' : 'ready',
      retrievedAt: state.retrievedAt,
      bars: state.bars,
    };
  }

  async refresh(resolution, state, window) {
    try {
      const query = new URLSearchParams({interval: window.interval, limit: String(window.limit)});
      const payload = await this.fetchJson(endpoint + '?' + query);
      const now = this.now(), bars = parseClosedBars(payload, window, now);
      if (bars.at(-1).time < (state.bars.at(-1)?.time ?? 0)) throw Error('GOLD_INTRADAY_REGRESSION');
      const retrievedAt = new Date(now).toISOString();
      this.cache.save?.(resolution, {bars, retrievedAt});
      state.bars = bars;
      state.retrievedAt = retrievedAt;
      state.nextAttempt = now + window.refreshAfter;
      state.failed = false;
    } catch {
      state.nextAttempt = this.now() + retryAfter;
      state.failed = true;
    }
  }

  async drain() {
    await Promise.all([...this.states.values()].map(state => state.request));
  }
}

module.exports = {GoldIntraday};
