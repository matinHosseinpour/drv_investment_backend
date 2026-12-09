'use strict';

const path = require('node:path');
const {spawn} = require('node:child_process');
const {createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {load} = require('cheerio');
const cadence = require('./data-cadence.cjs');
const {jalaliISO} = require('./calendar-iran.cjs');

const STATE_KEY = 'gold-funds:codal:v1';
const WEEK_MS = 7 * 24 * cadence.HOUR;
const SEARCH = 'https://search.codal.ir/api/search/v2/q';
const BASE = 'https://www.codal.ir';
const PROVIDER = 'gold_funds_codal';
const PAGES = 3;
const CATEGORIES = ['gold_coin', 'gold_bar', 'derivatives', 'fund_units', 'cash', 'bank_deposits', 'other', 'unclassified'];
const PORTFOLIO = /صورت وضعیت پ[و]?رتفوی.*صندوق|صورت وضعیت پ[و]?رتفوی.*دوره/;
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹', AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const formatter = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Tehran', dateStyle: 'short', timeStyle: 'medium'});
const clean = value => String(value ?? '').replace(/[۰-۹]/g, c => String(FA_DIGITS.indexOf(c))).replace(/[٠-٩]/g, c => String(AR_DIGITS.indexOf(c))).replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
const symbolKey = value => clean(value).replaceAll(' ', '').toUpperCase();
const hash = value => createHash('sha256').update(value).digest('hex');

function date(value) {
 const match = clean(value).match(/\b(1[34]\d{2})[/.\-](\d{1,2})[/.\-](\d{1,2})\b/);
 if (!match) return null;
 const [, y, m, d] = match;
 const iso = jalaliISO(+y, +m, +d);
 return iso ? {iso, raw: [y, m.padStart(2, '0'), d.padStart(2, '0')].join('/')} : null;
}

function publication(value) {
 const parsed = date(value);
 if (!parsed) return null;
 const clock = clean(value).match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/);
 if (!clock) return {publishedAt: null, publishedDate: parsed.iso, publicationPrecision: 'date', publicationRaw: clean(value)};
 const local = `${parsed.iso} ${clock[1].padStart(2, '0')}:${clock[2]}:${clock[3] || '00'}`;
 for (const offset of ['+03:30', '+04:30']) {
  const instant = new Date(local.replace(' ', 'T') + offset);
  if (Number.isFinite(+instant) && formatter.format(instant) === local) {
   return {publishedAt: instant.toISOString(), publishedDate: parsed.iso,
    publicationPrecision: clock[3] ? 'second' : 'minute', publicationRaw: clean(value)};
  }
 }
 return null;
}

function allowed(value, paths, base = BASE) {
 try {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' || !['www.codal.ir', 'codal.ir'].includes(url.hostname) ||
      url.username || url.password || url.port || !paths.includes(url.pathname)) return null;
  url.hash = '';
  return url;
 } catch {
  return null;
 }
}

function searchUrl(symbol, page) {
 const params = new URLSearchParams({PageNumber: String(page), Symbol: symbol, Search: 'true', Audited: 'true',
  NotAudited: 'true', IsNotAudited: 'false', Childs: 'true', Mains: 'true', Consolidatable: 'true',
  NotConsolidatable: 'true', CompanyState: '0', Category: '-1', CompanyType: '-1', ReportingType: '1000000',
  Length: '-1', LetterType: '-1', AuditorRef: '-1'});
 return `${SEARCH}?${params}`;
}

