import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {Worker} from 'node:worker_threads';
import {Module} from '@nestjs/common';
import {APP_GUARD, NestFactory} from '@nestjs/core';
import cookieParser from 'cookie-parser';

const require = createRequire(import.meta.url);
const {openStore} = require('../tools/store.cjs');
const {createGoldFundsPaperLedger} = require('../engine/gold-funds-paper.cjs');
const policy = require('../engine/access.cjs');

process.env.NODE_ENV = 'test';
process.env.CHART_ISOLATED_PREVIEW = 'true';
process.env.COOKIE_SECURE = 'false';
const build = process.env.GOLD_FUNDS_PAPER_TEST_BUILD ?
  pathToFileURL(process.env.GOLD_FUNDS_PAPER_TEST_BUILD + '/') : new URL('../dist/', import.meta.url);
const {GoldFundsPaperController, GoldFundsPaperService} = await import(new URL('gold-funds-paper.js', build));
const {GoldFundsService} = await import(new URL('gold-funds.js', build));
const {AuthGuard, AuthService} = await import(new URL('auth.js', build));
const {AccessService} = await import(new URL('access.js', build));
const {Db} = await import(new URL('db.js', build));
const {auditContext} = await import(new URL('panel-context.js', build));

const read = 'gold_funds.read';
const trade = 'gold_funds.trade';
const ayar = '34144395039913458';
const tala = '46700660505281786';
const utc = value => new Date(value).toISOString();
function quote(priceRial = '100001', extra = {}) {
  const now = Date.now();
  return {
    instrument: ayar, priceRial, source: 'TSETMC',
    sourceUrl: 'https://cdn.tsetmc.com/api/ClosingPrice/GetMarketWatch',
    observedAt: utc(now - 2000), retrievedAt: utc(now - 1000), ...extra,
  };
}
const requestOrder = (state, side = 'buy', quantity = '1') => ({
  clientId: randomUUID(), fund: state.fund, side, quantity, quoteId: state.id,
});

function store() {
  const directory = mkdtempSync(join(tmpdir(), 'chart-gold-funds-paper-'));
  const sql = openStore(directory);
  return {directory, sql, close() { sql.close(); rmSync(directory, {recursive: true, force: true}); }};
}

async function fixture(t) {
  const database = store();
  const {sql} = database;
  const quotes = new Map([['ayar', quote()], ['tala', quote('180000', {instrument: tala})]]);
  const refreshes = [];
  const refreshedQuotes = new Map();
  const market = {
    paperQuote: fund => quotes.get(fund),
    latestMarketQuote: () => null,
    async refreshPaperQuote(fund) {
      refreshes.push(fund);
      if (refreshedQuotes.has(fund)) {
        await new Promise(resolve => setImmediate(resolve));
        quotes.set(fund, refreshedQuotes.get(fund));
      }
    },
  };
  class TestModule {}
  Module({
    controllers: [GoldFundsPaperController],
    providers: [
      {provide: Db, useValue: {sql}}, {provide: GoldFundsService, useValue: market},
      AuthService, AccessService, GoldFundsPaperService, {provide: APP_GUARD, useClass: AuthGuard},
    ],
  })(TestModule);
  let app;
  t.after(async () => { await app?.close(); database.close(); });
  app = await NestFactory.create(TestModule, {logger: false, abortOnError: false});
  app.setGlobalPrefix('api');
  app.use(cookieParser());
  app.use((_req, _res, next) => auditContext.run({}, next));
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  const auth = app.get(AuthService), access = app.get(AccessService);
  function user(username, allow = [], role = 'user') {
    const person = auth.create({username, name: username, password: randomUUID()}, role);
    access.assign(person.id, {roleIds: [], allow: access.permissions(allow), deny: []});
    return auth.session(person);
  }
  async function send(session, suffix = '', body, headers = {}) {
    const response = await fetch(origin + '/api/gold-funds/paper' + suffix, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(session ? {cookie: 'gold_session=' + session.token} : {}),
        ...(body === undefined ? {} : {'content-type': 'application/json'}),
        ...headers,
      },
      ...(body === undefined ? {} : {body: JSON.stringify(body)}),
    });
    return {status: response.status, body: await response.json()};
  }
  async function success(session, suffix, body, headers) {
    const result = await send(session, suffix, body, headers);
    assert.equal(result.status, body === undefined ? 200 : 201, JSON.stringify(result.body));
    return result.body;
  }
  return {sql, quotes, refreshes, refreshedQuotes, auth, access, user, send, success};
}

