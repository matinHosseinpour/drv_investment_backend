import 'reflect-metadata';
import {test, after, mock} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
const dir = mkdtempSync(path.join(tmpdir(), 'alert-test-'));
process.env.STORAGE_DIR = dir;
process.env.NODE_ENV = 'test';
process.env.CHART_ISOLATED_PREVIEW = 'true';
const {Db} = await import('../dist/db.js'),
  {AuthService} = await import('../dist/auth.js'),
  {AccessService} = await import('../dist/access.js');
const {PriceAlerts} = await import('../dist/price-alerts.js'),
  {MarketsService} = await import('../dist/markets.js'),
  {sendSms, HamsafarSms} = await import('../dist/sms.js');
const db = new Db(),
  auth = new AuthService(db),
  access = new AccessService(db),
  markets = new MarketsService(db);
const {tehranDate} = await import('../engine/iran-market-sources.cjs');
const sms = {
  ready: true,
  sent: [],
  outcome: 'accepted',
  async send(phone, text) {
    this.sent.push({phone, text});
    return this.outcome;
  },
};
const svc = new PriceAlerts(db, auth, markets, {alertInput: () => null}, sms);
const password = randomBytes(26).toString('hex');
let count = 0;
let now = Date.now();
mock.method(Date, 'now', () => now);
function user() {
  const n = ++count;
  const u = auth.create(
    {username: 'tester' + n, name: 'آزمایش', password, mobile: '0912' + String(n).padStart(7, '0')},
    'user',
  );
  access.assign(u.id, {roleIds: [], allow: ['usd.chart.read'], deny: []});
  return auth.present(u);
}
const pair = {asset: 'usd', currency: 'IRR'},
  up = {...pair, target: 12000, direction: 'up', days: 7};
function quote(value, ago = 1000, error = false, precision = 'second') {
  now += 65000;
  const stamp = new Date(Date.now() - ago).toISOString();
  db.set(
    'market:usd',
    JSON.stringify({
      error,
      quote: {value, sourceDate: tehranDate(stamp), observedAt: stamp, retrievedAt: stamp, timePrecision: precision},
    }),
  );
}
const state = (u, id) => svc.list(u, 'usd', 'IRR').alerts.find((a) => a.id === id)?.state;
async function verify(u) {
  await svc.requestCode(u, pair, 'loopback');
  const {text} = sms.sent.at(-1);
  svc.verify(u, {code: text.match(/\d{6}/)[0]});
  sms.sent = [];
}
after(() => {
  auth.onModuleDestroy();
  db.onApplicationShutdown();
  rmSync(dir, {recursive: true, force: true});
});