function normalizeNotice(row, symbol, at) {
 const title = clean(row?.Title);
 const time = publication(row?.PublishDateTime);
 if (symbolKey(row?.Symbol) !== symbolKey(symbol) || !title || !time) return null;
 const asOf = formatter.format(at).slice(0, 10);
 if (time.publishedAt ? Date.parse(time.publishedAt) > +at : time.publishedDate >= asOf) return null;
 const documentPaths = ['/Reports/Attachment.aspx', '/Reports/Decision.aspx', '/Reports/InterimStatement.aspx'];
 const document = allowed(row.Url, documentPaths);
 const attached = allowed(row.AttachmentUrl, ['/Reports/Attachment.aspx']);
 const serial = document?.searchParams.get('LetterSerial') || attached?.searchParams.get('LetterSerial') || row.LetterSerial;
 if (typeof serial !== 'string' || !/^[A-Za-z0-9+/=_-]{8,180}$/.test(serial)) return null;
 const kind = PORTFOLIO.test(title) ? 'portfolio' : /صورت.{0,30}مالی/.test(title) ? 'financial' : 'other';
 const period = date(title.match(/منتهی به (.+)/)?.[1]);
 const months = title.match(/دوره\s+(\d+|یک)\s*ماهه/)?.[1];
 const built = `${BASE}/Reports/Attachment.aspx?${new URLSearchParams({LetterSerial: serial})}`;
 const attachmentPage = attached?.searchParams.get('LetterSerial') === serial ? attached.href :
  document?.pathname === '/Reports/Attachment.aspx' ? document.href : row.HasAttachment === true ? built : null;
 return {symbol, title, kind, letterSerial: serial, tracingNo: row.TracingNo == null ? null : String(row.TracingNo),
  periodEnd: period?.iso ?? null, periodEndNative: period?.raw ?? null,
  periodMonths: months ? months === 'یک' ? 1 : Number(months) : null,
  reportUrl: document?.searchParams.get('LetterSerial') === serial ? document.href : attachmentPage,
  attachmentPage, ...time};
}

const byPublication = (a, b) => (b.publishedAt || b.publishedDate).localeCompare(a.publishedAt || a.publishedDate) ||
 (b.tracingNo || '').localeCompare(a.tracingNo || '', 'en', {numeric: true});
const byPeriod = (a, b) => (b.periodEnd || '').localeCompare(a.periodEnd || '') || byPublication(a, b);

function selectAttachment(html, notice) {
 const $ = load(html);
 const table = $('#dgAttachmentList');
 if (!table.length) throw Error('ATTACHMENT_LIST_UNAVAILABLE');
 const candidates = [];
 table.find('tr').each((_, tr) => {
  const row = $(tr), cells = row.find('td');
  const title = clean(cells.eq(1).text());
  const link = row.attr('onclick')?.match(/^\s*window\.open\(['"]([^'"]+)['"]\);?\s*$/)?.[1] || row.find('a[href]').first().attr('href');
  const url = link && allowed(link, ['/Reports/DownloadFile.aspx', '/DownloadFile.aspx'], notice.attachmentPage);
  if (!url?.searchParams.get('id') || !/p[oa]?rtfolio|پ[و]?رتفوی/.test(title) || date(title)?.raw !== notice.periodEndNative) return;
  if (!row.find('img[src]').toArray().some(el => /\/xls[x]?\.gif$/i.test($(el).attr('src')))) return;
  const named = title.match(/(?:نماد\s*)?\(([^()]+)\)/g)?.map(s => symbolKey(s.match(/\(([^()]+)\)/)[1])) || [];
  candidates.push({title, url: url.href, named, added: publication(cells.eq(2).text())});
 });
 const exact = candidates.filter(row => row.named.includes(symbolKey(notice.symbol)));
 const pick = exact.length === 1 ? exact[0] : !exact.length && candidates.length === 1 && !candidates[0].named.length ? candidates[0] : null;
 if (!pick) throw Error('PORTFOLIO_ATTACHMENT_AMBIGUOUS_OR_MISSING');
 return pick;
}

function pythonWorkbook(bytes, period, {python = 'python3', signal} = {}) {
 return new Promise((resolve, reject) => {
  const child = spawn(python, [path.join(__dirname, '../collector/gold_funds_workbook.py'), period], {
   stdio: ['pipe', 'pipe', 'ignore'], signal: AbortSignal.any([AbortSignal.timeout(12000), ...(signal ? [signal] : [])]),
  });
  const chunks = [];
  let length = 0;
  child.stdout.on('data', chunk => {
   length += chunk.length;
   if (length <= 4 * 1024 * 1024) chunks.push(chunk);
   else child.kill();
  });
  child.stdin.on('error', () => {});
  child.once('error', () => reject(Error('WORKBOOK_READER_UNAVAILABLE')));
  child.once('close', code => {
   if (code !== 0 || length > 4 * 1024 * 1024) return reject(Error('UNSUPPORTED_CODAL_WORKBOOK'));
   try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
   catch { reject(Error('UNSUPPORTED_CODAL_WORKBOOK')); }
  });
  child.stdin.end(bytes);
 });
}

