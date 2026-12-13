import { BadRequestException, Controller, ForbiddenException, Get, HttpException, Inject, Injectable, Logger, Param, Post, Query, Req } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { demand } from './access';
import { AuthService, type AuthRequest, type Person } from './auth';
import { Db } from './db';
import { MarketsService } from './markets';

const { createLeverageLedger } = require('../engine/paper-leverage-ledger.cjs');
const { calculateLeveragedOpen, valueLeveragedPosition } = require('../engine/paper-leverage.cjs');
const { quoteState, rialQuote } = require('../engine/simulator.cjs');

const POLICY = { openFeeBps: 10, closeFeeBps: 10, maintenanceBps: 500 };
const PREVIEW_TTL = 45_000;
const LIQUIDATION_BATCH = 100;
const SKIP_LIQUIDATION = new Set([
  'LEVERAGE_POSITION_CLOSED', 'MAINTENANCE_NOT_BREACHED', 'STALE_MARK_QUOTE', 'STALE_EXIT_QUOTE',
]);
const MARKETS = {
  gold: { cacheKey: 'gold_world', symbol: 'ons', sourceUnit: 'USD/fine_troy_ounce', currency: 'USD' },
  usd: { cacheKey: 'usd', symbol: 'price_dollar_rl', sourceUnit: 'IRR/USD', currency: 'IRR' },
} as const;
type Asset = keyof typeof MARKETS;
type Side = 'buy' | 'sell';
type OpenTerms = { action: 'open'; direction: 'long' | 'short'; quantity: string; leverage: number };
type CloseTerms = { action: 'close'; positionId: string };
type PreviewTerms = OpenTerms | CloseTerms;
type MarketQuote = {
  id: string; asset: Asset; source: string; symbol: string; sourceUnit: string; sourcePrice: string;
  side: Side; executable: true; observedAt: string; retrievedAt: string;
};
type SavedPreview = {
  terms: PreviewTerms; quote: MarketQuote; policy: typeof POLICY; policyVersion: string;
};

const errors: Record<string, [number, string]> = {
  INVALID_REQUEST: [400, 'اطلاعات درخواست اهرمی معتبر نیست.'],
  INVALID_CREDIT_AMOUNT: [400, 'اعتبار آزمایشی را به‌صورت عدد صحیح مثبت در واحد خرد حساب وارد کنید.'],
  INVALID_POSITION_TERMS: [400, 'مقدار، جهت یا اهرم موقعیت با شرایط مجاز سازگار نیست.'],
  LEVERAGE_ACCOUNT_NOT_FOUND: [404, 'حساب اهرمی پیدا نشد. ابتدا اعتبار آزمایشی اضافه کنید.'],
  LEVERAGE_OWNER_NOT_FOUND: [404, 'مالک حساب اهرمی پیدا نشد.'],
  LEVERAGE_POSITION_NOT_FOUND: [404, 'موقعیت اهرمی پیدا نشد.'],
  PREVIEW_NOT_FOUND: [404, 'پیش‌نمایش موقعیت پیدا نشد.'],
  PREVIEW_ACTION_CHANGED: [409, 'پیش‌نمایش برای این عملیات صادر نشده است.'],
  PREVIEW_EXPIRED: [409, 'پیش‌نمایش منقضی شده است. پیش‌نمایش جدید بگیرید.'],
  PREVIEW_USED: [409, 'این پیش‌نمایش قبلاً اجرا شده است.'],
  PREVIEW_POLICY_CHANGED: [409, 'شرایط محاسبه تغییر کرده است. پیش‌نمایش جدید بگیرید.'],
  LEVERAGE_POSITION_CLOSED: [409, 'این موقعیت قبلاً بسته شده است.'],
  INSUFFICIENT_LEVERAGE_CASH: [409, 'اعتبار آزاد برای وثیقه و کارمزد ورود کافی نیست.'],
  LEVERAGE_BALANCE_LIMIT: [409, 'اعتبار درخواستی از سقف ماندهٔ حساب بیشتر است.'],
  IDEMPOTENCY_CONFLICT: [409, 'شناسهٔ درخواست قبلاً با اطلاعات دیگری ثبت شده است.'],
  PRICE_CHANGED: [409, 'نرخ تغییر کرده است. پیش‌نمایش جدید بگیرید.'],
  QUOTE_UNAVAILABLE: [409, 'نرخ معتبر اجرای آزمایشی فعلاً در دسترس نیست.'],
  QUOTE_STALE: [409, 'نرخ سرور به‌روز نیست. پس از دریافت نرخ تازه دوباره تلاش کنید.'],
};

