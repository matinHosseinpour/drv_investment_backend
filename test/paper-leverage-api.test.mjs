import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import cookieParser from 'cookie-parser';

import storeModule from '../tools/store.cjs';
import policy from '../engine/access.cjs';

process.env.NODE_ENV = 'test';
process.env.CHART_ISOLATED_PREVIEW = 'true';
process.env.COOKIE_SECURE = 'false';
const compiled = process.env.LEVERAGE_TEST_BUILD ?
  pathToFileURL(process.env.LEVERAGE_TEST_BUILD + '/').href : new URL('../dist/', import.meta.url).href;
const { LeverageController, LeverageService } = await import(new URL('leverage.js', compiled));
const { AuthGuard, AuthService } = await import(new URL('auth.js', compiled));
const { AccessService } = await import(new URL('access.js', compiled));
const { MarketsService } = await import(new URL('markets.js', compiled));
const { Db } = await import(new URL('db.js', compiled));
const { auditContext } = await import(new URL('panel-context.js', compiled));
const { openStore } = storeModule;

const GOLD = 'gold.simulator.leverage';
const USD = 'usd.simulator.leverage';
const funding = { clientId: 'virtual_credit_01', amountMinor: '150000' };
const openTerms = { action: 'open', direction: 'long', quantity: '2.5', leverage: 5 };
const openClientId = 'virtual_open_0001';
const closeClientId = 'virtual_close_001';

function snapshot(value, extra = {}) {
  const now = Date.now();
  return {
    error: false,
    quote: {
      value, observedAt: new Date(now - 2000).toISOString(),
      retrievedAt: new Date(now - 1000).toISOString(), timePrecision: 'second', ...extra,
    },
  };
}

