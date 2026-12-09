'use strict';

const {tehranDay} = require('./live-origin.cjs');

const MIN_TRADED_VALUE_TOMAN = 100_000_000;
const MAX_CANDIDATES = 3;

function rankGoldFunds(items, now = new Date()) {
  const today = tehranDay(now);
  const candidates = [];
  for (const fund of items) {
    const nav = fund.nav;
    if (!['current', 'last'].includes(fund.quoteStatus) || fund.priceDate !== today ||
        !Number.isFinite(fund.closeToman) || fund.closeToman <= 0 ||
        !Number.isFinite(fund.tradedValueToman) || fund.tradedValueToman < MIN_TRADED_VALUE_TOMAN ||
        !Number.isFinite(nav?.valueToman) || nav.valueToman <= 0) continue;

    const marketAt = Date.parse(fund.marketAt);
    if (!Number.isFinite(marketAt) || marketAt > +now || tehranDay(new Date(marketAt)) !== today) continue;
    const observed = Date.parse(nav.observedAt);
    if (!Number.isFinite(observed) || observed > +now || tehranDay(new Date(observed)) !== fund.priceDate) continue;

    const navGapPct = (fund.closeToman / nav.valueToman - 1) * 100;
    if (!Number.isFinite(navGapPct)) continue;
    candidates.push({
      slug: fund.slug,
      symbol: fund.symbol,
      navGapPct,
      tradedValueToman: fund.tradedValueToman,
      priceDate: fund.priceDate,
      navObservedAt: nav.observedAt,
      quoteStatus: fund.quoteStatus,
    });
  }

  const byLiquidityAndSymbol = (a, b) =>
    b.tradedValueToman - a.tradedValueToman || a.symbol.localeCompare(b.symbol, 'fa');
  const entry = candidates.filter(fund => fund.navGapPct < 0)
    .sort((a, b) => a.navGapPct - b.navGapPct || byLiquidityAndSymbol(a, b))
    .slice(0, MAX_CANDIDATES);
  const exit = candidates.filter(fund => fund.navGapPct > 0)
    .sort((a, b) => b.navGapPct - a.navGapPct || byLiquidityAndSymbol(a, b))
    .slice(0, MAX_CANDIDATES);

  return {
    asOf: candidates.length ? today : null,
    entry,
    exit,
    eligibleCount: candidates.length,
    totalCount: items.length,
    minimumTradedValueToman: MIN_TRADED_VALUE_TOMAN,
  };
}

module.exports = {rankGoldFunds};
