// Read-only, deterministic paper-trading policy. Never fits models or books orders.
const {SimulationError,products,units,decimal,ratio,spotMicros}=require('./simulator.cjs');
const {tehranDay}=require('./live-origin.cjs');
const {reservations}=require('./paper-reservations.cjs');
const fail=code=>{throw new SimulationError(code);};
const validPrice=v=>typeof v==='number'&&Number.isFinite(v)&&v>0&&v<=1e8;
function advise(engine,user,body,cached,forecast,now=Date.now()){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['productId','unit','quantity','all','targetDate'].includes(k)))fail('INVALID_FIELDS');
 if(body.all!==undefined&&typeof body.all!=='boolean')fail('INVALID_ORDER');
 const product=(engine.usd?[{id:'usd',fineness:1000000}]:products).find(p=>p.id===body.productId),unit=(engine.usd?[{id:'dollar',factor:1n}]:units).find(u=>u.id===body.unit);
 if(!product||!unit)fail('INVALID_PRODUCT');
 const wallet=engine.requireWallet(user),position=engine.positions(wallet).find(p=>p.productId===product.id),reserved=reservations(engine.db,wallet.id),held=(position?.atoms||0n)-(reserved.inventory.get(product.id)||0n);
 const atoms=body.all?held:decimal(body.quantity,8,100000000000000n)*(engine.usd?1n:unit.factor*BigInt(product.fineness));
 if(atoms<=0n)fail('INVALID_AMOUNT');
 const feed=engine.quote(cached,now),base={schema:'paper_advice_1',policy:'historical_band_cost_gate_v1',asset:engine.asset,currency:engine.currency,moneyPrecision:engine.precision,generatedAt:new Date(now).toISOString(),walletRevision:wallet.revision,productId:product.id,unit:unit.id,quantity:ratio(atoms,engine.usd?100000000n:unit.factor*BigInt(product.fineness)*100000000n),all:!!body.all,feed,feeBps:wallet.fee_bps,spreadBps:wallet.spread_bps};
 const unavailable=reason=>({...base,status:'unavailable',action:'wait',reason,forecast:null,buy:null,holding:null});
 if(!feed.executable)return unavailable(feed.reason);
 const today=tehranDay(new Date(now)),age=now-Date.parse(forecast?.issuedAt);
 if(!forecast||forecast.targetDate!==body.targetDate||forecast.targetDate<=today||!/^\d{4}-\d{2}-\d{2}$/.test(forecast.originDate)||forecast.originDate>today||!Number.isFinite(age)||age<0||age>3*86400000||!validPrice(forecast.price))return unavailable('FORECAST_UNAVAILABLE');
 const buy=engine.price(atoms,spotMicros(feed.value),'buy',wallet.fee_bps,wallet.spread_bps),sell=engine.price(atoms,spotMicros(feed.value),'sell',wallet.fee_bps,wallet.spread_bps);
 if(buy.gross<1n||buy.cash<=0n||sell.cash<=0n)return unavailable('ORDER_TOO_SMALL');
 const band=Number.isInteger(forecast.calibrationSamples)&&forecast.calibrationSamples>=30&&validPrice(forecast.lower)&&validPrice(forecast.upper)&&forecast.lower<forecast.upper;
 const prices={central:forecast.price,lower:band?forecast.lower:null,upper:band?forecast.upper:null},proceeds={};
 for(const [key,value] of Object.entries(prices))proceeds[key]=value===null?null:engine.price(atoms,spotMicros(value),'sell',wallet.fee_bps,wallet.spread_bps).cash;
 const money=v=>v===null?null:engine.money(v),scenarios=baseline=>Object.fromEntries(Object.entries(proceeds).map(([k,v])=>[k,v===null?null:money(v-baseline)]));
 const buyAllowed=!body.all&&buy.cash<=BigInt(wallet.cash_cents)-reserved.cash,sellAllowed=held>=atoms;
 // Solve the rounded ledger's exact minimum future spot giving nonnegative net buy P&L.
 let lo=1n,hi=100000000000000n;
 if(engine.price(atoms,hi,'sell',wallet.fee_bps,wallet.spread_bps).cash<buy.cash)hi=null;
 else while(lo<hi){const mid=(lo+hi)/2n;if(engine.price(atoms,mid,'sell',wallet.fee_bps,wallet.spread_bps).cash>=buy.cash)hi=mid;else lo=mid+1n;}
 const breakEven=hi===null?null:Number(lo)/1e6;
 const low=band?(proceeds.lower<proceeds.central?proceeds.lower:proceeds.central):null,high=band?(proceeds.upper>proceeds.central?proceeds.upper:proceeds.central):null;
 let action='wait',reason='BAND_CROSSES_THRESHOLD';
 if(!band)reason='INSUFFICIENT_INTERVAL';
 else if(sellAllowed&&high<sell.cash){action='sell';reason='HOLD_UPPER_BELOW_SELL_NOW';}
 else if(buyAllowed&&low>buy.cash){action='buy';reason='BUY_LOWER_COVERS_COSTS';}
 else if(sellAllowed&&low>sell.cash){action='hold';reason='HOLD_LOWER_ABOVE_SELL_NOW';}
 else if(low>buy.cash&&!buyAllowed)reason=body.all?'SELL_ALL_SELECTION':'INSUFFICIENT_CASH';
 else if(high<sell.cash&&!sellAllowed)reason='INSUFFICIENT_POSITION';
 let basis=0n,remaining=atoms;
 if(sellAllowed)for(const lot of engine.db.prepare('SELECT remaining_atoms,remaining_cost_cents FROM sim_lots WHERE wallet_id=? AND product_id=? ORDER BY id').all(wallet.id,product.id)){const n=BigInt(lot.remaining_atoms),take=remaining<n?remaining:n;if(!n)continue;basis+=take===n?BigInt(lot.remaining_cost_cents):BigInt(lot.remaining_cost_cents)*take/n;remaining-=take;if(!remaining)break;}
 return {...base,status:band?'ready':'partial',action,reason,forecast:{issueId:forecast.issueId,modelId:forecast.modelId,issuedAt:forecast.issuedAt,originDate:forecast.originDate,sourceAsOfDate:forecast.sourceAsOfDate,targetDate:forecast.targetDate,price:forecast.price,lower:prices.lower,upper:prices.upper,calibrationSamples:forecast.calibrationSamples??0},buy:{available:buyAllowed,reason:body.all?'SELL_ALL_SELECTION':buyAllowed?null:'INSUFFICIENT_CASH',cost:money(buy.cash),breakEvenPrice:breakEven,breakEvenMovePct:breakEven===null?null:100*(breakEven/feed.value-1),netPnl:scenarios(buy.cash),netReturnPct:Object.fromEntries(Object.entries(proceeds).map(([k,v])=>[k,v===null?null:100*Number(v-buy.cash)/Number(buy.cash)]))},holding:{available:sellAllowed,reason:sellAllowed?null:'INSUFFICIENT_POSITION',sellNow:money(sell.cash),realizedPnlIfSold:sellAllowed?money(sell.cash-basis):null,holdAdvantage:scenarios(sell.cash)},assumptions:{futureCashInterest:0,costs:'Current wallet fees and per-side spread on entry/exit; exact cents or whole IRR rounding.',range:'Published historical q10-q90 error scenarios, not a probability of profit or a guaranteed loss bound.',scope:'Selected quantity and product only; no short selling, automatic order, currency mixing or allocation optimization.'}};
}
module.exports={advise};
