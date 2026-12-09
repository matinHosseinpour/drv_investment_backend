import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';

import ledgerModule from '../engine/paper-leverage-ledger.cjs';
import storeModule from '../tools/store.cjs';

const require = createRequire(import.meta.url);
const { createLeverageLedger } = ledgerModule;
const { openStore } = storeModule;
const owner = 'paper-owner';
const other = 'other-owner';
const now = Date.parse('2026-08-03T08:30:00Z');
const policy = { openFeeBps: 10, closeFeeBps: 20, maintenanceBps: 500 };
const quote = Object.freeze({
  id: 'synthetic_quote_001',
  asset: 'gold',
  source: 'synthetic-test-feed',
  symbol: 'XAUUSD',
  sourceUnit: 'USD/fine_troy_ounce',
  sourcePrice: '2000',
  executable: true,
  observedAt: '2026-08-03T08:29:00Z',
  retrievedAt: '2026-08-03T08:29:30.000Z',
});
const openRequest = Object.freeze({
  clientId: 'virtual_open_0001',
  quoteId: quote.id,
  direction: 'long',
  quantity: '2.5',
  leverage: 5,
});
const creditRequest = Object.freeze({ clientId: 'virtual_credit_01', amountMinor: '150000' });
const feed = (asset, id) => asset === quote.asset && id === quote.id ? quote : null;
const exitQuote = {
  ...quote, id: 'synthetic_exit_0001', side: 'sell', sourcePrice: '2120', observedAt: '2026-08-03T08:29:25Z',
};
const markQuote = {
  ...quote, id: 'synthetic_mark_0001', sourcePrice: '1650', observedAt: '2026-08-03T08:29:15Z',
  executable: false,
};

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'paper-leverage-ledger-'));
  const db = openStore(directory);
  const connections = [db];
  t.after(() => {
    for (const connection of connections) {
      if (connection.open) connection.close();
    }
    rmSync(directory, { recursive: true, force: true });
  });
  const insertUser = db.prepare(`
    INSERT INTO users (id, username, name, password, role, created_at)
    VALUES (?, ?, 'Synthetic user', 'test-placeholder', 'user', ?)
  `);
  for (const id of [owner, other]) insertUser.run(id, id, new Date(now).toISOString());
  const makeLedger = (database = db, getEntryQuote = feed, options = {}) =>
    createLeverageLedger(database, { getEntryQuote, policy, now: () => now, ...options });
  function reopen() {
    const connection = openStore(directory);
    connections.push(connection);
    return connection;
  }
  return { db, directory, makeLedger, reopen };
}

function rowCount(db, table) {
  return db.prepare(`SELECT count(*) AS count FROM paper_leverage_${table}`).get().count;
}

