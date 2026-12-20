import {createHash,randomUUID} from 'node:crypto';
import {BadRequestException,Controller,Get,Inject,Injectable,OnApplicationBootstrap,OnModuleDestroy,Query} from '@nestjs/common';
import {Interval} from '@nestjs/schedule';
import {Db} from './db';
import {MarketsService} from './markets';
import {Require} from './access';
import {python} from './config';

const market = require('../engine/gold-funds-market.cjs');
const seed = require('../seed/gold-funds-list.json');
const samples = require('../seed/gold-funds-market-sample.json');
const quoteArchive = require('../seed/gold-funds-quote-archive.json');
const disclosureSamples = require('../seed/gold-funds-disclosures-sample.json');
const filings = require('../engine/gold-funds-codal.cjs');
const {rankGoldFunds} = require('../engine/gold-funds-rotation.cjs');
const {compareGoldFundsReaction} = require('../engine/gold-funds-compare.cjs');
const {tehranDay} = require('../engine/live-origin.cjs');
const DAY = 86_400_000;
const MARKET_INTERVAL = 60 * 60_000;
const WEEK = 7 * DAY;
const PAPER_REFRESH_TTL = 20_000;
const PAPER_OBSERVATION_MAX_AGE = 120_000;
const PAPER_RETRIEVAL_MAX_AGE = 90_000;

type Fund = {slug:string;instrument?:string;symbol:string;name:string;sourceUrl:string;tradedValueToman?:number|null};
type Price = {date:string;close:number;timestamp:number;marketAt?:string;tradeValueIrr?:number;volumeUnits?:number;final?:boolean;official?:boolean};
type Nav = {valueToman:number;observedAt:string;sourceUrl?:string|null};
type PaperQuote = {instrument:string;priceRial:string;source:'TSETMC';sourceUrl:string;observedAt:string;retrievedAt:string};
type PaperRefresh = {attemptedAt:number;pending:Promise<void>|null;quote:PaperQuote|null};
type FeedStatus = 'current'|'last'|'unavailable';
type ReactionPrice = Price & {adjustedClose?:number;excludeReturn:boolean};
type ReactionResult = {
  priceBasis:'adjusted_close'|'unadjusted_close'; status:string; warnings:string[]; reactionLag:number|null;
  lags:{lag:number;correlation:number|null;rSquared:number|null}[];
};
type Prices = {rows:Price[];benchmark?:Price[];benchmarkRef?:string;coin:Price[];nav:Nav|null;retrievedAt:string;sourceUrl?:string;archival?:boolean;quoteCheckedAt?:string;historyCheckedAt?:string};
type Catalogue = {items:Fund[];sourceUrl:string;retrievedAt:string};
type Financial = {periodEnd:string;publishedAt:string;periodMonths:number;sheetUrl:string;audited:boolean|null;
  realizedPnlRial:string|null;unrealizedPnlRial:string|null;netPnlRial:string|null};
type FinancialBalance = Pick<Financial,'periodEnd'|'publishedAt'|'sheetUrl'|'audited'> & {
  cashRial:string|null;fundUnitsRial:string|null;totalAssetsRial:string|null;
};
type Disclosure = {
  periodEnd:string;publishedAt:string|null;publishedDate?:string;reportUrl:string;tracingNo:string;status?:string;
  holdings:{category:string;valueRial:string|null;weight:number|null}[];
  realizedPnlRial:string|null;unrealizedPnlRial:string|null;
};
type FilingState = {funds:Record<string,{portfolio:Disclosure|null;financial:Financial|null;financialBalance?:FinancialBalance|null;status:string;
  schedule?:{lastSuccessAt?:string;lastAttemptAt?:string}}>}
const symbolKey = (symbol:string) => market.cleanSymbol(symbol).replaceAll(' ','').toUpperCase();

function newerNav(first:Nav|null|undefined, second:Nav|null|undefined, now=Date.now()) {
  return [first,second].filter((nav):nav is Nav=>Boolean(nav && nav.valueToman>0 && Date.parse(nav.observedAt)<=now))
    .sort((a,b)=>Date.parse(b.observedAt)-Date.parse(a.observedAt))[0] || null;
}

function newestFiling<T extends {periodEnd:string;publishedAt:string|null}>(live:T|null|undefined, archive:T|null|undefined) {
  return [live,archive].filter((record):record is T=>Boolean(record))
    .sort((a,b)=>b.periodEnd.localeCompare(a.periodEnd) || (b.publishedAt || '').localeCompare(a.publishedAt || ''))[0] || null;
}

