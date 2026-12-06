'use strict';
const {FEATURES,DEFAULT_FEATURES,REVISION,crossMarketSeries}=require('./gold-d1.cjs');
const inherited=require('./factor-selection.cjs');
const {addDays}=require('./gold-ridge-engine.js');
const EXTRA=[
 ['PHILC','ناهم‌قیمتی لندن–COMEX با وقفه','واحد درصد لگاریتمی','میانگین انحراف 20 مشاهده‌ای اختلاف لندن–COMEX در وقفه‌های 5، 6 و 7 روز مشترک؛ عامل تصحیح آزمایشی یک‌سشن.',true],
 ['BS','مبنای روزانهٔ طلای شانگهای','واحد درصد لگاریتمی','100 × ln قیمت Au99.99 تبدیل‌شده با نرخ همان روز ECB بر اونس هم‌زمان شانگهای. نرخ ECB پس از بسته‌شدن شانگهای منتشر می‌شود؛ تبدیل دقیقاً هم‌زمان نیست.'],
 ['BL','ناهم‌قیمتی صندوق طلای لندن','واحد درصد لگاریتمی','نسبت IGLN به اونس ساعت 16:30 لندن، نسبت به میانهٔ 60 روز کاری قبلی با حداقل 45 نسبت معتبر؛ قیمت حراج LBMA نیست.'],
 ['BC','مبنای آتی طلای COMEX','واحد درصد لگاریتمی','100 × ln قیمت بسته‌شدن GC در ساعت 16 نیویورک بر بسته‌شدن اونس در همان لحظه؛ شامل اثر سررسید و جابه‌جایی قرارداد است.'],
 ['DSL','اختلاف مبنای شانگهای و لندن','واحد درصد لگاریتمی','BS − BL؛ فقط روزهای دارای هر سه مبنای معتبر، بدون پرکردن تعطیلی‌ها.'],
 ['DSC','اختلاف مبنای شانگهای و COMEX','واحد درصد لگاریتمی','BS − BC؛ فقط روزهای مشترک معتبر. این عامل به تصحیح انتخابی افزوده نمی‌شود.'],
 ['DLC','اختلاف مبنای لندن و COMEX','واحد درصد لگاریتمی','BL − BC؛ روی توالی روزهای مشترک هر سه بازار؛ ورودی ساخت PHILC.'],
 ['SGED1','قیمت پایانی Au99.99 شانگهای','یوان / گرم','قیمت واقعی بسته‌شدن جلسهٔ روزانهٔ بورس طلای شانگهای؛ ورودی مبنای روزانه.'],
 ['FXECB','نرخ یوان به دلار ECB','یوان / دلار','CNY/EUR تقسیم بر USD/EUR در همان تاریخ؛ نرخ روز بعد جایگزین نمی‌شود.'],
 ['IGLN','قیمت صندوق طلای IGLN لندن','دلار / ورقه','قیمت واقعی ورقهٔ iShares Physical Gold ETC؛ با دلار بر اونس یکسان نیست.'],
 ['IGLNVOL','حجم معاملهٔ IGLN','ورقه','حجم گزارش‌شده؛ مبنای لندن فقط با حجم مثبت معتبر است.'],
 ['GCNY','قیمت آتی GC در ساعت 16 نیویورک','دلار / اونس','قیمت پایانی کندل 15 تا 16 نیویورک COMEX؛ قرارداد پیوسته با اثر سررسید و رول.'],
 ['GCVOL','حجم آتی GC در ساعت نیویورک','قرارداد','حجم همان کندل GC؛ مبنای COMEX به حجم مثبت نیاز دارد.'],
 ['SPOTS','اونس مقایسه‌ای ساعت شانگهای','دلار / اونس','بسته‌شدن کندل 30 دقیقه‌ای در ساعت 15:30 Asia/Shanghai.'],
 ['SPOTL','اونس مقایسه‌ای ساعت لندن','دلار / اونس','بسته‌شدن کندل 30 دقیقه‌ای در ساعت 16:30 Europe/London.'],
 ['SPOTNY','اونس پایانی ساعت نیویورک','دلار / اونس','بسته‌شدن واقعی اونس در ساعت 16 America/New_York؛ لنگر پیش‌بینی سشن بعدی.'],
];
function catalogue(){
 const base=inherited.catalogue({featureIds:FEATURES,featureProfile:'v22'}).filter(f=>FEATURES.includes(f.id));
 return [...base.map(f=>({...f,description:(f.id==='A'?'تورم لگاریتمی سالانهٔ CPIAUCSL؛ آخرین ماه معتبر تا m−2.':f.id==='H'?'رشد شش‌ماهه بیش از آستانهٔ 23.06209763211177.':f.description)+' تاریخ ردیف V22 حداکثر روز قبل از مبدأ یک‌سشن است؛ بازآموزی با هدف یک‌سشن و λ=4 انجام می‌شود.'})),...EXTRA.map(([id,nameFa,unit,description,inFormula=false])=>({id,nameFa,unit,description,inFormula}))];
}
function buildSeries(input){
 const spots=[...input.spotCloses].filter(r=>r.date<=input.asOfDate).sort((a,b)=>a.date.localeCompare(b.date));
 const rows=[...input.featureRows].sort((a,b)=>a.date.localeCompare(b.date));
 const series=Object.fromEntries(FEATURES.map(id=>[id,[]]));let index=-1;
 for(const origin of spots){
  const cutoff=addDays(origin.date,-1);
  while(rows[index+1]?.date<=cutoff)index++;
  const row=rows[index],valid=row&&row.date>=addDays(cutoff,-7);
  for(let j=0;j<FEATURES.length;j++)series[FEATURES[j]].push([origin.date,valid&&Number.isFinite(row.values[j])?row.values[j]:null]);
 }
 Object.assign(series,crossMarketSeries([...input.venues||[]].filter(v=>v.date<=input.asOfDate).sort((a,b)=>a.date.localeCompare(b.date)),new Map(spots.map(r=>[r.date,r.price]))).series);
 series.SPOTNY=spots.map(r=>[r.date,r.price]);
 return series;
}
function context(archive,ids,start,end,closed=()=>true){
 const definitions=catalogue();
 if(!Array.isArray(ids)||ids.length>definitions.length||new Set(ids).size!==ids.length||ids.some(id=>!definitions.some(f=>f.id===id)))throw Error('INVALID_D1_FACTORS');
 return {snapshotId:archive?.sourceId||null,sourceAsOfDate:archive?.asOfDate||null,purpose:'one_session_inputs_available_at_origin',start,end,series:definitions.filter(f=>ids.includes(f.id)).map(f=>{
  const points=(archive?.factorSeries?.[f.id]||[]).filter(p=>p[0]>=start&&p[0]<=end&&closed(p[0]));
  const observed=points.filter(p=>Number.isFinite(p[1]));
  return {...f,points,observations:observed.length,observedThrough:observed.at(-1)?.[0]||null};
 })};
}
module.exports={EXTRA,catalogue,buildSeries,context,DEFAULT_FEATURES,REVISION};