test('pin Hamsafar destination and payload; no redirects, no blind retries and no fabricated acceptance', async () => {
  assert.equal(new HamsafarSms().ready, false);
  const token = randomBytes(20).toString('hex');
  for (const [status, body, result] of [
    [200, {success: true}, 'accepted'],
    [202, {status: 'queued'}, 'accepted'],
    [200, {error: 'rejected'}, 'rejected'],
    [401, {}, 'rejected'],
    [200, {}, 'unknown'],
    [500, {}, 'unknown'],
    [200, 'invalid', 'unknown'],
  ]) {
    let count = 0;
    assert.equal(
      await sendSms(token, '09120000000', 'test', async (url, request) => {
        count++;
        assert.equal(url, 'https://hamsafar.me/api/pms/v1/send-sms');
        assert.equal(request.headers.Authorization, 'Bearer ' + token);
        assert.equal(request.redirect, 'error');
        assert.deepEqual(JSON.parse(request.body), {phone: '09120000000', hotel_id: 7, message: 'test'});
        return new Response(typeof body === 'string' ? body : JSON.stringify(body), {status});
      }),
      result,
    );
    assert.equal(count, 1);
  }
});
test('authorization, identity, code cooldown and account-only recipients', async () => {
  const u = user();
  assert.throws(() => svc.list(u, 'gold', 'USD'));
  assert.throws(() => svc.list({...u, panelView: {mode: 'write'}}, 'usd', 'IRR'));
  assert.throws(() => svc.save(u, up));
  await assert.rejects(svc.requestCode(u, {...pair, phone: '09120000000'}, 'loopback'));
  await svc.requestCode(u, pair, 'loopback');
  assert.equal(sms.sent.at(-1).phone, '09120000001');
  await assert.rejects(svc.requestCode(u, pair, 'loopback'));
  assert.throws(() => svc.verify(u, {code: '000000'}));
  const code = sms.sent.at(-1).text.match(/\d{6}/)[0];
  svc.verify(u, {code});
  assert.throws(() => svc.verify(u, {code}));
  assert.throws(() => svc.save(u, {...up, phone: u.mobile}));
  assert.equal(svc.list(u, 'usd', 'IRR').verified, true);
  assert.ok(!JSON.stringify(svc.list(u, 'usd', 'IRR')).includes('09120000001'));
});
test('exact rial versus toman, fresh observations only, single claim after restart and two concurrent workers', async () => {
  const u = user(),
    other = user();
  await verify(u);
  quote(1000, 60000);
  assert.equal(svc.list(u, 'usd', 'IRT').price.value, 1000);
  assert.equal(svc.list(u, 'usd', 'IRR').price.value, 10000);
  const {id} = svc.save(u, up);
  assert.throws(() => svc.save(u, up));
  assert.throws(() => svc.save(u, {...up, target: 1200, currency: 'IRT'}));
  assert.throws(() => svc.save(u, {...up, target: 9900}));
  assert.throws(() => svc.change(other, id, 'remove'));
  assert.equal(state(other, id), undefined);
  const restarted = new PriceAlerts(db, auth, markets, {}, sms);
  for (const args of [
    [1200, 70000],
    [1200, 300000],
    [1200, 20000, true],
    [1200, 19000, false, 'day'],
    [1200, -100000],
    [1199, 10000],
  ]) {
    quote(...args);
    await restarted.tick();
    assert.equal(state(u, id), 'active');
    assert.equal(sms.sent.length, 0);
  }
  quote(1200, 85000);
  await svc.tick();
  assert.equal(state(u, id), 'active');
  quote(1200);
  await Promise.all([svc.tick(), restarted.tick()]);
  await svc.tick();
  assert.equal(state(u, id), 'accepted');
  assert.equal(sms.sent.length, 1);
  assert.match(sms.sent[0].text, /12,000 ریال/);
  assert.throws(() => svc.change(u, id, 'resume'));
});
test('pause, edit, resume, expiration, crossing down and uncertain delivery', async () => {
  const u = user();
  await verify(u);
  quote(1300, 50000);
  const down = {...up, direction: 'down'};
  const {id} = svc.save(u, down);
  svc.change(u, id, 'pause');
  quote(1000, 40000);
  await svc.tick();
  assert.equal(sms.sent.length, 0);
  assert.throws(() => svc.change(u, id, 'resume'));
  quote(1300, 30000);
  svc.change(u, id, 'resume');
  svc.save(u, {...down, id, target: 11500});
  const second = svc.save(u, {...down, target: 11000});
  db.sql.prepare('UPDATE price_alerts SET expires=0 WHERE id=?').run(second.id);
  sms.outcome = 'unknown';
  quote(900);
  await svc.tick();
  await svc.tick();
  assert.equal(sms.sent.length, 1);
  assert.equal(state(u, id), 'unknown');
  assert.equal(state(u, second.id), 'expired');
  svc.change(u, id, 'remove');
  assert.equal(state(u, id), undefined);
  sms.outcome = 'accepted';
});
test('a change in mobile, role or disabled state stops pending deliveries', async () => {
  for (const reason of ['mobile', 'role', 'disabled']) {
    const u = user();
    await verify(u);
    quote(1000, 30000);
    const {id} = svc.save(u, up);
    if (reason === 'mobile') auth.updateMobile(u, '+989120000000');
    if (reason === 'role') access.assign(u.id, {roleIds: [], allow: [], deny: ['usd.chart.read']});
    if (reason === 'disabled') db.sql.prepare('UPDATE users SET disabled=1 WHERE id=?').run(u.id);
    quote(1300);
    await svc.tick();
    assert.equal(state(u, id), 'paused');
    assert.equal(sms.sent.length, 0);
  }
});