test('additive migration keeps a legacy cash wallet intact and isolates each owner and asset', t => {
  const { db, makeLedger } = fixture(t);
  db.prepare(`
    INSERT INTO sim_wallets (id, user_id, asset, currency, cash_cents, deposits_cents,
      withdrawals_cents, fee_bps, spread_bps, created_at)
    VALUES ('legacy-gold', ?, 'gold', 'USD', '700001', '700001', '0', 0, 0, ?)
  `).run(owner, new Date(now).toISOString());
  const legacyWallet = db.prepare('SELECT * FROM sim_wallets WHERE id = ?');
  const before = legacyWallet.get('legacy-gold');

  const ledger = makeLedger();
  const gold = ledger.createAccount(owner, 'gold');
  const usd = ledger.createAccount(owner, 'usd');
  const otherGold = ledger.createAccount(other, 'gold');
  assert.equal(gold.currency, 'USD');
  assert.equal(usd.currency, 'IRR');
  assert.equal(new Set([gold.id, usd.id, otherGold.id]).size, 3);
  assert.deepEqual(makeLedger().createAccount(owner, 'gold'), gold);
  ledger.creditAccount(owner, gold.id, creditRequest);
  const { position, availableMinor } = ledger.openPosition(owner, gold.id, openRequest);
  assert.equal(availableMinor, '49500');
  assert.equal(position.initialMarginMinor, '100000');
  assert.equal(position.openFeeMinor, '500');
  assert.equal(position.requiredOpenCashMinor, '100500');
  assert.equal(position.policyVersion, 'isolated-v1');
  assert.equal(ledger.getAccount(owner, usd.id).availableMinor, '0');
  assert.equal(ledger.getAccount(other, otherGold.id).availableMinor, '0');
  assert.deepEqual(legacyWallet.get('legacy-gold'), before);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

  assert.throws(() => ledger.openPosition(other, gold.id, openRequest), { code: 'LEVERAGE_ACCOUNT_NOT_FOUND' });
  assert.throws(() => ledger.creditAccount(other, gold.id, creditRequest), { code: 'LEVERAGE_ACCOUNT_NOT_FOUND' });
  assert.throws(() => ledger.getPosition(other, gold.id, position.id), { code: 'LEVERAGE_POSITION_NOT_FOUND' });
  db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(owner);
  assert.throws(() => ledger.openPosition(owner, gold.id, openRequest), { code: 'LEVERAGE_ACCOUNT_NOT_FOUND' });
  assert.throws(() => ledger.createAccount(owner, 'gold'), { code: 'LEVERAGE_OWNER_NOT_FOUND' });
});

test('position preserves entry terms, both price units and trusted quote provenance', t => {
  const { makeLedger } = fixture(t);
  const usdQuote = {
    ...quote, asset: 'usd', symbol: 'USD-IRT', sourceUnit: 'IRT/USD', sourcePrice: '325001.25',
  };
  const ledger = makeLedger(undefined, (asset, id) => {
    assert.equal(asset, 'usd');
    assert.equal(id, usdQuote.id);
    return usdQuote;
  });
  const { id } = ledger.createAccount(owner, 'usd');
  ledger.creditAccount(owner, id, { ...creditRequest, amountMinor: '1000000' });
  const { position, availableMinor } = ledger.openPosition(owner, id, {
    ...openRequest, direction: 'short', quantity: '1',
  });
  assert.equal(availableMinor, '346746');
  assert.deepEqual(position.terms, {
    asset: 'usd', direction: 'short', quantity: '1', entryPrice: '3250012.500000',
    leverage: 5, ...policy,
  });
  assert.deepEqual(position.quote, {
    id: quote.id, source: quote.source, symbol: 'USD-IRT', sourceUnit: 'IRT/USD',
    sourcePrice: '325001.25', observedAt: quote.observedAt, retrievedAt: quote.retrievedAt,
  });
  assert.equal(position.currency, 'IRR');
  assert.equal(position.policyVersion, 'isolated-v1');
  assert.deepEqual(ledger.getPosition(owner, id, position.id), position);
});

test('insufficient cash reserves nothing and a later funded attempt can succeed', t => {
  const { db, makeLedger } = fixture(t);
  const ledger = makeLedger();
  const { id } = ledger.createAccount(owner, 'gold');
  ledger.creditAccount(owner, id, { ...creditRequest, amountMinor: '100499' });
  assert.throws(() => ledger.openPosition(owner, id, openRequest), { code: 'INSUFFICIENT_LEVERAGE_CASH' });
  assert.equal(rowCount(db, 'entries'), 1);
  assert.equal(rowCount(db, 'positions'), 0);
  assert.equal(ledger.getAccount(owner, id).availableMinor, '100499');
  ledger.creditAccount(owner, id, { clientId: 'virtual_credit_02', amountMinor: '1' });
  assert.equal(ledger.openPosition(owner, id, openRequest).availableMinor, '0');
});

