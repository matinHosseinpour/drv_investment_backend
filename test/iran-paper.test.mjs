import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import Database from 'better-sqlite3';
import access from '../engine/access.cjs';
import paper from '../engine/iran-paper.cjs';
import technical from '../engine/iran-technical.cjs';

const seed = JSON.parse(gunzipSync(readFileSync(new URL('../seed/iran-technical.json.gz',import.meta.url))));
const symbol = 'فملی', other = 'فولاد', start = Date.parse('2026-12-28T19:00:00Z');
const trade = 'iran_stocks.trade', read = 'iran_stocks.read';
const credit = (amountRial='100') => ({amountRial,clientId:randomUUID()});
function fixture(t) {
  const db = new Database(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,disabled INTEGER);
    INSERT INTO users VALUES('a',0),('b',0),('disabled',1);
    CREATE TABLE ir_issuers(symbol TEXT PRIMARY KEY,name TEXT);`);
  for (const [name,item] of Object.entries(seed.directory)) db.prepare('INSERT INTO ir_issuers VALUES(?,?)').run(name,item.name);
  const state = {now:start, price:100, audit:[], calls:[]};
  const prices = technical.technical(db,seed,{now:()=>state.now});
  const options = {
    now:()=>state.now,
    latest:(name,refresh)=>{
      state.calls.push({name,refresh});
      const data=prices.latest(name,refresh);
      if (!data?.rows.length || name!==symbol) return data;
      if (state.missing) return null;
      return {...data,isin:state.changed ? seed.directory[other].id : data.isin,
        rows:[{...data.rows.at(-1),close:state.price}]};
    },
    audit:(owner,event)=>{if(state.fail) throw Error('audit');state.audit.push([owner,event]);},
  };
  const ledger = paper.createIranPaper(db,options);
  const ticket = (side='buy',quantity='1',name=symbol,owner='a') => ({
    clientId:randomUUID(), symbol:name, side, quantity, quoteId:ledger.summary(owner,name,false,true).quoteId,
  });
  return {db,state,prices,options,ledger,ticket};
}

test('stock permission is explicit, independent of charts, collection and funds, and requires read',()=>{
  assert.deepEqual(access.normalize([trade]),[read,trade]);
  assert.deepEqual(access.effective([read,trade],[read]),[]);
  assert(!access.can({role:'admin'},trade));
  assert(!access.resolve('admin',[]).includes(trade));
  assert(access.presets.every(p=>!p.permissions.includes(trade)));
});

test('TSE daily last trade is available for every mapped symbol via the same queue, with no series exposed',t=>{
  const {prices,ledger,state,db}=fixture(t);
  for (const [name,entry] of Object.entries(seed.directory)) {
    const receipt=ledger.summary('a',name,true,true);
    assert.equal(receipt.symbol,name);
    assert.equal(receipt.quote?.instrument??prices.latest(name,false).isin,entry.id);
    assert(!('rows' in receipt));
    if (!seed.snapshots[name]) {assert.equal(receipt.status,'queued');assert.equal(receipt.quoteId,null);}
  }
  assert.equal(db.prepare('SELECT used FROM ir_tse_gate').get().used,0);
  assert.equal(prices.latest(other,false).rows.length,1);
  assert.deepEqual(prices.latest(other,false).rows[0],prices.read(other,false).rows.at(-1));
  assert.equal(ledger.summary('a',symbol,false,false).quoteId,null);
  assert.equal(ledger.summary('a',other,false,true).quote.priceRial,String(seed.snapshots[other].history.rows.at(-1).close));
  assert.throws(()=>ledger.summary('a','UNKNOWN',true,true),{code:'UNKNOWN_SYMBOL'});
  state.now+=86400000;
  assert.equal(ledger.summary('a',symbol,false,true).quoteId,null);
});

test('cash, lots and profit are private, FIFO across partial sales, with exact sell-all and deposits',t=>{
  const {ledger,state,ticket,db,options}=fixture(t);
  ledger.credit('a',credit('5000'));
  ledger.order('a',ticket('buy','10'));
  state.price=130;
  ledger.order('a',ticket('buy','20'));
  state.price=110;
  assert.throws(()=>ledger.order('a',ticket('sell','31')),{code:'INSUFFICIENT_UNITS'});
  const sale=ledger.order('a',ticket('sell','12'));
  assert.equal(sale.event.realizedPnlRial,'60');
  const {positions,wallet}=ledger.portfolio('a');
  assert.equal(positions[0].quantity,'18');
  assert.equal(positions[0].costBasisRial,'2340');
  assert.equal(wallet.unrealizedPnlRial,'-360');
  assert.equal(wallet.totalPnlRial,'-300');
  assert.equal(wallet.depositsRial,'1000005000');
  assert.equal(wallet.equityRial,'1000004700');
  assert.equal(ledger.portfolio('b').wallet.cashRial,'1000000000');
  assert.deepEqual(ledger.activity('b').events,[]);
  assert.throws(()=>ledger.order('b',ticket('sell','1',symbol,'b')),{code:'INSUFFICIENT_UNITS'});
  const reopened=paper.createIranPaper(db,options);
  assert.deepEqual(reopened.portfolio('a'),ledger.portfolio('a'));
  reopened.order('a',ticket('sell','18'));
  assert.equal(reopened.portfolio('a').positions.length,0);
  assert.equal(reopened.portfolio('a').wallet.realizedPnlRial,'-300');
  assert.equal(reopened.portfolio('a').wallet.cashRial,'1000004700');
  assert.equal(state.audit.length,5);
});

test('a quote binds owner, symbol, day, price and expiry and client-supplied prices are rejected',t=>{
  const {ledger,state,ticket}=fixture(t);
  const request=ticket();
  for(const field of [{priceRial:'1'},{owner:'b'},{timestamp:start},{side:'short'},{quoteId:'x'}])
    assert.throws(()=>ledger.order('a',{...request,...field}),{code:'INVALID_PAPER_ORDER'});
  for (const quantity of ['-1','1.5',1,'0','1e4','0002']) assert.throws(()=>ledger.order('a',{...request,quantity}));
  assert.throws(()=>ledger.order('a',ticket('buy','100000000')),{code:'INSUFFICIENT_CASH'});
  assert.throws(()=>ledger.order('b',request),{code:'PRICE_CHANGED'});
  assert.throws(()=>ledger.order('a',{...request,symbol:other}),{code:'PRICE_CHANGED'});
  state.price++;
  assert.throws(()=>ledger.order('a',request),{code:'PRICE_CHANGED'});
  state.price--;
  state.now+=120000;
  assert.throws(()=>ledger.order('a',request),{code:'QUOTE_STALE'});
  assert.throws(()=>ledger.credit('disabled',credit()),{code:'PAPER_OWNER_NOT_FOUND'});
  assert.throws(()=>ledger.credit('a',credit('999999999999999')),{code:'PAPER_BALANCE_LIMIT'});
  assert.deepEqual(ledger.activity('a').events,[]);
});

test('atomic rollback and identical retries survive quote loss and never cross action types',t=>{
  const {ledger,state,ticket}=fixture(t);
  const request=ticket(), funding=credit();
  state.fail=true;
  assert.throws(()=>ledger.order('a',request),/audit/);
  assert.equal(ledger.portfolio('a').positions.length,0);
  state.fail=false;
  const result=ledger.order('a',request);
  assert.deepEqual(ledger.credit('a',funding),ledger.credit('a',funding));
  state.missing=true;
  assert.deepEqual(ledger.order('a',request),result);
  assert.throws(()=>ledger.order('a',{...request,quantity:'7'}),{code:'IDEMPOTENCY_CONFLICT'});
  assert.throws(()=>ledger.credit('a',{...funding,clientId:request.clientId}),{code:'IDEMPOTENCY_CONFLICT'});
  assert.equal(state.audit.length,2);
  assert.equal(ledger.portfolio('a').wallet.equityRial,null);
  state.missing=false;
  state.changed=true;
  assert.equal(ledger.summary('a',symbol,false,true).quoteId,null);
  assert.equal(ledger.portfolio('a').positions[0].marketValueRial,null);
  state.changed=false;
  state.now+=86400000;
  assert.equal(ledger.portfolio('a').positions[0].quote.status,'last');
  assert.throws(()=>ledger.order('a',{...request,clientId:randomUUID()}),{code:'QUOTE_STALE'});
});

test('account activity paginates without repeating entries on concurrent credits',t=>{
  const {ledger}=fixture(t);
  for (let i=0;i<53;i++) ledger.credit('a',credit());
  const page=ledger.activity('a');
  assert.equal(page.events.length,50);
  ledger.credit('a',credit());
  const rest=ledger.activity('a',page.nextCursor);
  assert.deepEqual(rest.events.map(e=>e.id),['3','2','1']);
  assert.equal(rest.nextCursor,null);
  assert.throws(()=>ledger.activity('a','-1'),{code:'INVALID_PAPER_CURSOR'});
});

test('stock service blocks grants after revocation, keeps delegated readers read-only and records the actual account',async t=>{
  const {IranPaperService}=await import('../dist/iran-paper.js');
  const {db,prices}=fixture(t);
  const audit=[],requests=[];
  const service=new IranPaperService({sql:db},{pricesEnabled:true,prices:{latest:(name,refresh)=>{
    requests.push(refresh);
    return prices.latest(name,refresh);
  }}},{audit:(...args)=>audit.push(args)});
  const trader={id:'a',access:{permissions:access.normalize([trade])}};
  const reader={...trader,panelView:{mode:'read'}};
  const revoked={id:'a',access:{permissions:[read]}};
  const forbidden=error=>error.getStatus()===403;
  for(const person of [reader,revoked]) {
    assert.equal(service.summary(person,symbol).quoteId,null);
    assert.throws(()=>service.order(person,{}),forbidden);
    assert.throws(()=>service.credit(person,credit()),forbidden);
  }
  assert.deepEqual(requests,[false,false]);
  assert.throws(()=>service.portfolio(revoked),forbidden);
  assert.throws(()=>service.activity(revoked),forbidden);
  assert.throws(()=>service.summary({id:'b'},symbol),forbidden);
  assert.deepEqual(service.portfolio(reader).positions,[]);
  assert.equal(audit.length,0);
  service.credit(trader,credit('500'));
  assert.deepEqual(audit[0].slice(0,3),['a','a','iran_stock_paper_credit']);
  assert.equal(service.activity(reader).events[0].amountRial,'500');
});
