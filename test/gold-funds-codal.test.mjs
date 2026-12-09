import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {createCollector, normalizeNotice, selectAttachment, pythonWorkbook, parseFinancial, financialSheetUrl, WEEK_MS} = require('../engine/gold-funds-codal.cjs');
const now = Date.parse('2026-12-09T12:00:00Z');
const localPeriod = '1405/08/30';
const portfolio = {Symbol:'عيار', Title:'صورت وضعیت پورتفوی صندوق سرمایه گذاری دوره ۱ ماهه منتهی به ۱۴۰۵/۰۸/۳۰',
 PublishDateTime:'1405/09/01 16:27', Url:'/Reports/Attachment.aspx?LetterSerial=AAAAAAAAAAA', TracingNo:123456};
const finance = {...portfolio, Title:'اطلاعات و صورت های مالی دوره ۳ ماهه منتهی به ۱۴۰۵/۰۸/۳۰',
 PublishDateTime:'1405/09/16 11:52:56', Url:'/Reports/Decision.aspx?LetterSerial=FFFFFFFFFFF', TracingNo:123457};
const other = {...portfolio, Title:'تصمیمات مجمع صندوق', PublishDateTime:'1405/09/17 12:00', Url:'/Reports/Decision.aspx?LetterSerial=OOOOOOOOOOO'};
const attachment = (title, id) => `<tr onclick="window.open(&#39;DownloadFile.aspx?id=${id}&#39;);"><td><img src="../Images/xls.gif"></td><td>${title}</td><td>1405/09/01 16:29</td></tr>`;
const attachmentTable = (...rows) => `<table id="dgAttachmentList">${rows.join('')}</table>`;
const html = attachmentTable(attachment('صورت وضعیت پرتفوی (نقرسا) منتهی به 1405/08/30','silver'), attachment('صورت وضعیت پرتفوی نماد (عیار) منتهی به 1405/08/30','yyyy'));
const officialUnit = 'کلیه مبالغ درج شده به میلیون ریال می باشد';
const payload = (address, value, rowSequence, columnSequence, cellGroupName='Body') => ({address,value,rowSequence,columnSequence,cellGroupName});
function financialHtml(unit=officialUnit,balance=false){
 let table = {title_Fa:'صورت سود و زیان',cells:[
  payload('B1',`واقعی دوره منتهی به ${localPeriod}`,1,2,'Header'), payload('C1','واقعی دوره مشابه سال قبل 1404/08/30',1,3,'Header'),
  payload('A5','سود (زیان) فروش اوراق بهادار',5,1), payload('B5','-1200',5,2), payload('C5','12345',5,3),
  payload('A6','سود (زیان) تحقق نیافته نگهداری اوراق بهادار',6,1), payload('B6','0',6,2),
  payload('A17','سود (زیان) خالص',17,1), payload('B17','8400',17,2),
 ]};
 if(balance)table={title_Fa:'صورت خالص دارایی‌ها',cells:[
   payload('B1',`پایان عملکرد واقعی منتهی به ${localPeriod}`,1,2,'Header'),
   payload('A6','سرمایه گذاری در صندوق‌های سرمایه‌گذاری',6,1),payload('B6','0',6,2),
   payload('A11','موجودی نقد',11,1),payload('B11','72590',11,2),
   payload('A12','جمع دارایی‌ها',12,1),payload('B12','3394848639',12,2),
 ]};
 return `<p id="ctl00_pPriceNote">${unit}</p><script>var unrelated = 0;\n var datasource = ${JSON.stringify({
  title_Fa:'صورت‌های مالی صندوق سرمایه گذاری کالایی',period:3,periodEndToDate:localPeriod,publishDateTime:finance.PublishDateTime,
  tracingNo:finance.TracingNo,isAudited:false,sheets:[{code:balance?15:1,title_Fa:table.title_Fa,tables:[table]}],
 })};</script>`;
}