function points(prices:Price[], limit:number) {
  return prices.slice(-limit).map(({date,close}) => ({date,close}));
}

@Injectable()
export class GoldFundsService implements OnApplicationBootstrap,OnModuleDestroy {
  private pending: Promise<void>|null = null;
  private disclosuresPending: Promise<void>|null = null;
  private shutdown = new AbortController();
  private requests = new Set<AbortController>();
  private stopped = false;
  private navRetryAt = 0;
  private paperQuotes = new Map<string,PaperRefresh>();
  private owner = randomUUID();
  private codal = filings.createCollector({
    python,readState:()=>this.cache<FilingState>(filings.STATE_KEY),
    writeState:(state:FilingState)=>this.save(filings.STATE_KEY,state),
  });

  constructor(@Inject(Db) private db:Db,@Inject(MarketsService) private markets:MarketsService) {}

  private cache<T>(key:string):T|null {
    try { return JSON.parse(this.db.get('gold-funds:'+key) || 'null'); } catch { return null; }
  }

  private save(key:string, value:unknown) {
    this.db.set('gold-funds:'+key, JSON.stringify(value));
  }

  private catalogue():Catalogue {
    const previous = this.cache<Catalogue>('market-catalogue');
    const stored = new Map(previous?.items.map(fund=>[fund.slug,fund]));
    return {...seed, ...previous, items:seed.items.map((fund:Fund)=>{
      const old = stored.get(fund.slug);
      return {...old,...fund,instrument:fund.instrument || old?.instrument};
    })};
  }

  private prices(fund:Fund) {
    const cached = this.cache<Prices>(fund.slug);
    const archive = samples[fund.slug] as Prices|undefined;
    const archived = quoteArchive.items[fund.slug];
    const source = archived?.instrument===fund.instrument ? archived : null;
    const archivedQuote:Price|undefined = source?.quote;
    if (!cached && !archive && !archivedQuote) return undefined;
    const cachedRows = cached?.rows || [];
    const legacy = market.mergeRows(archive?.rows,cachedRows.filter(row=>!row.official));
    const official = [...(archivedQuote ? [archivedQuote] : []),...cachedRows.filter(row=>row.official)];
    const rows:Price[] = market.mergeExchangeRows(legacy,official);
    return {
      retrievedAt:quoteArchive.retrievedAt,coin:[],...archive,...cached,rows,
      nav:newerNav(cached?.nav,newerNav(source?.nav,archive?.nav)),
      sourceUrl:rows.at(-1)?.official ? market.instrumentUrl(fund.instrument) : cached?.sourceUrl || archive?.sourceUrl,
    };
  }

