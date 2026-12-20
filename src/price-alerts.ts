import {
  BadRequestException,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import {Interval} from '@nestjs/schedule';
import {createHash, randomInt, randomUUID, timingSafeEqual} from 'node:crypto';
import {Db} from './db';
import {AuthRequest, AuthService, Person} from './auth';
import {can} from './access';
import {DashboardService} from './dashboard';
import {MarketsService} from './markets';
import {HamsafarSms} from './sms';
const cards = require('../engine/dashboard-assets.cjs');
const {marketResource} = require('../engine/access.cjs');
const {tehranDate} = require('../engine/iran-market-sources.cjs');
const {normalizeMobile, asciiDigits} = require('../tools/user-identity.cjs');
const day = 86400000;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const digits = (v: number) => new Intl.NumberFormat('en-US', {maximumFractionDigits: 6}).format(v);
const time = (v: number) =>
  new Intl.DateTimeFormat('fa-IR-u-ca-persian-nu-latn', {
    timeZone: 'Asia/Tehran',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(v);
function own(u: Person) {
  if (u.panelView) throw new ForbiddenException('هشدار پیامکی فقط در حساب شخصی در دسترس است.');
}
function mobile(u: Person) {
  let p;
  try {
    p = normalizeMobile(u.mobile);
  } catch {
    return null;
  }
  return p && /^\+989[0-9]{9}$/.test(p) ? '0' + p.slice(3) : null;
}
function exact(body: any, keys: string[]) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => !keys.includes(k)))
    throw new BadRequestException('درخواست هشدار معتبر نیست.');
}
type Instrument = {
  asset: string;
  currency: string;
  unit: string;
  market: string;
  name: string;
  permission: string;
  scale: number;
  special: boolean;
  daily: boolean;
  board: boolean;
};
type Price = {date?: string; value: number | null; stamp: number | null; fresh: boolean; source: string | null};
const migrations = `
 CREATE TABLE IF NOT EXISTS price_alert_numbers (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 recipient TEXT NOT NULL, verified INTEGER, nonce TEXT, proof TEXT, deadline INTEGER, attempts INTEGER NOT NULL DEFAULT 0
 );
 CREATE TABLE IF NOT EXISTS price_alerts (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 recipient TEXT NOT NULL, asset TEXT NOT NULL, currency TEXT NOT NULL,
 target REAL NOT NULL, direction TEXT NOT NULL CHECK(direction IN ('up','down')),
 state TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER, baseline INTEGER NOT NULL, fired INTEGER, dispatched INTEGER, actual REAL, observed INTEGER
 );
 CREATE INDEX IF NOT EXISTS price_alert_user ON price_alerts(user_id,created);
 CREATE INDEX IF NOT EXISTS price_alert_state ON price_alerts(state,asset);
 CREATE UNIQUE INDEX IF NOT EXISTS price_alert_once ON price_alerts(user_id,asset,currency,target,direction) WHERE state='active';
 CREATE TABLE IF NOT EXISTS price_sms_usage(user_id TEXT NOT NULL, recipient TEXT NOT NULL, kind TEXT NOT NULL, stamp INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS price_sms_window ON price_sms_usage(kind,stamp);
 CREATE TRIGGER IF NOT EXISTS price_alert_mobile_change AFTER UPDATE OF mobile ON users
 WHEN NEW.mobile IS NOT OLD.mobile BEGIN
   DELETE FROM price_alert_numbers WHERE user_id=NEW.id;
   UPDATE price_alerts SET state='paused' WHERE user_id=NEW.id AND state IN ('active','queued');
 END;
 CREATE TRIGGER IF NOT EXISTS price_alert_disable AFTER UPDATE OF disabled ON users
 WHEN NEW.disabled=1 BEGIN
   UPDATE price_alerts SET state='paused' WHERE user_id=NEW.id AND state IN ('active','queued');
 END;
`;