function makeWorkbook(sheets) {
 const rows = [
  ['صورت وضعیت پرتفوی'], ['برای ماه منتهی به ۱۴۰۵/۰۸/۳۰'], ['کلیه مبالغ به هزار ریال می باشد'], [], [],
  ['اطلاعات گواهی','1405/07/30','تغییرات طی دوره','1405/08/30'], ['نام اوراق','خالص ارزش فروش','فروش طی دوره','خالص ارزش فروش','درصد به کل دارایی‌ها'],
  ['شمش طلا',{value:7},null,{value:9007199254740993n.toString()}, {value:'0.7',percent:true}],
  ['گواهی سپرده سکه بهار آزادی',null,null,{value:'1000'},{value:'10'}],
  ['قرارداد اختیار معامله خرید شمش طلا',null,null,{value:'0'},{value:'0',percent:true}],
  ['شمش نقره',null,null,{value:'250'},{value:'5'}],
  ['جمع',null,null,{value:'5000'},{value:'99'}],
 ];
 const pnl = [['صورت وضعیت درآمدها'],['برای ماه منتهی به 1405/08/30'],['کلیه مبالغ به میلیون ریال می باشد'],[],
  ['شرح','طی آبان ماه','از ابتدای سال مالی'],['شرح','سود و زیان ناشی از فروش','سود و زیان ناشی از فروش'],
  ['جمع',{value:'-21'},{value:'123'}]];
 const script = `import io,json,sys,zipfile,html
sheets=json.load(sys.stdin)
b=io.BytesIO()
with zipfile.ZipFile(b,'w') as archive:
 archive.writestr('xl/workbook.xml','<workbook xmlns:r="urn:relationships"><sheets>'+''.join(f'<sheet name="{key}" r:id="r{i}"/>' for i,key in enumerate(sheets,1))+'</sheets></workbook>')
 archive.writestr('xl/_rels/workbook.xml.rels','<Relationships>'+''.join(f'<Relationship Id="r{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>' for i in range(1,len(sheets)+1))+'</Relationships>')
 archive.writestr('xl/styles.xml','<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="10"/></cellXfs></styleSheet>')
 for index, rows in enumerate(sheets.values(),1):
  xml=[]
  for n,row in enumerate(rows,1):
   cells=[]
   for col, value in enumerate(row):
    addr=chr(65+col)+str(n)
    if isinstance(value,dict):
     style=1 if value.get('percent') else 0
     cells.append(f'<c r="{addr}" s="{style}"><v>{value["value"]}</v></c>')
    elif value is not None:
     cells.append(f'<c r="{addr}" t="inlineStr"><is><t>{html.escape(value)}</t></is></c>')
   xml.append('<row>'+''.join(cells)+'</row>')
  archive.writestr(f'xl/worksheets/sheet{index}.xml','<worksheet><sheetData>'+''.join(xml)+'</sheetData></worksheet>')
sys.stdout.buffer.write(b.getvalue())`;
 const result = spawnSync(process.env.PYTHON_BIN || 'python3',['-c',script],{input:JSON.stringify(sheets ?? {Portfolio:rows,PnL:pnl})});
 assert.equal(result.status,0,result.stderr.toString());
 return result.stdout;
}

function fixture(fetchImpl){
 let state, clock=now;
 const collector = createCollector({readState:()=>state,writeState:value=>{state=value;},fetchImpl,clock:()=>clock,spacingMs:0,python:process.env.PYTHON_BIN});
 return {collector,step:ms=>{clock+=ms;}};
}

test('index identity and exact as-of preserve separate calendar dates and reject foreign file origins',()=>{
 const parsed = normalizeNotice(portfolio,'عیار',new Date(now));
 assert.equal(parsed.periodEnd,'2026-11-21');
 assert.equal(parsed.publishedAt,'2026-11-22T12:57:00.000Z');
 assert.equal(parsed.periodMonths,1);
 assert.equal(normalizeNotice(portfolio,'نقرسا',new Date(now)),null);
 assert.equal(normalizeNotice(portfolio,'عیار',new Date('2026-11-22T12:56:59Z')),null);
 assert.equal(normalizeNotice({...portfolio,Url:'https://example.com/Reports/Attachment.aspx?LetterSerial=AAAAAAAAAAA'},'عیار',new Date(now)),null);
 const pick = selectAttachment(html,parsed);
 assert.equal(new URL(pick.url).searchParams.get('id'),'yyyy');
 assert.equal(pick.added.publishedAt,'2026-11-22T12:59:00.000Z');
 assert.throws(()=>selectAttachment(attachmentTable(attachment('پرتفوی (نقرسا) 1405/08/30','silver')),parsed),/AMBIGUOUS_OR_MISSING/);
 assert.throws(()=>selectAttachment(attachmentTable(attachment('پرتفوی 1405/08/30','one'),attachment('پرتفوی 1405/08/30','two')),parsed),/AMBIGUOUS_OR_MISSING/);
});

