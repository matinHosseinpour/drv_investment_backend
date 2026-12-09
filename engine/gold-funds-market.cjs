const {load} = require('cheerio');
const {tehranDay} = require('./live-origin.cjs');

const sourceUrl = 'https://alanchand.com/gold-fund';
const persianDay = new Intl.DateTimeFormat('en-u-ca-persian-nu-latn', {
  timeZone: 'Asia/Tehran', day: 'numeric', month: 'long', year: 'numeric',
});
const months = ['Farvardin','Ordibehesht','Khordad','Tir','Mordad','Shahrivar','Mehr','Aban','Azar','Dey','Bahman','Esfand'];
const jalaliMonths = ['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];

function latin(value) {
  return String(value ?? '').replace(/[٠-٩۰-۹]/g, digit =>
    String(digit.charCodeAt(0) - (digit >= '۰' ? 1776 : 1632)))
    .replace(/[٬,]/g, '').replace(/٫/g, '.').replace(/−/g, '-').trim();
}

function number(value) {
  const clean = latin(value);
  return /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(clean) && Number.isFinite(Number(clean)) ? Number(clean) : null;
}

function cleanSymbol(value) {
  return String(value ?? '').replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/[\u200c\u200e\u200f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseFundList(html) {
  const $ = load(html);
  const items = new Map();
  $('tbody[data-fd-rows] > tr').each((_, row) => {
    const link = $(row).find('th a');
    const href = link.attr('href') || '';
    const slug = /^https:\/\/alanchand\.com\/gold-fund\/([a-z0-9-]+)$/.exec(href)?.[1];
    const symbol = cleanSymbol(link.text());
    if (!slug || !symbol) return;
    items.set(slug, {
      slug, symbol, name: $(row).find('th small').text().trim() || symbol, sourceUrl: href,
      tradedValueToman: number($(row).attr('data-vn')),
    });
  });
  if (!items.size || items.size > 100) throw Error('INVALID_GOLD_FUND_LIST');
  return [...items.values()];
}

function priceRows(rows, now) {
  const days = new Map();
  for (const point of Array.isArray(rows) ? rows : []) {
    if (!Number.isSafeInteger(point?.t) || point.t <= 0 || point.t * 1000 > now
        || !Number.isFinite(point.p) || point.p <= 0) continue;
    const date = tehranDay(new Date(point.t * 1000));
    const previous = days.get(date);
    if (!previous || previous.timestamp < point.t) days.set(date, {date, close: point.p, timestamp: point.t});
  }
  return [...days.values()].sort((a,b) => a.date.localeCompare(b.date));
}

function parseFundDetail(html, now = Date.now(), expectedUrl) {
  const $ = load(html);
  if (expectedUrl && $('link[rel="canonical"]').attr('href') !== expectedUrl) throw Error('GOLD_FUND_DETAIL_IDENTITY');
  const chart = JSON.parse($('script#fdChartData[type="application/json"]').text());
  const rows = priceRows(chart.fund, now);
  if (!rows.length) throw Error('INVALID_GOLD_FUND_HISTORY');
  const latest = rows.at(-1);
  const field = $('dt').filter((_, node) => $(node).text().trim() === 'NAV ابطال هر واحد').first().next('dd');
  const value = number(field.find('b').text());
  const display = latin(field.find('small').text());
  const match = /^تومان\s*·\s*(\d{1,2})\s+(\S+)\s+(\d{1,2}):(\d{2})$/.exec(display);
  // The detail page omits the year. Require a matching dated chart observation.
  const monthIndex = match ? jalaliMonths.findIndex(month => month.replace('آ', 'ا') === match[2].replace('آ', 'ا')) : -1;
  let nav = null;
  if (value > 0 && match && +match[3] < 24 && +match[4] < 60) {
    for (const point of rows.slice(-7).reverse()) {
      if (latest.timestamp-point.timestamp > 7*86400) break;
      const parts = Object.fromEntries(persianDay.formatToParts(new Date(point.timestamp * 1000)).map(p => [p.type, p.value]));
      if (+match[1] !== +parts.day || months[monthIndex] !== parts.month) continue;
      const observedAt = new Date(point.date + 'T' + match[3].padStart(2, '0') + ':' + match[4] + ':00+03:30');
      if (+observedAt <= now) nav = {valueToman: value, observedAt: observedAt.toISOString(), sourceUrl: expectedUrl || null};
      break;
    }
  }
  return {rows, benchmark: priceRows(chart.g18, now), coin: priceRows(chart.coin, now), nav, retrievedAt: new Date(now).toISOString()};
}

function mergeRows(previous = [], current, limit = 400) {
  const merged = new Map(previous.map(row => [row.date, row]));
  for (const row of current) {
    if (row.timestamp >= (merged.get(row.date)?.timestamp ?? 0)) merged.set(row.date, row);
  }
  return [...merged.values()].sort((a,b) => a.date.localeCompare(b.date)).slice(-limit);
}

module.exports = {sourceUrl, cleanSymbol, parseFundList, parseFundDetail, mergeRows};

const exchangeUrl = 'https://cdn.tsetmc.com';
const marketWatchUrl = exchangeUrl+'/api/ClosingPrice/GetMarketWatch?'+new URLSearchParams({
  market:'0',withBestLimits:'false',hEven:'0',RefID:'0',
  ...Object.fromEntries(Array.from({length:9},(_,i)=>[`paperTypes[${i}]`,String(i+1)])),
});

const symbolKey = value => cleanSymbol(value).replaceAll(' ', '');
const instrumentUrl = code => 'https://www.tsetmc.com/InstInfo/'+code;
const dailyUrl = (code, count) => exchangeUrl+'/api/ClosingPrice/GetClosingPriceDailyList/'+code+'/'+count;
const quoteUrl = code => exchangeUrl+'/api/ClosingPrice/GetClosingPriceInfo/'+code;

function exchangeWatch(payload, catalogue) {
  const instruments = payload?.marketwatch;
  if (!Array.isArray(instruments) || !instruments.length) throw Error('INVALID_TSETMC_FUND_WATCH');
  return catalogue.flatMap(fund => {
    const matches = instruments.filter(row => symbolKey(row.lva ?? row.lVal18AFC) === symbolKey(fund.symbol) &&
      (row.cGrValCot === 'QS' || (row.cGrValCot == null && row.lva == null)) &&
      (typeof row.insCode==='string' || Number.isSafeInteger(row.insCode)) && /^\d{6,20}$/.test(row.insCode));
    if (matches.length !== 1 || (fund.instrument && String(matches[0].insCode) !== fund.instrument)) return [];
    const row = matches[0];
    const traded = row.qtc ?? row.qTotCap;
    return [{
      ...fund, instrument:String(row.insCode), sourceUrl:instrumentUrl(row.insCode),
      tradedValueToman:Number.isFinite(traded) && traded>=0 ? traded/10 : null,
    }];
  });
}

function exchangeCloses(payload, today, {code, now = Infinity} = {}) {
  const records = payload?.closingPriceDaily;
  if (!Array.isArray(records) || !records.length) throw Error('INVALID_TSETMC_FUND_DAILY');
  const results = new Map();
  for (const row of records) {
    const day = String(row.dEven);
    if (!/^\d{8}$/.test(day) || !Number.isSafeInteger(row.pClosing) || row.pClosing<=0 || !Number.isSafeInteger(row.zTotTran) || row.zTotTran<=0 ||
        (code && row.insCode != null && !['0',code].includes(String(row.insCode)))) continue;
    const date=day.slice(0,4)+'-'+day.slice(4,6)+'-'+day.slice(6);
    const stamp=Date.parse(date);
    if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0,10)!==date || date>today) continue;
    const time = String(row.hEven ?? '').padStart(6,'0');
    const marketAt = /^([01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(time) && time!=='000000'
      ? Date.parse(date+'T'+time.slice(0,2)+':'+time.slice(2,4)+':'+time.slice(4)+'+03:30') : null;
    if (marketAt!==null && marketAt>now) continue;
    results.set(date,{date,close:row.pClosing/10,timestamp:stamp/1000,
      ...(marketAt!==null ? {marketAt:new Date(marketAt).toISOString()} : {}),
      ...(typeof row.yClose==='boolean' ? {final:row.yClose} : {}),
      ...(Number.isFinite(row.priceYesterday) && row.priceYesterday>0 ? {previousClose:row.priceYesterday/10} : {}),
      ...(Number.isFinite(row.qTotTran5J) && row.qTotTran5J>=0 ? {volumeUnits:row.qTotTran5J} : {}),
      ...(Number.isFinite(row.qTotCap) && row.qTotCap>=0 ? {tradeValueIrr:row.qTotCap} : {}),
    });
  }
  if (!results.size) throw Error('NO_TSETMC_FUND_CLOSING_PRICES');
  return [...results.values()].sort((a,b)=>a.date.localeCompare(b.date));
}

function exchangeQuote(payload, today, options) {
  const row = payload?.closingPriceInfo;
  if (!row || row.finalLastDate !== row.dEven || !row.hEven) throw Error('INVALID_TSETMC_FUND_QUOTE');
  return exchangeCloses({closingPriceDaily:[row]},today,options)[0];
}

function mergeExchangeRows(previous = [], current, limit = 400) {
  const merged = new Map(previous.map(row => [row.date,row]));
  for (const row of current) {
    const old = merged.get(row.date);
    if (!old || !old.official || (old.final !== true && row.final === true) ||
        (old.final !== true || row.final === true) && (!old.marketAt || (row.marketAt && row.marketAt >= old.marketAt))) {
      merged.set(row.date,{...row,official:true});
    }
  }
  return [...merged.values()].sort((a,b)=>a.date.localeCompare(b.date)).slice(-limit);
}

function reactionPrices(rows, instrument) {
  // Lotus changed its unit denomination at its reopening on 2026-11-02.
  // Trust a correction only when TSETMC independently shows that same ratio.
  const lotus = instrument === '46700660505281786';
  const boundary = '2026-11-02';
  const prior = lotus ? rows.find(row=>row.date==='2026-10-31') : null;
  const reopened = lotus ? rows.find(row=>row.date===boundary) : null;
  const verified = prior && reopened && Math.abs(reopened.previousClose - prior.close/10)<=0.1;
  return rows.map((row,index)=>{
    const previous = rows[index-1];
    const changedBasis = previous && row.previousClose>0 && Math.abs(row.previousClose/previous.close-1)>0.02;
    const crossesLotusReopening = lotus && previous?.date<boundary && row.date>=boundary;
    return {...row,
      adjustedClose:verified ? row.close/(row.date<boundary ? 10 : 1) : undefined,
      excludeReturn:Boolean(changedBasis || crossesLotusReopening),
    };
  });
}

module.exports = {...module.exports, exchangeUrl, marketWatchUrl, exchangeWatch, exchangeCloses, exchangeQuote, mergeExchangeRows, instrumentUrl, dailyUrl, quoteUrl, reactionPrices};
