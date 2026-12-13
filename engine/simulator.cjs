// Isolated paper accounts: gold settles in USD cents; dollars settle in whole IRR.
// Legacy *_cents columns mean currency minor units. No floating point books a trade.
const {randomUUID,createHash}=require('node:crypto');
const {reservations}=require('./paper-reservations.cjs');
const SCALE=10n**21n,OUNCE=311034768n*10n**14n,MAX_CASH=100_000_000_000n;
const products=[
 {id:'fine',name:'طلای خالص ۲۴ عیار',fineness:1000000,label:'خلوص ۱۰۰۰'},
 {id:'bar9999',name:'شمش ۹۹۹٫۹',fineness:999900,label:'خلوص ۹۹۹٫۹'},
 {id:'bar995',name:'شمش ۹۹۵',fineness:995000,label:'خلوص ۹۹۵'},
 {id:'gold18',name:'طلای ۱۸ عیار',fineness:750000,label:'خلوص ۷۵۰'},
 {id:'gold705',name:'طلای مظنه',fineness:705000,label:'خلوص ۷۰۵'},
];
const units=[{id:'ounce',name:'اونس تروا',grams:'31.1034768',factor:311034768n},{id:'gram',name:'گرم',grams:'1',factor:10000000n},{id:'mithqal',name:'مثقال صیرفی',grams:'4.6083',factor:46083000n},{id:'kilogram',name:'کیلوگرم',grams:'1000',factor:10000000000n}];
class SimulationError extends Error{constructor(code,status=400){super(code);this.code=code;this.status=status;}}
const fail=(code,status)=>{throw new SimulationError(code,status);};
const hash=v=>createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))))).digest('hex');
function decimal(v,places,max){if(typeof v!=='string'||!new RegExp('^(0|[1-9]\\d{0,14})'+(places?'(\\.\\d{1,'+places+'})?':'')+'$').test(v))fail('INVALID_DECIMAL');const [a,b='']=v.split('.'),n=BigInt(a)*10n**BigInt(places)+BigInt(b.padEnd(places,'0'));if(n<=0n||max!==undefined&&n>max)fail('INVALID_AMOUNT');return n;}
function fixed(n,places=2){n=BigInt(n);const sign=n<0n?'-':'';if(n<0n)n=-n;const s=n.toString().padStart(places+1,'0');return sign+(places?s.slice(0,-places)+'.'+s.slice(-places):s);}
function ratio(n,d,places=8){return fixed(BigInt(n)*10n**BigInt(places)/BigInt(d),places);}
const ceil=(n,d)=>(n+d-1n)/d;
function spotMicros(value){if(typeof value!=='number'||!Number.isFinite(value)||value<=0||value>1e8)fail('QUOTE_UNAVAILABLE',409);return decimal(value.toFixed(6),6);}
function price(atoms,spot,side,feeBps,spreadBps,asset='gold'){
 const numerator=BigInt(atoms)*BigInt(spot)*BigInt(side==='buy'?10000+spreadBps:10000-spreadBps),denominator=(asset==='usd'?100000000n*1000000n:OUNCE*10000n)*10000n;
 const gross=side==='buy'?ceil(numerator,denominator):numerator/denominator,fee=ceil(gross*BigInt(feeBps),10000n);
 return {gross,fee,cash:side==='buy'?gross+fee:gross-fee};
}
function quoteState(cached,now=Date.now(),asset='gold'){
 const q=cached?.quote,age=now-Date.parse(q?.observedAt),retrievalAge=now-Date.parse(q?.retrievedAt);
 const reason=!q||!Number.isFinite(q.value)||q.value<=0||q.value>1e8?'QUOTE_UNAVAILABLE':cached.error?'QUOTE_FETCH_FAILED':q.timePrecision!=='second'?'QUOTE_TIME_PRECISION':!Number.isFinite(age)||!Number.isFinite(retrievalAge)||age<0||retrievalAge<0||age>300000||retrievalAge>90000?'QUOTE_STALE':null;
 // Only legacy TGJU cache entries omit the provider metadata.
 const source=q?.source??'TGJU';
 const sourceUrl=q?.sourceUrl??(source==='TGJU'?'https://www.tgju.org/profile/'+(asset==='usd'?'price_dollar_rl':'ons'):null);
 return {status:reason?'unavailable':'ready',reason,executable:!reason,value:q&&Number.isFinite(q.value)&&q.value>0&&q.value<=1e8?q.value:null,observedAt:q?.observedAt??null,retrievedAt:q?.retrievedAt??null,sourceDate:q?.sourceDate??null,source,sourceUrl,unit:asset==='usd'?'IRR / USD':'USD / fine troy ounce',currency:asset==='usd'?'IRR':'USD',maxObservationAgeSeconds:300,maxRetrievalAgeSeconds:90,...(asset==='usd'?{sourceValue:q?.sourceValue??null,sourceUnit:q?.sourceUnit??'IRR',conversionFactor:q?.conversionFactor??1}:{})};
}
// MarketsService caches free-market dollar quotes in toman for both providers.
function rialQuote(cached){const q=cached?.quote;if(!q)return cached;return {...cached,quote:{...q,value:typeof q.value==='number'?Number((q.value*10).toFixed(6)):null,sourceValue:q.value,sourceUnit:'IRT',conversionFactor:10}};}
const catalogue=(asset='gold')=>asset==='usd'?{asset,products:[{id:'usd',name:'دلار آمریکا',label:'دلار آزاد'}],units:[{id:'dollar',name:'دلار'}],currency:'IRR',moneyPrecision:0,quantityPrecision:8,weightPolicy:'USD quantity is held independently; cash, cost basis, fees and profit are whole Iranian rials. One toman = 10 rials. No automatic transfer or sum with the gold USD wallet.',sources:[{name:'TGJU — free-market dollar',url:'https://www.tgju.org/profile/price_dollar_rl'}]}:({asset,products,units:units.map(({factor,...u})=>u),currency:'USD',moneyPrecision:2,quantityPrecision:8,weightPolicy:'Fine grams = gross weight × fineness. Mithqal is a weight; selecting it does not change the selected fineness. Iranian raw gold premiums, workmanship and taxes are not part of this USD spot simulation.',sources:[{name:'LBMA — troy ounce and fineness',url:'https://www.lbma.org.uk/publications/the-otc-guide/conversion-table'},{name:'TGJU — mithqal definition',url:'https://www.tgju.org/gold-chart'}]});
function limits(body){for(const key of ['feeBps','spreadBps'])if(!Number.isInteger(body[key])||body[key]<0||body[key]>500)fail('INVALID_COSTS');}
function client(v){if(typeof v!=='string'||! /^[a-zA-Z0-9_-]{16,80}$/.test(v))fail('INVALID_CLIENT_ID');return v;}
function fields(body,allowed){if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!allowed.includes(k)))fail('INVALID_FIELDS');}
class Simulator{
 constructor(db,asset='gold'){if(!['gold','usd'].includes(asset))fail('INVALID_ASSET');this.db=db;this.asset=asset;this.usd=asset==='usd';this.precision=this.usd?0:2;this.currency=this.usd?'IRR':'USD';this.maxCash=this.usd?1000000000000000n:MAX_CASH;}
 money(n){return fixed(n,this.precision);}
 quote(cached,now){return quoteState(cached,now,this.asset);}
 price(atoms,spot,side,fee,spread){return price(atoms,spot,side,fee,spread,this.asset);}
 wallet(user){return this.db.prepare('SELECT * FROM sim_wallets WHERE user_id=? AND asset=?').get(user,this.asset)||null;}
 requireWallet(user){const w=this.wallet(user);if(!w)fail('WALLET_NOT_FOUND',404);return w;}
 create(user,body,now=new Date().toISOString()){
  fields(body,['initialCash','feeBps','spreadBps','clientId']);limits(body);client(body.clientId);const amount=decimal(body.initialCash,this.precision,this.maxCash);
  return this.db.transaction(()=>{const old=this.wallet(user);if(old){const e=this.db.prepare('SELECT request_hash FROM sim_events WHERE wallet_id=? AND client_id=?').get(old.id,body.clientId);if(e?.request_hash===hash(body))return old;fail('WALLET_EXISTS',409);}
   const id=randomUUID();this.db.prepare('INSERT INTO sim_wallets(id,user_id,asset,currency,cash_cents,deposits_cents,withdrawals_cents,fee_bps,spread_bps,created_at) VALUES(?,?,?,?,?,?,\'0\',?,?,?)').run(id,user,this.asset,this.currency,String(amount),String(amount),body.feeBps,body.spreadBps,now);
   this.db.prepare('INSERT INTO sim_events(wallet_id,kind,client_id,request_hash,created_at,payload) VALUES(?,\'deposit\',?,?,?,?)').run(id,body.clientId,hash(body),now,JSON.stringify({amountCents:String(amount),amount:this.money(amount),initial:true}));return this.requireWallet(user);
  }).immediate();
 }
 positions(wallet){const map=new Map();for(const lot of this.db.prepare('SELECT * FROM sim_lots WHERE wallet_id=? ORDER BY id').all(wallet.id)){const a=map.get(lot.product_id)||{productId:lot.product_id,atoms:0n,cost:0n};a.atoms+=BigInt(lot.remaining_atoms);a.cost+=BigInt(lot.remaining_cost_cents);map.set(lot.product_id,a);}return [...map.values()].filter(p=>p.atoms>0n);}
 preview(user,body,cached,forecast=null,now=Date.now(),advice=null){
  fields(body,['side','productId','unit','quantity','all','targetDate']);if(!['buy','sell'].includes(body.side)||typeof body.all!=='undefined'&&typeof body.all!=='boolean'||body.all&&body.side!=='sell')fail('INVALID_ORDER');
  const wallet=this.requireWallet(user),product=(this.usd?[{id:'usd',fineness:1000000}]:products).find(p=>p.id===body.productId),unit=(this.usd?[{id:'dollar',factor:1n}]:units).find(u=>u.id===body.unit);if(!product||!unit)fail('INVALID_PRODUCT');const feed=this.quote(cached,now);if(!feed.executable)fail(feed.reason,409);
  const reserved=reservations(this.db,wallet.id,this.executionPolicy?.id),held=this.positions(wallet).find(p=>p.productId===product.id)?.atoms||0n;
  const atoms=this.executionPolicy?.atoms?BigInt(this.executionPolicy.atoms):body.all?held-(reserved.inventory.get(product.id)||0n):decimal(body.quantity,8,100000000000000n)*(this.usd?1n:unit.factor*BigInt(product.fineness));
  if(atoms<=0n)fail('INVALID_AMOUNT');if(body.side==='sell'&&atoms>held-(reserved.inventory.get(product.id)||0n))fail(this.usd?'INSUFFICIENT_ASSET':'INSUFFICIENT_GOLD',409);
  const feeBps=this.executionPolicy?.feeBps??wallet.fee_bps,spreadBps=this.executionPolicy?.spreadBps??wallet.spread_bps,spot=spotMicros(feed.value),cost=this.price(atoms,spot,body.side,feeBps,spreadBps);if(cost.gross<1n||cost.cash<=0n)fail('ORDER_TOO_SMALL');if(body.side==='buy'&&cost.cash>BigInt(wallet.cash_cents)-reserved.cash)fail('INSUFFICIENT_CASH',409);
  if(!this.executionPolicy&&this.db.prepare('SELECT COUNT(*) n FROM sim_quotes WHERE wallet_id=? AND created_at>?').get(wallet.id,new Date(now-60000).toISOString()).n>=30)fail('TOO_MANY_QUOTES',429);
  this.db.prepare('DELETE FROM sim_quotes WHERE filled_event IS NULL AND expires_at<?').run(new Date(now-86400000).toISOString());
  const createdAt=new Date(now).toISOString(),expiresAt=new Date(now+45000).toISOString(),id=randomUUID();
  const payload={id,side:body.side,productId:product.id,unit:unit.id,asset:this.asset,currency:this.currency,quantity:ratio(atoms,this.usd?100000000n:unit.factor*BigInt(product.fineness)*100000000n),all:!!body.all,fineAtoms:String(atoms),fineGrams:this.usd?null:ratio(atoms,SCALE,12),grossGrams:this.usd?null:ratio(atoms,BigInt(product.fineness)*10n**15n,12),spotMicros:String(spot),spotPrice:fixed(spot,6),...(this.usd?{spotIRR:fixed(spot,6)}:{spotUSD:fixed(spot,6)}),grossCents:String(cost.gross),feeCents:String(cost.fee),cashCents:String(cost.cash),gross:this.money(cost.gross),fee:this.money(cost.fee),total:this.money(cost.cash),feeBps,spreadBps,walletRevision:wallet.revision,feed,forecast,...(advice?{advice}:{}),createdAt,expiresAt};
  this.db.prepare('INSERT INTO sim_quotes(id,wallet_id,payload,created_at,expires_at) VALUES(?,?,?,?,?)').run(id,wallet.id,JSON.stringify(payload),createdAt,expiresAt);return payload;
 }
 fill(user,body,cached,now=Date.now()){
  fields(body,['quoteId','clientId']);client(body.clientId);if(typeof body.quoteId!=='string'||body.quoteId.length>80)fail('INVALID_ORDER');
  return this.db.transaction(()=>{const wallet=this.requireWallet(user),old=this.db.prepare('SELECT * FROM sim_events WHERE wallet_id=? AND client_id=?').get(wallet.id,body.clientId);if(old){if(old.request_hash!==hash(body))fail('IDEMPOTENCY_CONFLICT',409);return this.event(old);}
   const stored=this.db.prepare('SELECT * FROM sim_quotes WHERE id=? AND wallet_id=?').get(body.quoteId,wallet.id);if(!stored)fail('QUOTE_NOT_FOUND',404);if(stored.filled_event)return this.event(this.db.prepare('SELECT * FROM sim_events WHERE id=?').get(stored.filled_event));
   if(Date.parse(stored.expires_at)<=now)fail('QUOTE_EXPIRED',409);const feed=this.quote(cached,now);if(!feed.executable)fail(feed.reason,409);const q=JSON.parse(stored.payload);if(q.walletRevision!==wallet.revision)fail('WALLET_CHANGED',409);
   if(spotMicros(feed.value)!==BigInt(q.spotMicros))fail('PRICE_CHANGED',409);
   const atoms=BigInt(q.fineAtoms),cash=BigInt(q.cashCents),reserved=reservations(this.db,wallet.id,this.executionPolicy?.id);if(q.side==='sell'){const available=(this.positions(wallet).find(p=>p.productId===q.productId)?.atoms||0n)-(reserved.inventory.get(q.productId)||0n);if(atoms>available)fail(this.usd?'INSUFFICIENT_ASSET':'INSUFFICIENT_GOLD',409);}let realized=0n,allocations=[];
   if(q.side==='buy'){if(BigInt(wallet.cash_cents)-reserved.cash<cash)fail('INSUFFICIENT_CASH',409);}else{
    let remaining=atoms;for(const lot of this.db.prepare('SELECT * FROM sim_lots WHERE wallet_id=? AND product_id=? ORDER BY id').all(wallet.id,q.productId)){const available=BigInt(lot.remaining_atoms);if(!available)continue;const taken=remaining<available?remaining:available,basis=taken===available?BigInt(lot.remaining_cost_cents):BigInt(lot.remaining_cost_cents)*taken/available;allocations.push({lotId:lot.id,buyEvent:lot.buy_event,atoms:String(taken),costCents:String(basis)});this.db.prepare('UPDATE sim_lots SET remaining_atoms=?,remaining_cost_cents=? WHERE id=?').run(String(available-taken),String(BigInt(lot.remaining_cost_cents)-basis),lot.id);realized-=basis;remaining-=taken;if(!remaining)break;}
    if(remaining)fail(this.usd?'INSUFFICIENT_ASSET':'INSUFFICIENT_GOLD',409);realized+=cash;
   }
   const createdAt=new Date(now).toISOString(),payload={...q,executionFeed:feed,filledAt:createdAt,realizedCents:String(realized),realizedPnl:this.money(realized),allocations},insert=this.db.prepare('INSERT INTO sim_events(wallet_id,kind,client_id,request_hash,created_at,payload) VALUES(?,?,?,?,?,?)').run(wallet.id,q.side,body.clientId,hash(body),createdAt,JSON.stringify(payload)),id=Number(insert.lastInsertRowid);
   if(q.side==='buy')this.db.prepare('INSERT INTO sim_lots(wallet_id,product_id,buy_event,remaining_atoms,remaining_cost_cents) VALUES(?,?,?,?,?)').run(wallet.id,q.productId,id,String(atoms),String(cash));
   this.db.prepare('UPDATE sim_wallets SET cash_cents=?,realized_cents=?,revision=revision+1 WHERE id=?').run(String(BigInt(wallet.cash_cents)+(q.side==='buy'?-cash:cash)),String(BigInt(wallet.realized_cents)+realized),wallet.id);
   this.db.prepare('UPDATE sim_quotes SET filled_event=? WHERE id=?').run(id,q.id);return this.event(this.db.prepare('SELECT * FROM sim_events WHERE id=?').get(id));
  }).immediate();
 }
 funds(user,body,now=new Date().toISOString()){
  fields(body,['kind','amount','clientId']);client(body.clientId);if(!['deposit','withdraw'].includes(body.kind))fail('INVALID_ORDER');const amount=decimal(body.amount,this.precision,this.maxCash);
  return this.db.transaction(()=>{const wallet=this.requireWallet(user),old=this.db.prepare('SELECT * FROM sim_events WHERE wallet_id=? AND client_id=?').get(wallet.id,body.clientId);if(old){if(old.request_hash!==hash(body))fail('IDEMPOTENCY_CONFLICT',409);return this.event(old);}const cash=BigInt(wallet.cash_cents)+(body.kind==='deposit'?amount:-amount);if(cash<reservations(this.db,wallet.id).cash)fail('INSUFFICIENT_CASH',409);if(body.kind==='deposit'&&cash>this.maxCash)fail('BALANCE_LIMIT');
   const column=body.kind==='deposit'?'deposits_cents':'withdrawals_cents';this.db.prepare('UPDATE sim_wallets SET cash_cents=?,'+column+'=?,revision=revision+1 WHERE id=?').run(String(cash),String(BigInt(wallet[column])+amount),wallet.id);const r=this.db.prepare('INSERT INTO sim_events(wallet_id,kind,client_id,request_hash,created_at,payload) VALUES(?,?,?,?,?,?)').run(wallet.id,body.kind,body.clientId,hash(body),now,JSON.stringify({amountCents:String(amount),amount:this.money(amount)}));return this.event(this.db.prepare('SELECT * FROM sim_events WHERE id=?').get(r.lastInsertRowid));
  }).immediate();
 }
 configure(user,body){fields(body,['feeBps','spreadBps','revision']);limits(body);if(!Number.isInteger(body.revision))fail('INVALID_ORDER');const wallet=this.requireWallet(user);const result=this.db.prepare('UPDATE sim_wallets SET fee_bps=?,spread_bps=?,revision=revision+1 WHERE id=? AND revision=?').run(body.feeBps,body.spreadBps,wallet.id,body.revision);if(!result.changes)fail('WALLET_CHANGED',409);return this.requireWallet(user);}
 event(row){const payload=JSON.parse(row.payload);return {...payload,...(payload.id?{quoteId:payload.id}:{}),id:row.id,kind:row.kind,createdAt:row.created_at};}
 portfolio(user,cached,now=Date.now()){
  const w=this.wallet(user),feed=this.quote(cached,now);if(!w)return {wallet:null,positions:[],feed};const valid=typeof feed.value==='number'&&Number.isFinite(feed.value)&&feed.value>0,spot=valid?spotMicros(feed.value):null;
  const reserved=reservations(this.db,w.id), holdings=this.positions(w);
  const positions=holdings.map(p=>{const locked=reserved.inventory.get(p.productId)||0n,available=p.atoms-locked,product=products.find(v=>v.id===p.productId),market=spot!==null?p.atoms*spot/(this.usd?100000000n*1000000n:OUNCE*10000n):null,liquidation=spot!==null?this.price(p.atoms,spot,'sell',w.fee_bps,w.spread_bps).cash:null;return {productId:p.productId,reservedAtoms:String(locked),availableAtoms:String(available),availableQuantity:this.usd?ratio(available,100000000n):null,availableFineGrams:this.usd?null:ratio(available,SCALE,12),fineAtoms:String(p.atoms),quantity:this.usd?ratio(p.atoms,100000000n):null,fineGrams:this.usd?null:ratio(p.atoms,SCALE,12),grossGrams:this.usd?null:ratio(p.atoms,BigInt(product.fineness)*10n**15n,12),fineOunces:this.usd?null:ratio(p.atoms,OUNCE,12),costBasis:this.money(p.cost),marketValue:market===null?null:this.money(market),liquidationValue:liquidation===null?null:this.money(liquidation),unrealizedPnl:market===null?null:this.money(market-p.cost),averagePrice:fixed(p.cost*(this.usd?100000000n*1000000n:OUNCE*10000n)/p.atoms,6)};});
  const cash=BigInt(w.cash_cents),basis=holdings.reduce((a,p)=>a+p.cost,0n),marketValue=spot===null&&positions.length?null:positions.reduce((a,p)=>a+decimalZero(p.marketValue),0n),equity=marketValue===null?null:cash+marketValue,pnl=equity===null?null:equity+BigInt(w.withdrawals_cents)-BigInt(w.deposits_cents);
  return {wallet:{id:w.id,asset:this.asset,moneyPrecision:this.precision,currency:w.currency,revision:w.revision,feeBps:w.fee_bps,spreadBps:w.spread_bps,createdAt:w.created_at,cash:this.money(cash),reservedCash:this.money(reserved.cash),availableCash:this.money(cash>reserved.cash?cash-reserved.cash:0n),deposits:this.money(w.deposits_cents),withdrawals:this.money(w.withdrawals_cents),realizedPnl:this.money(w.realized_cents),costBasis:this.money(basis),marketValue:marketValue===null?null:this.money(marketValue),equity:equity===null?null:this.money(equity),unrealizedPnl:marketValue===null?null:this.money(marketValue-basis),totalPnl:pnl===null?null:this.money(pnl),returnPct:pnl===null?null:Number(pnl)*100/Number(w.deposits_cents),valuationStatus:!positions.length?'cash_only':feed.executable?'live':valid?'stale':'unavailable',valuationObservedAt:positions.length?feed.observedAt:null},positions,feed};
 }
 mark(user,cached,now=Date.now()){
  const p=this.portfolio(user,cached,now);if(!p.wallet||p.positions.length&&!p.feed.executable)return;const at=new Date(now).toISOString(),bucket=new Date(Math.floor(now/300000)*300000).toISOString();this.db.prepare('INSERT OR IGNORE INTO sim_marks(wallet_id,bucket,revision,created_at,payload) VALUES(?,?,?,?,?)').run(p.wallet.id,bucket,p.wallet.revision,at,JSON.stringify({equity:p.wallet.equity,totalPnl:p.wallet.totalPnl,realizedPnl:p.wallet.realizedPnl,deposits:p.wallet.deposits,withdrawals:p.wallet.withdrawals,observedAt:p.feed.observedAt,source:p.feed.source}));
 }
 settle(row,actual,snapshotId,settledAt){
  const trade=this.event(row),prediction=trade.forecast;if(!prediction||!Number.isFinite(actual)||actual<=0)return null;
  const predicted=prediction.price,baseline=prediction.originPrice??prediction.originGold,sign=v=>Math.abs(v)<1e-8?0:Math.sign(v),actualSpot=spotMicros(actual),forecastSpot=spotMicros(predicted),atoms=BigInt(trade.fineAtoms),future=(spot)=>this.price(atoms,spot,'sell',trade.feeBps,trade.spreadBps).cash;
  const outcome=(spot)=>trade.side==='buy'?future(spot)-BigInt(trade.cashCents):BigInt(trade.cashCents)-future(spot);
  const payload={targetDate:prediction.targetDate,actual,actualSnapshotId:snapshotId,currency:this.currency,asset:this.asset,actualSource:this.usd?'published_model_usd_close':'published_model_gold_close',priceErrorPct:100*(predicted-actual)/actual,absoluteErrorPct:100*Math.abs(predicted-actual)/actual,directionCorrect:Number.isFinite(baseline)&&baseline>0?sign(predicted-baseline)===sign(actual-baseline):null,expectedScenarioPnl:this.money(outcome(forecastSpot)),actualScenarioPnl:this.money(outcome(actualSpot)),scenario:trade.side==='buy'?'hold_to_target_net_of_assumed_exit_costs':'sell_advantage_vs_hold',forecastIssueId:prediction.issueId};
  this.db.prepare('INSERT OR IGNORE INTO sim_evaluations(event_id,settled_at,payload) VALUES(?,?,?)').run(row.id,settledAt,JSON.stringify(payload));return payload;
 }
}
function decimalZero(v){return v===null?0n:BigInt(String(v).replace('.',''));}
module.exports={rialQuote,Simulator,SimulationError,products,units,catalogue,quoteState,price,spotMicros,decimal,fixed,ratio,SCALE,OUNCE};
