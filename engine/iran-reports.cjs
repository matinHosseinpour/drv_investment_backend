'use strict';
const {load}=require('cheerio');
const {jalaliISO}=require('./calendar-iran.cjs');
const clean=value=>String(value??'').replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)&15))
 .replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[\u00ad\u200c-\u200f\u202a-\u202e]/g,' ').replace(/\s+/g,' ').trim();
const key=s=>clean(s).replace(/[\s():،‌-]/g,'');
function number(v){
 const raw=clean(v).replace(/٫/g,'.').replace(/^\(([\d.,٬]+)\)$/,'-$1');
 if(!/^-?(?:\d+|\d{1,3}(?:[,٬]\d{3})+)(?:\.\d+)?$/.test(raw))return null;
 const text=raw.replace(/[,٬]/g,'');
 const [whole,fraction='']=text.split('.');
 const digits=fraction.replace(/0+$/,'');
 if(!digits)return Number.isSafeInteger(+whole)?+whole:null;
 // A million-rial amount can contain fractions down to an individual rial.
 // Never round a published amount to make a reconciliation pass.
 if(digits.length>6||!Number.isSafeInteger(Number(whole+digits)))return null;
 const result=Number(text);
 const normalized=(text.startsWith('-')?'-':'')+Math.abs(Number(whole))+'.'+digits;
 return String(result)===normalized?result:null;
}
function reconciles(parts,total){
 if(![total,...parts].every(Number.isFinite))return false;
 const fixed=value=>{
  const [whole,decimal='']=String(value).split('.');
  return BigInt(whole+decimal.padEnd(6,'0'));
 };
 return parts.reduce((sum,value)=>sum+fixed(value),0n)===fixed(total);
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
 if(corrected!=null&&!reconciles([corrected,current],cumulative))fail('total');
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
   if(parts.every(Number.isFinite)&&!reconciles(parts,metric==='current'?current:cumulative))fail('total');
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
// Construction issuers publish realised revenue below other tables. The
// starting row moves when projects are added, so locate the dated headers.
function propertyIncome(t,d){
 const {find,read,value,cells}=grid(t);
 const total=find(/^جمع$/);
 const header=find(/^شرح$/);
 if(!header||!total||+total<=+header)fail('layout');
 const period=value('E'+header),year=value('F'+header);
 if(!key(period).includes('درآمدمحققشده')||!key(period).includes('یکماهه')||
    !key(year).includes('ازابتدایسالمالی')||!key(value('D'+header)).includes('اصلاح')||
    ![period,year].every(text=>text.includes(d.periodEndToDate))||
    !['E','F'].every(col=>cells.get(col+header)?.periodEndToDate===d.periodEndToDate))fail('layout');
 const months=12-month(d.yearEndToDate)+month(d.periodEndToDate);
 if(months<1||months>12||d.period!==1)fail('period');
 const current=read('E',total),cumulative=read('F',total),before=read('D',total);
 if(current==null||cumulative==null||before==null)fail('missing');
 if(!reconciles([before,current],cumulative))fail('total');
 const products=[];
 for(const cell of t.cells){
  if(!/^A\d+$/.test(cell.address))continue;
  const row=cell.address.slice(1);
  if(+row<=+header||+row>=+total||!clean(cell.value))continue;
  products.push({name:clean(cell.value),row,current:read('E',row),cumulative:read('F',row)});
 }
 if(!products.length)fail('layout');
 for(const field of ['current','cumulative']){
  const amounts=products.map(r=>r[field]);
  if(amounts.every(Number.isFinite)&&!reconciles(amounts,field==='current'?current:cumulative))fail('total');
 }
 return {kind:'sales',months,current,cumulative,currentCell:'E'+total,cumulativeCell:'F'+total,
  components:{},products,metric:'درآمد عملیاتی محقق‌شدهٔ پروژه‌ها'};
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
 if(current==null||cumulative==null||(!bank&&read(b,total)!=null&&!reconciles([read(b,total),current],cumulative)))fail('total');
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
 if(!(value('B1')+' '+value('B2')).includes(d.periodEndToDate))fail('layout');
 // The page-wide unit is mandatory in parse(). A missing duplicate table
 // note is fine, but an explicitly different table unit is a hard failure.
 if(key(t.description)&&!key(t.description).includes('میلیونریال'))fail('unit');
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
 if([facts.assets,facts.debts,facts.equity].every(Number.isFinite)&&!reconciles([facts.debts,facts.equity],facts.assets))fail('total');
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
 const symbols=[field('txbSymbol'),field('lblDisplaySymbol')].filter(Boolean);
 if(!symbols.length||symbols.some(s=>key(s)!==key(notice.symbol)))fail('symbol');
 if(!validDate(d.periodEndToDate)||!notice.title.includes(d.periodEndToDate))fail('date');
 if(!validDate(d.yearEndToDate))fail('year');
 if(!key(field('pPriceNote')).includes('میلیونریال'))fail('unit');
 const expected=notice.type===58?['ProductionAndSales','ServicesAndSale','MonthlyOperatingRevenues','MonthlyPerformance','AchievedRevenue','RealizedOperatingIncome']:notice.type===8?['PeriodicPortfoAccepted']:[{0:'BalanceSheet',1:'IncomeStatement',9:'CashFlow'}[sheet]];
 const tables=d.sheets.flatMap(s=>s.tables).filter(t=>expected.includes(t.aliasName));
 if(tables.length!==1)fail('table');
 const t=tables[0];
 let fact;
 if(notice.type===8)fact=portfolio(t);
 else if(notice.type!==58)fact=statement(t,d);
 else if(t.aliasName==='RealizedOperatingIncome')fact=propertyIncome(t,d);
 else if(['MonthlyPerformance','AchievedRevenue'].includes(t.aliasName))fact=special(t,d);
 else fact=sales(t,d);
 return {...fact,date:d.periodEndToDate,yearEnd:d.yearEndToDate,isic:field('lblISIC'),audited:d.isAudited,table:t.aliasName,
  // Keep every published cell, including footnotes and non-core tables, without executing report scripts.
  grids:d.sheets.flatMap(s=>s.tables.map(block=>({name:clean(block.title_Fa||block.aliasName),cells:block.cells.filter(c=>c.value!=null&&c.value!=='').map(c=>[c.address,clean(c.value)])})))};
}
module.exports={ReportError,parse,key,clean,month,number,ratio,growth,round,amount,toman,validDate};