function error(result, status, code) {
  assert.equal(result.status, status, JSON.stringify(result.body));
  if (code) assert.equal(result.body.code, code);
}

test('requires separate explicit fund trading permission and shows starter cash without writing', async t => {
  const f = await fixture(t);
  const nothing = f.user('paper_no_access');
  const reader = f.user('fund_reader', [read]);
  const admin = f.user('paper_admin', [], 'admin');
  const trader = f.user('fund_trader', [trade]);
  assert.deepEqual(policy.dependencies(trade), [read]);
  assert.ok(policy.presets.every(role => !role.permissions.includes(trade)));
  assert.deepEqual(policy.effective([trade], [read]), []);
  error(await f.send(null), 401);
  error(await f.send(nothing), 403);
  const summary = await f.success(reader, '?fund=ayar');
  assert.deepEqual(summary.wallet, {cashRial: '1000000000', initialCashRial: '1000000000', realizedPnlRial: '0'});
  assert.equal(summary.currency, 'IRR');
  assert.equal(summary.feeBps, 0);
  assert.equal(summary.canTrade, false);
  error(await f.send(reader, '/orders', requestOrder(summary.quote)), 403);
  error(await f.send(admin, '/orders', requestOrder(summary.quote)), 403);
  assert.equal((await f.success(trader)).canTrade, true);
  assert.deepEqual(f.refreshes, []);
  assert.equal(f.sql.prepare('SELECT count(*) FROM gold_fund_paper_wallets').pluck().get(), 0);
});

test('only a permitted request for a listed fund awaits the targeted refresh', async t => {
  const f = await fixture(t);
  const owner = f.user('targeted_quote', [trade]);
  const reader = f.user('cached_quote_only', [read]);
  f.quotes.delete('ayar');
  f.refreshedQuotes.set('ayar', quote('23000'));
  error(await f.send(owner, '?fund=not-listed'), 404, 'FUND_NOT_FOUND');
  assert.equal((await f.success(reader, '?fund=ayar')).quote, null);
  assert.deepEqual(f.refreshes, []);
  const summary = await f.success(owner, '?fund=ayar');
  assert.equal(summary.quote.priceRial, '23000');
  assert.deepEqual(f.refreshes, ['ayar']);
  const body = requestOrder(summary.quote);
  const settled = await f.success(owner, '/orders', body);
  f.quotes.delete('ayar');
  assert.deepEqual(await f.success(owner, '/orders', body), settled);
  assert.deepEqual(f.refreshes, ['ayar']);
});

test('portfolio funding is atomic, private and separate from realized and open fund profit', async t => {
  const f = await fixture(t);
  const owner = f.user('fund_portfolio_owner', [trade]);
  const reader = f.user('fund_portfolio_reader', [read]);
  const other = f.user('fund_portfolio_other', [trade]);
  const credit = {amountRial: '100000', clientId: randomUUID()};
  error(await f.send(reader, '/credit', credit), 403);
  error(await f.send(reader, '/portfolio'), 403);
  const stored = await f.success(owner, '/credit', credit);
  assert.deepEqual(await f.success(owner, '/credit', credit), stored);
  error(await f.send(owner, '/credit', {...credit, amountRial: '200000'}), 409, 'IDEMPOTENCY_CONFLICT');
  const initial = await f.success(owner, '/portfolio');
  assert.equal(stored.wallet.cashRial, '1000100000');
  assert.equal(initial.wallet.totalPnlRial, '0');
  assert.equal((await f.success(other, '/portfolio')).wallet.depositsRial, '1000000000');
  const offer = (await f.success(owner, '?fund=ayar')).quote;
  await f.success(owner, '/orders', requestOrder(offer, 'buy', '10000'));
  f.quotes.set('ayar', quote('120001'));
  const marked = await f.success(owner, '/portfolio');
  assert.equal(marked.wallet.cashRial, '90000');
  assert.equal(marked.wallet.unrealizedPnlRial, '200000000');
  assert.equal(marked.wallet.totalPnlRial, '200000000');
  const current = (await f.success(owner, '?fund=ayar')).quote;
  await f.success(owner, '/orders', requestOrder(current, 'sell', '10000'));
  const liquid = await f.success(owner, '/portfolio');
  assert.equal(liquid.wallet.realizedPnlRial, '200000000');
  assert.equal(liquid.wallet.unrealizedPnlRial, '0');
  assert.equal(liquid.wallet.totalPnlRial, marked.wallet.totalPnlRial);
  assert.deepEqual((await f.success(owner, '/activity')).events.map(event => event.kind ?? event.side), ['sell', 'buy', 'deposit']);
  assert.deepEqual((await f.success(owner)).events.map(event => event.side), ['sell', 'buy']);
});

