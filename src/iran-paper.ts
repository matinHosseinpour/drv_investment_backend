import {Controller, ForbiddenException, Get, HttpException, Inject, Injectable, Post, Query, Req} from '@nestjs/common';
import {can, demand, Require} from './access';
import {AuthService, type AuthRequest, type Person} from './auth';
import {Db} from './db';
import {IranStocks} from './iran-stocks';

const {createIranPaper} = require('../engine/iran-paper.cjs');
const {SimulationError} = require('../engine/simulator.cjs');
const READ = 'iran_stocks.read';
const TRADE = 'iran_stocks.trade';

const messages: Record<string, string> = {
  UNKNOWN_SYMBOL: 'نماد انتخاب‌شده در فهرست موجود نیست.',
  PAPER_OWNER_NOT_FOUND: 'حساب کاربری فعال پیدا نشد.',
  INVALID_PAPER_CURSOR: 'نشانهٔ صفحهٔ تاریخچه معتبر نیست.',
  INVALID_PAPER_ORDER: 'اطلاعات سفارش نماد معتبر نیست.',
  INVALID_PAPER_QUANTITY: 'تعداد سهم باید عدد صحیح مثبت باشد.',
  INVALID_PAPER_CREDIT: 'مبلغ اعتبار حساب را به ریال و به‌صورت عدد صحیح مثبت وارد کنید.',
  PAPER_BALANCE_LIMIT: 'موجودی ریالی از سقف حساب بیشتر می‌شود.',
  QUOTE_UNAVAILABLE: 'نرخ معتبر برای معاملهٔ آزمایشی این نماد در دسترس نیست.',
  QUOTE_STALE: 'اعتبار قیمت تمام شده است. قیمت تازه را بررسی کنید.',
  PRICE_CHANGED: 'قیمت سهم تغییر کرده است. قیمت تازه را بررسی کنید.',
  INSTRUMENT_CHANGED: 'شناسهٔ معاملاتی نماد با موقعیت ثبت‌شده یکسان نیست.',
  IDEMPOTENCY_CONFLICT: 'این شناسه برای سفارش دیگری استفاده شده است.',
  INSUFFICIENT_CASH: 'اعتبار ریالی برای خرید این تعداد سهم کافی نیست.',
  INSUFFICIENT_UNITS: 'تعداد سهم موجود برای فروش کافی نیست.',
};

@Injectable()
export class IranPaperService {
  private readonly ledger;

  constructor(
    @Inject(Db) db: Db,
    @Inject(IranStocks) stocks: IranStocks,
    @Inject(AuthService) auth: AuthService,
  ) {
    this.ledger = createIranPaper(db.sql, {
      latest: (symbol: string, refresh: boolean) => stocks.prices.latest(symbol, refresh && stocks.pricesEnabled),
      audit: (owner: string, event: {id: string; symbol?: string; side?: string; amountRial?: string}) =>
        auth.audit(owner, owner, event.side ? 'iran_stock_paper_order' : 'iran_stock_paper_credit',
          {id:event.id, symbol:event.symbol, side:event.side, amountRial:event.amountRial}),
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

  summary(user: Person, symbol: unknown) {
    demand(user, READ);
    const canTrade = user.panelView?.mode !== 'read' && can(user, TRADE);
    return this.run(() => this.ledger.summary(user.id, symbol, canTrade && !user.panelView, canTrade));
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
    return this.run(() => this.ledger.portfolio(user.id, !user.panelView));
  }

  activity(user: Person, cursor?: unknown) {
    demand(user, READ);
    demand(user, TRADE);
    return this.run(() => this.ledger.activity(user.id, cursor));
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

@Controller('iran-stocks/paper')
@Require(READ)
export class IranPaperController {
  constructor(@Inject(IranPaperService) private service: IranPaperService) {}

  @Get()
  summary(@Req() req: AuthRequest, @Query('symbol') symbol?: unknown) {
    return this.service.summary(req.user, symbol);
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
