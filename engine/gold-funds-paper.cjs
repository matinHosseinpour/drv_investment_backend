'use strict';

const {createHash} = require('node:crypto');
const {decimal, SimulationError} = require('./simulator.cjs');
const {items} = require('../seed/gold-funds-list.json');

const funds = new Set(items.map(item => item.slug));
const initialCash = '1000000000';
const pageSize = 50;
const maxObservationAge = 120_000;
const maxRetrievalAge = 90_000;

const schema = `
CREATE TABLE IF NOT EXISTS gold_fund_paper_wallets (
  owner_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cash_rial TEXT NOT NULL,
  initial_cash_rial TEXT NOT NULL,
  realized_rial TEXT NOT NULL DEFAULT '0',
  sequence INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS gold_fund_paper_positions (
  owner_id TEXT NOT NULL REFERENCES gold_fund_paper_wallets(owner_id) ON DELETE CASCADE,
  fund TEXT NOT NULL,
  instrument TEXT NOT NULL,
  quantity TEXT NOT NULL,
  cost_rial TEXT NOT NULL,
  PRIMARY KEY (owner_id, fund)
);
CREATE TABLE IF NOT EXISTS gold_fund_paper_orders (
  owner_id TEXT NOT NULL REFERENCES gold_fund_paper_wallets(owner_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  client_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result TEXT NOT NULL,
  PRIMARY KEY (owner_id, sequence),
  UNIQUE (owner_id, client_id)
);
`;

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = (code, status = 400) => { throw new SimulationError(code, status); };
const isListedFund = fund => typeof fund === 'string' && funds.has(fund);

function assertFund(fund) {
  if (!isListedFund(fund)) fail('FUND_NOT_FOUND', 404);
}

function timestamp(value) {
  if (typeof value !== 'string') return NaN;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return NaN;
  const iso = new Date(parsed).toISOString();
  return value === iso || value === iso.replace('.000Z', 'Z') ? parsed : NaN;
}

function tsetmcUrl(value, instrument) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['www.tsetmc.com', 'cdn.tsetmc.com', 'tsetmc.com'].includes(url.host) ||
        url.username || url.password) return false;
    return url.pathname === '/api/ClosingPrice/GetMarketWatch' ||
      url.pathname === '/api/ClosingPrice/GetClosingPriceInfo/' + instrument ||
      url.pathname === '/InstInfo/' + instrument;
  } catch {
    return false;
  }
}

function executionQuote(fund, raw, now) {
  if (!raw || raw.source !== 'TSETMC' ||
      typeof raw.instrument !== 'string' || !/^\d{1,20}$/.test(raw.instrument) ||
      !tsetmcUrl(raw.sourceUrl, raw.instrument) ||
      typeof raw.priceRial !== 'string' || !/^[1-9]\d{0,14}$/.test(raw.priceRial) ||
      raw.synthetic || raw.archival || raw.executable === false) fail('QUOTE_UNAVAILABLE', 409);

  const observed = timestamp(raw.observedAt), retrieved = timestamp(raw.retrievedAt);
  if (!Number.isFinite(observed) || !Number.isFinite(retrieved) || observed > retrieved || retrieved > now ||
      now - observed > maxObservationAge || now - retrieved > maxRetrievalAge) fail('QUOTE_STALE', 409);
  const {instrument, priceRial, source, sourceUrl} = raw;
  const terms = {fund, instrument, priceRial, source, sourceUrl, observedAt: new Date(observed).toISOString()};
  // Refetching the same observation extends retrieval freshness, not the quote identity.
  return {id: digest(terms), ...terms, retrievedAt: new Date(retrieved).toISOString()};
}

function orderTerms(body) {
  const keys = ['clientId', 'fund', 'side', 'quantity', 'quoteId'];
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== keys.length || !keys.every(key => Object.hasOwn(body, key))) {
    fail('INVALID_PAPER_ORDER');
  }
  const {clientId, fund, side, quantity, quoteId} = body;
  assertFund(fund);
  if ((side !== 'buy' && side !== 'sell') || typeof clientId !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(clientId) ||
      typeof quoteId !== 'string' || !/^[a-f0-9]{64}$/.test(quoteId)) fail('INVALID_PAPER_ORDER');
  try {
    decimal(quantity, 0);
  } catch (error) {
    if (!(error instanceof SimulationError)) throw error;
    fail('INVALID_PAPER_QUANTITY');
  }
  return {clientId, fund, side, quantity, quoteId};
}

function walletView(row) {
  return {
    cashRial: row?.cash_rial ?? initialCash,
    initialCashRial: row?.initial_cash_rial ?? initialCash,
    realizedPnlRial: row?.realized_rial ?? '0',
  };
}