function sumRial(rows) {
 if (!rows.length || rows.some(row => typeof row.valueRial !== 'string' || !/^-?\d+(?:\.0+)?$/.test(row.valueRial))) return null;
 return rows.reduce((total, row) => total + BigInt(row.valueRial.split('.')[0]), 0n).toString();
}

function normalizeWorkbook(notice, attachment, bytes, decoded, retrievedAt) {
 if (!decoded.verifiedPeriod || !decoded.rows.length) throw Error('PORTFOLIO_PERIOD_OR_TABLE_UNVERIFIED');
 const holdings = CATEGORIES.map(category => {
  const rows = decoded.rows.filter(row => row.category === category);
  return {category, valueRial: sumRial(rows), weight: rows.length && rows.every(row => Number.isFinite(row.weight)) ?
   rows.reduce((total, row) => total + row.weight, 0) : null, rows};
 });
 const pnl = kind => decoded.pnl.filter(row => row.metric === kind);
 return {...notice, asOf: notice.periodEnd, retrievedAt, attachmentUrl: attachment.url, attachmentTitle: attachment.title,
  attachmentAddedAt: attachment.added?.publishedAt ?? null, attachmentAddedRaw: attachment.added?.publicationRaw ?? null,
  attachmentSha256: hash(bytes), holdings, realizedPnlRial: sumRial(pnl('realized')),
  unrealizedPnlRial: sumRial(pnl('unrealized')), pnlDetails: decoded.pnl,
  pnlScope: 'monthly_reported_sale_and_valuation_schedules', derivativesSchedules: decoded.derivativesSchedules,
  completeness: {
   missingCategories: holdings.filter(row => row.weight == null && row.valueRial == null).map(row => row.category),
   unitUnverified: [...decoded.rows, ...decoded.pnl].some(row => row.reportedValue != null && !row.rialMultiplier),
   unclassifiedRows: holdings.find(row => row.category === 'unclassified').rows.length,
  }};
}

function financialSheetUrl(notice, sheetId = 1) {
 const url = allowed(notice?.reportUrl, ['/Reports/Decision.aspx', '/Reports/InterimStatement.aspx']);
 if (!url || url.searchParams.get('LetterSerial') !== notice.letterSerial || !notice.periodEndNative) throw Error('FINANCIAL_STATEMENT_UNAVAILABLE');
 const query = new URLSearchParams({LetterSerial: notice.letterSerial, sheetId: String(sheetId)});
 return `${url.origin}/Reports/InterimStatement.aspx?${query}`;
}

