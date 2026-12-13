import {Controller, ForbiddenException, Get, HttpException, Inject, Injectable, Post, Query, Req} from '@nestjs/common';
import {can, demand, Require} from './access';
import {AuthService, type AuthRequest, type Person} from './auth';
import {Db} from './db';
import {GoldFundsService} from './gold-funds';

const {createGoldFundsPaperLedger, isListedFund} = require('../engine/gold-funds-paper.cjs');
const {SimulationError} = require('../engine/simulator.cjs');
const READ = 'gold_funds.read';
const TRADE = 'gold_funds.trade';

const messages: Record<string, string> = {
  FUND_NOT_FOUND: 'صندوق انتخاب‌شده در فهرست موجود نیست.',
  PAPER_OWNER_NOT_FOUND: 'حساب کاربری فعال پیدا نشد.',
  INVALID_PAPER_CURSOR: 'نشانهٔ صفحهٔ تاریخچه معتبر نیست.',
  INVALID_PAPER_ORDER: 'اطلاعات سفارش صندوق معتبر نیست.',
  INVALID_PAPER_QUANTITY: 'تعداد واحد صندوق باید عدد صحیح مثبت باشد.',
  INVALID_PAPER_CREDIT: 'مبلغ اعتبار صندوق را به ریال و به‌صورت عدد صحیح مثبت وارد کنید.',
  PAPER_BALANCE_LIMIT: 'موجودی ریالی از سقف حساب بیشتر می‌شود.',
  QUOTE_UNAVAILABLE: 'نرخ معتبر برای معاملهٔ آزمایشی این صندوق در دسترس نیست.',
  QUOTE_STALE: 'نرخ صندوق به‌روز نیست. پس از دریافت نرخ تازه تلاش کنید.',
  PRICE_CHANGED: 'مظنهٔ صندوق تغییر کرده است. قیمت تازه را بررسی کنید.',
  FUND_INSTRUMENT_CHANGED: 'شناسهٔ معاملاتی صندوق با موقعیت ثبت‌شده یکسان نیست.',
  IDEMPOTENCY_CONFLICT: 'این شناسه برای سفارش دیگری استفاده شده است.',
  INSUFFICIENT_CASH: 'اعتبار ریالی برای خرید این تعداد واحد کافی نیست.',
  INSUFFICIENT_UNITS: 'تعداد واحد موجود برای فروش کافی نیست.',
};

@Injectable()
export class GoldFundsPaperService {
  private readonly ledger;

  constructor(
    @Inject(Db) db: Db,
    @Inject(GoldFundsService) private funds: GoldFundsService,
    @Inject(AuthService) auth: AuthService,
  ) {
    this.ledger = createGoldFundsPaperLedger(db.sql, {
      getQuote: (fund: string) => funds.paperQuote(fund),
      getMark: (fund: string, now: number) => {
        const fresh = funds.paperQuote(fund, now);
        const last = funds.latestMarketQuote(fund, now);
        if (fresh && (!last?.marketAt || Date.parse(fresh.observedAt) >= Date.parse(last.marketAt))) return {...fresh, status: 'live'};
        if (!last?.marketAt) return null;
        const price = Math.round(last.closeToman * 10);
        return Number.isSafeInteger(price) && price > 0 ? {
          instrument: last.instrument, priceRial: String(price), source: 'TSETMC', sourceUrl: last.sourceUrl,
          observedAt: last.marketAt, status: 'last',
        } : null;
      },
      recordOrder: (ownerId: string, event: {id: string; fund: string; side: string}) =>
        auth.audit(ownerId, ownerId, 'gold_fund_paper_order', {id: event.id, fund: event.fund, side: event.side}),
      recordCredit: (ownerId: string, event: {id: string; amountRial: string}) =>
        auth.audit(ownerId, ownerId, 'gold_fund_paper_credit', {id: event.id, amountRial: event.amountRial}),
    });
  }

  private run<T>(action: () => T): T {
    try {
      return action();
    } catch (error) {
      if (!(error instanceof SimulationError)) throw error;
      const {code, status} = error as {code: string; status: number};
      throw new HttpException({code, message: messages[code]}, status);
    }
  }

  async summary(user: Person, fund?: unknown, cursor?: unknown) {
    demand(user, READ);
    const canTrade = user.panelView?.mode !== 'read' && can(user, TRADE);
    if (canTrade && typeof fund === 'string' && isListedFund(fund)) {
      await this.funds.refreshPaperQuote(fund);
    }
    return this.run(() => ({...this.ledger.summary(user.id, fund, cursor), canTrade, feeBps: 0}));
  }

  order(user: Person, body: unknown) {
    demand(user, READ);
    demand(user, TRADE);
    if (user.panelView?.mode === 'read') {
      throw new ForbiddenException({code: 'PANEL_READ_ONLY', message: 'این پنل فقط خواندنی است.'});
    }
    return this.run(() => this.ledger.order(user.id, body));
  }

  portfolio(user: Person) {
    demand(user, READ);
    demand(user, TRADE);
    return this.run(() => this.ledger.portfolio(user.id));
  }

  activity(user: Person, cursor?: unknown) {
    demand(user, READ);
    demand(user, TRADE);
    return this.run(() => this.ledger.portfolioActivity(user.id, cursor));
  }

  credit(user: Person, body: unknown) {
    demand(user, READ);
    demand(user, TRADE);
    if (user.panelView?.mode === 'read') {
      throw new ForbiddenException({code: 'PANEL_READ_ONLY', message: 'این پنل فقط خواندنی است.'});
    }
    return this.run(() => this.ledger.credit(user.id, body));
  }
}

@Controller('gold-funds/paper')
@Require(READ)
export class GoldFundsPaperController {
  constructor(@Inject(GoldFundsPaperService) private service: GoldFundsPaperService) {}

  @Get()
  summary(@Req() req: AuthRequest, @Query('fund') fund?: unknown, @Query('cursor') cursor?: unknown) {
    return this.service.summary(req.user, fund, cursor);
  }

  @Post('orders')
  @Require(READ, TRADE)
  order(@Req() req: AuthRequest) {
    return this.service.order(req.user, req.body);
  }

  @Get('portfolio')
  portfolio(@Req() req: AuthRequest) {
    return this.service.portfolio(req.user);
  }

  @Get('activity')
  activity(@Req() req: AuthRequest, @Query('cursor') cursor?: unknown) {
    return this.service.activity(req.user, cursor);
  }

  @Post('credit')
  @Require(READ, TRADE)
  credit(@Req() req: AuthRequest) {
    return this.service.credit(req.user, req.body);
  }
}
