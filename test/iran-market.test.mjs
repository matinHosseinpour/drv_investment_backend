import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),archives=require('../engine/market-archive.cjs'),source=require('../engine/iran-market-sources.cjs'),access=require('../engine/access.cjs');
test('archive supplements preserve real pre-2000 warm-up, stored prices and explicit missing Iran-gold years',()=>{
 const d=archives.merge('usd',{rows:[{date:'2026-12-03',close:12345,source:'stored'}],retrievedAt:'2026-12-05T12:00:00Z'});
 assert.ok(d.rows[0].date<'2000-01-01');assert.equal(d.coverage.first,'2000-01-01');assert.equal(d.rows.find(r=>r.date==='2026-12-03').close,12345);assert.ok(d.rows.find(r=>r.date==='2026-12-04').close>0);
 const gold=archives.merge('gold18',null);assert.equal(gold.coverage.first,'2008-01-21');assert.equal(gold.coverage.missingBefore.from,'2000-01-01');assert.equal(gold.rows[0].ohlcValid,false);assert.ok(gold.archiveSources.every(s=>!('rows'in s)));
});
test('Alanchand enforces correct instrument, Tehran dates, positive prices and source timestamps',()=>{
 const now=Date.parse('2026-12-05T14:00:00Z'),time=Date.parse('2026-12-05T13:35:08Z')/1000,html='<h1>دلار آمریکا</h1> تومان const fullPriceData = '+JSON.stringify([{timestamp:time,price:298100}])+';';
 const q=source.alanchandQuote(html,now,'usd');assert.equal(q.sourceDate,'2026-12-05');assert.equal(q.observedAt,'2026-12-05T13:35:08.000Z');assert.equal(q.value,298100);assert.equal(q.source,'Alanchand');assert.throws(()=>source.alanchandQuote(html,now,'usd_istanbul'));
 const p=source.alanchandRows([{timestamp:time,price:0},{timestamp:time+86400,price:10},{timestamp:time,price:300000}],now);assert.equal(p.rows.length,1);assert.equal(p.rejected,2);assert.equal(p.rows[0].ohlcValid,false);
});
test('new gold forecasts, Istanbul and implied-dirham resources do not broaden existing custom grants',()=>{
 const old={role:'custom',access:{permissions:['gold18.chart.read','usd.chart.read']}};for(const id of ['gold18.forecast.read','gold18.factors.read','usd_istanbul.chart.read','usd_aed.chart.read','aed.chart.read'])assert.equal(access.can(old,id),false);
 assert.ok(access.resources.find(r=>r.id==='gold18').primary);assert.equal(access.known.has('gold18.factors.write'),false);assert.equal(access.known.has('gold18.forecast.run'),false);assert.equal(access.can({role:'admin'},'usd_aed.chart.read'),true);
});
test('dirham-implied USD uses multiplication by 3.6725 once and never claims genuine USD candles',async()=>{
 const {MarketsService}=require('../dist/markets.js'),values=new Map([['market:aed:history',JSON.stringify({rows:[{date:'2026-12-03',close:80000,open:79000,high:81000,low:78000,ohlcValid:true}],retrievedAt:new Date().toISOString()})],['market:aed',JSON.stringify({quote:{value:81000,sourceDate:'2026-12-05',observedAt:'2026-12-05T13:00:00Z',retrievedAt:new Date().toISOString()}})]]),service=new MarketsService({get:k=>values.get(k),set:(k,v)=>values.set(k,v)}),env=process.env.NODE_ENV;process.env.NODE_ENV='test';
 try{const h=await service.history('usd_aed');assert.equal(h.asset.id,'usd_aed');assert.equal(h.rows[0].close,80000*3.6725);assert.equal(h.rows[0].ohlcValid,false);assert.equal(h.rows[0].open,undefined);assert.equal(service.cachedQuote('usd_aed').quote.value,81000*3.6725);assert.equal(service.cachedHistory('usd_aed').rows[0].derived,true);}finally{process.env.NODE_ENV=env;}
});
test('USD prices merge current market dates into the frozen model display without modifying training data',()=>{
 const today=require('../engine/live-origin.cjs').tehranDay();const {UsdModelsService}=require('../dist/usd-models.js'),data={asOfDate:'2026-12-03',usd:[{date:'2026-12-03',close:2940500}]},before=JSON.stringify(data),service=new UsdModelsService({}, {cachedHistory:()=>({rows:[{date:'2000-01-01',close:865},{date:'2026-12-04',close:302400}]}),cachedQuote:()=>({quote:{value:298100,sourceDate:today,observedAt:today+'T13:35:08Z'}})});service.dataset=()=>({snapshot:{id:'frozen'},data});const r=service.prices();assert.deepEqual(r.points.map(p=>[p.date,p.value]),[['2000-01-01',8650],['2026-12-03',2940500],['2026-12-04',3024000],[today,2981000]]);assert.equal(r.points.at(-1).provisional,true);assert.equal(r.modelAsOfDate,'2026-12-03');assert.equal(JSON.stringify(data),before);
});
test('USD model archive extension adds closed tails with one unit conversion, preserves internal native-session gaps and rejects current/future quotes',()=>{
 const {extendObserved}=require('../engine/usd-data.cjs'),data={usd:[{date:'2026-12-01',close:100},{date:'2026-12-03',close:200}],aed:[],sources:[],asOfDate:'2026-12-03'},before=JSON.stringify(data),sources={usd:{rows:[{date:'1999-12-31',close:10},{date:'2026-12-02',close:15},{date:'2026-12-03',close:999},{date:'2026-12-04',close:30},{date:'2026-12-05',close:50},{date:'2026-12-06',close:60}]}};
 const next=extendObserved(data,sources,'2026-12-05');assert.deepEqual(next.usd.map(r=>[r.date,r.close]),[['1999-12-31',100],['2026-12-01',100],['2026-12-03',200],['2026-12-04',300]]);assert.equal(next.asOfDate,'2026-12-04');assert.equal(JSON.stringify(data),before);assert.equal(extendObserved(next,sources,'2026-12-05'),next);
});

test('EUR, AED and implied USD inherit the native 2008 supplement without replacing TGJU or inventing 2000 quotes',()=>{
 for(const id of ['eur','aed']){const result=archives.merge(id,null),native=archives.archive().assets[id].rows[0];assert.equal(result.coverage.first,'2008-01-21');assert.equal(result.coverage.status,'partial');assert.ok(result.rows.length>5700);assert.equal(result.rows.find(r=>r.date===native.date).close,native.close);assert.equal(result.rows[0].ohlcValid,false);assert.equal(result.rows[0].source,'Alanchand');}
});