function statement(html, notice, url, now, sheetCode, sheetName, periodHeader) {
 const $ = load(html);
 const candidate = $('script').toArray().map(node => $(node).text()).find(text => /(?:^|\n)\s*var datasource\s*=/.test(text));
 const literal = candidate?.match(/(?:^|\n)\s*var datasource\s*=\s*(\{[\s\S]*\});?\s*$/)?.[1];
 const data = literal ? JSON.parse(literal) : null;
 const time = publication(data?.publishDateTime);
 if (!data || !/صورت.{0,30}مالی صندوق سرمایه گذاری/.test(clean(data.title_Fa)) || !time?.publishedAt ||
     Date.parse(time.publishedAt) > now || time.publishedDate !== notice.publishedDate ||
     date(data.periodEndToDate)?.raw !== notice.periodEndNative || !Number.isInteger(data.period) ||
     data.period < 1 || data.period > 12 || (notice.periodMonths && data.period !== notice.periodMonths) ||
     (notice.tracingNo && String(data.tracingNo) !== notice.tracingNo)) throw Error('FINANCIAL_STATEMENT_IDENTITY');
 const unitNote = clean($('#ctl00_pPriceNote').text());
 const unit = unitNote.match(/^کلیه مبالغ درج شده به (میلیون |هزار )?ریال می باشد$/);
 const scale = unit ? unit[1] === 'میلیون ' ? 1000000n : unit[1] === 'هزار ' ? 1000n : 1n : null;
 const sheets = (data.sheets || []).filter(sheet => sheet.code === sheetCode && clean(sheet.title_Fa) === sheetName);
 if (sheets.length !== 1) throw Error('FINANCIAL_PNL_SHEET_UNAVAILABLE');
 const tables = sheets[0].tables?.filter(table => clean(table.title_Fa) === sheetName);
 if (tables?.length !== 1 || !Array.isArray(tables[0].cells)) throw Error('FINANCIAL_PNL_TABLE_UNAVAILABLE');
 const cells = tables[0].cells;
 const columns = cells.filter(cell => cell.cellGroupName === 'Header' && periodHeader.test(clean(cell.value)) && date(cell.value)?.raw === notice.periodEndNative);
 if (columns.length !== 1) throw Error('FINANCIAL_PNL_PERIOD_UNAVAILABLE');
 const read = pattern => {
  const rows = cells.filter(cell => cell.cellGroupName === 'Body' && cell.columnSequence === 1 && pattern.test(clean(cell.value)));
  if (rows.length !== 1) return null;
  const matches = cells.filter(cell => cell.rowSequence === rows[0].rowSequence && cell.columnSequence === columns[0].columnSequence);
  if (matches.length !== 1 || !/^[A-Z]+[0-9]+$/.test(matches[0].address)) return null;
  const cell = matches[0], raw = clean(cell.value).replace(/[٬,]/g, '');
  const reportedValue = /^-?\d{1,20}$/.test(raw) ? raw : null;
  return {valueRial: reportedValue != null && scale !== null ? (BigInt(reportedValue) * scale).toString() : null,
   reportedValue, label: clean(rows[0].value), sheet: sheets[0].title_Fa, cell: cell.address};
 };
 return {read, metadata: {...notice, ...time, asOf: notice.periodEnd, periodMonths: data.period, sheetUrl: url,
  retrievedAt: new Date(now).toISOString(), responseSha256: hash(html),
  audited: typeof data.isAudited === 'boolean' ? data.isAudited : null,
  unitNote: unitNote || null}};
}

function parseFinancial(html, notice, url, now) {
 const {read, metadata} = statement(html, notice, url, now, 1, 'صورت سود و زیان', /^واقعی دوره منتهی به /);
 const realized = read(/^سود\s*\(زیان\) فروش اوراق بهادار$/);
 const unrealized = read(/^سود\s*\(زیان\) تحقق نیافته نگهداری اوراق بهادار$/);
 const net = read(/^سود\s*\(زیان\) خالص$/);
 if (![realized, unrealized, net].some(item => item?.reportedValue != null)) throw Error('FINANCIAL_PNL_VALUES_UNAVAILABLE');
 return {...metadata, realizedPnlRial: realized?.valueRial ?? null, unrealizedPnlRial: unrealized?.valueRial ?? null,
  netPnlRial: net?.valueRial ?? null, cells: {realized, unrealized, net}};
}

function parseBalance(html, notice, url, now) {
 const {read, metadata} = statement(html, notice, url, now, 15, 'صورت خالص دارایی ها', /^پایان عملکرد واقعی منتهی به /);
 const cash = read(/^موجودی نقد$/);
 const fundUnits = read(/^سرمایه گذاری در صندوق های سرمایه گذاری$/);
 const totalAssets = read(/^جمع دارایی ها$/);
 if (![cash, fundUnits, totalAssets].some(item => item?.reportedValue != null)) throw Error('FINANCIAL_BALANCE_VALUES_UNAVAILABLE');
 return {...metadata, cashRial: cash?.valueRial ?? null, fundUnitsRial: fundUnits?.valueRial ?? null,
  totalAssetsRial: totalAssets?.valueRial ?? null, cells: {cash, fundUnits, totalAssets}};
}

function retryAfter(value, now) {
 if (!value) return null;
 const next = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
 return Number.isFinite(next) && next > now && next < 8640000000000000 ? next : null;
}

