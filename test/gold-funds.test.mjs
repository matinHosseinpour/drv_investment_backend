import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const market=require('../engine/gold-funds-market.cjs');
const {compareGoldFundsReaction}=require('../engine/gold-funds-compare.cjs');
const Database=require('better-sqlite3');

test('observations exclude non-trading dates, invalid dates and future bars',()=>{
 const rows=market.exchangeCloses({closingPriceDaily:[
  {dEven:20261202,pClosing:24500,zTotTran:25},
  {dEven:20261201,pClosing:24000,zTotTran:0},
  {dEven:20261131,pClosing:10000,zTotTran:15},
  {dEven:20261203,pClosing:70000,zTotTran:3},
 ]},'2026-12-02');
 assert.deepEqual(rows,[{date:'2026-12-02',close:2450,timestamp:Date.parse('2026-12-02')/1000}]);
 assert.throws(()=>market.exchangeCloses('{}','2026-12-02'),/INVALID_TSETMC/);
});

test('one unambiguous exact symbol links to exchange history',()=>{
 const funds=[{symbol:'عیار',slug:'ayar'},{symbol:'طلا',slug:'tala'}];
 const watch={marketwatch:[
  {lVal18AFC:'عيار',insCode:'12345678901234567',qTotCap:750_000},
  {lVal18AFC:'طلا',insCode:'12345678901234568'},
  {lVal18AFC:'طلا',insCode:'12345678901234569'},
  {lVal18AFC:'عیار2',insCode:'12345678901234570'},
 ]};
 const selected=market.exchangeWatch(watch,funds);
 assert.equal(selected.length,1);
 assert.equal(selected[0].instrument,'12345678901234567');
 assert.equal(selected[0].tradedValueToman,75_000);
});

test('lag estimates use historical shared return intervals and keep unknown gaps',()=>{
 const benchmark=[],fund=[];
 let price=100,unit=100;
 for(let index=0;index<70;index++){
  const date=new Date(Date.UTC(2026,1,1+index)).toISOString().slice(0,10);
  const move=i=>Math.sin(i*i*1.117)*.021;
  price*=Math.exp(move(index));
  unit*=Math.exp(move(index-1));
  benchmark.push({date,close:price});fund.push({date,close:unit});
 }
 const sessions=fund.slice(-64).map(row=>row.date);
 const compare=(prices=benchmark,dates=sessions, funds=[{id:'one',rows:fund}])=>
  compareGoldFundsReaction({sessions:dates,benchmark:prices,funds,minimumSamples:30,minimumCorrelation:0.35,ambiguityMargin:0.08});
 const result=compare();
 assert.equal(result.funds[0].reactionLag,1);
 assert.equal(result.sampleDates.length,60);
 assert.ok(result.funds[0].lags[1].correlation>.999);
 assert.ok(result.funds[0].lags[1].rSquared>.998);
 const partial=compare(benchmark.filter((_,i)=>i%4!==0),sessions.slice(-24));
 assert.ok(partial.sampleDates.length<20);
 assert.equal(partial.funds[0].reactionLag,null);
 const constant=compare(benchmark.map(row=>({...row,close:1})));
 assert.equal(constant.funds[0].lags[0].correlation,null);
 const missing=fund.at(-9).date;
 const cohort=compare(benchmark,sessions,[{id:'one',rows:fund},{id:'two',rows:fund.filter(row=>row.date!==missing)}]);
 assert.deepEqual(cohort.sampleDates,result.sampleDates.filter(date=>date!==missing&&date!==fund.at(-8).date));
 assert.ok(cohort.funds.every(row=>row.lags.every(lag=>lag.samples===cohort.sampleDates.length)));
});

test('Lotus price discontinuity is adjusted only with the observed exchange ratio',()=>{
 const rows=[{date:'2026-10-31',close:176787.3},{date:'2026-11-02',close:17838.5,previousClose:17678.7}];
 const adjusted=market.reactionPrices(rows,'46700660505281786');
 assert.equal(adjusted[0].adjustedClose,17678.73);
 assert.equal(adjusted[1].adjustedClose,17838.5);
 assert.equal(adjusted[1].excludeReturn,true);
 const unverified=market.reactionPrices(rows.map(row=>({...row,previousClose:undefined})),'46700660505281786');
 assert.equal(unverified[0].adjustedClose,undefined);
 assert.equal(unverified[1].excludeReturn,true);
});

