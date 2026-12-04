// Publication frequency and retrieval frequency are distinct. Every source is
// checked within 12 hours; a successful check never changes its observation time.
const MINUTE=60000,HOUR=60*MINUTE,MAX_INTERVAL=12*HOUR;
const policies={
 quotes:{intervalMs:2000,publication:'نرخ منتشرشدهٔ بازار',label:'قیمت‌های طلا، ارز و نقره'},
 industrial:{intervalMs:15*MINUTE,publication:'معاملات/اعلان بازار صنعتی',label:'مس، روی و میلگرد'},
 history:{intervalMs:HOUR,publication:'کندل روزانه',label:'آرشیو قیمت و OHLC'},
 model_cycle:{intervalMs:15*MINUTE,publication:'ورودی جدید معتبر',label:'بررسی ورودی و محاسبهٔ مدل'},
 calendar:{intervalMs:6*HOUR,publication:'برنامهٔ رسمی رویدادها',label:'تقویم اقتصادی'},
 gold:{intervalMs:15*MINUTE,publication:'قیمت پایانی روزانه',label:'تاریخچهٔ طلای مدل'},
 gold_intraday:{intervalMs:15*MINUTE,publication:'نرخ موقت؛ مسیر پشتیبان',label:'پشتیبان نرخ طلای مدل'},
 gld:{intervalMs:6*HOUR,publication:'روزانه',label:'واحدهای GLD'},
 sge:{intervalMs:3*HOUR,publication:'روزانه',label:'پایانی شانگهای'},
 gpr:{intervalMs:MAX_INTERVAL,publication:'ماهانه/بازنگری',label:'ریسک ژئوپلیتیک'},
 cot:{intervalMs:MAX_INTERVAL,publication:'هفتگی؛ معمولاً جمعه ۱۵:۳۰ نیویورک',label:'موقعیت معامله‌گران COT',window:'cot'},
 silver:{intervalMs:MAX_INTERVAL,publication:'میانگین ماهانه',label:'نقرهٔ بانک جهانی'},
 cpi:{intervalMs:MAX_INTERVAL,publication:'ماهانه؛ آرشیو اولین انتشار',label:'CPI آمریکا'},
 usd_usd:{intervalMs:HOUR,publication:'قیمت پایانی روزانه',label:'دلار تهران؛ ورودی مدل'},
 usd_aed:{intervalMs:HOUR,publication:'قیمت پایانی روزانه',label:'درهم؛ ورودی مدل'},
 usd_herat:{intervalMs:HOUR,publication:'قیمت پایانی روزانه',label:'دلار هرات؛ ورودی مدل'},
 usd_cpi:{intervalMs:MAX_INTERVAL,publication:'شاخص ماهانه',label:'CPI ایران'},
};
for(const id of ['DGS2','DGS10','DFII10'])policies[id]={intervalMs:6*HOUR,publication:'H.15 روزانه؛ روز کاری ۱۶:۱۵ نیویورک',label:id,window:'h15'};
for(const id of ['DTWEXBGS','VIXCLS','DEXCHUS'])policies[id]={intervalMs:6*HOUR,publication:'مشاهدهٔ روزانه؛ آرشیو رسمی',label:id};
for(const id of ['USEPUINDXM','EXCHUS','EPUTRADE','MCOILWTICO','MTSDS133FMS','MTSR133FMS','CPIAUCNS'])policies[id]={intervalMs:MAX_INTERVAL,publication:'ماهانه',label:id};
const bound=n=>Math.min(MAX_INTERVAL,Math.max(2000,Number.isFinite(n)?n:MAX_INTERVAL));
function policy(id,now=Date.now()){
 const p=policies[id]||{intervalMs:MAX_INTERVAL,publication:'تناوب نامشخص؛ بررسی حداکثر ۱۲ ساعت',label:id};let intervalMs=bound(p.intervalMs);
 // IANA time zone handles US DST; weekends still receive the <=12h check.
 if(p.window){const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(x=>[x.type,x.value]));const minute=Number(parts.hour)*60+Number(parts.minute),day=parts.weekday;
  if(p.window==='h15'&&!['Sat','Sun'].includes(day)&&minute>=16*60+15&&minute<18*60+15||p.window==='cot'&&day==='Fri'&&minute>=15*60+30&&minute<18*60)intervalMs=15*MINUTE;
 }
 return {...p,id,intervalMs,maxIntervalMs:MAX_INTERVAL};
}
function nextAt(id,state={},now=Date.now()){
 const p=policy(id,now),attempt=Date.parse(state.lastAttemptAt||''),saved=Date.parse(state.nextAt||'');
 if(!Number.isFinite(attempt)||attempt>now)return now;
 // A shorter release window takes precedence over an older long deadline.
 return Math.min(Number.isFinite(saved)?saved:attempt+p.intervalMs,state.failures?Infinity:attempt+p.intervalMs,attempt+MAX_INTERVAL);
}
function due(id,state,now=Date.now()){return nextAt(id,state,now)<=now;}
function checked(id,old,ok,now=Date.now(),code=null){
 const p=policy(id,now),failures=ok?0:Math.min(16,(old?.failures||0)+1),retry=ok?p.intervalMs:Math.min(id==='quotes'?5*MINUTE:p.intervalMs,Math.max(id==='quotes'?10000:MINUTE,10000*2**Math.min(failures-1,12)));
 return {lastAttemptAt:new Date(now).toISOString(),lastSuccessAt:ok?new Date(now).toISOString():old?.lastSuccessAt||null,nextAt:new Date(now+bound(retry)).toISOString(),failures,code:ok?null:code};
}
module.exports={MINUTE,HOUR,MAX_INTERVAL,policies,policy,bound,nextAt,due,checked};