@Injectable()
export class PriceAlerts {
  private sending = 0;
  private universe = new Map<string, Instrument>();
  constructor(
    @Inject(Db) private db: Db,
    @Inject(AuthService) private auth: AuthService,
    @Inject(MarketsService) private markets: MarketsService,
    @Inject(DashboardService) private dashboard: DashboardService,
    @Inject(HamsafarSms) private sms: HamsafarSms,
  ) {
    db.sql.exec(migrations);
    for (const a of markets.catalogue()) {
      const resource = marketResource(a.id);
      if (!resource || !['IRT', 'USD', 'IRR'].includes(a.currency)) continue;
      const asset = a.id === 'gold_world' ? 'gold' : a.id;
      const item = {
        asset,
        market: a.id,
        currency: a.currency,
        unit: a.unit,
        name: a.name,
        permission: resource + '.chart.read',
        scale: 1,
        special: false,
        daily: ['ahanonline', 'ime'].includes(a.provider),
        board: false,
      };
      this.universe.set(asset + ':' + item.currency, item);
    }
    for (const c of cards.cards) {
      const currency = c.unit.startsWith('ریال') ? 'IRR' : 'USD';
      this.universe.set(c.id + ':' + currency, {
        asset: c.id,
        currency,
        unit: c.unit,
        market: c.market,
        name: c.name,
        permission: c.permission || c.resource + '.chart.read',
        scale: c.scale,
        special: !!c.contract || c.id === 'ayar',
        daily: false,
        board: !!c.contract,
      });
    }
  }
  private get sql() {
    return this.db.sql;
  }
  private asset(u: Person, id: unknown, currency: unknown) {
    own(u);
    const a = typeof id === 'string' && typeof currency === 'string' ? this.universe.get(id + ':' + currency) : null;
    if (!a || !can(u, a.permission)) throw new NotFoundException('این نمودار قیمت در دسترس نیست.');
    return a;
  }
  private quote(a: Instrument, now: number): Price {
    const item = a.special ? null : this.markets.cachedQuote(a.market);
    const q = a.special ? this.dashboard.alertInput(a.market) : item?.quote;
    const price = q?.value * a.scale,
      t = Date.parse(q?.observedAt),
      loaded = Date.parse(q?.retrievedAt);
    const valid =
      typeof q?.value === 'number' &&
      Number.isFinite(price) &&
      price > 0 &&
      price < 1e15 &&
      Number.isFinite(t) &&
      t <= now &&
      tehranDate(q.observedAt) === q.sourceDate;
    if (!valid) return {value: null, stamp: null, fresh: false, source: null};
    const recent = a.daily
      ? q.timePrecision === 'day' && q.sourceDate === tehranDate(new Date(now).toISOString())
      : (a.board ? q.timePrecision === 'board' : ['second', 'minute'].includes(q.timePrecision)) && now - t <= 180000;
    return {
      value: price,
      stamp: t,
      fresh: recent && loaded <= now && now - loaded <= (a.daily ? 1200000 : 120000) && !item?.error && !q.error,
      source: q.source || this.markets.catalogue().find((m) => m.id === a.market)?.source || null,
    };
  }
  // The last published close is a reference for the editor only. It must
  // never participate in validation, trigger evaluation or SMS delivery.
  private reference(a: Instrument, now: number): Price {
    const q = this.quote(a, now);
    if (q.value !== null) return q;
    if (a.special) {
      const close = this.dashboard.alertInput(a.market);
      return close?.timePrecision === 'day' &&
        typeof close.value === 'number' &&
        close.value > 0 &&
        close.sourceDate <= tehranDate(now)
        ? {...q, value: close.value, date: close.sourceDate, source: close.source || null}
        : q;
    }
    const last = this.markets.cachedHistory(a.market)?.rows?.at(-1);
    if (
      typeof last?.close !== 'number' ||
      !(last.close > 0 && last.close * a.scale < 1e15) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(last.date) ||
      last.date > tehranDate(now)
    )
      return q;
    return {value: last.close * a.scale, source: last.source || null, date: last.date, stamp: null, fresh: false};
  }
  private contact(u: Person) {
    const phone = mobile(u),
      recipient = phone ? digest(phone) : null;
    const row = this.sql.prepare('SELECT * FROM price_alert_numbers WHERE user_id=? AND recipient=?').get(u.id, recipient);
    return {phone, recipient, row, verified: !!row?.verified};
  }
  private enabled() {
    if (!this.sms.ready) throw new ServiceUnavailableException('سرویس پیامک هنوز فعال نشده است.');
  }
  private consume(uid: string, recipient: string, kind: 'otp' | 'alert', now: number) {
    this.sql.prepare('DELETE FROM price_sms_usage WHERE stamp<=?').run(now - day);
    const {n, last} = this.sql
      .prepare('SELECT count(*) n,max(stamp) last FROM price_sms_usage WHERE kind=? AND (user_id=? OR recipient=?)')
      .get(kind, uid, recipient);
    if (kind === 'otp' ? n >= 5 || (last && now - last < 60000) : n >= 20) return false;
    this.sql.prepare('INSERT INTO price_sms_usage VALUES(?,?,?,?)').run(uid, recipient, kind, now);
    return true;
  }
  async requestCode(u: Person, body: any, ip: string) {
    exact(body, ['asset', 'currency']);
    this.asset(u, body.asset, body.currency);
    this.enabled();
    const {phone, recipient, verified} = this.contact(u);
    if (!phone || !recipient) throw new BadRequestException('شمارهٔ موبایل ایران را در حساب خود ثبت کنید.');
    if (verified) return {verified: true};
    this.auth.limit('price-otp-ip:' + ip, 18);
    const now = Date.now(),
      nonce = randomUUID(),
      code = String(randomInt(100000, 1000000));
    this.sql.transaction(() => {
      if (!this.consume(u.id, recipient, 'otp', now))
        throw new BadRequestException('بین درخواست‌ها 60 ثانیه فاصله بگذارید. سقف روزانه 5 کد است.');
      this.sql
        .prepare('INSERT OR REPLACE INTO price_alert_numbers(user_id,recipient,nonce,proof,deadline) VALUES(?,?,?,?,?)')
        .run(u.id, recipient, nonce, digest(nonce + code), now + 300000);
    })();
    const result = await this.sms.send(
      phone,
      'کد تأیید هشدار قیمت GPP Gold: ' + code + '\nاعتبار 5 دقیقه. کد را در اختیار دیگران قرار ندهید.',
    );
    if (result === 'rejected') {
      this.sql.prepare('DELETE FROM price_alert_numbers WHERE user_id=? AND nonce=?').run(u.id, nonce);
      throw new ServiceUnavailableException('سرویس پیامک ارسال کد را نپذیرفت.');
    }
    return {result};
  }
  verify(u: Person, body: any) {
    own(u);
    exact(body, ['code']);
    const {row} = this.contact(u),
      code = asciiDigits(String(body.code ?? '').trim());
    if (!row?.proof || row.deadline <= Date.now() || row.attempts >= 5)
      throw new BadRequestException('کد تأیید منقضی شده است. کد تازه بگیرید.');
    if (!/^\d{6}$/.test(code) || !timingSafeEqual(Buffer.from(row.proof), Buffer.from(digest(row.nonce + code)))) {
      this.sql.prepare('UPDATE price_alert_numbers SET attempts=attempts+1 WHERE user_id=?').run(u.id);
      throw new BadRequestException('کد تأیید درست نیست.');
    }
    this.sql
      .prepare('UPDATE price_alert_numbers SET verified=?,proof=NULL,nonce=NULL,deadline=NULL WHERE user_id=?')
      .run(Date.now(), u.id);
    return {verified: true};
  }
  private expire(now: number) {
    this.sql.prepare("UPDATE price_alerts SET state='expired' WHERE state IN ('active','paused') AND expires<=?").run(now);
    this.sql.prepare("UPDATE price_alerts SET state='unknown' WHERE state='sending' AND dispatched<?").run(now - 90000);
  }
  list(u: Person, asset: string, currency: string) {
    const a = this.asset(u, asset, currency),
      now = Date.now(),
      {phone, verified, row} = this.contact(u);
    const pending = !!(row?.proof && row.deadline > now && row.attempts < 5);
    this.expire(now);
    const alerts = this.sql
      .prepare(
        "SELECT id,asset,currency,target,direction,state,created,expires,actual,observed,fired FROM price_alerts WHERE user_id=? ORDER BY state='active' DESC,created DESC LIMIT 200",
      )
      .all(u.id)
      .flatMap((r: any) => {
        const item = this.universe.get(r.asset + ':' + r.currency);
        if (!item || !can(u, item.permission)) return [];
        return [{...r, name: item.name, unit: item.unit}];
      });
    return {
      asset,
      name: a.name,
      unit: a.unit,
      currency: a.currency,
      daily: a.daily,
      board: a.board,
      price: this.reference(a, now),
      alerts,
      mobile: phone ? phone.slice(0, 4) + '•••' + phone.slice(-4) : null,
      verified,
      pending,
      retryIn: row?.deadline ? Math.max(0, Math.ceil((row.deadline - 240000 - now) / 1000)) : 0,
      available: this.sms.ready,
    };
  }
  private validateTarget(a: Instrument, target: any, direction: any, now: number) {
    if (
      typeof target !== 'number' ||
      !(target > 0 && target < 1e15) ||
      !['up', 'down'].includes(direction) ||
      (a.currency === 'IRR' ? !Number.isSafeInteger(target) : !/^\d+(?:\.\d{1,6})?$/.test(String(target)))
    )
      throw new BadRequestException('قیمت یا جهت هشدار معتبر نیست.');
    const q = this.quote(a, now);
    if (q.fresh && q.value !== null && (direction === 'up' ? target <= q.value : target >= q.value))
      throw new ConflictException('قیمت به این سطح رسیده است. سطح یا جهت را بازبینی کنید.');
    // Intraday rates can arrive out of order. Daily feeds identify only a
    // Tehran trading day, so only a new trading day can fire a daily alert.
    return a.daily ? Date.parse(tehranDate(now) + 'T00:00:00+03:30') : now;
  }
  private checkCapacity(u: Person, a: Instrument, target: number, direction: string, except = '') {
    const rows = this.sql
      .prepare("SELECT asset,currency,target,direction FROM price_alerts WHERE user_id=? AND state='active' AND id<>?")
      .all(u.id, except);
    if (rows.length >= 20) throw new BadRequestException('حداکثر 20 هشدار هم‌زمان می‌تواند فعال باشد.');
    if (
      rows.some(
        (r: any) =>
          r.asset === a.asset &&
          r.direction === direction &&
          r.target / (this.universe.get(r.asset + ':' + r.currency)?.scale ?? 1) === target / a.scale,
      )
    )
      throw new ConflictException('این هشدار قبلاً ثبت شده است.');
  }
  save(u: Person, body: any) {
    exact(body, ['asset', 'currency', 'target', 'direction', 'days', 'id']);
    const {asset, currency, target, direction, days, id} = body,
      a = this.asset(u, asset, currency);
    this.enabled();
    this.auth.limit('new-price-alert:' + u.id, 60);
    if (![0, 1, 7, 30].includes(days) || (id !== undefined && typeof id !== 'string')) throw new BadRequestException();
    const {verified, recipient} = this.contact(u);
    if (!verified) throw new ForbiddenException('ابتدا شمارهٔ موبایل خود را تأیید کنید.');
    const now = Date.now(),
      baseline = this.validateTarget(a, target, direction, now);
    return this.sql.transaction(() => {
      this.expire(now);
      this.checkCapacity(u, a, target, direction, id);
      const expires = days ? now + days * day : null;
      if (id !== undefined) {
        const changed = this.sql
          .prepare(
            "UPDATE price_alerts SET recipient=?,target=?,direction=?,state='active',actual=NULL,observed=NULL,fired=NULL,created=?,expires=?,baseline=? WHERE id=? AND user_id=? AND asset=? AND currency=? AND state IN ('active','paused')",
          )
          .run(recipient, target, direction, now, expires, baseline, id, u.id, asset, currency);
        if (!changed.changes) throw new ConflictException('هشدار دیگر قابل ویرایش نیست.');
        return {id};
      }
      const key = randomUUID();
      this.sql
        .prepare(
          "INSERT INTO price_alerts(id,user_id,recipient,asset,currency,target,direction,state,created,expires,baseline) VALUES(?,?,?,?,?,?,?,'active',?,?,?)",
        )
        .run(key, u.id, recipient, asset, currency, target, direction, now, expires, baseline);
      return {id: key};
    })();
  }
  change(u: Person, id: string, op: 'pause' | 'resume' | 'remove') {
    own(u);
    const now = Date.now();
    this.expire(now);
    const r = this.sql.prepare('SELECT * FROM price_alerts WHERE id=? AND user_id=?').get(id, u.id);
    if (!r) throw new NotFoundException();
    if (r.state === 'sending') throw new ConflictException('ارسال در جریان است.');
    if (op === 'remove') {
      this.sql.prepare('DELETE FROM price_alerts WHERE id=? AND user_id=?').run(id, u.id);
      return {ok: true};
    }
    if (op === 'pause' && r.state === 'active')
      this.sql.prepare("UPDATE price_alerts SET state='paused' WHERE id=?").run(id);
    else if (op === 'resume' && r.state === 'paused') {
      this.enabled();
      const a = this.asset(u, r.asset, r.currency),
        {recipient, verified} = this.contact(u);
      if (!verified || recipient !== r.recipient)
        throw new ForbiddenException('پس از تغییر شماره هشدار را دوباره تنظیم کنید.');
      const baseline = this.validateTarget(a, r.target, r.direction, now);
      this.checkCapacity(u, a, r.target, r.direction);
      this.sql
        .prepare("UPDATE price_alerts SET state='active',actual=NULL,observed=NULL,fired=NULL,baseline=? WHERE id=?")
        .run(baseline, id);
    } else throw new ConflictException('وضعیت هشدار تغییر کرده است.');
    return {ok: true};
  }
  // Capture each crossing in SQLite independently of network latency. Every
  // scheduler sees the same high-water mark, including after a process restart.
  private observe(now: number) {
    this.expire(now);
    this.sql.prepare("UPDATE price_alerts SET state='missed' WHERE state='queued' AND fired<?").run(now - 180000);
    const rows = this.sql
      .prepare("SELECT id,asset,currency,baseline,direction,target FROM price_alerts WHERE state='active'")
      .all();
    if (!rows.length) return;
    const cache = new Map<string, Price>();
    const advance = this.sql.prepare("UPDATE price_alerts SET baseline=? WHERE id=? AND state='active'");
    const queue = this.sql.prepare(
      "UPDATE price_alerts SET state='queued',actual=?,observed=?,fired=? WHERE id=? AND state='active'",
    );
    for (const r of rows) {
      const key = r.asset + ':' + r.currency,
        a = this.universe.get(key);
      if (!a) continue;
      if (!cache.has(key)) cache.set(key, this.quote(a, now));
      const q = cache.get(key)!;
      if (!q.fresh || q.stamp === null || q.stamp <= r.baseline || q.value === null) continue;
      if (r.direction === 'up' ? q.value >= r.target : q.value <= r.target) queue.run(q.value, q.stamp, now, r.id);
      else advance.run(q.stamp, r.id);
    }
  }
  private claim(r: any, now: number) {
    const a = this.universe.get(r.asset + ':' + r.currency);
    const row = this.sql.prepare('SELECT * FROM users WHERE id=? AND disabled=0').get(r.user_id);
    const u = row && this.auth.present(row),
      c = u && this.contact(u);
    if (!a || !u || !can(u, a.permission) || !c.verified || c.recipient !== r.recipient) {
      this.sql.prepare("UPDATE price_alerts SET state='paused' WHERE id=?").run(r.id);
      return;
    }
    const state = this.consume(u.id, r.recipient, 'alert', now) ? 'sending' : 'limited';
    const updated = this.sql
      .prepare("UPDATE price_alerts SET state=?,dispatched=? WHERE id=? AND state='queued'")
      .run(state, now, r.id);
    if (!updated.changes || state !== 'sending') return;
    const when = a.daily ? time(r.observed).split(' ')[0] : time(r.observed);
    return {
      id: r.id,
      phone: c.phone,
      message: [
        'GPP Gold · ' + a.name,
        'رسیدن به ' + digits(r.target) + ' ' + (r.direction === 'up' ? '↑' : '↓'),
        (a.board ? 'تابلو' : a.daily ? 'روزانه' : 'قیمت') + ' ' + digits(r.actual) + ' ' + a.unit,
        when + ' تهران',
      ].join('\n'),
    };
  }
  @Interval(1000)
  async tick() {
    if (!this.sms.ready) return;
    const now = Date.now();
    // No transaction spans a network request. A claim is never retried if the
    // provider times out or the process exits before recording its response.
    const jobs = this.sql
      .transaction(() => {
        this.observe(now);
        return this.sql
          .prepare("SELECT * FROM price_alerts WHERE state='queued' ORDER BY fired,created LIMIT ?")
          .all(6 - this.sending)
          .map((r: any) => this.claim(r, now))
          .filter(Boolean);
      })
      .immediate();
    this.sending += jobs.length;
    await Promise.all(
      jobs.map(async ({id, phone, message}: any) => {
        try {
          const result = await this.sms.send(phone, message).catch(() => 'unknown');
          this.sql.prepare("UPDATE price_alerts SET state=? WHERE id=? AND state='sending'").run(result, id);
        } finally {
          this.sending--;
        }
      }),
    );
  }
}
@Controller('price-alerts')
export class PriceAlertsController {
  constructor(@Inject(PriceAlerts) private service: PriceAlerts) {}
  @Get() list(@Req() req: AuthRequest, @Query('asset') asset: string, @Query('currency') currency: string) {
    return this.service.list(req.user, asset, currency);
  }
  @Post('code') code(@Req() req: AuthRequest) {
    return this.service.requestCode(req.user, req.body, req.ip || '');
  }
  @Post('verify') verify(@Req() req: AuthRequest) {
    return this.service.verify(req.user, req.body);
  }
  @Post() save(@Req() req: AuthRequest) {
    return this.service.save(req.user, req.body);
  }
  @Patch(':id') change(@Req() req: AuthRequest, @Param('id') id: string) {
    exact(req.body, ['action']);
    const action = req.body.action;
    if (!['pause', 'resume'].includes(action)) throw new BadRequestException();
    return this.service.change(req.user, id, action);
  }
  @Delete(':id') remove(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.change(req.user, id, 'remove');
  }
}