function fail(code: string): never {
  const [status, message] = errors[code];
  throw new HttpException({ code, message }, status);
}

function readFields(body: unknown, fields: string[]) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== fields.length || !fields.every(field => Object.hasOwn(body, field))) {
    fail('INVALID_REQUEST');
  }
  return body as Record<string, unknown>;
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(value)) fail('INVALID_REQUEST');
  return value;
}

function tradeSide(direction: 'long' | 'short', action: 'open' | 'close'): Side {
  return (direction === 'long') === (action === 'open') ? 'buy' : 'sell';
}

function previewTerms(body: unknown): PreviewTerms {
  const action = (body as { action?: unknown } | null)?.action;
  if (action === 'close') {
    return { action, positionId: id(readFields(body, ['action', 'positionId']).positionId) };
  }
  if (action !== 'open') fail('INVALID_REQUEST');
  const { direction, quantity, leverage } = readFields(body, ['action', 'direction', 'quantity', 'leverage']);
  if ((direction !== 'long' && direction !== 'short') || typeof quantity !== 'string' ||
      typeof leverage !== 'number' || !Number.isSafeInteger(leverage)) fail('INVALID_POSITION_TERMS');
  return { action, direction, quantity, leverage };
}

@Injectable()
export class LeverageService {
  private readonly ledger;
  private readonly liquidationCandidates;
  private readonly logger = new Logger(LeverageService.name);
  private liquidationCursor = 0;

  constructor(
    @Inject(Db) private db: Db,
    @Inject(MarketsService) private markets: MarketsService,
    @Inject(AuthService) private auth: AuthService,
  ) {
    this.ledger = createLeverageLedger(db.sql, {
      policy: POLICY,
      getEntryQuote: (asset: Asset, previewId: string) => this.executionQuote(asset, previewId, 'open'),
      getExitQuote: (asset: Asset, previewId: string, side: Side) => this.executionQuote(asset, previewId, 'close', side),
      getLiquidationQuote: (asset: Asset, quoteId: string, side: Side) => this.marketQuote(asset, side, quoteId, Date.now()),
    });
    this.liquidationCandidates = db.sql.prepare(`
      SELECT p.rowid AS cursor, p.id AS positionId, p.account_id AS accountId, a.owner_id AS ownerId
      FROM paper_leverage_positions p
      JOIN paper_leverage_accounts a ON a.id = p.account_id
      LEFT JOIN paper_leverage_settlements s ON s.position_id = p.id
      WHERE p.rowid > ? AND s.position_id IS NULL
      ORDER BY p.rowid LIMIT ?
    `);
    db.sql.exec(`
      CREATE TABLE IF NOT EXISTS paper_leverage_previews (
        id TEXT PRIMARY KEY NOT NULL,
        account_id TEXT NOT NULL REFERENCES paper_leverage_accounts(id),
        panel_scope TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        payload TEXT NOT NULL,
        confirmed_client_id TEXT
      );
      CREATE INDEX IF NOT EXISTS paper_leverage_preview_expiry
        ON paper_leverage_previews (expires_at) WHERE confirmed_client_id IS NULL;
    `);
  }

  @Interval('paper-leverage-liquidation', 5000)
  processLiquidations() {
    const candidates = this.liquidationCandidates.all(this.liquidationCursor, LIQUIDATION_BATCH);
    for (const { ownerId, accountId, positionId } of candidates) {
      const quoteId = randomUUID();
      try {
        this.ledger.liquidatePosition(ownerId, accountId, {
          clientId: randomUUID(), positionId, markQuoteId: quoteId, exitQuoteId: quoteId,
        });
      } catch (error) {
        const code = (error as { code?: string })?.code;
        // Missing executable prices and positions closed by another request need no write.
        if ((error instanceof HttpException && error.getStatus() === 409) ||
            (code && SKIP_LIQUIDATION.has(code))) continue;
        this.logger.error('Scheduled paper liquidation failed', error instanceof Error ? error.stack : undefined);
      }
    }
    this.liquidationCursor = candidates.length === LIQUIDATION_BATCH ? candidates.at(-1).cursor : 0;
  }

  private authorize(user: Person, asset: string, write = false): Asset {
    if (asset !== 'gold' && asset !== 'usd') {
      throw new BadRequestException({ code: 'INVALID_ASSET', message: 'دارایی باید اونس طلا یا دلار باشد.' });
    }
    demand(user, asset + '.simulator.trade');
    demand(user, asset + '.simulator.leverage');
    if (write && user.panelView?.mode === 'read') {
      throw new ForbiddenException({ code: 'PANEL_READ_ONLY', message: 'این پنل فقط خواندنی است.' });
    }
    return asset;
  }

