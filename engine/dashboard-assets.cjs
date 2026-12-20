'use strict';
// Dashboard display units are explicit. Existing market caches stay in their native contract.
const ounce=31.1034768;
const mithqal=4.6083;
const extraMarkets=[
 ['herat','afghan_usd','دلار هرات','ریال / دلار'],
 ['btc','crypto-bitcoin','بیت‌کوین','دلار / BTC'],
 ['btc_irr','crypto-bitcoin-irr','بیت‌کوین ریالی','ریال / BTC'],
 ['try','price_try','لیر ترکیه','ریال / لیر'],
 ['omr','price_omr','ریال عمان','ریال / ریال عمان'],
 ['iqd','price_iqd','دینار عراق','ریال / دینار'],
 ['coin_cash','sekee','سکه امامی','ریال / سکه'],
 ['lead_world','basemetal-lead','سرب جهانی','دلار / تن'],
].map(([id,instrument,name,unit])=>({id,instrument,name,unit,source:'TGJU',provider:'tgju',
 sourceUrl:'https://www.tgju.org/profile/'+instrument,divisor:1,sourceUnit:unit.startsWith('ریال')?'IRR':'USD',
 currency:unit.startsWith('ریال')?'IRR':'USD'}));
const cards=[];
function add(id,name,code,unit,market,scale=1,extra={}){
 cards.push({id,name,code,unit,market,scale,resource:market,group:'market',...extra});
}
const gold=(grams,grade)=>({reference:'gold_world',factor:grams*grade/ounce,referenceName:'اونس طلا × دلار آزاد × '+grams+' × '+grade+' ÷ '+ounce});
add('gold18','طلای 18 عیار','18K','ریال / گرم','gold18',10,gold(1,.75));
add('mithqal18','مثقال فیزیکی 18 عیار','18K','ریال / مثقال','gold18',10*mithqal,{...gold(mithqal,.75),note:'برآورد وزن 4.6083 گرم از نرخ هر گرم طلای 18 عیار، بدون اجرت و مالیات.'});
add('ayar','صندوق عیار','عیار','ریال / واحد','ayar',1,{permission:'gold_funds.read',resource:'gold_funds',reference:'nav',referenceName:'NAV ابطال هر واحد عیار'});
add('mithqal','مثقال 17 عیار','17K','ریال / مثقال','mithqal',10,{...gold(mithqal,.705),note:'مظنهٔ بازار با وزن 4.6083 گرم و خلوص 705 در هزار.'});
add('usd','دلار آزاد','USD','ریال / دلار','usd',10);
add('usdt','تتر','USDT','ریال / تتر','usdt',10,{reference:'usd',referenceName:'دلار آزاد',metric:'فاصله با دلار'});
add('btc','بیت‌کوین','BTC','دلار / BTC','btc');
add('herat','دلار هرات','USD','ریال / دلار','herat');
add('btc_irr','بیت‌کوین ریالی','BTC','ریال / BTC','btc_irr');
add('coin_cash','سکه امامی','Au','ریال / سکه','coin_cash',1,gold(8.133,.9));
add('gold','اونس جهانی طلا','XAU','دلار / اونس','gold_world',1,{resource:'gold'});
add('eur','یورو','EUR','ریال / یورو','eur',10);
add('aed','درهم امارات','AED','ریال / درهم','aed',10);
add('try','لیر ترکیه','TRY','ریال / لیر','try');
add('omr','ریال عمان','OMR','ریال / ریال عمان','omr');
add('iqd','100 دینار عراق','IQD','ریال / 100 دینار','iqd',100);
const cdcUrl='https://www.shakhesban.com/api/ime/board/cdc';
const kg=(reference,name)=>({reference,factor:.001,referenceName:'قیمت جهانی هر تن '+name+' × دلار آزاد ÷ 1000'});
for(const [id,name,code,contract,size,quantity,history,formula] of [
 ['gold_coin','سکه طلا','GC','GoldCoin',1000,'0.001 سکه','coin',gold(.008133,.9)],
 ['silver_bar','شمش نقره','Ag','SilverBar',1,'1 گرم · 999.9','silver',{reference:'silver_world',factor:.9999/ounce,referenceName:'اونس نقره × دلار آزاد × 0.9999 ÷ 31.1034768'}],
 ['gold_bar','شمش طلا','Au','GoldBar',10,'0.1 گرم · 995','gold',gold(.1,.995)],
 ['copper_cdc','کاتد مس','Cu','CopperCthd',1,'1 کیلوگرم','copper',kg('copper_world','مس')],
 ['zinc_cdc','شمش روی','Zn','ZincIngot',1,'1 کیلوگرم','zinc',kg('zinc_world','روی')],
 ['lead_cdc','شمش سرب','Pb','LeadIngot',1,'1 کیلوگرم','lead',kg('lead_world','سرب')],
 ['rebar_cdc','میلگرد','Fe','SteelRebar',1,'1 کیلوگرم · A3','rebar',{reference:'rebar',referenceName:'قیمت آزاد میلگرد پردیس 16 A3 بدون مالیات، مبنای تقریبی'}],
])add(id,name,code,'ریال / گواهی',id,1,{group:'exchange',contract,size,quantity,history,...formula});

const resources=[...extraMarkets.filter(a=>a.id!=='lead_world'),...cards.filter(c=>c.contract)]
 .map(({id,name})=>({id,name:name+(id.endsWith('_cdc')||['gold_coin','silver_bar','gold_bar'].includes(id)?' · گواهی بورس کالا':''),dashboardOnly:true}));
const byId=new Map(cards.map(c=>[c.id,c]));
const references={gold_world:'gold',silver_world:'silver',copper_world:'copper',zinc_world:'zinc',lead_world:'lead_cdc'};
function allowed(user,c){
 return !!c&&require('./access.cjs').can(user,c.permission||c.resource+'.chart.read');
}
function benchmarkAllowed(user,c){
 if(!allowed(user,c)||!c.reference)return false;
 if(c.reference==='nav')return true;
 const {can}=require('./access.cjs');
 return can(user,(references[c.reference]||c.reference)+'.chart.read')&&(!c.factor||can(user,'usd.chart.read'));
}
function catalogue(user){
 return cards.filter(c=>allowed(user,c)).map(({id,name,code,unit,group,quantity,resource,metric,reference,...rest})=>
  ({id,name,code,unit,group,quantity,resource,metric:reference?(metric||'حباب'):null,showPremium:benchmarkAllowed(user,byId.get(id))}));
}
module.exports={cards,byId,resources,extraMarkets,cdcUrl,catalogue,allowed,benchmarkAllowed};