function serviceFixture(t, history = ()=>null) {
 const {GoldFundsService}=require('../dist/gold-funds.js');
 const sql=new Database(':memory:');
 t.after(()=>sql.close());
 sql.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
 const db={sql,get:key=>sql.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value,
  set:(key,value)=>sql.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key,value)};
 const service=new GoldFundsService(db,{cachedHistory:history});
 service.fetchBuffer=async()=>{throw Error('fixture: unexpected network');};
 return {service,db,sql};
}

test('funds reference one immutable benchmark version and still read archived rows',async t=>{
 let goldClose=1250000;
 const {service,db,sql}=serviceFixture(t,()=>({rows:[{date:'2026-01-03',close:goldClose,source:'TGJU'}]}));
 const catalogue=service.catalogue();
 service.catalogue=()=>({...catalogue,items:catalogue.items.slice(0,2)});
 service.fetchExchange=async endpoint=>endpoint.endsWith('/140')?
  {closingPriceDaily:[{dEven:20260103,pClosing:24500,zTotTran:25}]}:
  {marketwatch:[{lVal18AFC:'عیار',insCode:'12345678901234567'},{lVal18AFC:'طلا',insCode:'12345678901234568'}]};
 const before=service.compare(['ayar'],20,'coin').benchmarkSeries;
 const now=Date.parse('2026-01-06T10:00:00Z');
 await service.collect(now);
 const ayar=JSON.parse(db.get('gold-funds:ayar'));
 const tala=JSON.parse(db.get('gold-funds:tala'));
 assert.equal(ayar.benchmarkRef,tala.benchmarkRef);
 assert.equal(ayar.benchmark,undefined);
 assert.equal(service.compare(['ayar','tala'],20,'gold18').benchmarkSeries[0].close,goldClose);
 assert.deepEqual(service.compare(['ayar'],20,'coin').benchmarkSeries,before);
 await service.collect(now);
 const count=()=>sql.prepare("SELECT count(*) n FROM settings WHERE key LIKE 'gold-funds:benchmark:%'").get().n;
 assert.equal(count(),1);
 goldClose++;
 await service.collect(now);
 assert.equal(count(),2);
 assert.equal(JSON.parse(db.get('gold-funds:benchmark:'+ayar.benchmarkRef)).rows[0].close,goldClose-1);
});

test('live watch shape keeps exact commodity identity and ignores misleading issuer name',()=>{
 const funds=[{symbol:'طلا',slug:'tala',instrument:'46700660505281786',name:'صندوق طلای لوتوس پارسیان'}];
 const watch={marketwatch:[
  {lva:'طلا',lvc:'صندوق س. كالاي پارسيان',cGrValCot:'QS',insCode:'46700660505281786',
   insID:'IRTKLOTF0001',dEven:0,qtc:8773496412438,qTotCap:0,pcl:179553,pc:1405},
  {lva:'طلا',cGrValCot:'1',insCode:'32345678901234567'},
 ]};
 const [fund]=market.exchangeWatch(watch,funds);
 assert.equal(fund.instrument,funds[0].instrument);
 assert.equal(fund.name,funds[0].name);
 assert.equal(fund.tradedValueToman,877349641243.8);
 assert.deepEqual(market.exchangeWatch(watch,[{...fund,instrument:'12345678901234567'}]),[]);
});

const ayar='34144395039913458';
const now=Date.parse('2026-12-10T12:00:00Z');
const daily={dEven:20261210,hEven:152958,insCode:ayar,yClose:false,pClosing:700002,zTotTran:25,qTotCap:5_000_000_000};
const quotePayload=row=>({closingPriceInfo:{...row,finalLastDate:row.dEven}});
function navPage(url){
 const chart={fund:[{t:Date.parse('2026-12-10T10:00:00Z')/1000,p:70000}]};
 return Buffer.from(`<link rel="canonical" href="${url}"><script id="fdChartData" type="application/json">${JSON.stringify(chart)}</script>
 <dt>NAV ابطال هر واحد</dt><dd><b>۷۱٬۰۰۰</b><small>تومان · ۱۹ آذر ۱۵:۲۰</small></dd>`);
}