  private run<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code && Object.hasOwn(errors, code)) fail(code);
      if (code === 'STALE_ENTRY_QUOTE' || code === 'STALE_EXIT_QUOTE') fail('QUOTE_STALE');
      if (code === 'INVALID_ENTRY_QUOTE' || code === 'INVALID_EXIT_QUOTE') fail('QUOTE_UNAVAILABLE');
      throw error;
    }
  }

  private scope(user: Person) {
    return user.panelView?.contextId ?? 'own';
  }

  private marketState(asset: Asset, now: number) {
    const market = MARKETS[asset];
    const cached = this.markets.cachedQuote(market.cacheKey);
    const raw = cached?.quote;
    const sourceUrl = 'https://www.tgju.org/profile/' + market.symbol;
    // The primary TGJU cache predates explicit provider metadata on these rows.
    // Alternative providers, derived series and candle feeds are outside this execution slice.
    if (!raw || cached.derived || raw.derived ||
        (raw.source != null && raw.source !== 'TGJU') ||
        (raw.sourceUrl != null && raw.sourceUrl !== sourceUrl)) fail('QUOTE_UNAVAILABLE');
    return quoteState(asset === 'usd' ? rialQuote(cached) : cached, now, asset);
  }

  private marketQuote(asset: Asset, side: Side, previewId: string, now: number): MarketQuote {
    const market = MARKETS[asset];
    const state = this.marketState(asset, now);
    if (state.reason === 'QUOTE_STALE') fail('QUOTE_STALE');
    if (!state.executable) fail('QUOTE_UNAVAILABLE');
    const observed = Date.parse(state.observedAt);
    const retrieved = Date.parse(state.retrievedAt);
    if (observed > retrieved) fail('QUOTE_STALE');
    const sourcePrice = state.value.toFixed(6);
    if (sourcePrice === '0.000000') fail('QUOTE_UNAVAILABLE');
    return {
      id: previewId, asset, source: 'TGJU', symbol: market.symbol, sourceUnit: market.sourceUnit,
      sourcePrice, side, executable: true,
      observedAt: new Date(observed).toISOString(), retrievedAt: new Date(retrieved).toISOString(),
    };
  }

  private executionQuote(asset: Asset, previewId: string, action: PreviewTerms['action'], side?: Side) {
    const row = this.db.sql.prepare('SELECT payload FROM paper_leverage_previews WHERE id = ?').get(previewId);
    if (!row) fail('PREVIEW_NOT_FOUND');
    const preview: SavedPreview = JSON.parse(row.payload);
    if (preview.terms.action !== action || preview.quote.asset !== asset ||
        (side !== undefined && side !== preview.quote.side)) fail('PREVIEW_ACTION_CHANGED');
    const quote = this.marketQuote(asset, preview.quote.side, previewId, Date.now());
    if (quote.sourcePrice !== preview.quote.sourcePrice ||
        quote.observedAt < preview.quote.observedAt) fail('PRICE_CHANGED');
    return quote;
  }

  private openCalculation(asset: Asset, terms: OpenTerms, quote: MarketQuote) {
    try {
      return calculateLeveragedOpen({
        asset, direction: terms.direction, quantity: terms.quantity, leverage: terms.leverage,
        entryPrice: quote.sourcePrice, ...POLICY,
      });
    } catch (error) {
      if (error instanceof RangeError || error instanceof TypeError) fail('INVALID_POSITION_TERMS');
      throw error;
    }
  }

  private account(user: Person, asset: Asset) {
    const account = this.ledger.findAccount(user.id, asset);
    if (!account) fail('LEVERAGE_ACCOUNT_NOT_FOUND');
    return account;
  }

  summary(user: Person, requestedAsset: string, cursor?: string) {
    const asset = this.authorize(user, requestedAsset);
    const before = cursor === undefined ? null : id(cursor);
    return this.run(() => this.db.sql.transaction(() => {
      const account = this.ledger.findAccount(user.id, asset);
      const page = account ? this.ledger.listPositions(user.id, account.id, before) :
        { positions: [], nextCursor: null };
      return {
        asset, currency: MARKETS[asset].currency, account, ...page,
        positions: page.positions.map((position: { status?: string }) => ({ status: 'open', ...position })),
      };
    })());
  }

  portfolio(user: Person, requestedAsset: string) {
    const asset = this.authorize(user, requestedAsset);
    return this.run(() => this.db.sql.transaction(() => {
      const account = this.ledger.findAccount(user.id, asset);
      if (!account) return {account: null, positions: [], valuation: null};
      const deposits = this.db.sql.prepare(
        "SELECT cash_delta_minor FROM paper_leverage_entries WHERE account_id = ? AND kind = 'credit'",
      ).all(account.id).reduce((sum: bigint, row: {cash_delta_minor: string}) => sum + BigInt(row.cash_delta_minor), 0n);
      const realized = this.db.sql.prepare('SELECT payload FROM paper_leverage_settlements WHERE account_id = ?')
        .all(account.id).reduce((sum: bigint, row: {payload: string}) => sum + BigInt(JSON.parse(row.payload).accountPnlMinor), 0n);
      const open = this.db.sql.prepare(`
        SELECT p.payload FROM paper_leverage_positions p
        LEFT JOIN paper_leverage_settlements s ON s.position_id = p.id
        WHERE p.account_id = ? AND s.position_id IS NULL ORDER BY p.rowid DESC
      `).all(account.id);

      const now = Date.now();
      let mark: {price: string; observedAt: string; source: string; executable: boolean} | null = null;
      if (open.length) {
        try {
          const state = this.marketState(asset, now);
          const observed = Date.parse(state.observedAt);
          const retrieved = Date.parse(state.retrievedAt);
          if (state.value && Number.isFinite(observed) && observed <= retrieved && retrieved <= now &&
              state.value.toFixed(6) !== '0.000000') {
            mark = {price: state.value.toFixed(6), observedAt: state.observedAt, source: state.source, executable: state.executable};
          }
        } catch (error) {
          if (!(error instanceof HttpException) || error.getStatus() !== 409) throw error;
        }
      }

      let margin = 0n;
      let openEquity: bigint | null = 0n;
      let unrealized: bigint | null = 0n;
      const positions = open.map(({payload}: {payload: string}) => {
        const position = JSON.parse(payload);
        margin += BigInt(position.initialMarginMinor);
        const eligible = mark && Date.parse(mark.observedAt) >= Date.parse(position.quote.observedAt);
        if (!eligible) {
          openEquity = unrealized = null;
          return {...position, marketValueMinor: null, unrealizedPnlMinor: null};
        }
        const valued = valueLeveragedPosition(position.terms, mark!.price);
        const equity = BigInt(valued.isolatedEquityMinor);
        const cashCredit = equity > 0n ? equity : 0n;
        const pnl = cashCredit - BigInt(position.requiredOpenCashMinor);
        if (openEquity !== null) openEquity += cashCredit;
        if (unrealized !== null) unrealized += pnl;
        return {...position, marketValueMinor: String(cashCredit), unrealizedPnlMinor: String(pnl)};
      });
      // These totals reconcile to account cash, including opening fees and the
      // isolated margin floor used by the settlement ledger.
      const equity = openEquity === null ? null : BigInt(account.availableMinor) + openEquity;
      return {account, positions, valuation: {
        depositsMinor: String(deposits), marginMinor: String(margin), realizedPnlMinor: String(realized),
        unrealizedPnlMinor: unrealized === null ? null : String(unrealized),
        equityMinor: equity === null ? null : String(equity),
        totalPnlMinor: equity === null ? null : String(equity - deposits),
        status: equity === null ? 'unavailable' : !open.length ? 'cash_only' : mark?.executable ? 'live' : 'stale',
        mark,
      }};
    })());
  }

  credit(user: Person, requestedAsset: string, body: unknown) {
    const asset = this.authorize(user, requestedAsset, true);
    const input = readFields(body, ['clientId', 'amountMinor']);
    const clientId = id(input.clientId);
    return this.run(() => this.db.sql.transaction(() => {
      const account = this.ledger.createAccount(user.id, asset);
      const prior = this.db.sql.prepare(`
        SELECT 1 FROM paper_leverage_entries WHERE account_id = ? AND client_id = ?
      `).get(account.id, clientId);
      const result = this.ledger.creditAccount(user.id, account.id, { clientId, amountMinor: input.amountMinor });
      if (!prior) this.auth.audit(user.id, user.id, 'leverage_credit', { asset, accountId: account.id, clientId });
      return { accountId: account.id, currency: account.currency, ...result };
    }).immediate());
  }

  preview(user: Person, requestedAsset: string, body: unknown) {
    const asset = this.authorize(user, requestedAsset, true);
    const terms = previewTerms(body);
    return this.run(() => this.db.sql.transaction(() => {
      const account = this.account(user, asset);
      const position = terms.action === 'close' ? this.ledger.getPosition(user.id, account.id, terms.positionId) : null;
      if (position?.status) fail('LEVERAGE_POSITION_CLOSED');
      const side = tradeSide(terms.action === 'open' ? terms.direction : position.direction, terms.action);
      const previewId = randomUUID();
      const now = Date.now();
      const quote = this.marketQuote(asset, side, previewId, now);
      const calculation = terms.action === 'open' ? this.openCalculation(asset, terms, quote) :
        valueLeveragedPosition(position.terms, quote.sourcePrice);
      if (position && calculation.policyVersion !== position.policyVersion) fail('PREVIEW_POLICY_CHANGED');
      const expiresAt = now + PREVIEW_TTL;
      const saved: SavedPreview = { terms, quote, policy: POLICY, policyVersion: calculation.policyVersion };
      this.db.sql.prepare(`
        DELETE FROM paper_leverage_previews WHERE confirmed_client_id IS NULL AND expires_at < ?
      `).run(now - PREVIEW_TTL);
      this.db.sql.prepare(`
        INSERT INTO paper_leverage_previews (id, account_id, panel_scope, expires_at, payload) VALUES (?, ?, ?, ?, ?)
      `).run(previewId, account.id, this.scope(user), expiresAt, JSON.stringify(saved));
      return { previewId, accountId: account.id, expiresAt: new Date(expiresAt).toISOString(), terms, quote, calculation };
    }).immediate());
  }

  confirm(user: Person, requestedAsset: string, action: PreviewTerms['action'], body: unknown) {
    const asset = this.authorize(user, requestedAsset, true);
    const input = readFields(body, ['clientId', 'previewId']);
    const clientId = id(input.clientId);
    const previewId = id(input.previewId);
    return this.run(() => this.db.sql.transaction(() => {
      const account = this.account(user, asset);
      const row = this.db.sql.prepare(`
        SELECT payload, expires_at, confirmed_client_id FROM paper_leverage_previews
        WHERE id = ? AND account_id = ? AND panel_scope = ?
      `).get(previewId, account.id, this.scope(user));
      if (!row) fail('PREVIEW_NOT_FOUND');
      const saved: SavedPreview = JSON.parse(row.payload);
      const { terms } = saved;
      if (terms.action !== action) fail('PREVIEW_ACTION_CHANGED');
      if (row.confirmed_client_id && row.confirmed_client_id !== clientId) fail('PREVIEW_USED');
      if (!row.confirmed_client_id && row.expires_at <= Date.now()) fail('PREVIEW_EXPIRED');
      if (!row.confirmed_client_id && terms.action === 'open') {
        const calculation = this.openCalculation(asset, terms, saved.quote);
        if (saved.policyVersion !== calculation.policyVersion ||
            JSON.stringify(saved.policy) !== JSON.stringify(POLICY)) fail('PREVIEW_POLICY_CHANGED');
      }
      const result = terms.action === 'open' ? this.ledger.openPosition(user.id, account.id, {
        clientId, quoteId: previewId, direction: terms.direction, quantity: terms.quantity, leverage: terms.leverage,
      }) : this.ledger.closePosition(user.id, account.id, {
        clientId, exitQuoteId: previewId, positionId: terms.positionId,
      });
      if (!row.confirmed_client_id) {
        this.db.sql.prepare('UPDATE paper_leverage_previews SET confirmed_client_id = ? WHERE id = ?').run(clientId, previewId);
        this.auth.audit(user.id, user.id, 'leverage_' + action, {
          asset, accountId: account.id, clientId, positionId: result.position?.id ?? result.settlement.positionId,
        });
      }
      return result;
    }).immediate());
  }
}

@Controller('leverage/:asset')
export class LeverageController {
  constructor(@Inject(LeverageService) private service: LeverageService) {}

  @Get() summary(@Req() req: AuthRequest, @Param('asset') asset: string, @Query('before') before?: string) {
    return this.service.summary(req.user, asset, before);
  }

  @Get('portfolio') portfolio(@Req() req: AuthRequest, @Param('asset') asset: string) {
    return this.service.portfolio(req.user, asset);
  }

  @Post('credit') credit(@Req() req: AuthRequest, @Param('asset') asset: string) {
    return this.service.credit(req.user, asset, req.body);
  }

  @Post('preview') preview(@Req() req: AuthRequest, @Param('asset') asset: string) {
    return this.service.preview(req.user, asset, req.body);
  }

  @Post('open') open(@Req() req: AuthRequest, @Param('asset') asset: string) {
    return this.service.confirm(req.user, asset, 'open', req.body);
  }

  @Post('close') close(@Req() req: AuthRequest, @Param('asset') asset: string) {
    return this.service.confirm(req.user, asset, 'close', req.body);
  }
}
