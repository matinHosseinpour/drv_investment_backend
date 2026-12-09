import test from 'node:test';
import assert from 'node:assert/strict';
import rotation from '../engine/gold-funds-rotation.cjs';

const now = new Date('2026-12-09T14:00:00Z');
const fund = (slug, closeToman, updates = {}) => ({
  slug, symbol: slug, closeToman,
  priceDate: '2026-12-09',
  marketAt: '2026-12-09T12:00:00Z',
  quoteStatus: 'current',
  tradedValueToman: 200_000_000,
  nav: {valueToman: 1_000, observedAt: '2026-12-09T11:00:00Z'},
  ...updates,
});

test('ranks discounts and premiums independently, in gap order with a liquidity tie-break', () => {
  const items = [
    fund('smaller-discount', 990), fund('larger-discount', 950),
    fund('smaller-premium', 1_010), fund('larger-premium', 1_040),
    fund('larger-premium-more-liquid', 1_040, {tradedValueToman: 500_000_000}),
    fund('at-nav', 1_000), fund('another-premium', 1_005),
  ];
  const result = rotation.rankGoldFunds(items, now);
  assert.deepEqual(result.entry.map(item => item.slug), ['larger-discount', 'smaller-discount']);
  assert.deepEqual(result.exit.map(item => item.slug), [
    'larger-premium-more-liquid', 'larger-premium', 'smaller-premium',
  ]);
  assert.equal(result.eligibleCount, 7);
  assert.equal(result.asOf, '2026-12-09');
});

test('excludes stale prices, unaligned or future NAVs, and incomplete or illiquid observations', () => {
  const items = [
    fund('old-price', 800, {priceDate: '2026-12-08'}),
    fund('undated-archive', 800, {quoteStatus: 'last', marketAt: null}),
    fund('old-nav', 800, {nav: {valueToman: 1_000, observedAt: '2026-12-08T15:00:00Z'}}),
    fund('future-nav', 800, {nav: {valueToman: 1_000, observedAt: '2026-12-09T14:01:00Z'}}),
    fund('missing-nav', 800, {nav: null}),
    fund('missing-volume', 800, {tradedValueToman: null}),
    fund('low-value', 800, {tradedValueToman: 99_999_999}),
  ];
  const result = rotation.rankGoldFunds(items, now);
  assert.deepEqual(result.entry, []);
  assert.deepEqual(result.exit, []);
  assert.equal(result.totalCount, 7);
  assert.equal(result.eligibleCount, 0);
  assert.equal(result.asOf, null);
});

test('can compare a dated last observation from the same Tehran day without marking it current', () => {
  const result = rotation.rankGoldFunds([fund('saved', 950, {quoteStatus: 'last'})], now);
  assert.equal(result.entry[0]?.quoteStatus, 'last');
});
