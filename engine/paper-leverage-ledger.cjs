'use strict';

const { randomUUID } = require('node:crypto');
const { calculateLeveragedOpen, valueLeveragedPosition } = require('./paper-leverage.cjs');

const MARKETS = {
  gold: { currency: 'USD', sourceUnits: ['USD/fine_troy_ounce'] },
  usd: { currency: 'IRR', sourceUnits: ['IRR/USD', 'IRT/USD'] },
};
const MAX_MINOR = 999_999_999_999_999_999n;
const MAX_OBSERVATION_AGE_MS = 300_000;
const MAX_RETRIEVAL_AGE_MS = 90_000;
const PRICE_SCALE = 1_000_000n;
const MAX_PRICE_MICROS = 100_000_000n * PRICE_SCALE;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS paper_leverage_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id),
  asset TEXT NOT NULL CHECK (asset IN ('gold', 'usd')),
  available_minor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (owner_id, asset)
);
CREATE TABLE IF NOT EXISTS paper_leverage_entries (
  account_id TEXT NOT NULL REFERENCES paper_leverage_accounts(id),
  client_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('credit', 'open')),
  request TEXT NOT NULL,
  cash_delta_minor TEXT NOT NULL,
  balance_after_minor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, client_id)
);
CREATE TABLE IF NOT EXISTS paper_leverage_positions (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  UNIQUE (account_id, client_id),
  FOREIGN KEY (account_id, client_id) REFERENCES paper_leverage_entries(account_id, client_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS paper_leverage_position_account
  ON paper_leverage_positions (account_id, id);
CREATE TABLE IF NOT EXISTS paper_leverage_settlements (
  position_id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  request TEXT NOT NULL,
  balance_after_minor TEXT NOT NULL,
  payload TEXT NOT NULL,
  UNIQUE (account_id, client_id),
  FOREIGN KEY (account_id, position_id) REFERENCES paper_leverage_positions(account_id, id)
);
`;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function requestId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(value)) {
    fail('INVALID_REQUEST_ID');
  }
}

function requestSnapshot(body, fields) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== fields.length || !fields.every(field => Object.hasOwn(body, field))) {
    fail('INVALID_REQUEST');
  }
  requestId(body.clientId);
  return Object.fromEntries(fields.map(field => [field, body[field]]));
}

function timestamp(value) {
  if (typeof value !== 'string') return NaN;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return NaN;
  const canonical = new Date(parsed).toISOString();
  return value === canonical || value === canonical.replace('.000Z', 'Z') ? parsed : NaN;
}

function normalizeQuote(quote, asset, quoteId, now, kind) {
  if (!quote || quote.id !== quoteId || quote.asset !== asset ||
      (kind !== 'MARK' && quote.executable !== true) ||
      !MARKETS[asset].sourceUnits.includes(quote.sourceUnit) ||
      typeof quote.source !== 'string' || !quote.source.trim() || quote.source.length > 120 ||
      typeof quote.symbol !== 'string' || !quote.symbol.trim() || quote.symbol.length > 80 ||
      typeof quote.sourcePrice !== 'string' ||
      !/^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/.test(quote.sourcePrice)) {
    fail(`INVALID_${kind}_QUOTE`);
  }
  const observed = timestamp(quote.observedAt);
  const retrieved = timestamp(quote.retrievedAt);
  if (!Number.isFinite(observed) || !Number.isFinite(retrieved) ||
      observed > retrieved || retrieved > now ||
      now - observed > MAX_OBSERVATION_AGE_MS || now - retrieved > MAX_RETRIEVAL_AGE_MS) {
    fail(`STALE_${kind}_QUOTE`);
  }

  const [whole, fraction = ''] = quote.sourcePrice.split('.');
  let priceMicros = BigInt(whole) * PRICE_SCALE + BigInt(fraction.padEnd(6, '0'));
  if (quote.sourceUnit === 'IRT/USD') priceMicros *= 10n;
  if (priceMicros <= 0n || priceMicros > MAX_PRICE_MICROS) fail(`INVALID_${kind}_QUOTE`);
  const fractionMicros = String(priceMicros % PRICE_SCALE).padStart(6, '0');
  const price = `${priceMicros / PRICE_SCALE}.${fractionMicros}`;
  const provenance = {
    id: quoteId,
    source: quote.source,
    symbol: quote.symbol,
    sourceUnit: quote.sourceUnit,
    sourcePrice: quote.sourcePrice,
    observedAt: quote.observedAt,
    retrievedAt: quote.retrievedAt,
  };
  return { price, provenance, observed };
}

/**
 * Opt-in migration and server-only ledger. The owner ID comes from the
 * authenticated server context. The caller supplies fee and maintenance rates
 * and a synchronous lookup of an executable quote from its trusted cache.
 * The request identifies the price by quote ID. The lookup must bind it to the
 * asset and return the metadata validated in normalizeQuote. It runs under the
 * write lock and should return cached data immediately. Quote times must be UTC
 * ISO strings and must be at most five minutes old (observation) and 90 seconds
 * old (retrieval).
 *
 * Exit uses a separate executable quote lookup by asset, ID and side.
 * Liquidation also requires a fresh, trusted mark and checks maintenance there.
 * A server using the same executable reference for both can supply
 * getLiquidationQuote and use the same quote ID for the mark and exit.
 * Quotes cannot precede the entry observation or, for the fill, the triggering
 * mark. All proceeds and fees use the executable exit price.
 *
 * Monetary fields are integer strings in USD cents or whole IRR. Virtual
 * credits cannot raise the balance above MAX_MINOR. Settlements credit their
 * full nonnegative proceeds, including when those proceeds exceed that limit.
 * A client ID scopes one write to an account. A retry returns the original
 * result even after quotes have expired or the balance has changed.
 */
function createLeverageLedger(db, { getEntryQuote, getExitQuote, getMarkQuote, getLiquidationQuote, policy, now = Date.now }) {
  if (typeof getEntryQuote !== 'function') fail('ENTRY_QUOTE_LOOKUP_REQUIRED');
  if (!db.pragma('foreign_keys', { simple: true })) fail('FOREIGN_KEYS_REQUIRED');
  const { openFeeBps, closeFeeBps, maintenanceBps } = policy;
  db.transaction(() => db.exec(SCHEMA)).immediate();

  const activeOwner = db.prepare('SELECT 1 FROM users WHERE id = ? AND disabled = 0');
  const accountByOwnerAsset = db.prepare(
    'SELECT * FROM paper_leverage_accounts WHERE owner_id = ? AND asset = ?',
  );
  const insertAccount = db.prepare(`
    INSERT INTO paper_leverage_accounts (id, owner_id, asset, available_minor, created_at)
    VALUES (?, ?, ?, '0', ?)
  `);
  const accountById = db.prepare(`
    SELECT a.* FROM paper_leverage_accounts a JOIN users u ON u.id = a.owner_id
    WHERE a.id = ? AND a.owner_id = ? AND (u.disabled = 0 OR ?)
  `);
  const priorEntry = db.prepare(`
    SELECT * FROM paper_leverage_entries WHERE account_id = ? AND client_id = ?
  `);
  const positionByRequest = db.prepare(`
    SELECT payload FROM paper_leverage_positions WHERE account_id = ? AND client_id = ?
  `);
  const ownedPosition = db.prepare(`
    SELECT p.client_id, p.payload, s.payload AS settlement FROM paper_leverage_positions p
    JOIN paper_leverage_accounts a ON a.id = p.account_id
    JOIN users u ON u.id = a.owner_id
    LEFT JOIN paper_leverage_settlements s ON s.position_id = p.id
    WHERE p.id = ? AND a.id = ? AND a.owner_id = ? AND (u.disabled = 0 OR ?)
  `);
  const positionsPage = db.prepare(`
    SELECT p.id, p.payload, s.payload AS settlement FROM paper_leverage_positions p
    LEFT JOIN paper_leverage_settlements s ON s.position_id = p.id
    WHERE p.account_id = ? AND (? IS NULL OR p.rowid <
      (SELECT rowid FROM paper_leverage_positions WHERE account_id = p.account_id AND id = ?))
    ORDER BY p.rowid DESC LIMIT 51
  `);
  const setBalance = db.prepare('UPDATE paper_leverage_accounts SET available_minor = ? WHERE id = ?');
  const insertEntry = db.prepare(`
    INSERT INTO paper_leverage_entries
      (account_id, client_id, kind, request, cash_delta_minor, balance_after_minor, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertPosition = db.prepare(`
    INSERT INTO paper_leverage_positions (id, account_id, client_id, payload) VALUES (?, ?, ?, ?)
  `);
  const settlementByRequest = db.prepare(`
    SELECT request, balance_after_minor, payload FROM paper_leverage_settlements
    WHERE account_id = ? AND client_id = ?
  `);
  const insertSettlement = db.prepare(`
    INSERT INTO paper_leverage_settlements
      (position_id, account_id, client_id, request, balance_after_minor, payload)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  function requireAccount(ownerId, accountId, allowDisabled = false) {
    const row = accountById.get(accountId, ownerId, Number(allowDisabled));
    if (!row) fail('LEVERAGE_ACCOUNT_NOT_FOUND');
    return row;
  }

  function accountView(row) {
    return {
      id: row.id,
      asset: row.asset,
      currency: MARKETS[row.asset].currency,
      availableMinor: row.available_minor,
      createdAt: row.created_at,
    };
  }

  function positionView(row) {
    const position = JSON.parse(row.payload);
    if (!row.settlement) return position;
    const settlement = JSON.parse(row.settlement);
    return { ...position, status: settlement.status, settlement };
  }

  const createAccount = db.transaction((ownerId, asset) => {
    if (asset !== 'gold' && asset !== 'usd') fail('INVALID_ASSET');
    if (!activeOwner.get(ownerId)) fail('LEVERAGE_OWNER_NOT_FOUND');
    const existing = accountByOwnerAsset.get(ownerId, asset);
    if (existing) return accountView(existing);
    const id = randomUUID();
    insertAccount.run(id, ownerId, asset, new Date(now()).toISOString());
    return accountView(requireAccount(ownerId, id));
  }).immediate;

  function findRetry(accountId, clientId, kind, request) {
    const row = priorEntry.get(accountId, clientId);
    if ((row && (row.kind !== kind || row.request !== request)) ||
        (!row && settlementByRequest.get(accountId, clientId))) {
      fail('IDEMPOTENCY_CONFLICT');
    }
    return row;
  }

  function recordEntry(account, clientId, kind, request, delta, at) {
    const next = BigInt(account.available_minor) + delta;
    if (next < 0n) fail('INSUFFICIENT_LEVERAGE_CASH');
    if (next > MAX_MINOR) fail('LEVERAGE_BALANCE_LIMIT');
    const availableMinor = String(next);
    setBalance.run(availableMinor, account.id);
    insertEntry.run(account.id, clientId, kind, request, String(delta), availableMinor, at);
    return availableMinor;
  }

  const creditAccount = db.transaction((ownerId, accountId, body) => {
    const input = requestSnapshot(body, ['clientId', 'amountMinor']);
    if (typeof input.amountMinor !== 'string' || !/^[1-9]\d{0,17}$/.test(input.amountMinor)) {
      fail('INVALID_CREDIT_AMOUNT');
    }
    const account = requireAccount(ownerId, accountId);
    const request = JSON.stringify(input);
    const old = findRetry(accountId, input.clientId, 'credit', request);
    const availableMinor = old?.balance_after_minor ?? recordEntry(
      account, input.clientId, 'credit', request, BigInt(input.amountMinor), new Date(now()).toISOString(),
    );
    return { amountMinor: input.amountMinor, availableMinor };
  }).immediate;

  const openPosition = db.transaction((ownerId, accountId, body) => {
    const input = requestSnapshot(body, ['clientId', 'quoteId', 'direction', 'quantity', 'leverage']);
    requestId(input.quoteId);
    if ((input.direction !== 'long' && input.direction !== 'short') ||
        typeof input.quantity !== 'string' || !Number.isSafeInteger(input.leverage)) {
      fail('INVALID_POSITION_TERMS');
    }
    const account = requireAccount(ownerId, accountId);
    const request = JSON.stringify(input);
    const old = findRetry(accountId, input.clientId, 'open', request);
    if (old) {
      return {
        position: JSON.parse(positionByRequest.get(accountId, input.clientId).payload),
        availableMinor: old.balance_after_minor,
      };
    }

    const quote = getEntryQuote(account.asset, input.quoteId);
    const openedAtMs = now();
    const { price: entryPrice, provenance } = normalizeQuote(quote, account.asset, input.quoteId, openedAtMs, 'ENTRY');
    const terms = {
      asset: account.asset,
      direction: input.direction,
      quantity: input.quantity,
      entryPrice,
      leverage: input.leverage,
      openFeeBps,
      closeFeeBps,
      maintenanceBps,
    };
    const calculation = calculateLeveragedOpen(terms);
    const openedAt = new Date(openedAtMs).toISOString();
    const position = {
      id: randomUUID(), accountId, openedAt, terms, quote: provenance, ...calculation,
    };
    const availableMinor = recordEntry(
      account, input.clientId, 'open', request, -BigInt(calculation.requiredOpenCashMinor), openedAt,
    );
    insertPosition.run(position.id, accountId, input.clientId, JSON.stringify(position));
    return { position, availableMinor };
  }).immediate;

  const settlePosition = db.transaction((ownerId, accountId, body, mode) => {
    const forced = mode === 'liquidated';
    const fields = ['clientId', 'positionId', 'exitQuoteId'];
    if (forced) fields.push('markQuoteId');
    const input = requestSnapshot(body, fields);
    requestId(input.positionId);
    requestId(input.exitQuoteId);
    if (forced) requestId(input.markQuoteId);
    // Forced risk settlement applies to existing positions even after login is disabled.
    const account = requireAccount(ownerId, accountId, forced);
    const request = JSON.stringify({ mode, ...input });
    if (priorEntry.get(accountId, input.clientId)) fail('IDEMPOTENCY_CONFLICT');
    const previous = settlementByRequest.get(accountId, input.clientId);
    if (previous) {
      if (previous.request !== request) fail('IDEMPOTENCY_CONFLICT');
      return { settlement: JSON.parse(previous.payload), availableMinor: previous.balance_after_minor };
    }

    const row = ownedPosition.get(input.positionId, accountId, ownerId, Number(forced));
    if (!row) fail('LEVERAGE_POSITION_NOT_FOUND');
    if (row.settlement) fail('LEVERAGE_POSITION_CLOSED');
    const position = JSON.parse(row.payload);
    const opening = calculateLeveragedOpen(position.terms);
    if (opening.policyVersion !== position.policyVersion) fail('UNSUPPORTED_LEVERAGE_POLICY');
    const entry = priorEntry.get(accountId, row.client_id);
    if (opening.asset !== account.asset ||
        Object.keys(opening).some(key => opening[key] !== position[key]) ||
        entry?.kind !== 'open' || entry.cash_delta_minor !== `-${opening.requiredOpenCashMinor}`) {
      fail('LEVERAGE_OPENING_MISMATCH');
    }

    const exitSide = opening.direction === 'long' ? 'sell' : 'buy';
    let markQuote = null;
    let exitQuote;
    if (forced && typeof getLiquidationQuote === 'function') {
      exitQuote = getLiquidationQuote(account.asset, input.exitQuoteId, exitSide);
      markQuote = exitQuote;
    } else {
      if (typeof getExitQuote !== 'function') fail('EXIT_QUOTE_LOOKUP_REQUIRED');
      if (forced && typeof getMarkQuote !== 'function') fail('MARK_QUOTE_LOOKUP_REQUIRED');
      markQuote = forced ? getMarkQuote(account.asset, input.markQuoteId) : null;
      exitQuote = getExitQuote(account.asset, input.exitQuoteId, exitSide);
    }
    const closedAtMs = now();
    const entryObserved = timestamp(position.quote?.observedAt);
    const openedAt = timestamp(position.openedAt);
    if (!Number.isFinite(entryObserved) || !Number.isFinite(openedAt) || closedAtMs < openedAt) {
      fail('LEVERAGE_OPENING_MISMATCH');
    }

    let maintenance = null;
    let earliestExit = entryObserved;
    if (forced) {
      const mark = normalizeQuote(markQuote, account.asset, input.markQuoteId, closedAtMs, 'MARK');
      if (mark.observed < entryObserved) fail('STALE_MARK_QUOTE');
      const measured = valueLeveragedPosition(position.terms, mark.price);
      if (!measured.maintenanceBreached) fail('MAINTENANCE_NOT_BREACHED');
      maintenance = {
        price: mark.price,
        quote: mark.provenance,
        isolatedEquityMinor: measured.isolatedEquityMinor,
        maintenanceMarginMinor: measured.maintenanceMarginMinor,
      };
      earliestExit = mark.observed;
    }
    if (exitQuote?.side !== exitSide) fail('INVALID_EXIT_QUOTE');
    const exit = normalizeQuote(exitQuote, account.asset, input.exitQuoteId, closedAtMs, 'EXIT');
    if (exit.observed < earliestExit) fail('STALE_EXIT_QUOTE');
    const valued = valueLeveragedPosition(position.terms, exit.price);
    const equity = BigInt(valued.isolatedEquityMinor);
    const cashCredit = equity > 0n ? equity : 0n;
    const availableMinor = String(BigInt(account.available_minor) + cashCredit);
    const settlement = {
      positionId: position.id,
      clientId: input.clientId,
      status: mode,
      closedAt: new Date(closedAtMs).toISOString(),
      policyVersion: position.policyVersion,
      currency: opening.currency,
      moneyPrecision: opening.moneyPrecision,
      initialMarginMinor: opening.initialMarginMinor,
      exitPrice: exit.price,
      exitQuote: { ...exit.provenance, side: exitSide },
      maintenance,
      grossPnlMinor: valued.grossPnlMinor,
      closeFeeMinor: valued.closeFeeMinor,
      netPnlMinor: valued.netPnlMinor,
      isolatedEquityMinor: valued.isolatedEquityMinor,
      cashCreditMinor: String(cashCredit),
      shortfallMinor: String(equity < 0n ? -equity : 0n),
      accountPnlMinor: String(cashCredit - BigInt(opening.requiredOpenCashMinor)),
    };
    setBalance.run(availableMinor, accountId);
    insertSettlement.run(position.id, accountId, input.clientId, request, availableMinor, JSON.stringify(settlement));
    return { settlement, availableMinor };
  }).immediate;

  return {
    createAccount,
    creditAccount,
    openPosition,
    closePosition: (ownerId, accountId, body) => settlePosition(ownerId, accountId, body, 'closed'),
    liquidatePosition: (ownerId, accountId, body) => settlePosition(ownerId, accountId, body, 'liquidated'),
    findAccount(ownerId, asset) {
      if (!activeOwner.get(ownerId)) return null;
      const row = accountByOwnerAsset.get(ownerId, asset);
      return row ? accountView(row) : null;
    },
    getAccount: (ownerId, accountId) => accountView(requireAccount(ownerId, accountId)),
    listPositions(ownerId, accountId, before = null) {
      requireAccount(ownerId, accountId);
      if (before && !ownedPosition.get(before, accountId, ownerId, 0)) fail('LEVERAGE_POSITION_NOT_FOUND');
      const rows = positionsPage.all(accountId, before, before);
      const page = rows.slice(0, 50);
      return { positions: page.map(positionView), nextCursor: rows.length > 50 ? page.at(-1).id : null };
    },
    getPosition(ownerId, accountId, positionId) {
      const row = ownedPosition.get(positionId, accountId, ownerId, 0);
      if (!row) fail('LEVERAGE_POSITION_NOT_FOUND');
      return positionView(row);
    },
  };
}

module.exports = { createLeverageLedger };
