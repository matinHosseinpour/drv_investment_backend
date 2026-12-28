'use strict';

const {createHash, createHmac, randomBytes} = require('node:crypto');
const {decimal, SimulationError} = require('./simulator.cjs');
const {validId} = require('./iran-technical.cjs');

const quoteKey = randomBytes(32);
const initial = '1000000000';
const maxCredit = 999_999_999_999_999n;
const digest = terms => createHash('sha256').update(JSON.stringify(terms)).digest('hex');
const fail = (code, status = 400) => { throw new SimulationError(code, status); };
const pageSize = 50;
const schema = `
 CREATE TABLE IF NOT EXISTS ir_paper_wallets (
  owner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  cash TEXT NOT NULL, deposits TEXT NOT NULL, realized TEXT NOT NULL, seq INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS ir_paper_events (
  owner TEXT NOT NULL REFERENCES ir_paper_wallets(owner) ON DELETE CASCADE,
  seq INTEGER NOT NULL, client TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL,
  PRIMARY KEY(owner,seq), UNIQUE(owner,client)
 );
 CREATE TABLE IF NOT EXISTS ir_paper_lots (
  owner TEXT NOT NULL REFERENCES ir_paper_wallets(owner) ON DELETE CASCADE,
  symbol TEXT NOT NULL, instrument TEXT NOT NULL, seq INTEGER NOT NULL, units TEXT NOT NULL, price TEXT NOT NULL,
  PRIMARY KEY(owner,symbol,seq)
 );`;

function terms(body, credit) {
  const keys = credit ? ['clientId','amountRial'] : ['clientId','symbol','side','quantity','quoteId'];
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== keys.length ||
      !keys.every(key => typeof body[key] === 'string') || !/^[\w-]{16,80}$/.test(body.clientId))
    fail(credit ? 'INVALID_PAPER_CREDIT' : 'INVALID_PAPER_ORDER');
  if (!credit && (!body.symbol || body.symbol.length > 80 || !['buy','sell'].includes(body.side) ||
      !/^\d{13}-[a-f0-9]{64}$/.test(body.quoteId))) fail('INVALID_PAPER_ORDER');
  try {
    if (credit) decimal(body.amountRial, 0, maxCredit);
    else decimal(body.quantity, 0);
  } catch (error) {
    if (!(error instanceof SimulationError)) throw error;
    fail(credit ? 'INVALID_PAPER_CREDIT' : 'INVALID_PAPER_QUANTITY');
  }
  return digest([credit, ...keys.map(key => body[key])]);
}

// A daily simulation uses the last actual trade in TSE's daily bar, never an invented
// intraday tick. Re-read the exact instrument, day and price inside the order transaction.
function mark(series) {
  const bar = series?.rows.at(-1);
  if (!bar || !validId(series.isin) || !bar.ohlcValid || !Number.isSafeInteger(bar.close) || bar.close <= 0 ||
      !Number.isSafeInteger(bar.volume) || bar.volume <= 0 || !series.received) return null;
  return {instrument:series.isin, priceRial:String(bar.close), observedAt:bar.date, source:'TSE',
    sourceUrl:series.source, retrievedAt:new Date(series.received).toISOString(), status:series.stale ? 'last' : 'daily'};
}

function quoteId(owner, symbol, quote, issued) {
  return issued + '-' + createHmac('sha256', quoteKey)
    .update(JSON.stringify([owner, symbol, quote.instrument, quote.observedAt, quote.priceRial, issued])).digest('hex');
}

