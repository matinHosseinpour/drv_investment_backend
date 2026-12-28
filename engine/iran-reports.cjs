'use strict';
const {load}=require('cheerio');
const {jalaliISO}=require('./calendar-iran.cjs');
const clean=value=>String(value??'').replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)&15))
 .replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[\u00ad\u200c-\u200f\u202a-\u202e]/g,' ').replace(/\s+/g,' ').trim();
const key=s=>clean(s).replace(/[\s():،‌-]/g,'');
function number(v){
 const text=clean(v).replace(/[,٬]/g,'').replace(/^\((\d+)\)$/,'-$1');
 return /^-?\d+$/.test(text)&&Number.isSafeInteger(+text)?+text:null;
}
const validDate=s=>/^1[34]\d\d\/\d\d\/\d\d$/.test(s)&&jalaliISO(...s.split('/').map(Number));
const month=s=>+s.slice(0,4)*12 + +s.slice(5,7);
const ratio=(a,b,k=1)=>Number.isFinite(a)&&b>0?k*a/b:null;
const growth=(a,b)=>a!=null&&b>0?(a-b)*100/b:null;
const toman=v=>v==null?null:v/10000;
const round=v=>v==null?null:Math.sign(v)*Math.round(Math.abs(v));
const amount=v=>round(toman(v));
class ReportError extends Error {}
const fail=code=>{throw new ReportError(code)};
function grid(t){
 const cells=new Map(t.cells.map(c=>[c.address,c]));
 const value=a=>clean(cells.get(a)?.value);
 const find=(re,col='A')=>{
  const found=t.cells.filter(c=>c.address.match(/^[A-Z]+/)[0]===col&&re.test(key(c.value)));
  return found.length===1?found[0].address.slice(col.length):null;
 };
 const read=(col,row)=>row&&col?number(value(col+row)):null;
 return {cells,value,find,read};
}
function sales(t,d){
 const {find,read,value,cells}=grid(t);
 const product=t.aliasName!=='ServicesAndSale';
 const total=find(t.aliasName==='MonthlyOperatingRevenues'?/^جمعدرآمدهایعملیاتی$/:/^جمع$/);
 const headers=t.cells.filter(c=>c.cellGroupName==='Header'&&c.periodEndToDate===d.periodEndToDate&&
   (product?/مبلغفروشمیلیونریال/.test(key(c.value)):/درآمد.*(طیدوره|ازاولسال|ازابتدایسال)/.test(key(c.value))));
 const cols=headers.sort((a,b)=>a.columnSequence-b.columnSequence).map(c=>c.address.replace(/\d+/,''));
 if(!total||cols.length!==2)fail('layout');
 const [m,y]=cols;
 const before=product?'M':'F';
 if(product?(m!=='Q'||y!=='U'||!key(value('N1')).includes('یکماهه')||!key(value('R1')).includes('ازابتدایسال')):(m!=='G'||y!=='H'))fail('layout');
 const current=read(m,total),cumulative=read(y,total),corrected=read(before,total);
 if(current==null||cumulative==null)fail('missing');
 if(corrected!=null&&corrected+current!==cumulative)fail('total');
 const months=12-(month(d.yearEndToDate)-month(d.periodEndToDate));
 if(months<1||months>12||d.period!==1)fail('period');
 const components={};
 if(product){
  const rows={domestic:/^جمعفروشداخلی$/,exports:/^جمعفروشصادراتی$/,service:/^جمعدرآمدارائهخدمات$/,returns:/^جمعبرگشتازفروش$/,discount:/^تخفیفات$/};
  for(const [name,re] of Object.entries(rows)){
   const row=find(re);
   components[name]={current:read(m,row),cumulative:read(y,row),row};
  }
  for(const metric of ['current','cumulative']){
   const parts=Object.values(components).map(c=>c[metric]);
   if(parts.every(Number.isFinite)&&parts.reduce((a,b)=>a+b,0)!==(metric==='current'?current:cumulative))fail('total');
  }
 }
 const products=t.cells.filter(c=>/^A\d+$/.test(c.address)&&c.value&&
   (product?[1,2,3].includes(c.category):c.rowSequence>2)&&!key(c.value).startsWith('جمع')&&c.address!=='A'+total)
  .map(c=>{const row=c.address.slice(1);return {name:clean(c.value),row,category:c.category,current:read(m,row),cumulative:read(y,row),
   ...(product?{unit:value('B'+row),production:read('N',row),sold:read('O',row),rate:read('P',row)}:{})};})
  .filter(r=>r.current!=null||r.cumulative!=null);
 const prior=product?'Y':'I',priorDate=cells.get(prior+total)?.periodEndToDate;
 return {kind:'sales',current,cumulative,months,components,products,currentCell:m+total,cumulativeCell:y+total,
  priorYtd:priorDate&&month(priorDate)===month(d.periodEndToDate)-12?read(prior,total):null,
  previousYear:priorDate&&month(priorDate)===month(d.yearEndToDate)-12?read(prior,total):null};
}
function special(t,d){
 const {find,read,value}=grid(t),insurance=t.aliasName==='MonthlyPerformance';
 const [m,y,b]=insurance?['L','P','H']:['E','F','D'];
 const total=find(/^جمع$/),months=12-month(d.yearEndToDate)+month(d.periodEndToDate);
 if(months<1||months>12||d.period!==1||!value(m+'1').includes(d.periodEndToDate)||!value(y+'1').includes(d.periodEndToDate)||
    !key(value(m+'1')).includes('یکماهه')||!key(value(y+'1')).includes('ازابتدایسال'))fail('layout');
 if(insurance&&(!key(value('L2')).includes('حقبیمهصادره')||!key(value('N2')).includes('خسارتپرداختی')))fail('layout');
 const bank=!total&&key(value('A2'))==='درآمدتسهیلاتاعطایی';
 if(!bank&&!total)fail('layout');
 const products=t.cells.filter(c=>/^A\d+$/.test(c.address)&&c.value&&c.address!=='A'+total)
  .map(c=>({name:clean(c.value),current:read(m,c.address.slice(1)),cumulative:read(y,c.address.slice(1))}))
  .filter(r=>r.current!=null||r.cumulative!=null);
 const sum=col=>bank?products.every(r=>r[col]!=null)&&products.length===5?products.reduce((v,r)=>v+r[col],0):null:read(col==='current'?m:y,total);
 const current=sum('current'),cumulative=sum('cumulative');
 if(current==null||cumulative==null||(!bank&&read(b,total)!=null&&read(b,total)+current!==cumulative))fail('total');
 return {kind:'sales',months,current,cumulative,products,components:{},metric:insurance?'حق بیمه صادره':bank?'جمع 5 قلم درآمد بانک':'درآمد محقق‌شده',
  currentCell:bank?'E2:E6':m+total,cumulativeCell:bank?'F2:F6':y+total,claims:insurance?read('N',total):null,special:insurance||bank};
}
const mappings={
 IncomeStatement:{revenue:/^درآمدهایعملیاتی$/,cost:/^بهایتمامشدهدرآمدهایعملیاتی$/,gross:/^سودزیانناخالص$/,operating:/^سودزیانعملیاتی$/,net:/^سودزیانخالص$/,finance:/^هزینههایمالی$/,other:/^سایردرآمدهاوهزینههایغیرعملیاتی$/},
 BalanceSheet:{assets:/^جمعداراییها$/,debts:/^جمعبدهیها$/,equity:/^جمعحقوقمالکانه$/,inventory:/^موجودیموادوکالا$/,receivable:/^دریافتنیهایتجاریوسایردریافتنیها$/,capital:/^سرمایه$/,retained:/^سودزیانانباشته$/},
 CashFlow:{cash:/^جریانخالصورودخروجنقدحاصلازفعالیتهایعملیاتی$/}
};
function statement(t,d){
 const {find,read,value}=grid(t);
 if(!(value('B1')+' '+value('B2')).includes(d.periodEndToDate)||!key(t.description).includes('میلیونریال'))fail('layout');
 const facts={},addresses={},prior={},annual={};
 for(const [name,re] of Object.entries(mappings[t.aliasName])){
  const row=find(re);
  facts[name]=read('B',row);
  if(row)addresses[name]='B'+row;
  for(const col of ['C','D']){
   const date=(value(col+'1')+' '+value(col+'2')).match(/1[34]\d\d\/\d\d\/\d\d/)?.[0];
   if(date&&month(date)===month(d.periodEndToDate)-12)prior[name]=read(col,row);
   if(date&&month(date)===month(d.yearEndToDate)-12)annual[name]=read(col,row);
  }
 }
 if(!Object.values(facts).some(Number.isFinite))fail('fields');
 if([facts.assets,facts.debts,facts.equity].every(Number.isFinite)&&facts.assets!==facts.debts+facts.equity)fail('total');
 return {kind:t.aliasName,months:d.period,...facts,addresses,prior,annual};
}
function portfolio(t){
 const {find,read,value}=grid(t),row=find(/^جمع$/);
 if(!row||!key(value('B1')).includes('سرمایهمیلیونریال')||!key(value('C1')).includes('ارزشاسمی')||
  key(value('J1'))!=='انتهایدوره'||key(value('K2'))!=='بهایتمامشده'||key(value('L2'))!=='ارزشبازار'||!key(value('N2')).includes('ارزشهرسهمریال'))fail('layout');
 const holdings=t.cells.filter(c=>/^A\d+$/.test(c.address)&&c.rowSequence>2&&c.value&&!key(c.value).startsWith('جمع')).map(c=>{
  const i=c.address.slice(1),capital=read('B',i),nominal=read('C',i),price=read('N',i);
  return {name:clean(c.value),row:i,price,capital,nominal,cost:read('K',i),market:read('L',i),
    cap:price>0&&capital>0&&nominal>0?capital/nominal*price:null};
 }).filter(h=>h.market!=null||h.cost!=null);
 return {kind:'portfolio',cost:read('K',row),market:read('L',row),row,holdings};
}
function assembly(html,notice){
 const $=load(html),table=$('#ucAssemblyPRetainedEarning_grdAssemblyProportionedRetainedEarning');
 const date=clean($('#lblYearEndToDate').text());
 if(key($('#lblCompany').text().split(/نماد\s*:/).pop())!==key(notice.symbol)||!validDate(date)||!notice.title.includes(date))fail('identity');
 if(!key(table.find('th').text()).includes('میلیونریال'))fail('unit');
 const read=re=>{
  const matches=table.find('tr').toArray().filter(el=>re.test(key($(el).find('[id$="lblGridDescription"]').text())));
  return matches.length===1?number($(matches[0]).find('.spanFormattedValue').text()):null;
 };
 const net=read(/^سودزیانخالص$/),paid=read(/^سودسهاممصوبمجمعسالجاری$/),dps=read(/^سودنقدیهرسهمریال$/);
 if(paid==null||net==null)fail('layout');
 return {kind:'dividend',date,yearEnd:date,net,paid:Math.abs(paid),dps,payout:ratio(Math.abs(paid),net,100)};
}
function parse(html,notice,sheet){
 if([20,2020].includes(notice.type))return assembly(html,notice);
 const match=/var\s+datasource\s*=\s*(\{[\s\S]*?\})\s*;\s*<\/script>/.exec(html);
 if(!match)fail('document');
 const d=JSON.parse(match[1]),head=html.slice(0,match.index);
 const field=id=>clean(head.match(new RegExp('id="ctl00_'+id+'"[^>]*>([\\s\\S]{0,400}?)</(?:span|p)>'))?.[1]?.replace(/<[^>]*>/g,''));
 if(d.tracingNo!==notice.id)fail('tracing');
 if(d.type!==notice.type)fail('type');
 if(key(field('txbSymbol'))!==key(notice.symbol))fail('symbol');
 if(!validDate(d.periodEndToDate)||!notice.title.includes(d.periodEndToDate))fail('date');
 if(!validDate(d.yearEndToDate))fail('year');
 if(!key(field('pPriceNote')).includes('میلیونریال'))fail('unit');
 const expected=notice.type===58?['ProductionAndSales','ServicesAndSale','MonthlyOperatingRevenues','MonthlyPerformance','AchievedRevenue']:notice.type===8?['PeriodicPortfoAccepted']:[{0:'BalanceSheet',1:'IncomeStatement',9:'CashFlow'}[sheet]];
 const tables=d.sheets.flatMap(s=>s.tables).filter(t=>expected.includes(t.aliasName));
 if(tables.length!==1)fail('table');
 const t=tables[0],fact=notice.type===58?(['MonthlyPerformance','AchievedRevenue'].includes(t.aliasName)?special(t,d):sales(t,d)):notice.type===8?portfolio(t):statement(t,d);
 return {...fact,date:d.periodEndToDate,yearEnd:d.yearEndToDate,isic:field('lblISIC'),audited:d.isAudited,table:t.aliasName,
  // Keep every published cell, including footnotes and non-core tables, without executing report scripts.
  grids:d.sheets.flatMap(s=>s.tables.map(block=>({name:clean(block.title_Fa||block.aliasName),cells:block.cells.filter(c=>c.value!=null&&c.value!=='').map(c=>[c.address,clean(c.value)])})))};
}
module.exports={ReportError,parse,key,clean,month,number,ratio,growth,round,amount,toman,validDate};