test('retries return original balances and position, with conflicts scoped to the account', t => {
  const { db, makeLedger } = fixture(t);
  const ledger = makeLedger();
  const { id } = ledger.createAccount(owner, 'gold');
  const funding = ledger.creditAccount(owner, id, creditRequest);
  const opened = ledger.openPosition(owner, id, openRequest);
  ledger.creditAccount(owner, id, { clientId: 'virtual_credit_02', amountMinor: '1' });
  const replay = makeLedger(db, () => assert.fail('retry must not require a fresh price'));
  const { clientId, ...order } = openRequest;
  assert.deepEqual(replay.openPosition(owner, id, { ...order, clientId }), opened);
  assert.deepEqual(replay.creditAccount(owner, id, creditRequest), funding);
  assert.throws(() => replay.openPosition(owner, id, { ...openRequest, quantity: '2' }), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.throws(() => replay.openPosition(owner, id, { ...openRequest, quoteId: 'synthetic_quote_002' }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  assert.throws(() => replay.creditAccount(owner, id, { ...creditRequest, amountMinor: '1' }), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.throws(() => replay.creditAccount(owner, id, { clientId, amountMinor: '1' }), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.equal(rowCount(db, 'entries'), 3);
  assert.equal(rowCount(db, 'positions'), 1);
  assert.equal(ledger.getAccount(owner, id).availableMinor, '49501');
  const another = ledger.createAccount(other, 'gold');
  assert.deepEqual(ledger.creditAccount(other, another.id, creditRequest), funding);
});

test('untrusted request prices and invalid or stale server quotes never write an entry', t => {
  const { db, makeLedger } = fixture(t);
  let candidate = quote;
  const ledger = makeLedger(undefined, () => candidate);
  const { id } = ledger.createAccount(owner, 'gold');
  ledger.creditAccount(owner, id, creditRequest);
  assert.throws(() => ledger.openPosition(owner, id, { ...openRequest, entryPrice: '1' }), { code: 'INVALID_REQUEST' });
  for (const invalid of [
    { source: '' }, { sourceUnit: 'IRT/USD' }, { asset: 'usd' }, { executable: false },
    { id: 'different_quote_01' }, { sourcePrice: 2000 }, { sourcePrice: '0' },
  ]) {
    candidate = { ...quote, ...invalid };
    assert.throws(() => ledger.openPosition(owner, id, openRequest), { code: 'INVALID_ENTRY_QUOTE' });
  }
  for (const stale of [
    { observedAt: '2026-08-03' }, { observedAt: '2026-08-03T08:24:59Z' },
    { observedAt: '2026-08-03T08:27:00Z', retrievedAt: '2026-08-03T08:28:29Z' },
    { observedAt: '2026-08-03T08:29:31Z' }, { retrievedAt: '2026-08-03T08:30:01Z' },
  ]) {
    candidate = { ...quote, ...stale };
    assert.throws(() => ledger.openPosition(owner, id, openRequest), { code: 'STALE_ENTRY_QUOTE' });
  }
  assert.equal(rowCount(db, 'entries'), 1);
  assert.equal(rowCount(db, 'positions'), 0);
  assert.equal(ledger.getAccount(owner, id).availableMinor, '150000');
});

test('virtual credit stays exact above the safe integer range and respects its balance limit', t => {
  const { db, makeLedger } = fixture(t);
  const ledger = makeLedger();
  const { id } = ledger.createAccount(owner, 'gold');
  const balance = '999999999999999999';
  assert.equal(ledger.creditAccount(owner, id, { ...creditRequest, amountMinor: balance }).availableMinor, balance);
  const extra = { clientId: 'virtual_credit_02', amountMinor: '1' };
  assert.throws(() => ledger.creditAccount(owner, id, extra), { code: 'LEVERAGE_BALANCE_LIMIT' });
  assert.equal(rowCount(db, 'entries'), 1);
  assert.equal(ledger.openPosition(owner, id, openRequest).availableMinor, '999999999999899499');
});

test('failed position insert rolls back both the entry and the cash deduction', t => {
  const { db, makeLedger } = fixture(t);
  const ledger = makeLedger();
  const { id } = ledger.createAccount(owner, 'gold');
  ledger.creditAccount(owner, id, creditRequest);
  db.exec(`
    CREATE TEMP TRIGGER fail_position_insert BEFORE INSERT ON paper_leverage_positions
    BEGIN SELECT RAISE(ABORT, 'test position insert failure'); END
  `);
  assert.throws(() => ledger.openPosition(owner, id, openRequest), /test position insert failure/);
  assert.equal(ledger.getAccount(owner, id).availableMinor, '150000');
  assert.equal(rowCount(db, 'entries'), 1);
  assert.equal(rowCount(db, 'positions'), 0);
});

test('reopen restores the balance, audit entry, position and retry', t => {
  const { db, makeLedger, reopen } = fixture(t);
  const ledger = makeLedger();
  const { id } = ledger.createAccount(owner, 'gold');
  ledger.creditAccount(owner, id, creditRequest);
  const opened = ledger.openPosition(owner, id, openRequest);
  db.close();

  const reopened = reopen();
  const restored = makeLedger(reopened, () => assert.fail('persisted retry must bypass the feed'));
  assert.equal(restored.getAccount(owner, id).availableMinor, '49500');
  assert.deepEqual(restored.getPosition(owner, id, opened.position.id), opened.position);
  assert.deepEqual(restored.openPosition(owner, id, openRequest), opened);
  const entry = reopened.prepare(`
    SELECT kind, cash_delta_minor, balance_after_minor FROM paper_leverage_entries
    WHERE account_id = ? AND client_id = ?
  `).get(id, openRequest.clientId);
  assert.deepEqual(entry, { kind: 'open', cash_delta_minor: '-100500', balance_after_minor: '49500' });
});

async function raceWrites(directory, accountId, actions) {
  const barrier = new SharedArrayBuffer(8);
  const workerCode = `
    const { parentPort, workerData: data } = require('node:worker_threads');
    const Database = require(data.databaseModule);
    const { createLeverageLedger } = require(data.ledgerModule);
    const db = new Database(data.file);
    db.pragma('foreign_keys = ON');
    const barrier = new Int32Array(data.barrier);
    const pausedQuote = quote => {
      // Keep the first transaction open while the second attempts to enter.
      Atomics.wait(barrier, 1, 0, 100);
      return quote;
    };
    const ledger = createLeverageLedger(db, {
      getEntryQuote: () => pausedQuote(data.quote), getExitQuote: () => pausedQuote(data.exitQuote),
      getMarkQuote: () => data.markQuote,
      policy: data.policy, now: () => data.now,
    });
    parentPort.postMessage('ready');
    Atomics.wait(barrier, 0, 0, 5000);
    try {
      const { availableMinor, settlement } = ledger[data.method](data.owner, data.accountId, data.request);
      parentPort.postMessage({ availableMinor, status: settlement?.status });
    } catch (error) {
      parentPort.postMessage(error.code);
    } finally {
      db.close();
    }
  `;
  const workers = actions.map(action => new Worker(workerCode, {
    eval: true,
    workerData: {
      databaseModule: require.resolve('better-sqlite3'),
      ledgerModule: require.resolve('../engine/paper-leverage-ledger.cjs'),
      file: join(directory, 'gold.sqlite'),
      barrier, owner, accountId, quote, exitQuote, markQuote, now, policy, ...action,
    },
  }));
  try {
    assert.deepEqual(await Promise.all(workers.map(worker => once(worker, 'message'))), [['ready'], ['ready']]);
    const results = Promise.all(workers.map(worker => once(worker, 'message')));
    const signal = new Int32Array(barrier);
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
    return (await results).flat();
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
  }
}

test('two SQLite writers cannot open against the same available cash', { timeout: 10_000 }, async t => {
  const { db, directory, makeLedger } = fixture(t);
  const ledger = makeLedger();
  const { id } = ledger.createAccount(owner, 'gold');
  ledger.creditAccount(owner, id, creditRequest);
  const results = await raceWrites(directory, id, ['virtual_open_race1', 'virtual_open_race2'].map(clientId => ({
    method: 'openPosition', request: { ...openRequest, clientId },
  })));
  assert.deepEqual(results.filter(value => typeof value === 'string'), ['INSUFFICIENT_LEVERAGE_CASH']);
  assert.deepEqual(results.find(value => typeof value === 'object'), { availableMinor: '49500', status: undefined });
  assert.equal(ledger.getAccount(owner, id).availableMinor, '49500');
  assert.equal(rowCount(db, 'entries'), 2);
  assert.equal(rowCount(db, 'positions'), 1);
});

function openFunded(ledger, direction = 'long', funding = '150000') {
  const { id } = ledger.createAccount(owner, 'gold');
  ledger.creditAccount(owner, id, { ...creditRequest, amountMinor: funding });
  const { position } = ledger.openPosition(owner, id, { ...openRequest, direction });
  const request = { positionId: position.id, clientId: 'virtual_close_001', exitQuoteId: exitQuote.id };
  return { id, position, request };
}

for (const [direction, side, sourcePrice, gross, fee, credit, balance] of [
  ['long', 'sell', '2120', '30000', '1060', '128940', '178440'],
  ['short', 'buy', '1900', '25000', '950', '124050', '173550'],
]) {
  test(`full manual exit settles a ${direction} using the frozen fee and exit price`, t => {
    const { db, makeLedger } = fixture(t);
    const ledger = makeLedger();
    const { id, position, request } = openFunded(ledger, direction);
    const changedPolicy = makeLedger(db, feed, {
      getExitQuote: (asset, quoteId, exitSide) => {
        assert.deepEqual([asset, quoteId, exitSide], ['gold', exitQuote.id, side]);
        return { ...exitQuote, side, sourcePrice };
      },
      policy: { ...policy, closeFeeBps: 499 },
    });
    const { settlement, availableMinor } = changedPolicy.closePosition(owner, id, request);
    assert.equal(availableMinor, balance);
    assert.equal(settlement.status, 'closed');
    assert.equal(settlement.grossPnlMinor, gross);
    assert.equal(settlement.closeFeeMinor, fee);
    assert.equal(settlement.cashCreditMinor, credit);
    assert.equal(settlement.shortfallMinor, '0');
    assert.equal(settlement.maintenance, null);
    assert.equal(settlement.exitQuote.side, side);
    assert.deepEqual(ledger.getPosition(owner, id, position.id), { ...position, status: 'closed', settlement });
  });
}

test('liquidation checks a fresh mark and settles only at the executable exit price', t => {
  const { db, makeLedger } = fixture(t);
  let mark = markQuote;
  let exit = { ...exitQuote, sourcePrice: '1750' };
  const ledger = makeLedger(undefined, feed, { getExitQuote: () => exit, getMarkQuote: () => mark });
  const { id, request } = openFunded(ledger);
  const forced = { ...request, markQuoteId: markQuote.id };
  mark = { ...markQuote, sourcePrice: '2000' };
  assert.throws(() => ledger.liquidatePosition(owner, id, forced), { code: 'MAINTENANCE_NOT_BREACHED' });
  mark = { ...markQuote, observedAt: '2026-08-03T08:24:59Z' };
  assert.throws(() => ledger.liquidatePosition(owner, id, forced), { code: 'STALE_MARK_QUOTE' });
  mark = markQuote;
  exit = { ...exit, observedAt: '2026-08-03T08:29:14Z' };
  assert.throws(() => ledger.liquidatePosition(owner, id, forced), { code: 'STALE_EXIT_QUOTE' });
  assert.equal(rowCount(db, 'settlements'), 0);
  exit = { ...exitQuote, sourcePrice: '1750' };
  const { settlement, availableMinor } = ledger.liquidatePosition(owner, id, forced);
  assert.equal(settlement.status, 'liquidated');
  assert.equal(settlement.maintenance.price, '1650.000000');
  assert.equal(settlement.maintenance.quote.id, markQuote.id);
  assert.equal(settlement.maintenance.isolatedEquityMinor, '11675');
  assert.equal(settlement.maintenance.maintenanceMarginMinor, '20625');
  assert.equal(settlement.exitPrice, '1750.000000');
  assert.equal(settlement.exitQuote.id, exitQuote.id);
  assert.equal(settlement.closeFeeMinor, '875');
  assert.equal(settlement.grossPnlMinor, '-62500');
  assert.equal(settlement.cashCreditMinor, '36625');
  assert.equal(availableMinor, '86125');
});

test('a liquidation gap records its shortfall without consuming available cash', t => {
  const { db, makeLedger } = fixture(t);
  const ledger = makeLedger(undefined, feed, {
    getExitQuote: () => ({ ...exitQuote, sourcePrice: '1000' }),
    getMarkQuote: () => markQuote,
  });
  const { id, request } = openFunded(ledger);
  const sibling = ledger.createAccount(owner, 'usd');
  ledger.creditAccount(owner, sibling.id, creditRequest);
  const { settlement, availableMinor } = ledger.liquidatePosition(owner, id, {
    ...request, markQuoteId: markQuote.id,
  });
  assert.equal(settlement.cashCreditMinor, '0');
  assert.equal(settlement.shortfallMinor, '150500');
  assert.equal(settlement.netPnlMinor, '-251000');
  assert.equal(settlement.accountPnlMinor, '-100500');
  assert.equal(availableMinor, '49500');
  assert.equal(ledger.getAccount(owner, sibling.id).availableMinor, '150000');
  assert.equal(rowCount(db, 'settlements'), 1);
});

test('invalid or stale exit and an unowned position cannot settle', t => {
  const { db, makeLedger } = fixture(t);
  let candidate = exitQuote;
  const ledger = makeLedger(undefined, feed, { getExitQuote: () => candidate });
  const { id, position, request } = openFunded(ledger);
  assert.throws(() => ledger.closePosition(other, id, request), { code: 'LEVERAGE_ACCOUNT_NOT_FOUND' });
  assert.throws(() => ledger.closePosition(owner, id, { ...request, positionId: 'other_position_001' }), {
    code: 'LEVERAGE_POSITION_NOT_FOUND',
  });
  for (const invalid of [{ executable: false }, { sourcePrice: '0' }, { asset: 'usd' }, { side: 'buy' }]) {
    candidate = { ...exitQuote, ...invalid };
    assert.throws(() => ledger.closePosition(owner, id, request), { code: 'INVALID_EXIT_QUOTE' });
  }
  for (const observedAt of ['2026-08-03T08:24:59Z', '2026-08-03T08:28:59Z']) {
    candidate = { ...exitQuote, observedAt };
    assert.throws(() => ledger.closePosition(owner, id, request), { code: 'STALE_EXIT_QUOTE' });
  }
  assert.deepEqual(ledger.getPosition(owner, id, position.id), position);
  assert.equal(rowCount(db, 'settlements'), 0);
  assert.equal(ledger.getAccount(owner, id).availableMinor, '49500');
});

test('opening policy version, collateral and fee are checked before closing', t => {
  const { db, makeLedger } = fixture(t);
  const ledger = makeLedger(undefined, feed, { getExitQuote: () => assert.fail('invalid opening') });
  const { id, position, request } = openFunded(ledger);
  const update = db.prepare('UPDATE paper_leverage_positions SET payload = ? WHERE id = ?');
  for (const [change, code] of [
    [{ policyVersion: 'unknown' }, 'UNSUPPORTED_LEVERAGE_POLICY'],
    [{ initialMarginMinor: '100001' }, 'LEVERAGE_OPENING_MISMATCH'],
    [{ openFeeMinor: '501' }, 'LEVERAGE_OPENING_MISMATCH'],
  ]) {
    update.run(JSON.stringify({ ...position, ...change }), position.id);
    assert.throws(() => ledger.closePosition(owner, id, request), { code });
  }
  assert.equal(rowCount(db, 'settlements'), 0);
});

test('an existing phase-two opening settles once and the result survives reopening', t => {
  const { db, makeLedger, reopen } = fixture(t);
  const stageTwo = makeLedger();
  const { id, position, request } = openFunded(stageTwo);
  db.exec('DROP TABLE paper_leverage_settlements; DROP INDEX paper_leverage_position_account');
  db.close();
  const migrated = reopen();
  const ledger = makeLedger(migrated, feed, { getExitQuote: () => exitQuote });
  const result = ledger.closePosition(owner, id, request);
  ledger.creditAccount(owner, id, { clientId: 'virtual_credit_02', amountMinor: '1' });
  migrated.close();

  const restored = reopen();
  const replay = makeLedger(restored, feed, { getExitQuote: () => assert.fail('retry must bypass quote lookup') });
  assert.deepEqual(replay.closePosition(owner, id, request), result);
  assert.deepEqual(replay.getPosition(owner, id, position.id), {
    ...position, status: 'closed', settlement: result.settlement,
  });
  assert.equal(replay.getAccount(owner, id).availableMinor, '178441');
  assert.throws(() => replay.closePosition(owner, id, { ...request, exitQuoteId: markQuote.id }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  assert.throws(() => replay.closePosition(owner, id, { ...request, clientId: openRequest.clientId }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  assert.throws(() => replay.creditAccount(owner, id, { ...creditRequest, clientId: request.clientId }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  assert.throws(() => replay.closePosition(owner, id, { ...request, clientId: 'second_close_attempt' }), {
    code: 'LEVERAGE_POSITION_CLOSED',
  });
  assert.equal(rowCount(restored, 'settlements'), 1);
  assert.deepEqual(restored.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a settlement insert failure rolls back the release and a profit above the credit cap still settles', t => {
  const { db, makeLedger } = fixture(t);
  const ledger = makeLedger(undefined, feed, { getExitQuote: () => exitQuote });
  const { id, position, request } = openFunded(ledger, 'long', '999999999999999999');
  db.exec(`
    CREATE TEMP TRIGGER fail_settlement_insert BEFORE INSERT ON paper_leverage_settlements
    BEGIN SELECT RAISE(ABORT, 'test settlement insert failure'); END
  `);
  assert.throws(() => ledger.closePosition(owner, id, request), /test settlement insert failure/);
  assert.equal(ledger.getAccount(owner, id).availableMinor, '999999999999899499');
  assert.deepEqual(ledger.getPosition(owner, id, position.id), position);
  assert.equal(rowCount(db, 'settlements'), 0);
  db.exec('DROP TRIGGER fail_settlement_insert');
  assert.equal(ledger.closePosition(owner, id, request).availableMinor, '1000000000000028439');
});

test('manual close and liquidation racing from separate connections settle exactly once', { timeout: 10_000 }, async t => {
  const { db, directory, makeLedger } = fixture(t);
  const ledger = makeLedger();
  const { id, position, request } = openFunded(ledger);
  const results = await raceWrites(directory, id, [
    { method: 'closePosition', request },
    { method: 'liquidatePosition', request: { ...request, clientId: 'forced_close_0001', markQuoteId: markQuote.id } },
  ]);
  assert.deepEqual(results.filter(value => typeof value === 'string'), ['LEVERAGE_POSITION_CLOSED']);
  const success = results.find(value => typeof value === 'object');
  assert.equal(success.availableMinor, '178440');
  assert.equal(ledger.getPosition(owner, id, position.id).status, success.status);
  assert.equal(ledger.getAccount(owner, id).availableMinor, '178440');
  assert.equal(rowCount(db, 'settlements'), 1);
});
