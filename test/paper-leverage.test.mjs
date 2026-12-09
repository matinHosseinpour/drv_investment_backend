import assert from 'node:assert/strict';
import test from 'node:test';
import leverage from '../engine/paper-leverage.cjs';

const { calculateLeveragedOpen, valueLeveragedPosition } = leverage;

const gold = Object.freeze({
  asset: 'gold',
  direction: 'long',
  quantity: '2.5',
  entryPrice: '2000',
  leverage: 5,
  openFeeBps: 10,
  closeFeeBps: 20,
  maintenanceBps: 500,
});

test('opening locks its own collateral and pays the fee in USD cents', () => {
  const opening = {
    policyVersion: 'isolated-v1',
    asset: 'gold',
    direction: 'long',
    quantityUnit: 'fine_troy_ounce',
    currency: 'USD',
    moneyPrecision: 2,
    entryNotionalMinor: '500000',
    initialMarginMinor: '100000',
    openFeeMinor: '500',
    requiredOpenCashMinor: '100500',
  };
  assert.deepEqual(calculateLeveragedOpen(gold), opening);
  assert.deepEqual(calculateLeveragedOpen({ ...gold, direction: 'short' }), {
    ...opening, direction: 'short',
  });
  assert.deepEqual(valueLeveragedPosition(gold, '2000'), {
    ...opening,
    valuationNotionalMinor: '500000',
    closeFeeMinor: '1000',
    grossPnlMinor: '0',
    netPnlMinor: '-1500',
    isolatedEquityMinor: '99000',
    maintenanceMarginMinor: '25000',
    maintenanceBreached: false,
  });
});

test('long and short P&L reverse as price moves, with fees on each leg', () => {
  const cases = [
    { direction: 'long', price: '2120', gross: '30000', fee: '1060', net: '28440', equity: '128940' },
    { direction: 'short', price: '2120', gross: '-30000', fee: '1060', net: '-31560', equity: '68940' },
    { direction: 'long', price: '1900', gross: '-25000', fee: '950', net: '-26450', equity: '74050' },
    { direction: 'short', price: '1900', gross: '25000', fee: '950', net: '23550', equity: '124050' },
  ];
  for (const { direction, price, gross, fee, net, equity } of cases) {
    const valued = valueLeveragedPosition({ ...gold, direction }, price);
    assert.equal(valued.grossPnlMinor, gross);
    assert.equal(valued.closeFeeMinor, fee);
    assert.equal(valued.netPnlMinor, net);
    assert.equal(valued.isolatedEquityMinor, equity);
    assert.equal(valued.maintenanceBreached, false);
    assert.equal(BigInt(valued.requiredOpenCashMinor) + BigInt(valued.netPnlMinor), BigInt(equity));
  }
});

test('fractional dollar quantity settles in whole IRR using exact notionals for rates', () => {
  const usd = {
    ...gold, asset: 'usd', direction: 'short', quantity: '12.5', entryPrice: '1000000',
    leverage: 4, closeFeeBps: 25,
  };
  assert.deepEqual(valueLeveragedPosition(usd, '960001'), {
    policyVersion: 'isolated-v1',
    asset: 'usd',
    direction: 'short',
    quantityUnit: 'USD',
    currency: 'IRR',
    moneyPrecision: 0,
    entryNotionalMinor: '12500000',
    initialMarginMinor: '3125000',
    openFeeMinor: '12500',
    requiredOpenCashMinor: '3137500',
    valuationNotionalMinor: '12000012',
    closeFeeMinor: '30001',
    grossPnlMinor: '499987',
    netPnlMinor: '457486',
    isolatedEquityMinor: '3594986',
    maintenanceMarginMinor: '600001',
    maintenanceBreached: false,
  });
});

test('rounds each charge up and rounds the signed price difference only once', () => {
  const terms = {
    ...gold, quantity: '0.01000000', entryPrice: '100.000001',
    leverage: 2, openFeeBps: 500, closeFeeBps: 500, maintenanceBps: 1000,
  };
  for (const direction of ['long', 'short']) {
    const valued = valueLeveragedPosition({ ...terms, direction }, '101');
    assert.equal(valued.entryNotionalMinor, '100');
    assert.equal(valued.valuationNotionalMinor, '101');
    assert.equal(valued.initialMarginMinor, '51');
    assert.equal(valued.openFeeMinor, '6');
    assert.equal(valued.closeFeeMinor, '6');
    assert.equal(valued.maintenanceMarginMinor, '11');
    assert.equal(valued.grossPnlMinor, '0');
    assert.equal(valued.netPnlMinor, '-12');
  }
});