  private storeBenchmark() {
    const history = this.markets.cachedHistory('gold18');
    const rows = (history?.rows || []).slice(-400).map(({date,close,source}:Price & {source?:string}) =>
      ({date,close,timestamp:Date.parse(date)/1000,source:source??null}));
    if (!rows.length) return undefined;
    const payload = JSON.stringify({asset:'gold18',resolution:'1D',unit:'IRT/g',rows});
    const reference = createHash('sha256').update(payload).digest('hex');
    this.db.sql.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)')
      .run('gold-funds:benchmark:'+reference,payload);
    return reference;
  }

  private benchmarkRows(prices:Prices|undefined, benchmark:'gold18'|'coin') {
    if (benchmark==='coin') return prices?.coin || [];
    const reference = prices?.benchmarkRef;
    return (reference && this.cache<{rows:Price[]}>('benchmark:'+reference)?.rows) || prices?.benchmark || [];
  }

  onApplicationBootstrap() { void this.refresh(); void this.refreshDisclosures(); }

  @Interval(60_000)
  async refresh() {
    if (this.stopped || this.pending || process.env.LIVE_MARKETS==='false' || process.env.NODE_ENV==='test') return;
    const now = Date.now();
    const lease = this.db.sql.prepare(`INSERT INTO leases(key,owner,expires) VALUES (?,?,?)
      ON CONFLICT(key) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE leases.expires<=?`)
      .run('gold-funds-market', this.owner, now+MARKET_INTERVAL, now);
    if (!lease.changes) return;

    this.pending = this.collect(now);
    try { await this.pending; } finally { this.pending = null; }
  }

  @Interval(15 * 60_000)
  async refreshDisclosures() {
    if (this.stopped || this.disclosuresPending || process.env.LIVE_MARKETS==='false' || process.env.NODE_ENV==='test') return;
    const now = Date.now();
    const lease = this.db.sql.prepare(`INSERT INTO leases(key,owner,expires) VALUES (?,?,?)
      ON CONFLICT(key) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE leases.expires<=?`)
      .run('gold-funds-codal',this.owner,now+15*60_000,now);
    if (!lease.changes) return;
    this.disclosuresPending = this.codal.tick(this.catalogue().items,{signal:this.shutdown.signal}).catch(()=>{});
    try { await this.disclosuresPending; } finally { this.disclosuresPending=null; }
  }

  private fundFiling(fund:Fund) {
    const state = this.cache<FilingState>(filings.STATE_KEY)?.funds[symbolKey(fund.symbol)];
    const sample = disclosureSamples[fund.slug];
    const portfolio = newestFiling<Disclosure>(state?.portfolio,sample?.portfolio);
    const financial = newestFiling<Financial>(state?.financial,sample?.financial);
    const balance = newestFiling<FinancialBalance>(state?.financialBalance,sample?.financialBalance);
    const financialBalance = balance ? {
      periodEnd:balance.periodEnd,publishedAt:balance.publishedAt,sheetUrl:balance.sheetUrl,audited:balance.audited ?? null,
      cashRial:balance.cashRial,fundUnitsRial:balance.fundUnitsRial,totalAssetsRial:balance.totalAssetsRial,
    } : null;
    const checkedAt = state?.schedule?.lastSuccessAt || state?.schedule?.lastAttemptAt || null;
    const disclosure = portfolio ? {...portfolio, holdings:portfolio.holdings
      .filter((row:{valueRial:string|null;weight:number|null})=>row.weight!==null||row.valueRial!==null)
      .map(({category,valueRial,weight}:{category:string;valueRial:string|null;weight:number|null})=>({category,valueRial,weight})),
      status:portfolio===state?.portfolio ? state.status : 'archive',symbolScope:portfolio===sample?.portfolio && Boolean(sample?.portfolio?.symbolScope)} : null;
    return {disclosure,financial,financialBalance,checkedAt,successfulAt:state?.schedule?.lastSuccessAt || null};
  }

  private async collect(now:number) {
    const catalogue = this.catalogue();
    let items = catalogue.items;
    const today = tehranDay(new Date(now));
    if (items.some(fund=>!fund.instrument) || catalogue.retrievedAt.slice(0,10)!==new Date(now).toISOString().slice(0,10)) {
      try {
        const discovered:Fund[] = market.exchangeWatch(await this.fetchExchange(market.marketWatchUrl),items);
        if (this.stopped) return;
        const bySlug = new Map(discovered.map(fund=>[fund.slug,fund.instrument]));
        items = items.map(fund=>({...fund,instrument:bySlug.get(fund.slug)||fund.instrument}));
        if (discovered.length) this.save('market-catalogue',{items,sourceUrl:catalogue.sourceUrl,retrievedAt:new Date(now).toISOString()});
      } catch {
        // A watch outage does not block requests for already verified identities.
      }
    }

    const benchmarkRef = this.storeBenchmark();
    let index = 0;
    const worker = async () => {
      while (!this.stopped && index < items.length) {
        const fund = items[index++];
        await this.collectFund(fund,today,now,benchmarkRef).catch(()=>{});
      }
    };
    await Promise.all([worker(),worker()]);
  }

  private async collectFund(fund:Fund, today:string, now:number, benchmarkRef?:string) {
    const previous = this.prices(fund);
    const previousRows = previous?.rows || [];
    const latest = previousRows.at(-1);
    const code = fund.instrument;
    const sourceNow = () => Math.max(now,Date.now());
    const navUrl = fund.sourceUrl;
    const checkNav = /^https:\/\/alanchand\.com\/gold-fund\/[a-z0-9-]+$/.test(navUrl);
    const needsHistory = previous?.historyCheckedAt?.slice(0,10)!==today;
    const needsQuote = latest?.date!==today || latest?.final!==true || !previous?.quoteCheckedAt;
    const lastHistory = Date.parse(previous?.historyCheckedAt || '');
    const historyCount = Number.isFinite(lastHistory)
      ? Math.min(140,Math.max(3,Math.ceil((now-lastHistory)/DAY)+2)) : 140;

    const navRequest = checkNav && now>=this.navRetryAt
      ? this.fetchBuffer(navUrl,1_000_000).then(body=>market.parseFundDetail(body.toString('utf8'),sourceNow(),navUrl).nav as Nav|null).catch(()=>null)
      : Promise.resolve(null);
    const historic:Price[] = code && needsHistory ? await this.fetchExchange(market.dailyUrl(code,historyCount))
      .then(payload=>market.exchangeCloses(payload,today,{code,now:sourceNow()})).catch(()=>[]) : [];
    const quote:Price|null = code && needsQuote && !(historic.at(-1)?.date===today && historic.at(-1)?.final)
      ? await this.fetchExchange(market.quoteUrl(code)).then(payload=>market.exchangeQuote(payload,today,{code,now:sourceNow()})).catch(()=>null)
      : null;
    const fresh = quote ? [...historic,quote] : historic;
    const checkedAt = new Date(sourceNow()).toISOString();
    const nav = newerNav(await navRequest,previous?.nav,sourceNow());
    const navChanged = nav && (nav.observedAt!==previous?.nav?.observedAt || nav.valueToman!==previous?.nav?.valueToman);
    if (this.stopped || (!fresh.length && !navChanged)) return;

    const rows:Price[] = market.mergeExchangeRows(previousRows,fresh);
    const newest = rows.at(-1);
    const validatedLatest = fresh.some(row=>row.date===newest?.date && row.close===newest.close && row.marketAt===newest.marketAt);
    const benchmark = benchmarkRef ? {benchmarkRef} :
      {benchmarkRef:previous?.benchmarkRef,benchmark:previous?.benchmark};
    this.save(fund.slug,{rows,nav,...benchmark,coin:previous?.coin || [],
      sourceUrl:rows.at(-1)?.official && code ? market.instrumentUrl(code) : previous?.sourceUrl,
      retrievedAt:fresh.length ? checkedAt : previous?.retrievedAt,
      archival:!rows.at(-1)?.official,
      quoteCheckedAt:validatedLatest ? checkedAt : previous?.quoteCheckedAt,
      historyCheckedAt:historic.length ? today : previous?.historyCheckedAt,
    });
  }

  private async fetchExchange(url:string) {
    if (new URL(url).origin!==market.exchangeUrl) throw Error('INVALID_TSETMC_FUND_URL');
    const isWatch = url===market.marketWatchUrl;
    const payload = await this.fetchBuffer(url,isWatch ? 6_000_000 : 300_000,isWatch ? 30_000 : 12_000);
    return JSON.parse(payload.toString('utf8'));
  }

  private async fetchBuffer(url:string,maximum:number,timeout=12_000) {
    const target = new URL(url);
    if (target.origin!==market.exchangeUrl &&
      (target.origin!=='https://alanchand.com' || !/^\/gold-fund\/[a-z0-9-]+$/.test(target.pathname) || target.search))
      throw Error('INVALID_GOLD_FUND_URL');
    const controller = new AbortController();
    this.requests.add(controller);
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url,{signal:controller.signal,redirect:'error'});
      if (target.origin==='https://alanchand.com' && [403,429,503].includes(response.status)) {
        const retryAfter = response.headers.get('retry-after');
        const delay = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter)*1000 :
          Math.max(0,Date.parse(retryAfter || '')-Date.now()) || MARKET_INTERVAL;
        this.navRetryAt = Math.max(this.navRetryAt,Date.now()+delay);
      }
      if (!response.ok || !response.body) throw Error('GOLD_FUND_SOURCE_UNAVAILABLE');
      const reader = response.body.getReader();
      const buffers:Uint8Array[] = [];
      let bytes = 0;
      for (;;) {
        const {value,done} = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > maximum) {
          controller.abort();
          throw Error('GOLD_FUND_RESPONSE_TOO_LARGE');
        }
        buffers.push(value);
      }
      return Buffer.concat(buffers);
    } finally {
      clearTimeout(timer);
      this.requests.delete(controller);
    }
  }

  private quoteStatus(prices:Prices|undefined, now:number, today:string):FeedStatus {
    const last = prices?.rows.at(-1);
    if (!last || !Number.isFinite(last.close) || last.close<=0 || last.date>today) return 'unavailable';
    const checkedAt = Date.parse(prices?.quoteCheckedAt || '');
    return last.official && last.date===today && last.marketAt && Date.parse(last.marketAt)<=now &&
      checkedAt<=now && now-checkedAt<=2*MARKET_INTERVAL ? 'current' : 'last';
  }

  // Dedicated read model. Never replace the settlement series used by the paper ledger.
  async refreshAyarCard(){
    const fund=this.catalogue().items.find(item=>item.slug==='ayar');
    if(!fund?.instrument||this.stopped)return;
    const code=fund.instrument,url='https://alanchand.com/gold-fund/ayar';
    const old=this.cache<any>('ayar-card')||{};
    const [feed,detail]=await Promise.all([
      this.fetchExchange(market.quoteUrl(code)).catch(()=>null),
      Date.now()>=this.navRetryAt&&(!old.checked||Date.now()-old.checked>115000)
        ?this.fetchBuffer(url,1_000_000).then(body=>market.parseFundDetail(body.toString('utf8'),Date.now(),url)).catch(()=>null):null,
    ]);
    if(this.stopped)return;
    const now=Date.now(),data={...old};
    if(detail){
      data.checked=now;
      data.nav=newerNav(detail.nav,old.nav,now);
      data.rows=detail.rows.slice(-370);
    }
    if(feed?.closingPriceInfo){
      try{
        const row=market.exchangeQuote(feed,tehranDay(new Date(now)),{code,now});
        const last=feed.closingPriceInfo.pDrCotVal;
        if(row.marketAt&&Number.isSafeInteger(last)&&last>0&&(!old.quote||old.quote.observedAt<=row.marketAt)){
          data.quote={value:last,previous:row.previousClose?row.previousClose*10:null,sourceDate:row.date,
            observedAt:row.marketAt,retrievedAt:new Date(now).toISOString(),timePrecision:'second',
            source:'TSETMC · آخرین معاملهٔ عیار',sourceUrl:market.instrumentUrl(code)};
        }
      }catch{/* Leave the last verified trade in place. Its timestamp still governs freshness. */}
    }
    if(detail||data.quote!==old.quote)this.save('ayar-card',data);
  }

  ayarCard(){
    const fund=this.catalogue().items.find(item=>item.slug==='ayar');
    if(!fund)return {};
    const data=this.cache<any>('ayar-card')||{},stored=this.prices(fund);
    const rows:Price[]=market.mergeRows(data.rows,stored?.rows||[]);
    const end=rows.at(-1),nav=newerNav(data.nav,stored?.nav);
    const quote=data.quote&&(!end||data.quote.sourceDate>=end.date)?data.quote:end?{
      value:end.close*10,previous:rows.length>1?rows.at(-2)!.close*10:null,sourceDate:end.date,
      timePrecision:'day',source:end.official?'TSETMC · پایانی عیار':'الان چند · آرشیو عیار',
      sourceUrl:end.official?market.instrumentUrl(fund.instrument):fund.sourceUrl,
    }:null;
    return {quote,rows,nav:nav?{value:nav.valueToman*10,observedAt:nav.observedAt,sourceDate:tehranDay(new Date(nav.observedAt)),
      timePrecision:'minute',retrievedAt:nav.observedAt,source:'الان چند · NAV ابطال',sourceUrl:nav.sourceUrl}:null};
  }

  latestMarketQuote(slug:string, now=Date.now()) {
    const fund = this.catalogue().items.find(item=>item.slug===slug);
    const prices = fund && this.prices(fund);
    const quote = prices?.rows.at(-1);
    const status = this.quoteStatus(prices,now,tehranDay(new Date(now)));
    const marketTime = Date.parse(quote?.marketAt || '');
    if (!fund?.instrument || !quote?.official || !Number.isFinite(marketTime) || marketTime>now || status==='unavailable') return null;
    return {slug,instrument:fund.instrument,closeToman:quote.close,priceDate:quote.date,marketAt:quote.marketAt,
      checkedAt:prices?.quoteCheckedAt || null,quoteStatus:status,final:quote.final ?? null,
      tradedValueToman:quote.tradeValueIrr==null ? null : quote.tradeValueIrr/10,
      tradedVolumeUnits:quote.volumeUnits ?? null,sourceUrl:market.instrumentUrl(fund.instrument)};
  }

  paperQuote(slug:string, now=Date.now()):PaperQuote|null {
    const quote = this.paperQuotes.get(slug)?.quote;
    if (!quote || this.stopped) return null;
    const observed = Date.parse(quote.observedAt);
    const retrieved = Date.parse(quote.retrievedAt);
    if (observed>retrieved || retrieved>now || now-observed>PAPER_OBSERVATION_MAX_AGE ||
        now-retrieved>PAPER_RETRIEVAL_MAX_AGE || tehranDay(new Date(observed))!==tehranDay(new Date(now))) return null;
    return quote;
  }

  refreshPaperQuote(slug:string):Promise<void> {
    const code = this.catalogue().items.find(item=>item.slug===slug)?.instrument;
    if (!code || this.stopped) return Promise.resolve();
    const previous = this.paperQuotes.get(slug);
    if (previous?.pending) return previous.pending;
    const now = Date.now();
    if (previous && now-previous.attemptedAt<PAPER_REFRESH_TTL) return Promise.resolve();

    const entry:PaperRefresh = {attemptedAt:now,pending:null,quote:previous?.quote || null};
    const endpoint = market.quoteUrl(code);
    entry.pending = this.fetchExchange(endpoint).then(payload=>{
      if (this.stopped) return;
      const retrieved = Date.now();
      const quote:Price = market.exchangeQuote(payload,tehranDay(new Date(retrieved)),{code,now:retrieved});
      if (!quote.marketAt || (entry.quote && entry.quote.observedAt>quote.marketAt)) return;
      entry.quote = {instrument:code,priceRial:String(Math.round(quote.close*10)),source:'TSETMC',sourceUrl:endpoint,
        observedAt:quote.marketAt,retrievedAt:new Date(retrieved).toISOString()};
    }).catch(()=>{}).finally(()=>{entry.pending=null;});
    this.paperQuotes.set(slug,entry);
    return entry.pending;
  }

  private fundSummary(fund:Fund, now=Date.now()) {
    const prices = this.prices(fund);
    const today = tehranDay(new Date(now));
    const quoteStatus = this.quoteStatus(prices,now,today);
    const last = quoteStatus==='unavailable' ? undefined : prices?.rows.at(-1);
    const recent:ReactionPrice[] = market.reactionPrices(prices?.rows.slice(-21) || [],fund.instrument);
    const first = recent[0], end = recent.at(-1);
    const validReturn = recent.length===21 && !recent.slice(1).some(row=>row.excludeReturn);
    const {disclosure,checkedAt,successfulAt} = this.fundFiling(fund);
    const nav = newerNav(prices?.nav,null,now);
    const navDate = nav ? tehranDay(new Date(nav.observedAt)) : null;
    const navStatus:FeedStatus = !nav ? 'unavailable' : navDate===today ? 'current' : 'last';
    const codalStatus:FeedStatus = !disclosure ? 'unavailable' :
      !['archive','stale'].includes(disclosure.status) && successfulAt && Date.parse(successfulAt)<=now && now-Date.parse(successfulAt)<=WEEK ? 'current' : 'last';
    return {
      slug:fund.slug,symbol:fund.symbol,name:fund.name,instrument:fund.instrument ?? null,sourceUrl:prices?.sourceUrl || fund.sourceUrl,
      closeToman:last?.close ?? null, priceDate:last?.date ?? null, marketAt:last?.marketAt ?? null, quoteStatus,
      tradedValueToman:last?.official && last.tradeValueIrr!=null ? last.tradeValueIrr/10 : null,
      priceReturn20Pct:validReturn && end ? ((end.adjustedClose ?? end.close)/(first.adjustedClose ?? first.close)-1)*100 : null,
      nav:nav ? {...nav,sourceUrl:nav.sourceUrl || fund.sourceUrl} : null,
      navGapPct:last && nav && last.date===navDate ? (last.close/nav.valueToman-1)*100 : null,
      disclosurePeriod:disclosure?.periodEnd ?? null,
      disclosureStatus:codalStatus==='current' ? 'checked' : codalStatus,
      feeds:{
        market:{status:quoteStatus,marketAt:last?.marketAt ?? null,date:last?.date ?? null,checkedAt:prices?.quoteCheckedAt ?? null},
        nav:{status:navStatus,observedAt:nav?.observedAt ?? null},
        codal:{status:codalStatus,checkedAt,successfulAt,reportUrl:disclosure?.reportUrl ?? null,publishedAt:disclosure?.publishedAt ?? null,
          completeness:disclosure?.status ?? null},
      },
    };
  }

  list(now=Date.now()) {
    const catalogue = this.catalogue();
    const items = catalogue.items.map(fund=>this.fundSummary(fund,now));
    const coverage = Object.fromEntries((['market','nav','codal'] as const).map(feed=>[feed,
      {current:items.filter(item=>item.feeds[feed].status==='current').length,
        last:items.filter(item=>item.feeds[feed].status==='last').length,
        unavailable:items.filter(item=>item.feeds[feed].status==='unavailable').length},
    ]));
    return {catalogueCheckedAt:catalogue.retrievedAt,sourceUrl:catalogue.sourceUrl,items,coverage,rotation:rankGoldFunds(items,new Date(now))};
  }

  compare(slugs:string[], window:number, benchmark:'gold18'|'coin') {
    const today = tehranDay();
    const items = this.catalogue().items;
    const selected = slugs.map(slug => items.find(item => item.slug===slug));
    if (selected.some(item => !item)) throw new BadRequestException('صندوق انتخاب‌شده در فهرست موجود نیست.');
    const funds = (selected as Fund[]).map(fund => {
      const prices = this.prices(fund);
      const {disclosure,financial,financialBalance,checkedAt} = this.fundFiling(fund);
      return {
        ...this.fundSummary(fund),disclosure,financial,financialBalance,codalCheckedAt:checkedAt,
        benchmarkRows: this.benchmarkRows(prices,benchmark),
        rows: market.reactionPrices(prices?.rows.filter(row=>row.date<today) || [],fund.instrument) as ReactionPrice[],
      };
    });
    const benchmarkRows = funds.reduce<Price[]>((best,fund) =>
      (fund.benchmarkRows.at(-1)?.date || '') > (best.at(-1)?.date || '') ? fund.benchmarkRows : best, []);
    const sessions = [...new Set(items.flatMap(item=>this.prices(item)?.rows.map(row=>row.date) || []))]
      .filter(day=>day<today).sort().slice(-window-4);
    const comparison:{sampleDates:string[];funds:ReactionResult[]} = compareGoldFundsReaction({
      sessions, benchmark:benchmarkRows, funds:funds.map(({slug,rows})=>({id:slug,rows})),
      minimumSamples:30, minimumCorrelation:0.35, ambiguityMargin:0.08,
    });
    const sampleCount = comparison.sampleDates.length;
    return {
      benchmark,window, benchmarkSeries:points(benchmarkRows, Math.min(390,window*2+10)),
      items:funds.map(({benchmarkRows:_,rows,...fund},index) => {
        const {priceBasis,status,warnings,reactionLag,lags} = comparison.funds[index];
        const plot = priceBasis==='adjusted_close' ? rows.map(row=>({...row,close:row.adjustedClose ?? row.close})) : rows;
        return {...fund,series:points(plot,window+1),reaction:{
          observations:sampleCount,lagObservations:sampleCount,from:comparison.sampleDates[0] ?? null,
          through:comparison.sampleDates.at(-1) ?? null,correlation:lags[0].correlation,lagSessions:reactionLag,
          lags,priceBasis,status,warnings,
        }};
      }),
    };
  }

  async onModuleDestroy() {
    this.stopped = true;
    this.shutdown.abort();
    for (const controller of this.requests) controller.abort();
    await Promise.all([this.pending,this.disclosuresPending,...Array.from(this.paperQuotes.values(),entry=>entry.pending)]);
  }
}

@Controller('gold-funds')
@Require('gold_funds.read')
export class GoldFundsController {
  constructor(@Inject(GoldFundsService) private service:GoldFundsService) {}

  @Get()
  list() { return this.service.list(); }

  @Get('compare')
  compare(@Query('funds') funds:unknown,@Query('window') window:unknown,@Query('benchmark') benchmark:unknown) {
    const slugs = typeof funds==='string' && funds.length<=200 ? funds.split(',') : [];
    if (!slugs.length || slugs.length>3 || new Set(slugs).size!==slugs.length ||
        !slugs.every(slug => /^[a-z0-9-]+$/.test(slug)) ||
        (window!=='20' && window!=='60' && window!=='120') || (benchmark!=='gold18' && benchmark!=='coin')) {
      throw new BadRequestException('صندوق‌ها، بازه یا معیار مقایسه معتبر نیستند.');
    }
    return this.service.compare(slugs,Number(window),benchmark);
  }
}