function createGoldFundsPaperLedger(db, {getQuote, now = Date.now, recordOrder = () => {}}) {
  db.transaction(() => db.exec(schema)).immediate();
  const enabledOwner = db.prepare('SELECT 1 FROM users WHERE id = ? AND disabled = 0');
  const wallet = db.prepare('SELECT * FROM gold_fund_paper_wallets WHERE owner_id = ?');
  const position = db.prepare('SELECT * FROM gold_fund_paper_positions WHERE owner_id = ? AND fund = ?');
  const positions = db.prepare(`
    SELECT fund, instrument, quantity, cost_rial AS costBasisRial FROM gold_fund_paper_positions
    WHERE owner_id = ? ORDER BY fund
  `);
  const history = db.prepare(`
    SELECT sequence, result FROM gold_fund_paper_orders
    WHERE owner_id = ? AND (? IS NULL OR sequence < ?) ORDER BY sequence DESC LIMIT ?
  `);
  const retry = db.prepare('SELECT request_hash, result FROM gold_fund_paper_orders WHERE owner_id = ? AND client_id = ?');
  const saveWallet = db.prepare(`
    INSERT INTO gold_fund_paper_wallets (owner_id, cash_rial, initial_cash_rial, realized_rial, sequence)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(owner_id) DO UPDATE SET cash_rial = excluded.cash_rial,
      realized_rial = excluded.realized_rial, sequence = excluded.sequence
  `);
  const savePosition = db.prepare(`
    INSERT INTO gold_fund_paper_positions (owner_id, fund, instrument, quantity, cost_rial) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(owner_id, fund) DO UPDATE SET quantity = excluded.quantity, cost_rial = excluded.cost_rial
  `);
  const removePosition = db.prepare('DELETE FROM gold_fund_paper_positions WHERE owner_id = ? AND fund = ?');
  const saveOrder = db.prepare('INSERT INTO gold_fund_paper_orders VALUES (?, ?, ?, ?, ?)');

  function authorizeOwner(ownerId) {
    if (!enabledOwner.get(ownerId)) fail('PAPER_OWNER_NOT_FOUND', 404);
  }

  const summary = db.transaction((ownerId, fund, cursor) => {
    authorizeOwner(ownerId);
    if (cursor !== undefined && (typeof cursor !== 'string' || !/^[1-9]\d{0,15}$/.test(cursor) ||
        !Number.isSafeInteger(Number(cursor)))) fail('INVALID_PAPER_CURSOR');
    let quote = null;
    if (fund !== undefined) {
      assertFund(fund);
      try {
        const raw = getQuote(fund);
        quote = executionQuote(fund, raw, now());
      } catch (error) {
        if (!(error instanceof SimulationError)) throw error;
      }
    }
    const before = cursor === undefined ? null : Number(cursor);
    const rows = history.all(ownerId, before, before, pageSize + 1);
    const page = rows.slice(0, pageSize);
    return {
      currency: 'IRR', wallet: walletView(wallet.get(ownerId)), positions: positions.all(ownerId),
      events: page.map(row => JSON.parse(row.result).event),
      nextCursor: rows.length > pageSize ? String(page.at(-1).sequence) : null,
      quote,
    };
  });

  const order = db.transaction((ownerId, body) => {
    authorizeOwner(ownerId);
    const terms = orderTerms(body);
    const {clientId, fund, side, quantity, quoteId} = terms;
    const requestHash = digest(terms);
    const previous = retry.get(ownerId, clientId);
    if (previous) {
      if (previous.request_hash !== requestHash) fail('IDEMPOTENCY_CONFLICT', 409);
      return JSON.parse(previous.result);
    }

    const raw = getQuote(fund);
    const filledAt = now();
    const quote = executionQuote(fund, raw, filledAt);
    if (quote.id !== quoteId) fail('PRICE_CHANGED', 409);
    const account = wallet.get(ownerId), held = position.get(ownerId, fund);
    if (held && held.instrument !== quote.instrument) fail('FUND_INSTRUMENT_CHANGED', 409);

    const current = walletView(account);
    const quantityUnits = BigInt(quantity), heldUnits = BigInt(held?.quantity ?? '0');
    const total = quantityUnits * BigInt(quote.priceRial);
    const cost = BigInt(held?.cost_rial ?? '0');
    const buying = side === 'buy';
    const cash = BigInt(current.cashRial);
    if (buying && total > cash) fail('INSUFFICIENT_CASH', 409);
    if (!buying && quantityUnits > heldUnits) fail('INSUFFICIENT_UNITS', 409);

    // Allocate the average cost in whole rials. A full sale consumes the exact remainder.
    const basis = buying ? total : cost * quantityUnits / heldUnits;
    const realized = buying ? 0n : total - basis;
    const remaining = heldUnits + (buying ? quantityUnits : -quantityUnits);
    const nextCash = String(cash + (buying ? -total : total));
    const nextRealized = String(BigInt(current.realizedPnlRial) + realized);
    const sequence = (account?.sequence ?? 0) + 1;
    saveWallet.run(ownerId, nextCash, current.initialCashRial, nextRealized, sequence);
    if (remaining > 0n) {
      savePosition.run(ownerId, fund, quote.instrument, String(remaining), String(cost + (buying ? basis : -basis)));
    } else {
      removePosition.run(ownerId, fund);
    }
    const event = {
      id: String(sequence), clientId, fund, instrument: quote.instrument, side, quantity,
      priceRial: quote.priceRial, totalRial: String(total), feeRial: '0',
      costBasisRial: String(basis), realizedPnlRial: String(realized), quote,
      createdAt: new Date(filledAt).toISOString(),
    };
    const result = {event, wallet: {cashRial: nextCash, initialCashRial: current.initialCashRial, realizedPnlRial: nextRealized}};
    saveOrder.run(ownerId, sequence, clientId, requestHash, JSON.stringify(result));
    recordOrder(ownerId, event);
    return result;
  });

  return {summary, order: order.immediate};
}

module.exports = {createGoldFundsPaperLedger, isListedFund};