const maintenance = Object.freeze({
  ...gold, quantity: '1', entryPrice: '100', leverage: 2,
  openFeeBps: 0, closeFeeBps: 0, maintenanceBps: 2000,
});

test('maintenance uses valuation notional and breaches at equality in both directions', () => {
  const cases = [
    { direction: 'long', price: '62.52', equity: '1252', threshold: '1251', breached: false },
    { direction: 'long', price: '62.50', equity: '1250', threshold: '1250', breached: true },
    { direction: 'long', price: '62.49', equity: '1249', threshold: '1250', breached: true },
    { direction: 'short', price: '124.99', equity: '2501', threshold: '2500', breached: false },
    { direction: 'short', price: '125.00', equity: '2500', threshold: '2500', breached: true },
    { direction: 'short', price: '125.01', equity: '2499', threshold: '2501', breached: true },
  ];
  for (const { direction, price, equity, threshold, breached } of cases) {
    const valued = valueLeveragedPosition({ ...maintenance, direction }, price);
    assert.equal(valued.isolatedEquityMinor, equity);
    assert.equal(valued.maintenanceMarginMinor, threshold);
    assert.equal(valued.maintenanceBreached, breached);
  }
  const withCloseFee = valueLeveragedPosition({ ...maintenance, closeFeeBps: 100 }, '62.52');
  assert.equal(withCloseFee.closeFeeMinor, '63');
  assert.equal(withCloseFee.isolatedEquityMinor, '1189');
  assert.equal(withCloseFee.maintenanceBreached, true);
});

test('a price gap reports the signed isolated shortfall for either direction', () => {
  const long = valueLeveragedPosition(maintenance, '1');
  const short = valueLeveragedPosition({ ...maintenance, direction: 'short' }, '201');
  assert.equal(long.isolatedEquityMinor, '-4900');
  assert.equal(short.isolatedEquityMinor, '-5100');
  assert.equal(long.maintenanceBreached, true);
  assert.equal(short.maintenanceBreached, true);
});

test('maximum input sizes remain exact beyond the safe integer range and are JSON-safe', () => {
  const terms = {
    ...gold, quantity: '1000000', entryPrice: '100000000', leverage: 10,
    openFeeBps: 0, closeFeeBps: 0, maintenanceBps: 1,
  };
  const valued = valueLeveragedPosition(terms, '99999999.999999');
  assert.equal(valued.entryNotionalMinor, '10000000000000000');
  assert.equal(valued.valuationNotionalMinor, '9999999999999900');
  assert.equal(valued.initialMarginMinor, '1000000000000000');
  assert.equal(valued.grossPnlMinor, '-100');
  assert.deepEqual(JSON.parse(JSON.stringify(valued)), valued);
});

test('rejects invalid units, directions, quantities, prices and policy rates', () => {
  assert.throws(() => calculateLeveragedOpen(null), /position terms/);
  assert.throws(() => calculateLeveragedOpen({ ...gold, currency: 'IRR' }), /position terms/);
  for (const [field, values] of [
    ['asset', ['gold18', '__proto__']],
    ['direction', ['buy', undefined]],
    ['quantity', [1, '0', '-1', '01', '1e-8', '1\n', '0.000000001', '1000000.00000001']],
    ['entryPrice', [2_000, '0', '2000.0000001', '100000000.000001']],
    ['leverage', ['5', 0, 1.5, 11, NaN]],
    ['openFeeBps', ['0', -1, 0.1, 501]],
    ['closeFeeBps', [undefined, -1, 0.1, 501]],
    ['maintenanceBps', [0, 1.5, 10_000]],
  ]) {
    for (const value of values) {
      assert.throws(() => calculateLeveragedOpen({ ...gold, [field]: value }), new RegExp(field));
    }
  }
  for (const price of [null, 100, '0', '-1', '100.0000001', '100000000.000001']) {
    assert.throws(() => valueLeveragedPosition(gold, price), /valuationPrice/);
  }
});

test('rejects too-small or immediately undercollateralized openings', () => {
  assert.throws(
    () => calculateLeveragedOpen({ ...gold, quantity: '0.00000001' }),
    /entry notional/,
  );
  assert.throws(
    () => calculateLeveragedOpen({ ...gold, leverage: 10, maintenanceBps: 950, closeFeeBps: 50 }),
    /initial margin rate/,
  );
  assert.throws(
    () => calculateLeveragedOpen({ ...maintenance, entryPrice: '0.02', closeFeeBps: 1 }),
    /breach maintenance at entry after rounding/,
  );
});
