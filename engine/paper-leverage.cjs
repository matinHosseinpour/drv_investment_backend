'use strict';

const POLICY_VERSION = 'isolated-v1';
const BPS = 10_000n;
const MAX_LEVERAGE = 10;
const MAX_FEE_BPS = 500;
const MAX_MAINTENANCE_BPS = 9_999;
const QUANTITY_DECIMALS = 8;
const PRICE_DECIMALS = 6;
const MAX_QUANTITY = 1_000_000n;
const MAX_PRICE = 100_000_000n;
const MARKETS = {
  gold: { quantityUnit: 'fine_troy_ounce', currency: 'USD', moneyPrecision: 2 },
  usd: { quantityUnit: 'USD', currency: 'IRR', moneyPrecision: 0 },
};
const TERM_FIELDS = [
  'asset', 'direction', 'quantity', 'entryPrice', 'leverage',
  'openFeeBps', 'closeFeeBps', 'maintenanceBps',
];

/**
 * Isolated virtual position, version isolated-v1.
 * Quantity and prices are positive decimal strings in the asset's quantity unit
 * and settlement currency per quantity unit, respectively. Gold uses fine troy
 * ounces and USD. Dollars use USD and IRR. There is no currency conversion.
 * Quantity permits up to 8 decimal places and 1,000,000 units. Entry and valuation
 * prices permit up to 6 decimal places and 100,000,000 currency units per unit.
 * Leverage is a whole multiplier (1–10). Rates are whole basis points
 * (1 bps = 0.01%). Each fee is 0–500 bps. Maintenance is 1–9,999 bps, and
 * leverage × (maintenance + close fee) must be strictly below 10,000.
 *
 * All *Minor results are integer strings in USD cents or whole IRR. Each
 * notional is displayed rounded down. Margin and fees round up from the exact
 * relevant notional. Gross P&L applies direction to the exact change in notional
 * and rounds toward zero once. Entry notional must be at least one minor unit.
 *
 * Opening cash covers isolated initial margin plus the fee paid at entry.
 * At valuation, maintenance uses current notional; isolated equity is initial
 * margin plus gross P&L less the estimated close fee. Equality breaches the
 * maintenance threshold. An entry that already breaches after rounding is
 * rejected. Signed equity preserves any shortfall after a gap for later
 * settlement policy. Actual close accounting can use the same calculation with
 * the accepted exit price. Persist the original terms and policy version at
 * opening. Quote provenance, balances and ledger writes belong to the caller.
 *
 * @typedef {object} PositionTerms
 * @property {'gold'|'usd'} asset
 * @property {'long'|'short'} direction
 * @property {string} quantity
 * @property {string} entryPrice
 * @property {number} leverage
 * @property {number} openFeeBps
 * @property {number} closeFeeBps
 * @property {number} maintenanceBps
 */

function positiveDecimal(value, places, max, field) {
  const pattern = new RegExp(`^(0|[1-9]\\d{0,8})(?:\\.(\\d{1,${places}}))?$`);
  const match = typeof value === 'string' && pattern.exec(value);
  if (!match) {
    throw new TypeError(`${field} must be a decimal string with at most ${places} fractional digits`);
  }
  const scale = 10n ** BigInt(places);
  const scaled = BigInt(match[1]) * scale + BigInt((match[2] ?? '').padEnd(places, '0'));
  if (scaled <= 0n || scaled > max * scale) {
    throw new RangeError(`${field} must be greater than zero and at most ${max}`);
  }
  return scaled;
}