test('financial sheet chooses only the verified current period and preserves zero and an undeclared currency',()=>{
 const notice=normalizeNotice(finance,'عیار',new Date(now)), url=financialSheetUrl(notice);
 const record=parseFinancial(financialHtml(),notice,url,now);
 assert.equal(record.realizedPnlRial,'-1200000000');
 assert.equal(record.unrealizedPnlRial,'0');
 assert.equal(record.cells.realized.cell,'B5');
 assert.equal(record.periodMonths,3);
 assert.equal(parseFinancial(financialHtml('بدون واحد'),notice,url,now).realizedPnlRial,null);
 assert.throws(()=>parseFinancial(financialHtml(),{...notice,periodEndNative:'1405/07/30'},url,now),/IDENTITY/);
});

test('legacy holdings and monthly schedules use closing columns and explicit units',async()=>{
 const period = '1403/07/14';
 const cell = value => ({value:String(value)});
 const title = `برای ماه منتهی به ${period}`;
 const profit = 'سود (زیان) ناشی از فروش';
 const bytes = makeWorkbook({
  Portfolio:[['صورت وضعیت پرتفوی'],[title],
   [null,'1403/06/14','تغییرات طی دوره',period], [null,null,'فروش طی دوره'],
   ['نام اوراق','خالص ارزش فروش','مبلغ فروش','خالص ارزش فروش','نسبت به کل دارایی‌ها'],
   [null,'ریال','ریال','هزار ریال','درصد'],
   ['تمام سکه طرح جدید0312 رفاه',cell(123),cell(44),cell(500),cell(50)],
   ['CD1GOC0001 گواهی سپرده پیوسته تمام سکه بهار آزادی',null,null,cell(190),cell(19)],
   ['" گواهی شمش طلا"',null,null,cell(300),cell(30)],
   ['اختیار خرید شمش طلا (GBBA05C2200)',null,null,cell(10),cell(1)],
   ['جمع',null,null,cell(1000),cell(100)]],
  Options:[['صورت وضعیت پرتفوی'],[title],[null,period],['نام اوراق','قیمت اعمال','تعداد اوراق'],
   ['اختیار خرید شمش طلا (GBBA05C2200)',cell(22000000),cell(5)]],
  History:[['صورت وضعیت درآمدها'],[title],[null,'طی 15 شهریورماه 1403 تا 14مهرماه 1403','از ابتدای سال مالی'],
   ['شرح',profit,profit],[null,'ریال','ریال'],['سکه',cell(0),cell(200)],
   ['شمش',cell(0),cell(300)],[null,cell(0),cell(500)]],
  UnverifiedTotal:[['صورت وضعیت درآمدها'],[title],[null,'طی ماه','از ابتدای سال مالی'],
   ['شرح',profit,profit],[null,'ریال','ریال'],['شمش',cell(45),cell(0)],[null,cell(45),cell(0)]],
  WrongPeriod:[['صورت وضعیت درآمدها'],[title],[null,'طی 15 شهریورماه 1403 تا 13مهرماه 1403','از ابتدای سال مالی'],
   ['شرح',profit,profit],[null,'ریال','ریال'],['جمع',cell(1000),cell(2000)]],
  NoUnit:[['صورت وضعیت درآمدها'],[title],[null,'طی ماه','از ابتدای سال مالی'],
   ['شرح','سود و زیان ناشی از تغییر قیمت','سود و زیان ناشی از تغییر قیمت'],['جمع',cell(-42),cell(99)]],
 });
 const result = await pythonWorkbook(bytes,period,{python:process.env.PYTHON_BIN});
 assert.deepEqual(result.rows.map(row=>[row.category,row.valueRial,row.weight]),[
  ['gold_coin','500000',0.5],['gold_coin','190000',0.19],['gold_bar','300000',0.3],['derivatives','10000',0.01],
 ]);
 assert.deepEqual(result.pnl.map(row=>[row.metric,row.reportedValue,row.valueRial,row.source.cell]),[
  ['realized','0','0','B8'],['unrealized','-42',null,'B5'],
 ]);
});