function createCollector({readState, writeState, fetchImpl = globalThis.fetch, python, clock = Date.now, spacingMs = 1500}) {
 const limit = 8 * 1024 * 1024;
 let inFlight, lastRequest = -Infinity;

 async function get(url, signal) {
  await delay(Math.max(0, spacingMs - (clock() - lastRequest)), undefined, {signal});
  lastRequest = clock();
  let response;
  try { response = await fetchImpl(url, {redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])])}); }
  catch { throw Error('CODAL_NETWORK_OR_TIMEOUT'); }
  if (!response.ok || !response.body) {
   const error = Error(`CODAL_HTTP_${response.status}`);
   if ([401, 403, 429, 503].includes(response.status)) error.deferUntil = retryAfter(response.headers.get('retry-after'), clock()) || clock() + cadence.HOUR;
   throw error;
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
   length += chunk.length;
   if (length > limit) throw Error('CODAL_RESPONSE_LIMIT');
   chunks.push(chunk);
  }
  return Buffer.concat(chunks);
 }

 async function readPortfolio(notice, {signal} = {}) {
  const attachmentPage = notice && allowed(notice.attachmentPage, ['/Reports/Attachment.aspx']);
  const report = notice && allowed(notice.reportUrl, ['/Reports/Attachment.aspx', '/Reports/Decision.aspx']);
  if (!attachmentPage || !report || !notice.periodEndNative || !notice.letterSerial ||
      [attachmentPage, report].some(url => url.searchParams.get('LetterSerial') !== notice.letterSerial)) throw Error('PORTFOLIO_ATTACHMENT_UNAVAILABLE');
  const listing = await get(notice.attachmentPage, signal);
  const attachment = selectAttachment(listing.toString('utf8'), notice);
  const bytes = await get(attachment.url, signal);
  const decoded = await pythonWorkbook(bytes, notice.periodEndNative, {python, signal});
  return normalizeWorkbook(notice, attachment, bytes, decoded, new Date(clock()).toISOString());
 }

 async function scan(symbol, searchSymbol, old, signal) {
  const at = new Date(clock());
  const found = new Map(), indexUrls = [];
  let complete = false, pages;
  for (let page = 1; page <= PAGES; page++) {
   const url = searchUrl(searchSymbol, page);
   const payload = JSON.parse((await get(url, signal)).toString('utf8'));
   if (!Array.isArray(payload.Letters) || payload.Letters.length > 100 || !/^\d+$/.test(payload.Page)) throw Error('CODAL_INDEX_FORMAT');
   if (page === 1) pages = Math.max(1, Number(payload.Page));
   if (Math.max(1, Number(payload.Page)) !== pages || (pages > page && !payload.Letters.length)) throw Error('CODAL_INDEX_CHANGED');
   indexUrls.push(url);
   for (const entry of payload.Letters) {
    const notice = normalizeNotice(entry, symbol, at);
    if (notice?.reportUrl) found.set(notice.letterSerial, notice);
   }
   // A previous confirmed anchor establishes overlap with the already scanned range.
   if (page === pages || (old?.latestNotice && old.portfolio && found.has(old.latestNotice.letterSerial) && found.has(old.portfolio.letterSerial))) {
    complete = true;
    break;
   }
  }
  const notices = [...found.values()].sort(byPublication);
  const latestNotice = [old?.latestNotice, notices[0]].filter(Boolean).sort(byPublication)[0] || null;
  const latestFinancial = [old?.latestFinancial, ...notices.filter(n => n.kind === 'financial' && n.periodEnd)].filter(Boolean).sort(byPeriod)[0] || null;
  const selected = [old?.reportedPortfolio, ...notices.filter(n => n.kind === 'portfolio' && n.periodMonths === 1 && n.periodEnd)].filter(Boolean).sort(byPeriod)[0];
  let portfolio = old?.portfolio || null;
  let error = !complete ? 'CODAL_SEARCH_BOUNDED' : !notices.length ? 'CODAL_NO_MATCHING_NOTICES' : null;
  let deferUntil;
  if (selected && selected.letterSerial !== portfolio?.letterSerial) {
   try { portfolio = await readPortfolio(selected, {signal}); }
   catch (failure) { error = failure.message; deferUntil = failure.deferUntil; }
  }
  let financial = old?.financial || null, financialError = old?.financialError || null;
  if (!deferUntil && latestFinancial && latestFinancial.letterSerial !== financial?.letterSerial) {
   try {
    const url = financialSheetUrl(latestFinancial);
    const body = await get(url, signal);
    financial = parseFinancial(body.toString('utf8'), latestFinancial, url, clock());
    financialError = null;
   } catch (failure) {
    financialError = failure instanceof SyntaxError ? 'FINANCIAL_STATEMENT_FORMAT' : failure.message;
    deferUntil = failure.deferUntil;
   }
  }
  let financialBalance = old?.financialBalance || null, balanceError = old?.balanceError || null;
  if (!deferUntil && latestFinancial && latestFinancial.letterSerial !== financialBalance?.letterSerial) {
   try {
    const url = financialSheetUrl(latestFinancial, 15);
    const body = await get(url, signal);
    financialBalance = parseBalance(body.toString('utf8'), latestFinancial, url, clock());
    balanceError = null;
   } catch (failure) {
    balanceError = failure instanceof SyntaxError ? 'FINANCIAL_STATEMENT_FORMAT' : failure.message;
    deferUntil = failure.deferUntil;
   }
  }
  return {latestNotice, latestFinancial, financial, financialError, financialBalance, balanceError,
   reportedPortfolio: selected || null, portfolio, indexUrls,
   indexCoverage: complete ? 'covered' : 'bounded', error, deferUntil};
 }

 async function run(funds, signal) {
  if (!Array.isArray(funds) || funds.length > 150) throw Error('INVALID_GOLD_FUND_ROSTER');
  const symbols = new Map(funds.map(fund => [symbolKey(fund.symbol), clean(fund.symbol)]));
  if ([...symbols.keys()].some(symbol => !/^[\p{L}\p{Nd}]{1,28}$/u.test(symbol))) throw Error('INVALID_GOLD_FUND_SYMBOL');
  const state = structuredClone(readState() || {funds: {}, sourceRetryAt: null});
  if (Date.parse(state.sourceRetryAt) > clock()) return state;
  state.sourceRetryAt = null;
  for (const [symbol, searchSymbol] of symbols) {
   if (signal?.aborted) break;
   const old = state.funds[symbol];
   const started = clock();
   if (Date.parse(old?.schedule?.nextAt) > started) continue;
   let result;
   try { result = await scan(symbol, searchSymbol, old, signal); }
   catch (error) { result = {...old, error: error instanceof SyntaxError ? 'CODAL_INDEX_FORMAT' : error.message, deferUntil: error.deferUntil}; }
   if (signal?.aborted) break;
   const indexOnly = ['CODAL_SEARCH_BOUNDED', 'CODAL_NO_MATCHING_NOTICES'].includes(result.error);
   const successful = (!result.error || indexOnly) && !result.financialError && !result.balanceError;
   const schedule = cadence.checked(PROVIDER, old?.schedule, successful, started, result.error || result.financialError || result.balanceError);
   if (successful) schedule.nextAt = new Date(started + WEEK_MS).toISOString();
   if (result.deferUntil) {
    state.sourceRetryAt = new Date(result.deferUntil).toISOString();
    if (result.deferUntil > Date.parse(schedule.nextAt)) schedule.nextAt = state.sourceRetryAt;
   }
   const {deferUntil, ...data} = result;
   state.funds[symbol] = {...data, symbol, schedule,
    status: !data.portfolio ? 'unavailable' : data.error && data.error !== 'CODAL_SEARCH_BOUNDED' ? 'stale' :
     data.error || data.financialError || data.balanceError || data.portfolio.completeness.unitUnverified || data.portfolio.completeness.missingCategories.length ||
     data.portfolio.completeness.unclassifiedRows ? 'partial' : 'available'};
   writeState(structuredClone(state));
   if (deferUntil) break;
  }
  return state;
 }

 return {readPortfolio, tick(funds, {signal} = {}) {
  if (!inFlight) inFlight = run(funds, signal).finally(() => { inFlight = null; });
  return inFlight;
 }};
}

module.exports = {STATE_KEY, WEEK_MS, createCollector, searchUrl, normalizeNotice, selectAttachment, pythonWorkbook, financialSheetUrl, parseFinancial, parseBalance};
