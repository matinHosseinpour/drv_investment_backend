import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const assets=require('../engine/dashboard-assets.cjs'),pricing=require('../engine/dashboard-prices.cjs');
const admin={role:'admin'},only=(...permissions)=>({role:'user',access:{permissions}});
const day='2026-03-20',stamp=day+'T10:00:00.000Z',now=Date.parse(stamp)+20000;
const tick=(value,override={})=>({value,observedAt:stamp,retrievedAt:stamp,timePrecision:'second',sourceDate:day,...override});
const read=(id,inputs,who=admin)=>pricing.snapshot(who,assets.byId.get(id),key=>inputs[key],now);
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,a+' differs from '+b);

test('all card identifiers are distinct and scoped to underlying price and reference grants',()=>{
 assert.equal(assets.catalogue(admin).length,23);
 assert.equal(assets.byId.size,23);
 assert.deepEqual(assets.catalogue(only()),[]);
 const user=only('gold18.chart.read');
 assert.deepEqual(assets.catalogue(user).map(e=>e.id),['gold18','mithqal18']);
 const q=read('gold18',{gold18:tick(200),gold_world:tick(1900),usd:tick(100)},user);
 assert.equal(q.price,2000);assert.equal(q.premium,null);assert.equal(q.basis,null);assert.equal(q.inputs,undefined);
 assert.ok(!assets.catalogue(user)[0].showPremium);
 assert.ok(assets.catalogue(only('gold_funds.read'))[0].showPremium);
});
test('cash, stablecoin, crypto and gold preserve the source contract and convert once',()=>{
 const inputs={gold18:tick(150),mithqal:tick(700),usd:tick(100),usdt:tick(102),btc:tick(65000),btc_irr:tick(65000000),herat:tick(970),gold_world:tick(2*31.1034768)};
 for(const [id,value] of Object.entries({usd:1000,usdt:1020,btc:65000,btc_irr:65000000,herat:970,gold18:1500,mithqal18:1500*4.6083,mithqal:7000})){
  near(read(id,inputs).price,value);
 }
 near(read('usdt',inputs).premium,2);
 near(read('mithqal18',inputs).premium,0);
 near(read('mithqal',inputs).base,1000*2*4.6083*.705);
 assert.equal(read('usd',inputs).status,'fresh');
 assert.equal(read('usd',{usd:tick(200,{error:true})}).status,'stale');
 assert.equal(read('usd',{usd:tick(200,{observedAt:'bad'})}).price,null);
 assert.equal(read('usd',{usd:tick(200,{observedAt:new Date(now+5).toISOString()})}).price,null);
});
test('fund comparison never borrows a NAV from another day or substitutes a price for it',()=>{
 const ayar=tick(102000);
 near(read('ayar',{ayar,nav:tick(100000)}).premium,2);
 assert.equal(read('ayar',{ayar}).premium,null);
 const q=read('ayar',{ayar,nav:tick(100000,{observedAt:'2026-03-19T10:00:00Z',sourceDate:'2026-03-19'})});
 assert.equal(q.premium,null);assert.match(q.reason,/NAV/);
});
test('certificate board validates identity, currency, lot size, duplicate rows and the original feed time',()=>{
 const contracts=assets.cards.filter(c=>c.contract);
 assert.equal(contracts.length,7);
 const rows=contracts.map(c=>({ts:stamp,contract_code:c.contract,currency:'ریال',contract_size:c.size,last_price:10000,settlement_price:12500,last_trade_date:'1450/12/01'}));
 const board=pricing.certificateBoard({rows},now);
 assert.equal(Object.keys(board).length,7);
 for(const q of Object.values(board)){assert.equal(q.sourceDate,day);assert.equal(q.tradeDateVerified,false);}
 for(const bad of [[rows[0],rows[0]],[{...rows[0],currency:'تومان'}],[{...rows[0],contract_size:1}],[{...rows[0],carried_from:'invalid'}]]){
  assert.throws(()=>pricing.certificateBoard({rows:bad},now),/EMPTY_CDC/);
 }
 const metals={...board,usd:tick(100),gold_world:tick(31.1034768),silver_world:tick(31.1034768),copper_world:tick(10000),zinc_world:tick(3000),lead_world:tick(2000),rebar:tick(1200)};
 for(const [id,base] of Object.entries({gold_coin:7.3197,silver_bar:999.9,gold_bar:99.5,copper_cdc:10000,zinc_cdc:3000,lead_cdc:2000,rebar_cdc:12000})){
  const s=read(id,metals);near(s.base,base);near(s.change,-20);assert.equal(s.status,'board');assert.ok(s.approximate);
 }
});
test('historical comparisons use a same-day intersection and certificate archives retain units and gaps',()=>{
 const c=assets.byId.get('gold_bar');
 const raw={id:'ime-gold',mode:'source_history',unit:'toman / certificate',points:[{ts:Date.parse(day),day,price:200},{ts:now+1,day,price:300}]};
 assert.deepEqual(pricing.certificateHistory(c,raw,now).rows,[[day,2000]]);
 assert.throws(()=>pricing.certificateHistory(c,{...raw,unit:'IRR'},now));
 assert.throws(()=>pricing.certificateHistory(c,{...raw,id:'ime-silver'},now));
 assert.deepEqual(pricing.history(c,[[day,2000]],[[day,1300]],[['2026-03-19',200]]),[]);
 const point={ts:Date.parse(stamp),checkedAt:stamp,sourceUrl:assets.cdcUrl,unit:'toman / 0.001 coin',certificateFraction:.001,price:12};
 const coin={id:'ime-coin',unit:point.unit,mode:'observed',url:assets.cdcUrl,points:[point]};
 assert.deepEqual(pricing.certificateHistory(assets.byId.get('gold_coin'),coin,now).rows,[[stamp,120]]);
 assert.throws(()=>pricing.certificateHistory(assets.byId.get('gold_coin'),{...coin,points:[{...point,certificateFraction:1}]},now));
});