test('collector runs weekly, retains a bad revision, and respects source retry across funds',async()=>{
 const bytes=makeWorkbook();
 let calls=0, revised=false, rateLimited=false;
 const newer={...portfolio,PublishDateTime:'1405/09/18 11:19',Url:'/Reports/Attachment.aspx?LetterSerial=BBBBBBBBBBB'};
 const {collector,step}=fixture(async(url, opts)=>{
  assert.equal(opts.redirect,'error');
  calls++;
  const parsed=new URL(url);
  if(parsed.hostname==='search.codal.ir'){
   if(rateLimited)return new Response('rate limited',{status:429,headers:{'Retry-After':'3600'}});
   return Response.json({Page:1,Letters:[other,finance,revised?newer:portfolio]});
  }
  if(parsed.pathname.endsWith('Attachment.aspx'))return new Response(revised?attachmentTable(attachment('پرتفوی (نقرسا) 1405/08/30','silver')):html);
  if(parsed.pathname.endsWith('InterimStatement.aspx'))return new Response(financialHtml(officialUnit,parsed.searchParams.get('sheetId')==='15'));
  assert.equal(parsed.searchParams.get('id'),'yyyy');
  return new Response(bytes);
 });
 const funds=[{symbol:'عیار'}];
 const first=await collector.tick(funds), row=first.funds['عیار'];
 assert.equal(row.latestNotice.kind,'other');
 assert.equal(row.portfolio.holdings.find(h=>h.category==='gold_bar').valueRial,'9007199254740993000');
 assert.equal(row.portfolio.holdings.find(h=>h.category==='gold_bar').weight,0.7);
 assert.equal(row.portfolio.holdings.find(h=>h.category==='gold_coin').weight,0.1);
 assert.equal(row.portfolio.holdings.find(h=>h.category==='derivatives').valueRial,'0');
 assert.equal(row.portfolio.holdings.find(h=>h.category==='cash').valueRial,null);
 assert.equal(row.portfolio.realizedPnlRial,'-21000000');
 assert.equal(row.portfolio.unrealizedPnlRial,null);
 assert.equal(row.financial.realizedPnlRial,'-1200000000');
 assert.equal(row.financialBalance.cashRial,'72590000000');
 assert.equal(row.financialBalance.fundUnitsRial,'0');
 assert.equal(row.financialBalance.cells.cash.cell,'B11');
 assert.equal(Date.parse(row.schedule.nextAt),now+WEEK_MS);
 await collector.tick(funds); assert.equal(calls,5);
 step(WEEK_MS); revised=true;
 const failed=(await collector.tick(funds)).funds['عیار'];
 assert.equal(failed.reportedPortfolio.letterSerial,'BBBBBBBBBBB');
 assert.equal(failed.portfolio.letterSerial,row.portfolio.letterSerial);
 assert.equal(failed.portfolio.attachmentSha256,row.portfolio.attachmentSha256);
 assert.equal(failed.status,'stale');
 assert.equal(failed.financial.sheetUrl,row.financial.sheetUrl);
 step(60000);rateLimited=true;
 const before=calls;
 const limited=await collector.tick([{symbol:'عیار'},{symbol:'طلا'}]);
 assert.equal(calls,before+1);
 assert.equal(limited.funds['طلا'],undefined);
 assert.equal(limited.funds['عیار'].portfolio.letterSerial,row.portfolio.letterSerial);
 await collector.tick([{symbol:'طلا'}]);assert.equal(calls,before+1);
});

test('page cap and absent disclosures leave explicit coverage and never invent rows',async()=>{
 let calls=0;
 const {collector}=fixture(async()=>{calls++;return Response.json({Page:10,Letters:[other]});});
 const result=await collector.tick([{symbol:'عیار'}]);
 assert.equal(calls,3);
 assert.equal(result.funds['عیار'].indexCoverage,'bounded');
 assert.equal(result.funds['عیار'].error,'CODAL_SEARCH_BOUNDED');
 assert.equal(result.funds['عیار'].portfolio,null);
});

test('multiword symbols retain their query spelling and match under the existing normalized state key',async()=>{
 const {collector}=fixture(async(url)=>{
  assert.equal(new URL(url).searchParams.get('Symbol'),'رز ترنج');
  return Response.json({Page:1,Letters:[{...other,Symbol:'رزترنج'}]});
 });
 const result=await collector.tick([{symbol:'رز‌ترنج'}]);
 assert.equal(result.funds['رزترنج'].latestNotice.kind,'other');
 assert.equal(result.funds['رزترنج'].indexCoverage,'covered');
});
