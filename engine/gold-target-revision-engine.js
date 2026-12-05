/* Fixed target, expanding daily Ridge fits. The five-month models' FEATURE
 * STRUCTURES are retained; their published five-month coefficients are not
 * reused or time-scaled for shorter horizons. No generated price is training data. */
((root) => {
  'use strict';
  const core = typeof module !== 'undefined' && module.exports ? require('./gold-models-engine.js') : root.GoldModels;
  const dates = typeof module !== 'undefined' && module.exports ? require('./gold-ridge-engine.js') : root.GoldRidge;
  const DAY = 86400000, finite = Number.isFinite, epoch = d => Date.parse(d + 'T00:00:00Z');
  const iso = t => new Date(t).toISOString().slice(0, 10);

  // Calendar effects describe the remaining forecast interval, not five months
  // after each new origin. Prefix counts preserve overlapping festival windows.
  function calendarWindows(data, first, last) {
    const start = epoch(first), stop = epoch(last), n = Math.round((stop - start) / DAY) + 1;
    const jan = new Float64Array(n + 1), fest = new Float64Array(n + 1), delta = new Float64Array(n + 2);
    for (const event of data.festivals?.events || []) {
      const a = Math.max(0, Math.round((epoch(dates.addDays(event.date, -29)) - start) / DAY));
      const b = Math.min(n, Math.round((epoch(dates.addDays(event.date, 1)) - start) / DAY));
      if (a < b) { delta[a]++; delta[b]--; }
    }
    let active = 0;
    for (let i = 0; i < n; i++) {
      active += delta[i];
      jan[i + 1] = jan[i] + (new Date(start + i * DAY).getUTCMonth() === 0 ? 1 : 0);
      fest[i + 1] = fest[i] + active;
    }
    return (origin, end) => {
      const a = Math.round((origin - start) / DAY), b = Math.round((end - start) / DAY);
      if (a < 0 || b > n || b < a) return { J: null, I: null };
      const known = data.festivals && origin >= epoch(data.festivals.knownFrom) && end <= epoch(dates.addDays(data.festivals.knownThrough, 1));
      return { J: (jan[b] - jan[a]) / 31, I: known ? (fest[b] - fest[a]) / 30 : null };
    };
  }

  function moments(p) {
    return { n: 0, sumY: 0, x: new Float64Array(p), xy: new Float64Array(p), xx: new Float64Array(p * p), p, first: null, last: null, maxTargetDate: null };
  }
  function accumulate(s, x, y, row, target) {
    s.n++; s.sumY += y;
    if (!s.first) s.first = row.date;
    s.last = row.date; s.maxTargetDate = target;
    for (let j = 0; j < s.p; j++) {
      s.x[j] += x[j]; s.xy[j] += x[j] * y;
      for (let k = 0; k <= j; k++) s.xx[j * s.p + k] += x[j] * x[k];
    }
  }
  function solve(a, b) {
    const n = b.length, m = a.map((r, i) => [...r, b[i]]);
    for (let j = 0; j < n; j++) {
      let pivot = j;
      for (let i = j + 1; i < n; i++) if (Math.abs(m[i][j]) > Math.abs(m[pivot][j])) pivot = i;
      if (Math.abs(m[pivot][j]) < 1e-13) throw Error('SINGULAR_FIT');
      [m[j], m[pivot]] = [m[pivot], m[j]];
      const v = m[j][j]; for (let k = j; k <= n; k++) m[j][k] /= v;
      for (let i = 0; i < n; i++) if (i !== j) { const w = m[i][j]; for (let k = j; k <= n; k++) m[i][k] -= w * m[j][k]; }
    }
    return m.map(r => r[n]);
  }
  // Supports arbitrary registered feature order/subsets, not numbered versions.
  function fit(s, indices, lambda) {
    const n = s.n, meanY = s.sumY / n, means = indices.map(i => s.x[i] / n);
    const cov = (i, j) => s.xx[Math.max(i, j) * s.p + Math.min(i, j)] / n;
    const scales = indices.map((i, k) => { const v = Math.max(0, cov(i, i) - means[k] ** 2); return v < 1e-14 ? 1 : Math.sqrt(v); });
    const a = indices.map((i, j) => indices.map((k, l) => (cov(i, k) - means[j] * means[l]) / (scales[j] * scales[l]) + (j === l ? lambda : 0)));
    const b = indices.map((i, j) => (s.xy[i] / n - means[j] * meanY) / scales[j]);
    const w = solve(a, b), coef = w.map((v, i) => v / scales[i]);
    return { n, intercept: meanY - coef.reduce((sum, v, i) => sum + v * means[i], 0), coef, means, scales, standardizedCoef: w, lambda, sklearnEquivalentAlpha: n * lambda };
  }

  class Engine {
    constructor(data, options = {}) {
      this.data = data; this.core = options.core || new core.Engine(data, options);
      this.excludeFlagged = this.core.excludeFlagged;
      this.featureIndex = new Map(data.featureIds.map((id, i) => [id, i]));
      this.history = this.core.history.filter(r => r.date >= data.policy.trainingStart).map(r => ({ ...r, epoch: epoch(r.date) }));
      this.historyMap = new Map(this.history.map(r => [r.date, r]));
      this.goldEpochs = this.core.gold.map(r => epoch(r[0]));
      this.groups = [];
      const groups = new Map();
      for (const model of data.models) {
        const name = model.trainingCohort || 'legacy';
        if (!groups.has(name)) groups.set(name, { name, specs: [], features: [] });
        groups.get(name).specs.push(model);
      }
      for (const group of groups.values()) {
        group.features = [...new Set(group.specs.flatMap(m => m.featureIds))].sort((a, b) => (this.featureIndex.get(a) ?? Infinity) - (this.featureIndex.get(b) ?? Infinity));
        group.indices = group.features.map(id => this.featureIndex.get(id));
        group.modelIndices = new Map(group.specs.map(m => [m.id, m.featureIds.map(id => group.features.indexOf(id))]));
        group.eligible = this.history.map(row => this.core.coverageFor(row, group.specs[0]) && group.features.every((id, j) => ['I', 'J'].includes(id) || finite(row.values[group.indices[j]])));
        this.groups.push(group);
      }
    }

    async run(options, { onProgress = () => {}, shouldCancel = () => false } = {}) {
      const targetDate = options.targetDate;
      if (!dates.validDate(targetDate) || targetDate < '2000-01-01' || targetDate > dates.addMonths(this.data.asOfDate, 120)) throw Error('INVALID_TARGET_DATE');
      const start = dates.addMonths(targetDate, -5), end = dates.addDays(targetDate, -1), target = epoch(targetDate);
      const total = Math.round((epoch(end) - epoch(start)) / DAY) + 1;
      const calendar = calendarWindows(this.data, this.core.history[0].date, targetDate > this.data.referenceDate ? targetDate : this.data.referenceDate);
      const records = [], models = [], modelIds = this.data.models.map(m => m.id);
      const empty = () => Object.fromEntries(modelIds.map(id => [id, null]));
      let previous = null, completed = 0, fits = 0;
      for (let date = start; date <= end; date = dates.addDays(date, 1)) {
        if (shouldCancel()) throw Error('CANCELLED');
        const h = Math.round((target - epoch(date)) / DAY), row = this.historyMap.get(date), cutoff = dates.addDays(date, -1);
        if (date > this.data.asOfDate) {
          records.push({ date, kind: 'future', sourceDate: null, horizonDays: h, predictions: empty(), modelIds: {}, reasons: Object.fromEntries(modelIds.map(id => [id, 'future_inputs_unavailable'])) });
        } else if (!row) {
          const age = previous ? Math.round((epoch(date) - epoch(previous.date)) / DAY) : Infinity;
          records.push(previous && age <= 7 ? { ...previous, date, kind: 'carried', sourceDate: previous.date, horizonDays: h, sourceHorizonDays: previous.horizonDays, evaluationEligible: false } : { date, kind: 'unavailable', sourceDate: null, horizonDays: h, predictions: empty(), modelIds: {}, reasons: Object.fromEntries(modelIds.map(id => [id, 'no_joint_observation'])) });
        } else {
          // Each day's labels use its own exact remaining DAY horizon. The
          // outcome must be observed no later than the preceding day.
          const stats = this.groups.map(g => moments(g.features.length)), cutoffEpoch = epoch(cutoff);
          let gi = 0;
          for (let r = 0; r < this.history.length; r++) {
            const train = this.history[r], nominal = train.epoch + h * DAY;
            if (nominal > cutoffEpoch) break;
            while (gi < this.goldEpochs.length && this.goldEpochs[gi] < nominal) gi++;
            if (gi >= this.goldEpochs.length || this.goldEpochs[gi] > cutoffEpoch || this.goldEpochs[gi] - nominal > 7 * DAY) continue;
            const y = 100 * Math.log(this.core.gold[gi][1] / train.p), window = calendar(train.epoch, nominal);
            this.groups.forEach((group, g) => {
              if (!group.eligible[r]) return;
              const x = group.features.map((id, j) => id === 'J' ? window.J : id === 'I' ? window.I : train.values[group.indices[j]]);
              if (x.every(finite)) accumulate(stats[g], x, y, train, this.core.gold[gi][0]);
            });
          }
          const window = calendar(row.epoch, target), values = row.values.slice();
          for (const id of ['I', 'J']) if (this.featureIndex.has(id)) values[this.featureIndex.get(id)] = window[id];
          const record = { date, sourceDate: date, kind: 'observed', horizonDays: h, sourceHorizonDays: h, trainingCutoff: cutoff, originGold: row.p, values, basis: row.basis, predictions: empty(), modelIds: {}, reasons: {}, evaluationEligible: true, postHocThreshold: date < this.data.policy.h0KnownDate };
          this.groups.forEach((group, g) => {
            for (const spec of group.specs) {
              const x = spec.featureIds.map(id => values[this.featureIndex.get(id)]);
              const missing = spec.featureIds.filter((id, j) => !finite(x[j]));
              if (missing.length) { record.reasons[spec.id] = 'missing_features:' + missing.join('|'); continue; }
              if (!this.core.coverageFor(row, spec)) { record.reasons[spec.id] = 'incomplete_macro_coverage'; continue; }
              if (stats[g].n < this.data.policy.minimumTrainingRows) { record.reasons[spec.id] = 'insufficient_training_rows'; continue; }
              const model = { ...fit(stats[g], group.modelIndices.get(spec.id), this.data.policy.lambda), id: spec.id + '-daily-' + date + '-' + h + 'd', version: spec.id, featureIds: spec.featureIds, trainingCohort: group.name, mode: 'daily_remaining_horizon', originDate: date, horizonDays: h, cutoff, firstTrainingOrigin: stats[g].first, lastTrainingOrigin: stats[g].last, maxTargetDate: stats[g].maxTargetDate };
              const p = core.prediction(row.p, x, model);
              if (!p) { record.reasons[spec.id] = 'invalid_numeric_prediction'; continue; }
              record.predictions[spec.id] = p; record.modelIds[spec.id] = model.id; models.push(model); fits++;
            }
          });
          records.push(record); previous = record;
        }
        onProgress({ completed: ++completed, total, date, fittedModels: fits });
        // Allows cancellation between origins in a worker and Node verification.
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      const actual = this.core.goldMap.get(targetDate) ?? null;
      const targetObservation = dates.priceTimeline(this.core.gold, targetDate, targetDate, this.data.asOfDate, dates.displayQuotes(this.data, this.core.lastGold[0]), this.excludeFlagged ? [...this.core.flagged] : [])[0];
      const summary = Object.fromEntries(modelIds.map(id => {
        const valid = records.filter(r => r.kind === 'observed' && r.predictions[id]), first = valid[0], last = valid.at(-1), a = first?.predictions[id].price ?? null, b = last?.predictions[id].price ?? null;
        return [id, { refits: valid.length, firstDate: first?.date ?? null, lastDate: last?.date ?? null, firstPrice: a, lastPrice: b, revisionUSD: a !== null && b !== null ? b - a : null, revisionPct: a !== null && b !== null ? 100 * (b / a - 1) : null, lastErrorUSD: actual !== null && b !== null ? b - actual : null, lastAbsoluteErrorPct: actual !== null && b !== null ? 100 * Math.abs(b / actual - 1) : null }];
      }));
      return { schemaVersion: 'gold_fixed_target_daily_revisions_1', settings: { targetDate, start, end, excludeFlagged: this.excludeFlagged, method: 'daily_remaining_horizon', cutoff: 'previous calendar day', horizon: 'exact calendar days from each observed origin to the fixed target', lambda: this.data.policy.lambda, minimumTrainingRows: this.data.policy.minimumTrainingRows }, modelIds, records, models, summary, actual, targetObservation, counts: Object.fromEntries(['observed', 'carried', 'unavailable', 'future'].map(k => [k, records.filter(r => r.kind === k).length])), fittedModels: fits, sourceAsOfDate: this.data.asOfDate, policies: { labels: 'For origin d and fixed target T, h=T-d days. Every historical origin u has nominal label date u+h; first observed gold on/after that date within seven days, and no later than d-1. All models are re-estimated from scratch with training-only standardization.', features: 'Registered feature structures and existing coverage cohorts; J and I use [origin, origin+h). Other lookbacks and publication assumptions are inherited. Reference coefficients and time-scaled returns are not used.', calendar: 'Calendar rows span T minus five calendar months through T minus one day. With no new joint observation, the last issued same-target prediction is displayed for at most seven days with its original fit date/horizon. Missing observed inputs are not filled. Future origins stay unavailable.', comparison: 'Exact final target-date gold is display/comparison only. Provisional, carried and missing target prices are not outcomes. Multiple revisions of one target are not independent backtests.', limitations: this.data.limitationsFa } };
    }
  }
  const api = { Engine, calendarWindows, fit, moments, accumulate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GoldTargetRevision = Object.freeze(api);
})(globalThis);
