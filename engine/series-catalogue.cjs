// Stable public-series identities. A saved chart is never an authorization grant.
const fs=require('node:fs'),path=require('node:path'),{gunzipSync}=require('node:zlib');
const policy=require('./access.cjs'),archive=require('../seed/series-catalogue.json');
const factors=require('./factor-selection.cjs'),seed=require('../seed/models.json'),usd=require('./usd-models.cjs');
const markets=require('./markets.cjs'),metals=require('./commodities.cjs');
const goldFeatures=[...new Set([...seed.featureIds,'IK','IM'])];
const sourceNames={DGS2:'بازده اسمی دوسالهٔ آمریکا',DGS10:'بازده اسمی ده‌سالهٔ آمریکا',USEPUINDXM:'نااطمینانی سیاست اقتصادی آمریکا',EXCHUS:'دلار به یوان؛ ماهانه',EPUTRADE:'نااطمینانی سیاست تجاری',DFII10:'بازده حقیقی ده‌ساله',DTWEXBGS:'شاخص گستردهٔ دلار',VIXCLS:'شاخص VIX',GPR:'ریسک ژئوپلیتیک',MCOILWTICO:'نفت WTI؛ ماهانه',SGE_Au9999:'طلای شانگهای Au9999',DEXCHUS:'دلار به یوان؛ روزانه',MTSDS133FMS:'تراز بودجهٔ آمریکا',MTSR133FMS:'درآمد دولت آمریکا',CPIAUCNS:'شاخص CPI آمریکا'};
const definitions=[
 ...policy.resources.filter(r=>r.id!=='datasets'&&!r.dashboardOnly&&!r.symbolScoped).map(r=>({...r,kind:r.flow?'fund-flow':'market',permissionResource:r.id,permission:r.id+'.chart.read',group:r.flow?'جریان صندوق‌های طلا':'بازارها',unit:r.flow?(r.id.endsWith('_iran')?'میلیارد تومان':'میلیارد دلار'):r.id==='gold'?'دلار / اونس تروا':r.id==='usd'?'ریال / دلار':markets.assets.find(a=>a.id===r.id)?.unit||metals.commodities.find(a=>a.id===r.id)?.unit||'',dataKind:'numeric'})),
 ...[...metals.benchmarks,metals.rebarExchange].filter(a=>a.id!=='gold_world').map(a=>({id:'market.'+a.id,name:a.name,unit:a.unit,kind:'market',marketId:a.id,permissionResource:policy.marketResource(a.id),permission:policy.marketResource(a.id)+'.chart.read',group:'شاخص‌های بازار',dataKind:'numeric'})),
 ...require('./gold-v24-report.cjs').catalogue.map(f=>({id:'factor.gold.v24.'+f.id,featureProfile:'v24',name:f.nameFa+' · V24',unit:f.unit,description:f.description,kind:'factor',factorId:f.id,permissionResource:'gold',permission:'gold.factors.read',group:'عوامل فرمول اونس V24',dataKind:'numeric'})),
 ...factors.catalogue({...seed,featureIds:goldFeatures}).map(f=>({featureProfile:'v22',id:'factor.gold.'+f.id,name:f.nameFa,unit:f.unit,description:f.description,kind:'factor',factorId:f.id,permissionResource:'gold',permission:'gold.factors.read',group:'عوامل فرمول طلا',dataKind:'numeric'})),
 ...require('./gold-d1-factors.cjs').catalogue().map(f=>({id:'factor.gold.d1.'+f.id,name:f.nameFa+' · یک‌سشن',unit:f.unit,description:f.description,kind:'gold-d1-factor',factorId:f.id,permissionResource:'gold',permission:'gold.factors.read',group:'عوامل و منابع فرمول یک‌سشن اونس',dataKind:'numeric'})),
 ...usd.factors.map(f=>({id:'factor.usd.'+f.id,name:f.nameFa,unit:f.unit,description:f.description,kind:'factor',factorId:f.id,permissionResource:'usd',permission:'usd.factors.read',group:'عوامل فرمول دلار',dataKind:'numeric'})),
 ...[...new Set([...Object.keys(seed.series),'CPIAUCNS'])].map(key=>({id:'source.model.'+key,name:sourceNames[key]||key,unit:['DGS2','DGS10','DFII10'].includes(key)?'%':'واحد اصلی '+key,sourceKey:key,kind:'model-source',permissionResource:'gold',permission:'gold.factors.read',group:'داده‌های منبع مدل',dataKind:'numeric'})),
 ...[['silverMonthly','نقره؛ میانگین ماهانهٔ بانک جهانی','دلار / اونس تروا'],['gldShares','تعداد واحدهای GLD','واحد صندوق'],['gldOunces','موجودی طلای GLD','اونس تروا'],['gldPerShare','طلای هر واحد GLD','اونس / واحد'],['cotLong','موقعیت خرید غیرتجاری COMEX','قرارداد'],['cotShort','موقعیت فروش غیرتجاری COMEX','قرارداد'],['cotOpenInterest','قراردادهای باز COMEX','قرارداد'],['cpiFirstRelease','CPI آمریکا؛ اولین انتشار','شاخص']].map(([key,name,unit])=>({id:'source.model.'+key,name,unit,sourceKey:key,kind:'model-source',permissionResource:'gold',permission:'gold.factors.read',group:'داده‌های منبع مدل',dataKind:'numeric'})),
 ...archive.entries,
];
const byId=new Map(definitions.map(d=>[d.id,d]));
if(byId.size!==definitions.length)throw Error('DUPLICATE_SERIES_ID');
const normalize=value=>String(value||'').normalize('NFKC').replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[\u200c\u200f]/g,' ').replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-0x6f0)).replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-0x660)).toLowerCase().trim();
function definition(id){return typeof id==='string'?byId.get(id):undefined;}
function permitted(user,id){const d=definition(id);return !!d&&policy.can(user,d.permission);}
function catalogue(user,query=''){const words=normalize(query).split(/\s+/).filter(Boolean);return definitions.filter(d=>permitted(user,d.id)&&words.every(w=>normalize([d.name,d.id,d.group,d.unit,d.sourceName,d.description].join(' ')).includes(w))).map(d=>({...d,forecast:!!d.forecast&&policy.can(user,d.id+'.forecast.read'),ticker:'GPPDATA:'+d.id}));}
let payload;
function observations(id){if(!definition(id)||definition(id).kind!=='archive')return null;if(!payload)payload=JSON.parse(gunzipSync(fs.readFileSync(path.join(__dirname,'../seed/series-archive.json.gz'))));return payload[id];}
module.exports={definition,definitions,permitted,catalogue,observations,normalize};