function boundedInteger(value, min, max, field) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${field} must be an integer from ${min} to ${max}`);
  }
  return BigInt(value);
}

function roundUp(numerator, denominator) {
  return (numerator + denominator - 1n) / denominator;
}

function charge(notionalNumerator, notionalDivisor, rateBps) {
  return roundUp(notionalNumerator * rateBps, notionalDivisor * BPS);
}

function preparePosition(terms) {
  if (!terms || typeof terms !== 'object' || Array.isArray(terms) ||
      Object.keys(terms).some(field => !TERM_FIELDS.includes(field))) {
    throw new TypeError('Expected isolated position terms');
  }
  const { asset, direction } = terms;
  if (asset !== 'gold' && asset !== 'usd') {
    throw new RangeError('asset must be gold or usd');
  }
  if (direction !== 'long' && direction !== 'short') {
    throw new RangeError('direction must be long or short');
  }

  const quantity = positiveDecimal(terms.quantity, QUANTITY_DECIMALS, MAX_QUANTITY, 'quantity');
  const entryPrice = positiveDecimal(terms.entryPrice, PRICE_DECIMALS, MAX_PRICE, 'entryPrice');
  const leverage = boundedInteger(terms.leverage, 1, MAX_LEVERAGE, 'leverage');
  const openFeeBps = boundedInteger(terms.openFeeBps, 0, MAX_FEE_BPS, 'openFeeBps');
  const closeFeeBps = boundedInteger(terms.closeFeeBps, 0, MAX_FEE_BPS, 'closeFeeBps');
  const maintenanceBps = boundedInteger(terms.maintenanceBps, 1, MAX_MAINTENANCE_BPS, 'maintenanceBps');
  if (leverage * (maintenanceBps + closeFeeBps) >= BPS) {
    throw new RangeError('maintenance and close fee must leave room below the initial margin rate');
  }

  const market = MARKETS[asset];
  const notionalDivisor = 10n ** BigInt(QUANTITY_DECIMALS + PRICE_DECIMALS - market.moneyPrecision);
  const entryNumerator = quantity * entryPrice;
  const entryNotional = entryNumerator / notionalDivisor;
  if (entryNotional === 0n) {
    throw new RangeError('entry notional must be at least one minor unit');
  }
  const initialMargin = roundUp(entryNumerator, notionalDivisor * leverage);
  const openFee = charge(entryNumerator, notionalDivisor, openFeeBps);
  const closeFeeAtEntry = charge(entryNumerator, notionalDivisor, closeFeeBps);
  const maintenanceAtEntry = charge(entryNumerator, notionalDivisor, maintenanceBps);
  if (initialMargin - closeFeeAtEntry <= maintenanceAtEntry) {
    throw new RangeError('position would breach maintenance at entry after rounding');
  }

  const opening = {
    policyVersion: POLICY_VERSION,
    asset,
    direction,
    ...market,
    entryNotionalMinor: String(entryNotional),
    initialMarginMinor: String(initialMargin),
    openFeeMinor: String(openFee),
    requiredOpenCashMinor: String(initialMargin + openFee),
  };
  return {
    opening, quantity, entryNumerator, notionalDivisor, initialMargin,
    openFee, closeFeeBps, maintenanceBps,
  };
}

/** @param {PositionTerms} terms */
function calculateLeveragedOpen(terms) {
  return preparePosition(terms).opening;
}

/**
 * @param {PositionTerms} terms The original terms recorded at entry.
 * @param {string} valuationPrice Settlement currency per quantity unit.
 */
function valueLeveragedPosition(terms, valuationPrice) {
  const {
    opening, quantity, entryNumerator, notionalDivisor, initialMargin,
    openFee, closeFeeBps, maintenanceBps,
  } = preparePosition(terms);
  const price = positiveDecimal(valuationPrice, PRICE_DECIMALS, MAX_PRICE, 'valuationPrice');
  const currentNumerator = quantity * price;
  const directionSign = opening.direction === 'long' ? 1n : -1n;
  const grossPnl = directionSign * (currentNumerator - entryNumerator) / notionalDivisor;
  const closeFee = charge(currentNumerator, notionalDivisor, closeFeeBps);
  const maintenanceMargin = charge(currentNumerator, notionalDivisor, maintenanceBps);
  const isolatedEquity = initialMargin + grossPnl - closeFee;

  return {
    ...opening,
    valuationNotionalMinor: String(currentNumerator / notionalDivisor),
    closeFeeMinor: String(closeFee),
    grossPnlMinor: String(grossPnl),
    netPnlMinor: String(grossPnl - openFee - closeFee),
    isolatedEquityMinor: String(isolatedEquity),
    maintenanceMarginMinor: String(maintenanceMargin),
    maintenanceBreached: isolatedEquity <= maintenanceMargin,
  };
}

module.exports = { calculateLeveragedOpen, valueLeveragedPosition };