test('only registered whole units use fresh bound TSETMC quotes', async t => {
  const f = await fixture(t), owner = f.user('fund_quotes', [trade]);
  const summary = await f.success(owner, '?fund=ayar');
  const original = summary.quote, request = requestOrder(original);
  assert.equal(original.priceRial, '100001');
  assert.equal(original.instrument, ayar);
  error(await f.send(owner, '?fund=non-listed'), 404, 'FUND_NOT_FOUND');
  error(await f.send(owner, '?cursor=1.5'), 400, 'INVALID_PAPER_CURSOR');
  error(await f.send(owner, '/orders', {...request, fund: 'non-listed'}), 404, 'FUND_NOT_FOUND');
  error(await f.send(owner, '/orders', {...request, fund: 'tala'}), 409, 'PRICE_CHANGED');
  for (const quantity of [0, '0', '01', '-3', '1.5', '1e2', '۱', 1]) {
    error(await f.send(owner, '/orders', {...request, quantity}), 400, 'INVALID_PAPER_QUANTITY');
  }
  for (const fields of [{priceRial: '1'}, {ownerId: 'outsider'}, {instrument: ayar}]) {
    error(await f.send(owner, '/orders', {...request, ...fields}), 400, 'INVALID_PAPER_ORDER');
  }

  for (const fake of [
    null, quote('100001', {synthetic: true}), quote('100001', {archival: true}),
    quote('100001', {source: 'Alanchand'}), quote('100001', {priceRial: '10.5'}),
    quote('100001', {sourceUrl: 'https://cdn.tsetmc.com/api/ClosingPrice/GetClosingPriceDailyList/' + ayar + '/1'}),
  ]) {
    f.quotes.set('ayar', fake);
    assert.equal((await f.success(owner, '?fund=ayar')).quote, null);
    error(await f.send(owner, '/orders', request), 409, 'QUOTE_UNAVAILABLE');
  }
  for (const stale of [
    quote('100001', {observedAt: utc(Date.now() - 121_000)}),
    quote('100001', {observedAt: utc(Date.now() - 100_000), retrievedAt: utc(Date.now() - 91_000)}),
    quote('100001', {retrievedAt: utc(Date.now() + 60_000)}),
  ]) {
    f.quotes.set('ayar', stale);
    assert.equal((await f.success(owner, '?fund=ayar')).quote, null);
    error(await f.send(owner, '/orders', request), 409, 'QUOTE_STALE');
  }
  f.quotes.set('ayar', quote('100002'));
  error(await f.send(owner, '/orders', request), 409, 'PRICE_CHANGED');
  assert.equal(f.sql.prepare('SELECT count(*) FROM gold_fund_paper_orders').pluck().get(), 0);
});