test('expired or exhausted codes never verify; missing credentials do not trigger any send', async () => {
  const u = user(),
    v = user();
  sms.sent = [];
  const disconnected = new PriceAlerts(db, auth, markets, {}, new HamsafarSms());
  await assert.rejects(disconnected.requestCode(u, pair, 'loopback'));
  assert.equal(sms.sent.length, 0);
  await svc.requestCode(u, pair, 'loopback');
  const one = sms.sent.at(-1).text.match(/\d{6}/)[0];
  for (let i = 0; i < 5; i++) assert.throws(() => svc.verify(u, {code: '000000'}));
  assert.throws(() => svc.verify(u, {code: one}));
  await svc.requestCode(v, pair, 'loopback');
  const two = sms.sent.at(-1).text.match(/\d{6}/)[0];
  now += 300001;
  assert.throws(() => svc.verify(v, {code: two}));
  assert.equal(svc.list(v, 'usd', 'IRR').verified, false);
});
test('historical observations remain reference-only even if the target has already been reached', async () => {
  const u = user();
  await verify(u);
  db.set('market:usd', JSON.stringify({}));
  db.set('market:usd:history', JSON.stringify({rows: [{date: '2025-02-02', close: 1750}]}));
  const q = svc.list(u, 'usd', 'IRR').price;
  assert.equal(q.value, 17500);
  assert.equal(q.fresh, false);
  assert.equal(q.date, '2025-02-02');
  const {id} = svc.save(u, up);
  await svc.tick();
  assert.equal(state(u, id), 'active');
  assert.equal(sms.sent.length, 0);
  svc.change(u, id, 'remove');
});
test('new crossings survive slow sends and a subsequent price reversal; queued jobs are reauthorized', async () => {
  const u = user();
  await verify(u);
  quote(1000);
  const ids = Array.from({length: 8}, (_, n) => svc.save(u, {...up, target: 12000 + 100 * n}).id);
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const worker = new PriceAlerts(db, auth, markets, {}, {ready: true, send: () => hold});
  quote(1250);
  const first = worker.tick();
  assert.equal(state(u, ids[0]), 'sending');
  quote(1350, 1000);
  await worker.tick();
  assert.equal(state(u, ids.at(-1)), 'queued');
  now -= 60000;
  quote(1000);
  await worker.tick();
  release('accepted');
  await first;
  await svc.tick();
  assert.equal(sms.sent.length, 2);
  assert.equal(state(u, ids.at(-1)), 'accepted');
  assert.match(sms.sent.at(-1).text, /13,500/);
});
test('price alerts enforce the active limit, per-recipient SMS budget and daily reset', async () => {
  const u = user();
  await verify(u);
  quote(1000);
  for (let i = 0; i < 20; i++) svc.save(u, {...up, target: 12000 + i});
  assert.throws(() => svc.save(u, {...up, target: 12500}));
  quote(1300);
  for (let n = 0; n < 4; n++) await svc.tick();
  assert.equal(sms.sent.length, 20);
  const {id} = svc.save(u, {...up, target: 14000});
  quote(1500);
  await svc.tick();
  assert.equal(state(u, id), 'limited');
  assert.equal(sms.sent.length, 20);
  now += 86400000;
  quote(1000);
  const next = svc.save(u, up);
  quote(1200);
  await svc.tick();
  assert.equal(state(u, next.id), 'accepted');
});
test('daily markets use the next Tehran trading day, board timestamps respect freshness and asset permissions', async () => {
  let u = user();
  await verify(u);
  access.assign(u.id, {
    roleIds: [],
    allow: ['usd.chart.read', 'rebar.chart.read', 'gold_coin.chart.read', 'gold18.chart.read', 'gold_funds.read'],
    deny: [],
  });
  u = auth.present(u);
  let board = null;
  const service = new PriceAlerts(db, auth, markets, {alertInput: (id) => (id === 'gold_coin' ? board : null)}, sms);
  const observation = (value, precision, at = now) => ({
    value,
    timePrecision: precision,
    sourceDate: tehranDate(at),
    observedAt: new Date(at).toISOString(),
    retrievedAt: new Date(now).toISOString(),
  });
  db.set('market:gold18', JSON.stringify({quote: observation(10000, 'minute')}));
  assert.equal(service.list(u, 'mithqal18', 'IRR').price.value, 10000 * 10 * 4.6083);
  const daily = service.save(u, {...up, asset: 'rebar', currency: 'IRT'});
  const cdc = service.save(u, {...up, asset: 'gold_coin'});
  const session = () => Date.parse(tehranDate(now) + 'T00:00:00+03:30');
  const update = () => db.set('market:rebar', JSON.stringify({quote: observation(12001, 'day', session())}));
  update();
  now += 250000;
  board = observation(13000, 'board', now - 200000);
  await service.tick();
  assert.equal(sms.sent.length, 0);
  now += 86400000;
  update();
  board = observation(13000, 'board');
  await service.tick();
  assert.equal(state(u, daily.id), 'accepted');
  assert.equal(state(u, cdc.id), 'accepted');
  assert.equal(sms.sent.length, 2);
});
