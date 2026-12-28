import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import Database from 'better-sqlite3';
import api from '../engine/iran-exchange.cjs';
import report from '../engine/iran-reports.cjs';
import access from '../engine/access.cjs';
const {exchange,notice,PERIOD,GAP}=api;
const snapshot=name=>JSON.parse(gunzipSync(readFileSync(new URL('../seed/iran-'+name+'.json.gz',import.meta.url))));
const seed=snapshot('stocks'),issuers=snapshot('issuers');
const db=new Database(':memory:'),data=exchange(db,seed,issuers);
const channel=[ // 1405/10/07. Reference values only, never fed to the collector.
 ['آریا',14472,64011,85348,7112,37,143,25],
 ['کگاز',330,2801,3735,311,-3,63,62],
 ['سرود',667,6325,8433,703,-27,63,58],
 ['فایرا',9110,74154,98872,8239,-11,97,45],
 ['سخزر',255,3141,4188,349,-49,29,1],
 ['دشیمی',545,1919,2559,213,167,480,0],
 ['زقیام',589,4404,5872,489,10,114,0],
 ['زشگزا',263,2042,2723,227,2,89,0],
 ['کساوه',648,4614,6152,513,5,null,65],
 ['فنوال',1252,7778,10371,864,24,null,2]
];
test('Codal directory and independently extracted monthly figures',()=>{
 const list=data.list().items;
 assert.equal(list.filter(r=>r.market===0).length,414);
 assert.equal(list.filter(r=>r.market===1).length,308);
 for(const [symbol,...expected] of channel){
  const r=data.detail(symbol).monthly[0];
  assert.equal(r.date,'1405/09/30');
  assert.deepEqual([r.amount,r.ytd,r.annualized,r.avg,...[r.mom,r.yoy,r.exportPct].map(report.round)],expected,symbol);
  const sheet=data.grids(r.id,r.sheet).find(g=>g.cells.some(([k,v])=>k===r.cumulativeCell&&+v===r.cumulative));
  assert.ok(sheet);
 }
 assert.equal(data.detail('فرابورس').monthly[0].yoy.toFixed(0),'231');
 assert.equal(data.detail('سپاها').monthly[0].annualized,7662);
 assert.equal(data.detail('سپاها').monthly[0].months,2);
});
test('Corrections, cash flow, accounting identity, independent forecasts and portfolio evidence',()=>{
 const a=data.detail('آریا'),m=a.monthly[0],b=a.balances[0];
 assert.equal(m.annualAvg,5713);
 assert.equal(m.reported,68119);
 assert.equal(Math.round(m.realization),93);
 assert.equal(a.monthly.find(r=>r.date==='1405/03/31').id,1564992);
 assert.equal(a.quarters[0].revenue,281064927-56243333);
 assert.equal(b.assets,b.debts+b.equity);
 assert.equal(a.cash[0].cash,81791284);
 assert.equal(a.dividends[0].dps,5000);
 assert.equal(Math.round(a.stats.forecast),24485);
 assert.equal(a.stats.forwardPE,null);
 assert.equal(data.detail('کلوند').stats.cap,53125500);
 assert.equal(data.detail('وپخش').stats.nav,1362693680);
 assert.equal(data.detail('وبملت').stats.forwardPS,null);
 assert.deepEqual(data.detail('unknown').monthly,[]);
});
const letter={Symbol:'فرابورس',CompanyName:'فرابورس ایران',Title:'گزارش فعالیت ماهانه منتهی به ۱۴۰۵/۰۹/۳۰',TracingNo:1659885,PublishDateTime:'۱۴۰۵/۱۰/۰۶ ۱۴:۵۵:۵۹',Url:'/Reports/Decision.aspx?LetterSerial=QPOMCAt0J0l9zsNQbjWz9A%3d%3d&rt=5&let=58&ct=0&ft=-1'};
const index=JSON.stringify({Letters:[letter],Page:1});
function fixture(){
 const cells=[['G2','درآمد طی دوره یک ماهه'],['H2','درآمد از اول سال'],['A7','جمع'],['F7','10735670'],['G7','2546597'],['H7','13282267']].map(([address,value])=>({address,value,periodEndToDate:'1405/09/30',cellGroupName:'Header',columnSequence:address.charCodeAt(0)}));
 const d={periodEndToDate:'1405/09/30',yearEndToDate:'1405/12/29',tracingNo:letter.TracingNo,type:58,period:1,sheets:[{tables:[{aliasName:'ServicesAndSale',cells}]}]};
 return '<span id="ctl00_txbSymbol">فرابورس</span><p id="ctl00_pPriceNote">میلیون ریال</p><script>var datasource = '+JSON.stringify(d)+';</script>';
}
test('Parser rejects unexpected target, issuer, period, units and mismatched corrected totals',()=>{
 assert.equal(notice({...letter,Url:'https://example.com/Reports/Decision.aspx?LetterSerial=123456789'}),null);
 const n=notice(letter),html=fixture();
 assert.equal(report.parse(html,n,-1).current,2546597);
 for(const [a,b] of [['فرابورس','بورس'],['میلیون ریال','ریال'],['13282267','13282260'],['1659885','1660000'],['1405/09/30','1405/10/30']]){
  assert.throws(()=>report.parse(html.replace(a,b),n,-1));
 }
});
test('Access is opt-in, including admins. Analyst presets stay unchanged',()=>{
 assert.equal(access.can({role:'admin'},'iran_stocks.relay'),false);
 assert.ok(!access.presets.find(p=>p.id==='analyst').permissions.includes('iran_stocks.read'));
 assert.deepEqual(access.normalize(['iran_stocks.relay']),['iran_stocks.read','iran_stocks.relay']);
});
test('Global cooldown survives restart. No relay on service rate limit or human verification',()=>{
 for(const [body,code] of [['',429],['<title>تأیید کاربر</title>',0]]){
  const sql=new Database(':memory:'),e=exchange(sql),t=Date.now(),job=e.claim('server',t);
  assert.equal(e.claim('other',t),null);
  assert.equal(e.complete('server',job.token,body,code,0,t),false);
  const next=exchange(sql);
  assert.equal(next.claim('other',t+GAP),null);
  assert.equal(next.claim('server',t+PERIOD-1),null);
  assert.ok(next.claim('server',t+PERIOD));
  sql.close();
 }
});
test('Unavailable server delegates a single bounded job. Recheck lease, replay and provisional source',()=>{
 const sql=new Database(':memory:'),e=exchange(sql),now=Date.now(),j=e.claim('server',now);
 assert.equal(e.claim('server',now),null);
 e.complete('server',j.token,null,-1,0,now);
 const job=e.claim('u',now+GAP);
 assert.equal(job.url,j.url);
 const chunk={token:job.token,index:0,last:true,chunk:gzipSync(index).toString('base64')};
 assert.throws(()=>e.upload('different',chunk,now+GAP));
 assert.throws(()=>e.upload('u',{...chunk,index:1},now+GAP));
 assert.equal(e.upload('u',chunk,now+GAP),true);
 assert.throws(()=>e.upload('u',chunk,now+GAP));
 assert.equal(e.claim('u',now+GAP+1),null);
 const document=e.claim('u',now+2*GAP);
 assert.match(document.url,/^https:\/\/www\.codal\.ir\/Reports\/MonthlyActivity\.aspx/);
 const bytes=gzipSync(fixture());
 for(const i of [0,1])assert.equal(e.upload('u',{token:document.token,index:i,last:i===1,chunk:(i?bytes.subarray(20):bytes.subarray(0,20)).toString('base64')},now+2*GAP),true);
 assert.equal(e.detail('فرابورس').provisional,true);
 assert.equal(e.detail('فرابورس').monthly[0].amount,255);
 assert.equal(e.list().next,now+PERIOD);
 assert.ok(sql.prepare("SELECT 1 FROM ir_jobs WHERE k LIKE 'verify:%'").get());
 sql.close();
});
test('Legacy failures remain visible through a cooldown and recover once with the validated notice',()=>{
 const sql=new Database(':memory:'),t=Date.now();
 const e=exchange(sql),task=e.claim('server',t);
 e.complete('server',task.token,index,0,0,t);
 sql.exec("DELETE FROM ir_jobs;DELETE FROM ir_state WHERE k='repairVersion'");
 sql.prepare('INSERT INTO ir_issues VALUES(?,-1,?)').run(letter.TracingNo,'identity');
 sql.prepare("INSERT OR REPLACE INTO ir_state VALUES('after',?)").run(t+PERIOD);
 const v=exchange(sql);
 assert.equal(v.list().failures[0].queued,1);
 assert.equal(v.claim('server',t+10000),null);
 assert.equal(v.claim('browser',t+10000),null);
 const retry=v.claim('server',t+PERIOD-1);
 assert.equal(retry,null);
 const job=v.claim('server',t+PERIOD);
 assert.ok(job.url.includes('search.codal.ir'));
 v.complete('server',job.token,index,0,0,t+PERIOD);
 sql.exec("DELETE FROM ir_jobs WHERE k='directory'");
 const report=v.claim('server',t+PERIOD+GAP);
 assert.equal(report.url,api.reportUrl(notice(letter),-1));
 assert.ok(v.complete('server',report.token,fixture(),0,0,t+PERIOD+GAP));
 assert.equal(v.list().issues,0);
 assert.equal(v.list().recovered,1);
 assert.equal(v.detail('فرابورس').monthly[0].ytd,1328);
 assert.equal(exchange(sql).list().recovered,1);
 sql.close();
});
test('Invalid report stays quarantined by sheet. Only a newer parser replays cached server evidence',()=>{
 const sql=new Database(':memory:'),e=exchange(sql),t=Date.now(),task=e.claim('server',t);
 e.complete('server',task.token,index,0,0,t);
 sql.exec("DELETE FROM ir_jobs WHERE k='directory'");
 const job=e.claim('server',t+GAP);
 e.complete('server',job.token,fixture().replace('فرابورس','خطا'),0,0,t+GAP);
 assert.equal(e.list().failures[0].reason,'symbol');
 assert.equal(e.list().recovered,0);
 assert.equal(e.replay(),false);
 assert.equal(sql.prepare('SELECT count(*) n FROM ir_rejected').get().n,1);
 sql.exec('UPDATE ir_recovery SET revision=1');
 assert.equal(e.replay(),true);
 assert.equal(e.replay(),false);
 assert.equal(e.detail('فرابورس').monthly.length,0);
 sql.exec("UPDATE ir_recovery SET revision=1;UPDATE ir_rejected SET digest='bad'");
 assert.equal(e.replay(),true);
 assert.equal(e.list().failures[0].queued,1);
 assert.equal(e.list().issues,1);
 sql.close();
});
test('Server recovers without a participating device. Probes keep the shared lease, back off and respect bans',()=>{
 const sql=new Database(':memory:'),e=exchange(sql),t=Date.now(),job=e.claim('server',t);
 e.complete('server',job.token,null,-1,0,t);
 assert.equal(e.claim('server',t+59999),null);
 const probe=e.claim('server',t+60000);
 assert.equal(probe.url,job.url);
 assert.equal(e.claim('user',t+60000),null);
 e.complete('server',probe.token,null,502,0,t+60000);
 assert.equal(e.claim('server',t+179999),null);
 const check=e.claim('server',t+180000);
 e.complete('server',check.token,index,0,0,t+180000);
 assert.equal(e.list().fallback,false);
 assert.equal(e.claim('user',t+180000+GAP),null);
 const direct=e.claim('server',t+180000+GAP);
 e.complete('server',direct.token,null,429,2*PERIOD,t+180000+GAP);
 assert.equal(e.claim('server',t+180000+GAP+PERIOD),null);
 assert.equal(e.claim('user',t+180000+GAP+PERIOD),null);
 sql.close();
});