function createIranPaper(db, {latest, now = Date.now, audit = () => {}}) {
  db.transaction(() => db.exec(schema)).immediate();
  const user = db.prepare('SELECT 1 FROM users WHERE id=? AND disabled=0');
  const wallet = db.prepare('SELECT * FROM ir_paper_wallets WHERE owner=?');
  const save = db.prepare(`INSERT INTO ir_paper_wallets VALUES(?,?,?,?,?) ON CONFLICT(owner) DO UPDATE
    SET cash=excluded.cash,deposits=excluded.deposits,realized=excluded.realized,seq=excluded.seq`);
  const history = db.prepare('SELECT seq,result FROM ir_paper_events WHERE owner=? AND seq<? ORDER BY seq DESC LIMIT ?');
  const replay = db.prepare('SELECT digest,result FROM ir_paper_events WHERE owner=? AND client=?');
  const append = db.prepare('INSERT INTO ir_paper_events VALUES(?,?,?,?,?)');
  const allLots = db.prepare('SELECT * FROM ir_paper_lots WHERE owner=? ORDER BY symbol,seq');
  const lots = db.prepare('SELECT * FROM ir_paper_lots WHERE owner=? AND symbol=? ORDER BY seq');
  const buy = db.prepare('INSERT INTO ir_paper_lots VALUES(?,?,?,?,?,?)');
  const trim = db.prepare('UPDATE ir_paper_lots SET units=? WHERE owner=? AND symbol=? AND seq=?');
  const remove = db.prepare('DELETE FROM ir_paper_lots WHERE owner=? AND symbol=? AND seq=?');

  function account(owner) {
    if (!user.get(owner)) fail('PAPER_OWNER_NOT_FOUND',404);
    return wallet.get(owner) || {cash:initial, deposits:initial, realized:'0', seq:0};
  }
  const view = row => ({initialCashRial:initial, cashRial:row.cash, depositsRial:row.deposits, realizedPnlRial:row.realized});

  const portfolio = db.transaction((owner, refresh = false) => {
    const row = account(owner), holdings = new Map();
    for (const lot of allLots.all(owner)) {
      const holding = holdings.get(lot.symbol) || {quantity:0n, basis:0n, instrument:lot.instrument};
      holding.quantity += BigInt(lot.units);
      holding.basis += BigInt(lot.units) * BigInt(lot.price);
      holdings.set(lot.symbol,holding);
    }
    let equity = BigInt(row.cash), basis = 0n;
    const positions = Array.from(holdings, ([symbol,holding]) => {
      const last = mark(latest(symbol,refresh));
      const quote = last?.instrument === holding.instrument ? last : null;
      const value = quote ? BigInt(quote.priceRial) * holding.quantity : null;
      equity = equity === null || value === null ? null : equity + value;
      basis += holding.basis;
      return {symbol, instrument:holding.instrument, quantity:String(holding.quantity), costBasisRial:String(holding.basis),
        quote, marketValueRial:value?.toString() ?? null, unrealizedPnlRial:value === null ? null : String(value - holding.basis)};
    });
    return {currency:'IRR', positions, wallet:{...view(row), equityRial:equity?.toString() ?? null,
      totalPnlRial:equity === null ? null : String(equity - BigInt(row.deposits)),
      unrealizedPnlRial:equity === null ? null : String(equity - BigInt(row.cash) - basis)}};
  });

  function summary(owner, symbol, refresh, canTrade) {
    if (typeof symbol !== 'string' || !symbol || symbol.length > 80) fail('UNKNOWN_SYMBOL',404);
    const row = account(owner), series = latest(symbol,refresh);
    if (!series) fail('UNKNOWN_SYMBOL',404);
    const quote = mark(series), issued = now(), held = lots.all(owner,symbol);
    const mismatch = held.some(lot => lot.instrument !== series.isin);
    const executable = canTrade && !mismatch && quote?.status === 'daily' && series.received <= issued;
    return {symbol, canTrade, wallet:view(row), status:mismatch ? 'changed' : series.status, feeBps:0,
      quantity:String(held.reduce((n,lot)=>n+BigInt(lot.units),0n)),
      costBasisRial:String(held.reduce((n,lot)=>n+BigInt(lot.units)*BigInt(lot.price),0n)),
      quote:mismatch ? null : quote, quoteId:executable ? quoteId(owner,symbol,quote,issued) : null};
  }

  function execute(owner, row, order, time) {
    const {symbol, side, quantity} = order;
    const series = latest(symbol,false), quote = mark(series);
    if (!quote) fail('QUOTE_UNAVAILABLE',409);
    const issued = Number(order.quoteId.slice(0,13));
    if (quote.status !== 'daily' || series.received > time || issued > time || time - issued >= 120000) fail('QUOTE_STALE',409);
    if (order.quoteId !== quoteId(owner,symbol,quote,issued)) fail('PRICE_CHANGED',409);
    const held = lots.all(owner,symbol);
    if (held.some(lot => lot.instrument !== quote.instrument)) fail('INSTRUMENT_CHANGED',409);
    const total = BigInt(quantity) * BigInt(quote.priceRial);
    let basis = total, realized = 0n;
    if (side === 'buy') {
      if (total > BigInt(row.cash)) fail('INSUFFICIENT_CASH',409);
      row.cash = String(BigInt(row.cash) - total);
    } else {
      let left = BigInt(quantity);
      basis = 0n;
      for (const lot of held) {
        const units = BigInt(lot.units), used = left < units ? left : units;
        basis += used * BigInt(lot.price);
        if (used === units) remove.run(owner,symbol,lot.seq);
        else trim.run(String(units-used),owner,symbol,lot.seq);
        left -= used;
        if (!left) break;
      }
      if (left) fail('INSUFFICIENT_UNITS',409); // transaction rolls back all lot changes
      realized = total - basis;
      row.cash = String(BigInt(row.cash) + total);
      row.realized = String(BigInt(row.realized) + realized);
    }
    return {symbol,side,quantity,quote,priceRial:quote.priceRial,totalRial:String(total),feeRial:'0',
      costBasisRial:String(basis),realizedPnlRial:String(realized)};
  }

  const apply = db.transaction((owner, body, credit) => {
    const row = account(owner), hash = terms(body, credit);
    const old = replay.get(owner,body.clientId);
    if (old) {
      if (hash !== old.digest) fail('IDEMPOTENCY_CONFLICT',409);
      return JSON.parse(old.result);
    }
    const time = now();
    row.seq++;
    const event = {id:String(row.seq), createdAt:new Date(time).toISOString()};
    if (credit) {
      const amount = BigInt(body.amountRial);
      if (BigInt(row.cash) + amount > maxCredit) fail('PAPER_BALANCE_LIMIT',409);
      row.cash = String(BigInt(row.cash) + amount);
      row.deposits = String(BigInt(row.deposits) + amount);
      Object.assign(event,{kind:'deposit',amountRial:body.amountRial});
    } else Object.assign(event,execute(owner,row,body,time));
    save.run(owner,row.cash,row.deposits,row.realized,row.seq);
    if (event.side === 'buy') buy.run(owner,event.symbol,event.quote.instrument,row.seq,event.quantity,event.priceRial);
    const result = {event,wallet:view(row)};
    append.run(owner,row.seq,body.clientId,hash,JSON.stringify(result));
    audit(owner,event);
    return result;
  }).immediate;

  function activity(owner, cursor) {
    account(owner);
    if (cursor !== undefined && (typeof cursor !== 'string' || !/^[1-9]\d{0,15}$/.test(cursor) ||
        !Number.isSafeInteger(Number(cursor)))) fail('INVALID_PAPER_CURSOR');
    const rows = history.all(owner,cursor ? Number(cursor) : Number.MAX_SAFE_INTEGER,pageSize+1);
    const page = rows.slice(0,pageSize);
    return {events:page.map(row => JSON.parse(row.result).event), nextCursor:rows.length > pageSize ? String(page.at(-1).seq) : null};
  }

  return {summary,portfolio,activity,order:(owner,body)=>apply(owner,body,false),credit:(owner,body)=>apply(owner,body,true)};
}
module.exports = {createIranPaper};
