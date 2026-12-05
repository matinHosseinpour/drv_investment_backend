// European options on Iranian gold ETF units. All monetary inputs are IRR/unit.
// Scenario calculations only; no order routing or assumed contract specifications.
const DAY=86400000;
const sources=[
 {name:'Options Industry Council · Black–Scholes and model limitations',url:'https://www.optionseducation.org/advancedconcepts/black-scholes-formula'},
 {name:'Options Industry Council · Greeks',url:'https://www.optionseducation.org/advancedconcepts/volatility-the-greeks'},
 {name:'بورس کالا · تابلوی اختیار معامله',url:'https://www.ime.co.ir/optionboard.html'},
 {name:'کالاخبر · اندازهٔ متفاوت قرارداد صندوق جواهر، اطلاعیه 1403',url:'https://www.imereport.ir/news/90839/راه-اندازی-نخستین-قرارداد-اختیار-معامله-صندوق-طلای-مبتنی-بر-شمش'},
];
const fail=()=>{throw Error('INVALID_OPTION_INPUT');};
function finite(v,min,max){if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max)fail();return v;}
function fields(v,keys){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))fail();}
function day(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)fail();return v;}
function cdf(x){if(x===0)return .5;const t=1/(1+.2316419*Math.abs(x)),d=Math.exp(-x*x/2)/Math.sqrt(2*Math.PI),p=1-d*t*(.319381530+t*(-.356563782+t*(1.781477937+t*(-1.821255978+t*1.330274429))));return x>0?p:1-p;}
const density=x=>Math.exp(-x*x/2)/Math.sqrt(2*Math.PI);
function bsm({type,spot,strike,days,rate,dividend,volatility}){
 const t=days/365,ds=Math.exp(-dividend*t),dk=Math.exp(-rate*t),s=spot*ds,k=strike*dk,call=type==='call';
 const lower=Math.max(call?s-k:k-s,0),upper=call?s:k;
 if(!t||!volatility){const itm=call?s>k:s<k;return {price:lower,bounds:{lower,upper},delta:s===k?null:itm?(call?ds:-ds):0,gamma:s===k?null:0,vega:null,thetaPerDay:null,rho:null};}
 const root=Math.sqrt(t),d1=(Math.log(spot/strike)+(rate-dividend+volatility*volatility/2)*t)/(volatility*root),d2=d1-volatility*root,n=density(d1),price=call?s*cdf(d1)-k*cdf(d2):k*cdf(-d2)-s*cdf(-d1),theta=call?-s*n*volatility/(2*root)-rate*k*cdf(d2)+dividend*s*cdf(d1):-s*n*volatility/(2*root)+rate*k*cdf(-d2)-dividend*s*cdf(-d1);
 return {price:Math.max(lower,Math.min(upper,price)),bounds:{lower,upper},delta:call?ds*cdf(d1):ds*(cdf(d1)-1),gamma:ds*n/(spot*volatility*root),vega:s*n*root/100,thetaPerDay:theta/365,rho:(call?k*t*cdf(d2):-k*t*cdf(-d2))/100};
}
function implied(input,premium){
 const base=bsm({...input,volatility:0}),tol=Math.max(1e-7,input.spot*1e-8);
 if(input.days<=0)return {value:null,status:'expired'};
 if(premium<base.bounds.lower-tol||premium>=base.bounds.upper)return {value:null,status:'outside_bounds'};
 if(Math.abs(premium-base.bounds.lower)<=tol)return {value:0,status:'at_lower_bound'};
 let lo=0,hi=5;if(bsm({...input,volatility:hi}).price<premium)return {value:null,status:'above_solver_limit'};
 for(let i=0;i<100;i++){const mid=(lo+hi)/2,p=bsm({...input,volatility:mid}).price;if(Math.abs(p-premium)<=tol)return {value:mid,status:'solved'};if(p<premium)lo=mid;else hi=mid;}
 return {value:(lo+hi)/2,status:'solved'};
}
function payoff(leg,spot){return (leg.side==='long'?1:-1)*((leg.type==='call'?Math.max(spot-leg.strike,0):Math.max(leg.strike-spot,0))-leg.premium)*leg.multiplier-leg.totalCosts;}
function profile(legs){
 const knots=[...new Set([0,...legs.map(l=>l.strike)])].sort((a,b)=>a-b),points=knots.map(s=>[s,legs.reduce((v,l)=>v+payoff(l,s),0)]),slope=legs.reduce((v,l)=>v+(l.type==='call'?(l.side==='long'?1:-1)*l.multiplier:0),0),scale=Math.max(...legs.map(l=>l.strike),1),tail=knots.at(-1)+scale,tailValue=points.at(-1)[1]+slope*scale,segments=[...points,[tail,tailValue]],breakevens=[];
 for(let i=1;i<segments.length;i++){const [x0,y0]=segments[i-1],[x1,y1]=segments[i];if(y0===0)breakevens.push(x0);if(y0*y1<0)breakevens.push(x0-y0*(x1-x0)/(y1-y0));}
 if(slope!==0){const x=knots.at(-1)-points.at(-1)[1]/slope;if(x>=knots.at(-1))breakevens.push(x);}
 const min=Math.min(...points.map(p=>p[1])),max=Math.max(...points.map(p=>p[1])),allPricesBreakeven=points.every(p=>p[1]===0)&&slope===0,breakevenRanges=[];for(let i=1;i<points.length;i++)if(points[i-1][1]===0&&points[i][1]===0)breakevenRanges.push({from:points[i-1][0],to:points[i][0]});if(points.at(-1)[1]===0&&slope===0)breakevenRanges.push({from:points.at(-1)[0],to:null});
 return {allPricesBreakeven,breakevenRanges,breakevens:allPricesBreakeven?[]:[...new Set(breakevens)],maxLoss:slope<0?null:Math.max(0,-min),lossUnlimited:slope<0,maxProfit:slope>0?null:Math.max(0,max),profitUnlimited:slope>0,knots:points};
}
function analyze(body,today){
 fields(body,['underlying','spot','gold18','expiry','rate','dividend','volatility','legs']);day(today);day(body.expiry);
 if(typeof body.underlying!=='string'||!body.underlying.trim()||body.underlying.length>100)fail();
 const spot=finite(body.spot,.000001,1e15),gold18=body.gold18==null?null:finite(body.gold18,.000001,1e15),days=(Date.parse(body.expiry)-Date.parse(today))/DAY;
 finite(days,0,3650);const rate=finite(body.rate,-.5,2),dividend=finite(body.dividend,0,2),volatility=finite(body.volatility,0,5);
 if(!Array.isArray(body.legs)||body.legs.length<1||body.legs.length>4)fail();
 const legs=body.legs.map(l=>{fields(l,['type','side','strike','premium','size','contracts','costPerUnit','bid','ask','volume','openInterest']);if(!['call','put'].includes(l.type)||!['long','short'].includes(l.side))fail();const strike=finite(l.strike,.000001,1e15),premium=finite(l.premium,0,1e15),size=finite(l.size,1,1e9),contracts=finite(l.contracts,1,1e7),cost=finite(l.costPerUnit,0,1e15);if(!Number.isInteger(size)||!Number.isInteger(contracts))fail();const multiplier=size*contracts,input={type:l.type,spot,strike,days,rate,dividend,volatility},model=bsm(input),iv=implied(input,premium),liquidity={bid:l.bid??null,ask:l.ask??null,volume:l.volume??null,openInterest:l.openInterest??null,spread:null,spreadPercent:null,status:'not_provided'};
 for(const field of ['bid','ask','volume','openInterest'])if(l[field]!=null)finite(l[field],0,1e15);
 if(l.bid!=null&&l.ask!=null){if(l.bid>l.ask)fail();liquidity.spread=l.ask-l.bid;const mid=(l.ask+l.bid)/2;liquidity.spreadPercent=mid?100*(l.ask-l.bid)/mid:null;liquidity.status='provided';}
 return {...l,strike,premium,size,contracts,multiplier,totalCosts:cost*multiplier,intrinsic:Math.max(l.type==='call'?spot-strike:strike-spot,0),timeValue:premium-Math.max(l.type==='call'?spot-strike:strike-spot,0),model,iv,liquidity};});
 const result=profile(legs),low=Math.max(0,Math.min(spot*.5,...legs.map(l=>l.strike*.8))),high=Math.max(spot*1.5,...legs.map(l=>l.strike*1.2)),grid=[...new Set([...Array.from({length:81},(_,i)=>low+(high-low)*i/80),spot,...result.breakevens,...legs.map(l=>l.strike)])].sort((a,b)=>a-b),pnl=grid.map(s=>[s,legs.reduce((v,l)=>v+payoff(l,s),0)]),greeks={};
 for(const key of ['delta','gamma','vega','thetaPerDay','rho'])greeks[key]=legs.every(l=>Number.isFinite(l.model[key]))?legs.reduce((v,l)=>v+(l.side==='long'?1:-1)*l.multiplier*l.model[key],0):null;
 return {schema:'iran_gold_options_1',calculatedAt:new Date().toISOString(),asOf:today,expiry:body.expiry,days,underlying:body.underlying.trim(),inputs:{spot,gold18,rate,dividend,volatility,unit:'IRR / fund unit',exerciseStyle:'European',source:'manual_user_inputs'},legs,portfolio:{...result,greeks,pnl,netPremium:legs.reduce((v,l)=>v+(l.side==='long'?1:-1)*l.premium*l.multiplier+l.totalCosts,0)},gold18:gold18?{spot:gold18,unit:'IRR / gram 18K',breakevens:result.breakevens.map(s=>({fundPrice:s,gold18:gold18*s/spot})),method:'Fixed current fund-price / 18K-gold-price ratio. Assumes unchanged fund exposure, NAV premium, cash allocation and tracking relationship. Not an independent market forecast or physical delivery entitlement.'}:null,sources,limitations:['Only European options on fund units; futures options and American exercise require another model. Verify the actual contract notice.','Contract size, expiry, premium and all-in estimated round-trip fees/slippage are entered per contract. No universal size, fee or margin is assumed.','BSM assumes constant volatility/rates and continuous yield. Implied volatility is solved from the supplied premium within 0..500% annual volatility; outside-bound prices return unavailable.','Greeks are local sensitivities, not probabilities or guaranteed forecasts. Vega/rho are per one percentage point; theta is per calendar day; aggregate Greeks include contract quantity and position sign.','Expiry P&L includes the supplied all-in per-unit cost. Margin, assignment procedures, taxes and liquidity constraints require the actual exchange/broker rules.','No live option chain is supplied. Quotes and liquidity inputs are manual and must be checked against the official board.']};
}
module.exports={sources,bsm,implied,payoff,profile,analyze};