test('cold start covers 35 verified quotes and NAVs independently of Codal',t=>{
 const {service}=serviceFixture(t);
 const result=service.list(now);
 assert.equal(result.items.length,35);
 assert.equal(new Set(result.items.map(fund=>fund.instrument)).size,35);
 assert.deepEqual(result.coverage,{
  market:{current:0,last:35,unavailable:0},nav:{current:0,last:35,unavailable:0},
  codal:{current:0,last:2,unavailable:33},
 });
 assert.equal(result.items.find(fund=>fund.slug==='tala').closeToman,17955.3);
 assert.equal(service.paperQuote('ayar',now),null);
 assert.equal(result.rotation.eligibleCount,0);
});

test('separate dated feeds survive partial outages and old prices cannot overwrite the newest market observation',async t=>{
 t.mock.method(Date,"now",()=>now);

 const {service,db}=serviceFixture(t);
 const fund=service.catalogue().items.find(item=>item.slug==='ayar');
 service.fetchExchange=async endpoint=>endpoint===market.quoteUrl(ayar)?quotePayload(daily):{closingPriceDaily:[daily]};
 service.fetchBuffer=async url=>navPage(url);
 await service.collectFund(fund,'2026-12-10',now);
 let row=service.list(now).items.find(item=>item.slug==='ayar');
 assert.equal(row.closeToman,70000.2);
 assert.equal(row.tradedValueToman,500_000_000);
 assert.equal(row.marketAt,'2026-12-10T11:59:58.000Z');
 assert.equal(row.feeds.market.status,'current');
 assert.equal(row.feeds.nav.status,'current');
 assert.equal(row.feeds.codal.status,'last');
 assert.equal(row.nav.valueToman,71000);
 assert.equal(service.list(now).rotation.entry[0].slug,'ayar');
 const cached=JSON.parse(db.get('gold-funds:ayar'));
 service.fetchExchange=async()=>quotePayload({...daily,hEven:152900,pClosing:123456});
 service.fetchBuffer=async url=>navPage(url.replace('ayar','tala'));
 await service.collectFund(fund,'2026-12-10',now+60000);
 row=service.list(now+60000).items.find(item=>item.slug==='ayar');
 assert.equal(row.closeToman,70000.2);
 assert.equal(row.nav.valueToman,71000);
 assert.equal(JSON.parse(db.get('gold-funds:ayar')).quoteCheckedAt,cached.quoteCheckedAt);
 assert.equal(service.latestMarketQuote('ayar',now+60000).marketAt,'2026-12-10T11:59:58.000Z');
});

test('paper only uses a single on-demand source call with separate observation and retrieval expiry',async t=>{
 const {service}=serviceFixture(t);
 t.mock.method(Date,'now',()=>now);
 let calls=0, finish;
 service.fetchExchange=async url=>{
  calls++;
  assert.equal(url,market.quoteUrl(ayar));
  return new Promise(resolve=>{finish=resolve;});
 };
 const first=service.refreshPaperQuote('ayar');
 const second=service.refreshPaperQuote('ayar');
 assert.equal(first,second);
 finish(quotePayload(daily));
 await first;
 await service.refreshPaperQuote('ayar');
 await service.refreshPaperQuote('unknown');
 assert.equal(calls,1);
 assert.deepEqual(service.paperQuote('ayar'),{instrument:ayar,priceRial:'700002',source:'TSETMC',sourceUrl:market.quoteUrl(ayar),
  observedAt:'2026-12-10T11:59:58.000Z',retrievedAt:'2026-12-10T12:00:00.000Z'});
 assert.equal(service.paperQuote('ayar',now+90_001),null);
 const stale={...daily,hEven:152700};
 service.fetchExchange=async()=>quotePayload(stale);
 service.paperQuotes.delete('ayar');
 await service.refreshPaperQuote('ayar');
 assert.equal(service.paperQuote('ayar'),null);
 assert.throws(()=>market.exchangeQuote(quotePayload({...daily,hEven:153001}),'2026-12-10',{code:ayar,now}),/NO_TSETMC/);
 assert.throws(()=>market.exchangeQuote(quotePayload({...daily,zTotTran:0}),'2026-12-10',{code:ayar,now}),/NO_TSETMC/);
});