test('books exact rials, preserves execution provenance and replays once after the feed is lost', async t => {
  const f = await fixture(t), owner = f.user('fund_account', [trade]), other = f.user('other_account', [trade]);
  const snapshot = async () => (await f.success(owner, '?fund=ayar')).quote;
  const firstQuote = await snapshot();
  const first = requestOrder(firstQuote, 'buy', '2');
  const bought = await f.success(owner, '/orders', first);
  assert.equal(bought.event.totalRial, '200002');
  assert.deepEqual(bought.event.quote, firstQuote);
  assert.equal(bought.wallet.cashRial, '999799998');
  f.quotes.delete('ayar');
  assert.deepEqual(await f.success(owner, '/orders', first), bought);
  error(await f.send(owner, '/orders', {...first, quantity: '3'}), 409, 'IDEMPOTENCY_CONFLICT');
  assert.deepEqual((await f.success(other)).events, []);
  assert.deepEqual((await f.success(other)).positions, []);

  f.quotes.set('ayar', quote('100002', {instrument: tala}));
  error(await f.send(owner, '/orders', requestOrder(await snapshot())), 409, 'FUND_INSTRUMENT_CHANGED');
  f.quotes.set('ayar', quote('100002'));
  await f.success(owner, '/orders', requestOrder(await snapshot()));
  f.quotes.set('ayar', quote('150000'));
  const saleQuote = await snapshot();
  error(await f.send(other, '/orders', requestOrder(saleQuote, 'sell')), 409, 'INSUFFICIENT_UNITS');
  error(await f.send(owner, '/orders', requestOrder(saleQuote, 'sell', '4')), 409, 'INSUFFICIENT_UNITS');
  error(await f.send(owner, '/orders', requestOrder(saleQuote, 'buy', '10000')), 409, 'INSUFFICIENT_CASH');
  const sold = await f.success(owner, '/orders', requestOrder(saleQuote, 'sell'));
  assert.equal(sold.event.costBasisRial, '100001');
  assert.equal(sold.event.realizedPnlRial, '49999');
  assert.deepEqual((await f.success(owner)).positions, [
    {fund: 'ayar', instrument: ayar, quantity: '2', costBasisRial: '200003'},
  ]);
  const closed = await f.success(owner, '/orders', requestOrder(saleQuote, 'sell', '2'));
  assert.equal(closed.wallet.cashRial, '1000149996');
  assert.equal(closed.wallet.realizedPnlRial, '149996');
  const summary = await f.success(owner);
  assert.deepEqual(summary.positions, []);
  assert.deepEqual(summary.events.map(event => event.id), ['4', '3', '2', '1']);
  assert.deepEqual(summary.events[3].quote, firstQuote);
  assert.equal(f.sql.prepare('SELECT count(*) FROM sim_wallets').pluck().get(), 0);
});

test('read-only panels cannot trade, and writable panels post to the viewed owner with actor audit', async t => {
  const f = await fixture(t), owner = f.user('fund_panel_target', [trade]);
  const operator = f.user('fund_panel_operator', ['users.panels.write']);
  const reader = f.auth.startPanel(operator.token, {userId: owner.user.id, mode: 'read'});
  const writer = f.auth.startPanel(operator.token, {userId: owner.user.id, mode: 'write'});
  const summary = await f.success(reader, '?fund=ayar');
  assert.equal(summary.canTrade, false);
  assert.deepEqual(f.refreshes, []);
  const body = requestOrder(summary.quote);
  error(await f.send(reader, '/orders', body, {'x-panel-context': reader.user.panelView.contextId}), 403, 'PANEL_READ_ONLY');
  const headers = {'x-panel-context': writer.user.panelView.contextId};
  await f.success(writer, '/orders', body, headers);
  await f.success(writer, '/orders', body, headers);
  assert.equal((await f.success(owner)).positions[0].quantity, '1');
  const audits = f.sql.prepare("SELECT actor_id, target_id FROM audit WHERE action='gold_fund_paper_order'").all();
  assert.deepEqual(audits, [{actor_id: operator.user.id, target_id: owner.user.id}]);
});