// Minimal, isolated grids using the observed addresses and report totals. No network.
function filing({symbol,id,type,period=1,date='1405/09/30',year='1405/12/29',alias,values,description=null}){
 const cells=Object.entries(values).map(([address,value])=>({address,value,periodEndToDate:date,columnSequence:address.charCodeAt(0),cellGroupName:'Header'}));
 const d={periodEndToDate:date,yearEndToDate:year,tracingNo:id,type,period,sheets:[{tables:[{aliasName:alias,description,cells}]}]};
 return {item:{id,type,symbol,title:'گزارش منتهی به '+date},html:'<span id="ctl00_lblDisplaySymbol">'+symbol+'</span><p id="ctl00_pPriceNote">کلیه مبالغ به میلیون ریال است</p><script>var datasource = '+JSON.stringify(d)+';</script>'};
}
test('Either Codal symbol field is valid. Conflicting or absent symbols and conflicting units are rejected',()=>{
 const {item,html}=filing({symbol:'جمکو',id:1589315,type:6,period:12,date:'1403/09/30',year:'1403/09/30',
  alias:'IncomeStatement',description:'میلیون ریال',values:{B1:'دوره منتهی به 1403/09/30',A21:'سود (زیان) خالص',B21:'1293417'}});
 assert.equal(report.parse(html,item,1).net,1293417);
 for(const text of [html.replace('جمکو','دیگر'),html.replace('جمکو',''),'<span id="ctl00_txbSymbol">دیگر</span>'+html]){
  assert.throws(()=>report.parse(text,item,1),/symbol/);
 }
 assert.throws(()=>report.parse(html.replace(':"میلیون ریال"',':"هزار ریال"'),item,1),/unit/);
 const m=filing({symbol:'مایکت',id:1657626,type:6,period:6,date:'1405/06/31',
  alias:'IncomeStatement',values:{B1:'دوره منتهی به 1405/06/31',A21:'سود (زیان) خالص',B21:'11646586'}});
 assert.equal(report.parse(m.html,m.item,1).net,11646586);
 assert.throws(()=>report.parse(m.html.replace('میلیون ریال','ریال'),m.item,1),/unit/);
 assert.throws(()=>report.parse(m.html.replace('دوره منتهی به 1405/06','دوره منتهی به 1405/05'),m.item,1),/layout/);
});
test('Reported sales fractions reconcile to one rial without treating invalid numbers as zero',()=>{
 assert.equal(report.number('(۹۹٫۵۵)'),-99.55);
 assert.equal(report.number('۴٬۰۸۰٬۴۳۶٫۴۵'),4080436.45);
 assert.equal(report.number('0.000001'),0.000001);
 for(const v of ['0.0000001','99.5.5','55,44','۱۲٪','',null,'9007199254740992'])assert.equal(report.number(v),null);
 const {item,html}=filing({symbol:'فالوم',id:1659297,type:58,year:'1406/06/31',alias:'ProductionAndSales',
  values:{N1:'یک ماهه',R1:'از ابتدای سال',Q2:'مبلغ فروش (میلیون ریال)',U2:'مبلغ فروش (میلیون ریال)',
   A10:'جمع فروش داخلی',Q10:'2705594',U10:'6147747',A16:'جمع فروش صادراتی',Q16:'1321226',U16:'2717814',
   A27:'جمع درآمد ارائه خدمات',Q27:'53716',U27:'141685',A39:'جمع برگشت از فروش',Q39:'-99.55',U39:'-316.55',
   A40:'تخفیفات',Q40:'0',U40:'0',A41:'جمع',M41:'4926493',Q41:'4080436.45',U41:'9006929.45'}});
 const r=report.parse(html,item,-1);
 assert.deepEqual([r.current,r.cumulative,r.components.returns.current],[4080436.45,9006929.45,-99.55]);
 assert.throws(()=>report.parse(html.replace('9006929.45','9006929.450001'),item,-1),/total/);
 assert.throws(()=>report.parse(html.replace('-99.55','-99.54'),item,-1),/total/);
});
test('Realized income is found by header and sum rows, separately from construction pre-sales',()=>{
 for(const [id,symbol,row,prior,current,ytd] of [[1659612,'ثشرق',101,267964,280773,548737],[1661655,'ثنوسا',33,0,0,0],[1661525,'ثشهر',102,25974471,1574128,27548599]]){
  const start=row-9;
  const {item,html}=filing({symbol,id,type:58,year:'1406/06/31',alias:'RealizedOperatingIncome',
   values:{['A'+start]:'شرح',['D'+start]:'درآمد محقق شده تا پایان قبل اصلاح شده',['E'+start]:'درآمد محقق شده طی دوره یک ماهه منتهی به 1405/09/30',
    ['F'+start]:'جمع درآمد محقق شده از ابتدای سال مالی تا 1405/09/30',['A'+(row-1)]:'جزء آزمایشی',['E'+(row-1)]:current,['F'+(row-1)]:ytd,
    ['A'+row]:'جمع',['D'+row]:prior,['E'+row]:current,['F'+row]:ytd}});
  const v=report.parse(html,item,-1);
  assert.deepEqual([v.current,v.cumulative,v.currentCell,v.cumulativeCell],[current,ytd,'E'+row,'F'+row]);
  assert.throws(()=>report.parse(html.replace('RealizedOperatingIncome','AssignedPropertiesProjects'),item,-1),/table/);
  assert.throws(()=>report.parse(html.replace('یک ماهه','سه ماهه'),item,-1),/layout/);
  assert.throws(()=>report.parse(html.replace('"D'+row+'","value":'+prior,'"D'+row+'","value":1'),item,-1),/total/);
 }
});
test('An overdue download gets a turn ahead of new history, without racing the server or retrying early',()=>{
 const sql=new Database(':memory:'),e=exchange(sql),t=Date.now(),task=e.claim('server',t);
 e.complete('server',task.token,index,0,0,t);
 sql.exec("DELETE FROM ir_jobs WHERE k='directory'; UPDATE ir_jobs SET priority=6 WHERE k LIKE 'report:%'");
 const first=e.claim('server',t+GAP);
 assert.match(first.url,/MonthlyActivity/);
 e.complete('server',first.token,null,-1,0,t+GAP);
 assert.equal(e.list().retrying,1);
 assert.equal(e.list().issues,0);
 const put=sql.prepare('INSERT INTO ir_jobs VALUES(?,?,?,?,?)');
 const body=sql.prepare("SELECT body FROM ir_jobs WHERE k LIKE 'report:%'").get().body;
 for(let i=0;i<300;i++)put.run('report:archive:'+i,body.replace('QPOMCAt0','ARCHIVE0'),6,0,0);
 put.run('verify:report:test',body.replace('QPOMCAt0','CHECKNOW'),5,t,1);
 put.run('report:future',body.replace('QPOMCAt0','NOTDUE00'),6,t+PERIOD,2);
 const relay=e.claim('device',t+2*GAP);
 assert.equal(relay.url,first.url);
 assert.equal(e.claim('server',t+60000+GAP),null);
 e.complete('device',relay.token,null,-1,0,t+2*GAP);
 const tick=t+60000+GAP;
 const fresh=e.claim('server',tick);
 assert.match(fresh.url,/ARCHIVE0/);
 e.complete('server',fresh.token,fixture(),0,0,tick);
 sql.exec("UPDATE ir_state SET v=2 WHERE k='phase'");
 const verification=e.claim('server',tick+GAP);
 assert.match(verification.url,/CHECKNOW/);
 e.complete('server',verification.token,fixture(),0,0,tick+GAP);
 sql.exec("UPDATE ir_state SET v=2 WHERE k='phase'");
 const retried=e.claim('server',tick+2*GAP);
 assert.equal(retried.url,first.url);
 e.complete('server',retried.token,fixture(),0,0,tick+2*GAP);
 assert.equal(e.list().retrying,1);
 assert.equal(sql.prepare("SELECT k FROM ir_jobs WHERE tries>0").get().k,'report:future');
 sql.close();
});