async function fixture(t, { scheduled = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'paper-leverage-api-'));
  const sql = openStore(directory);
  const db = { sql };
  const quotes = { gold_world: snapshot(2000), usd: snapshot(325001.25) };
  const markets = { cachedQuote: key => quotes[key] };
  class TestModule {}
  Module({
    imports: scheduled ? [ScheduleModule.forRoot()] : [],
    controllers: [LeverageController],
    providers: [
      { provide: Db, useValue: db },
      { provide: MarketsService, useValue: markets },
      AuthService, AccessService, LeverageService,
      { provide: APP_GUARD, useClass: AuthGuard },
    ],
  })(TestModule);
  let app;
  t.after(async () => {
    await app?.close();
    sql.close();
    rmSync(directory, { recursive: true, force: true });
  });
  app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  app.setGlobalPrefix('api');
  app.use(cookieParser());
  app.use((_req, _res, next) => auditContext.run({}, next));
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  const auth = app.get(AuthService);
  const access = app.get(AccessService);
  function user(username, allow = [], role = 'user', roleIds = []) {
    const person = auth.create({ username, name: username, password: randomBytes(24).toString('base64url') }, role);
    access.assign(person.id, { roleIds, allow: access.permissions(allow), deny: [] });
    return auth.session(person);
  }
  async function send(session, route, body, headers = {}) {
    const response = await fetch(origin + '/api/leverage/' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(session ? { cookie: 'gold_session=' + session.token } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  }
  async function success(session, route, body, headers) {
    const result = await send(session, route, body, headers);
    assert.equal(result.status, body === undefined ? 200 : 201, JSON.stringify(result.body));
    return result.body;
  }
  return { sql, quotes, auth, access, user, send, success, leverage: app.get(LeverageService) };
}

function error(result, status, code) {
  assert.equal(result.status, status, JSON.stringify(result.body));
  if (code) assert.equal(result.body.code, code);
  assert.ok(result.body.message);
}

test('only explicit asset grants unlock the API, including for admins and built-in trading roles', async t => {
  const f = await fixture(t);
  assert.deepEqual(policy.dependencies(GOLD), ['gold.simulator.trade']);
  assert.deepEqual(policy.dependencies(USD), ['usd.simulator.trade']);
  assert.ok(policy.presets.every(role => !role.permissions.includes(GOLD) && !role.permissions.includes(USD)));
  const admin = f.user('unassigned_admin', [], 'admin');
  const cash = f.user('paper_cash_only', [], 'user', ['simulator-trader']);
  const authorized = f.user('leverage_gold', [GOLD]);
  error(await f.send(null, 'gold'), 401);
  error(await f.send(admin, 'gold'), 403);
  error(await f.send(cash, 'gold/credit', funding), 403);
  error(await f.send(authorized, 'usd'), 403);
  error(await f.send(authorized, 'gold18'), 400, 'INVALID_ASSET');
  assert.deepEqual(await f.success(authorized, 'gold'), {
    asset: 'gold', currency: 'USD', account: null, positions: [], nextCursor: null,
  });
  assert.equal(f.sql.prepare('SELECT count(*) n FROM paper_leverage_accounts').get().n, 0);
  f.access.assign(admin.user.id, { roleIds: [], allow: f.access.permissions([GOLD]), deny: ['gold.simulator.trade'] });
  error(await f.send(admin, 'gold'), 403);
  f.access.assign(admin.user.id, { roleIds: [], allow: f.access.permissions([GOLD]), deny: [] });
  assert.equal((await f.success(admin, 'gold')).asset, 'gold');
});

test('gold credit, preview, open and full close use bound request terms and replay once', async t => {
  const f = await fixture(t);
  const accountOwner = f.user('leveraged_gold', [GOLD]);
  const credited = await f.success(accountOwner, 'gold/credit', funding);
  assert.deepEqual(await f.success(accountOwner, 'gold/credit', funding), credited);
  const preview = await f.success(accountOwner, 'gold/preview', openTerms);
  assert.equal(preview.calculation.requiredOpenCashMinor, '100500');
  assert.equal(preview.quote.source, 'TGJU');
  assert.equal(preview.quote.symbol, 'ons');
  assert.equal(preview.quote.side, 'buy');
  const confirmation = { clientId: openClientId, previewId: preview.previewId };
  error(await f.send(accountOwner, 'gold/close', confirmation), 409, 'PREVIEW_ACTION_CHANGED');
  error(await f.send(accountOwner, 'gold/open', { ...confirmation, quantity: '1' }), 400, 'INVALID_REQUEST');
  const opened = await f.success(accountOwner, 'gold/open', confirmation);
  assert.equal(opened.availableMinor, '49500');
  assert.equal(opened.position.terms.direction, 'long');
  assert.equal(opened.position.terms.quantity, '2.5');
  const marked = await f.success(accountOwner, 'gold/portfolio');
  assert.equal(marked.valuation.depositsMinor, '150000');
  assert.equal(marked.valuation.unrealizedPnlMinor, '-1000');
  assert.equal(marked.valuation.totalPnlMinor, '-1000');
  assert.equal(marked.positions[0].marketValueMinor, '99500');
  const anotherPreview = await f.success(accountOwner, 'gold/preview', openTerms);
  error(await f.send(accountOwner, 'gold/open', { ...confirmation, previewId: anotherPreview.previewId }), 409, 'IDEMPOTENCY_CONFLICT');
  f.sql.prepare('UPDATE paper_leverage_previews SET expires_at = 0 WHERE id = ?').run(preview.previewId);
  f.quotes.gold_world = null;
  assert.equal((await f.success(accountOwner, 'gold/portfolio')).valuation.totalPnlMinor, null);
  assert.deepEqual(await f.success(accountOwner, 'gold/open', confirmation), opened);
  error(await f.send(accountOwner, 'gold/open', { ...confirmation, clientId: closeClientId }), 409, 'PREVIEW_USED');
  f.quotes.gold_world = snapshot(2120);
  const closePreview = await f.success(accountOwner, 'gold/preview', { action: 'close', positionId: opened.position.id });
  assert.equal(closePreview.quote.side, 'sell');
  const exit = { clientId: closeClientId, previewId: closePreview.previewId };
  f.quotes.gold_world = snapshot(2121);
  error(await f.send(accountOwner, 'gold/close', exit), 409, 'PRICE_CHANGED');
  f.quotes.gold_world = snapshot(2120);
  const closed = await f.success(accountOwner, 'gold/close', exit);
  assert.equal(closed.availableMinor, '178970');
  assert.equal(closed.settlement.exitQuote.side, 'sell');
  assert.equal(closed.settlement.closeFeeMinor, '530');
  f.quotes.gold_world = null;
  assert.deepEqual(await f.success(accountOwner, 'gold/close', exit), closed);
  const summary = await f.success(accountOwner, 'gold');
  assert.equal(summary.account.availableMinor, '178970');
  assert.deepEqual(summary.positions.map(p => p.status), ['closed']);
  const portfolio = await f.success(accountOwner, 'gold/portfolio');
  assert.equal(portfolio.valuation.realizedPnlMinor, '28970');
  assert.equal(portfolio.valuation.unrealizedPnlMinor, '0');
  assert.equal(portfolio.valuation.totalPnlMinor, '28970');
  assert.deepEqual(portfolio.positions, []);
  assert.deepEqual(f.sql.prepare("SELECT action FROM audit WHERE action LIKE 'leverage_%' ORDER BY id").all(), [
    { action: 'leverage_credit' }, { action: 'leverage_open' }, { action: 'leverage_close' },
  ]);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM sim_wallets').get().n, 0);
  error(await f.send(accountOwner, 'gold/liquidate', exit), 404);
});

test('USD uses whole IRR, with each preview and position restricted to owner and asset', async t => {
  const f = await fixture(t);
  const owner = f.user('leveraged_usd', [GOLD, USD]);
  const other = f.user('unrelated_owner', [USD]);
  await f.success(owner, 'gold/credit', funding);
  const usdFunding = { ...funding, amountMinor: '1000000' };
  const usd = await f.success(owner, 'usd/credit', usdFunding);
  await f.success(other, 'usd/credit', usdFunding);
  assert.equal(usd.currency, 'IRR');
  const preview = await f.success(owner, 'usd/preview', { ...openTerms, direction: 'short', quantity: '1' });
  assert.equal(preview.quote.sourceUnit, 'IRR/USD');
  assert.equal(preview.quote.sourcePrice, '3250012.500000');
  assert.equal(preview.calculation.moneyPrecision, 0);
  const confirmation = { clientId: openClientId, previewId: preview.previewId };
  error(await f.send(other, 'usd/open', confirmation), 404, 'PREVIEW_NOT_FOUND');
  error(await f.send(owner, 'gold/open', confirmation), 404, 'PREVIEW_NOT_FOUND');
  const opened = await f.success(owner, 'usd/open', confirmation);
  const closeTerms = { action: 'close', positionId: opened.position.id };
  error(await f.send(other, 'usd/preview', closeTerms), 404, 'LEVERAGE_POSITION_NOT_FOUND');
  error(await f.send(owner, 'gold/preview', closeTerms), 404, 'LEVERAGE_POSITION_NOT_FOUND');
  assert.deepEqual((await f.success(other, 'usd')).positions, []);
  error(await f.send(other, 'usd?before=' + opened.position.id), 404, 'LEVERAGE_POSITION_NOT_FOUND');
  const closePreview = await f.success(owner, 'usd/preview', closeTerms);
  assert.equal(closePreview.quote.side, 'buy');
  const closed = await f.success(owner, 'usd/close', { clientId: closeClientId, previewId: closePreview.previewId });
  assert.equal(closed.availableMinor, '993498');
  assert.equal(closed.settlement.closeFeeMinor, '3251');
});

test('expired, changed and stale previews fail closed and candles or forecast quotes cannot execute', async t => {
  const f = await fixture(t);
  const owner = f.user('quote_validity', [GOLD]);
  await f.success(owner, 'gold/credit', funding);
  for (const extra of [{ source: 'Biquote' }, { source: 'forecast' }, { timePrecision: 'day' }, { derived: true }]) {
    f.quotes.gold_world = snapshot(2000, extra);
    error(await f.send(owner, 'gold/preview', openTerms), 409, 'QUOTE_UNAVAILABLE');
  }
  f.quotes.gold_world = snapshot(2000);
  error(await f.send(owner, 'gold/preview', { ...openTerms, entryPrice: '2000' }), 400, 'INVALID_REQUEST');
  const preview = await f.success(owner, 'gold/preview', openTerms);
  const confirmation = { clientId: openClientId, previewId: preview.previewId };
  f.quotes.gold_world = snapshot(2001);
  error(await f.send(owner, 'gold/open', confirmation), 409, 'PRICE_CHANGED');
  f.quotes.gold_world = snapshot(2000, { observedAt: new Date(Date.now() - 301_000).toISOString() });
  error(await f.send(owner, 'gold/open', confirmation), 409, 'QUOTE_STALE');
  f.quotes.gold_world = snapshot(2000);
  f.sql.prepare('UPDATE paper_leverage_previews SET expires_at = 0 WHERE id = ?').run(preview.previewId);
  error(await f.send(owner, 'gold/open', confirmation), 409, 'PREVIEW_EXPIRED');
  assert.equal((await f.success(owner, 'gold')).account.availableMinor, '150000');
});

test('scheduled liquidation uses fresh TGJU only and settles each owned position once', { timeout: 12_000 }, async t => {
  const f = await fixture(t, { scheduled: true });
  const owner = f.user('scheduled_liquidation_owner', [USD]);
  const other = f.user('scheduled_liquidation_other', [USD]);
  const disabled = f.user('scheduled_liquidation_disabled', [USD]);
  async function open(session, direction) {
    await f.success(session, 'usd/credit', { ...funding, amountMinor: '1000000' });
    const preview = await f.success(session, 'usd/preview', { ...openTerms, direction, quantity: '1' });
    return f.success(session, 'usd/open', { clientId: openClientId, previewId: preview.previewId });
  }
  const long = await open(owner, 'long');
  const short = await open(other, 'short');
  const disabledLong = await open(disabled, 'long');
  f.sql.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(disabled.user.id);
  const closeTerms = { action: 'close', positionId: long.position.id };
  const preview = await f.success(owner, 'usd/preview', closeTerms);
  const settleCount = f.sql.prepare('SELECT count(*) AS n FROM paper_leverage_settlements').pluck();

  f.quotes.usd = snapshot(250000, { source: 'Nerkhsanj', timePrecision: 'minute' });
  error(await f.send(owner, 'usd/preview', closeTerms), 409, 'QUOTE_UNAVAILABLE');
  f.leverage.processLiquidations();
  assert.equal(settleCount.get(), 0);

  f.quotes.usd = snapshot(250000, {
    source: 'TGJU', observedAt: new Date(Date.now() - 301_000).toISOString(),
  });
  f.leverage.processLiquidations();
  assert.equal(settleCount.get(), 0);

  f.quotes.usd = snapshot(250000, { source: 'TGJU' });
  const deadline = Date.now() + 7000;
  while (settleCount.get() < 2 && Date.now() < deadline) await delay(50);
  assert.equal(settleCount.get(), 2);

  const summary = await f.success(owner, 'usd');
  const [position] = summary.positions;
  assert.equal(position.id, long.position.id);
  assert.equal(position.status, 'liquidated');
  assert.equal(position.settlement.exitPrice, '2500000.000000');
  assert.equal(position.settlement.exitQuote.side, 'sell');
  assert.equal(position.settlement.exitQuote.source, 'TGJU');
  assert.equal(position.settlement.maintenance.quote.id, position.settlement.exitQuote.id);
  assert.equal(position.settlement.cashCreditMinor, '0');
  assert.ok(BigInt(position.settlement.shortfallMinor) > 0n);
  assert.equal(summary.account.availableMinor, long.availableMinor);
  const otherSummary = await f.success(other, 'usd');
  assert.equal(otherSummary.positions[0].id, short.position.id);
  assert.equal(otherSummary.positions[0].status, 'open');
  assert.equal(otherSummary.account.availableMinor, short.availableMinor);
  assert.equal(f.sql.prepare('SELECT account_id FROM paper_leverage_settlements WHERE position_id = ?')
    .pluck().get(disabledLong.position.id), disabledLong.position.accountId);

  error(await f.send(owner, 'usd/close', { clientId: closeClientId, previewId: preview.previewId }),
    409, 'LEVERAGE_POSITION_CLOSED');
  f.leverage.processLiquidations();
  assert.equal(settleCount.get(), 2);
});

test('panel guards keep readers read-only and record the actor on delegated writes', async t => {
  const f = await fixture(t);
  const owner = f.user('panel_target_user', [GOLD]);
  const operator = f.user('panel_operator_user', ['users.panels.write']);
  const reader = f.auth.startPanel(operator.token, { userId: owner.user.id, mode: 'read' });
  const writer = f.auth.startPanel(operator.token, { userId: owner.user.id, mode: 'write' });
  const writerHeader = { 'x-panel-context': writer.user.panelView.contextId };
  await f.success(reader, 'gold');
  error(await f.send(reader, 'gold/credit', funding, { 'x-panel-context': reader.user.panelView.contextId }), 403, 'PANEL_READ_ONLY');
  error(await f.send(writer, 'gold/credit', funding, { 'x-panel-context': 'own' }), 403, 'PANEL_CONTEXT_CHANGED');
  await f.success(writer, 'gold/credit', funding, writerHeader);
  const preview = await f.success(writer, 'gold/preview', openTerms, writerHeader);
  const confirmation = { clientId: openClientId, previewId: preview.previewId };
  error(await f.send(owner, 'gold/open', confirmation), 404, 'PREVIEW_NOT_FOUND');
  await f.success(writer, 'gold/open', confirmation, writerHeader);
  const audit = f.sql.prepare("SELECT * FROM audit WHERE action = 'leverage_open'").get();
  assert.equal(audit.actor_id, operator.user.id);
  assert.equal(audit.target_id, owner.user.id);
  assert.equal(JSON.parse(audit.details).panelUserId, owner.user.id);
  assert.equal((await f.success(owner, 'gold')).positions.length, 1);
});