test('an order failure rolls back cash and holdings, and history uses an owner-local cursor', t => {
  const f = store();
  t.after(() => f.close());
  const {sql} = f;
  const addUser = sql.prepare("INSERT INTO users (id, username, name, password, role, created_at) VALUES (?, ?, ?, 'fixture', 'user', ?)");
  for (const id of ['one', 'two']) addUser.run(id, id, id, utc(Date.now()));
  const fixed = quote('1');
  const ledger = createGoldFundsPaperLedger(sql, {getQuote: () => fixed});
  const current = ledger.summary('one', 'ayar').quote;
  sql.exec(`CREATE TEMP TRIGGER fail_entry BEFORE INSERT ON gold_fund_paper_orders
    BEGIN SELECT RAISE(ABORT, 'fixture failed'); END`);
  assert.throws(() => ledger.order('one', requestOrder(current)), /fixture failed/);
  assert.equal(sql.prepare('SELECT count(*) FROM gold_fund_paper_wallets').pluck().get(), 0);
  assert.deepEqual(ledger.summary('one').positions, []);
  sql.exec('DROP TRIGGER fail_entry');
  const first = requestOrder(current);
  const saved = ledger.order('one', first);
  for (let i = 1; i < 51; i += 1) ledger.order('one', requestOrder(current));
  ledger.order('two', requestOrder(current));
  assert.equal(ledger.summary('one').nextCursor, '2');
  assert.deepEqual(ledger.summary('one', undefined, '2').events.map(order => order.id), ['1']);
  assert.deepEqual(ledger.summary('two').events.map(order => order.id), ['1']);
  const separate = openStore(f.directory);
  try {
    const restored = createGoldFundsPaperLedger(separate, {getQuote: () => assert.fail('A replay must bypass the feed')});
    assert.deepEqual(restored.order('one', first), saved);
    assert.deepEqual(restored.summary('one'), ledger.summary('one'));
  } finally {
    separate.close();
  }
});

test('separate SQLite writers cannot spend the same virtual cash', {timeout: 10_000}, async t => {
  const f = store();
  t.after(() => f.close());
  const {sql} = f;
  sql.prepare("INSERT INTO users (id, username, name, password, role, created_at) VALUES ('racer', 'racer', 'racer', 'fixture', 'user', ?)")
    .run(utc(Date.now()));
  const fixed = quote('500000000');
  const ledger = createGoldFundsPaperLedger(sql, {getQuote: () => fixed});
  const current = ledger.summary('racer', 'ayar').quote;
  const gate = new SharedArrayBuffer(4);
  function writer() {
    const worker = new Worker(`
      const {parentPort, workerData} = require('node:worker_threads');
      const Database = require(workerData.sqlite);
      const {createGoldFundsPaperLedger} = require(workerData.engine);
      const db = new Database(workerData.file);
      db.pragma('foreign_keys = ON');
      const barrier = new Int32Array(workerData.gate);
      const ledger = createGoldFundsPaperLedger(db, {getQuote: () => workerData.fixed});
      parentPort.postMessage('ready');
      Atomics.wait(barrier, 0, 0, 3000);
      try { ledger.order('racer', workerData.body); parentPort.postMessage('filled'); }
      catch(error) { parentPort.postMessage(error.code); }
      finally { db.close(); }
    `, {eval: true, workerData: {
      sqlite: require.resolve('better-sqlite3'), engine: require.resolve('../engine/gold-funds-paper.cjs'),
      file: join(f.directory, 'gold.sqlite'), fixed, gate, body: requestOrder(current, 'buy', '2'),
    }});
    t.after(() => worker.terminate());
    return worker;
  }
  const barrier = new Int32Array(gate);
  let ready = 0;
  const results = await Promise.all([writer(), writer()].map(worker => new Promise((resolve, reject) => {
    let result;
    worker.on('error', reject);
    worker.on('exit', code => {
      if (code !== 0 || !result) reject(Error('Test writer stopped without a trade outcome'));
      else resolve(result);
    });
    worker.on('message', value => {
      if (value !== 'ready') result = value;
      else if (++ready === 2) {
        Atomics.store(barrier, 0, 1);
        Atomics.notify(barrier, 0);
      }
    });
  })));
  assert.deepEqual(results.sort(), ['INSUFFICIENT_CASH', 'filled']);
  const summary = ledger.summary('racer');
  assert.equal(summary.wallet.cashRial, '0');
  assert.equal(summary.positions[0].quantity, '2');
  assert.equal(summary.events.length, 1);
});
