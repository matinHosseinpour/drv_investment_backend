import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import Database from 'better-sqlite3';
import exchangeModule from '../engine/iran-exchange.cjs';
import metrics from '../engine/iran-overview.cjs';

const snapshot=name=>JSON.parse(gunzipSync(readFileSync(new URL('../seed/iran-'+name+'.json.gz',import.meta.url))));
const seed=snapshot('stocks'),issuers=snapshot('issuers');
const db=new Database(':memory:'),data=exchangeModule.exchange(db,seed,issuers);
const {adjusted,history,marketTrend,trailing}=metrics;
test('audited aluminum statement supersedes the preliminary one, no channel totals in the calculation',()=>{
 const a=data.detail('فایرا'),o=a.overview;
 assert.equal(a.profits[0].id,1652056);
 assert.equal(a.profits[0].audited,true);
 assert.equal(o.yearEnd,'1405/12/29');
 assert.equal(o.monthly.length,9);
 assert.equal(o.monthly.at(-1).mom,null);
 assert.deepEqual(o.monthly.slice(0,8).map(x=>Math.round(x.mom)),[-11,-2,10,66,27,-53,45,-25]);
 assert.deepEqual(o.years.map(r=>r.id),[1056661,1224726,1394056,1577748]);
 assert.equal(o.years.at(-1).paid,49600000);
 assert.deepEqual(o.comparisons.map(v=>[v.kind,v.current]),[['month',9110],['average',8239],['total',74154]]);
 assert.deepEqual([0,2].map(i=>Math.round(o.comparisons[i].change)),[97,177]);
 assert.equal(Math.round(o.gauges.exportShare),45);
 assert.equal(o.gauges.operating.toFixed(2),'48.42');
 assert.equal(o.gauges.receivables,68345570*100/(437057072+446006432-150737973));
 assert.equal(o.adjustment.profit,18525-314-2268);
 assert.equal(o.adjustment.margin.toFixed(2),'35.75');
 assert.equal(o.projected,35347);
 assert.equal(o.estimate,a.stats.forecast);
 assert.equal(o.parts.deposit,null);
 assert.equal(o.parts.dividend,null);
 assert.equal(o.quarters.length,8);
 assert.equal(o.quarters.filter(q=>Number.isFinite(q.adjustedMargin)).length,8);
 assert.equal(o.quarters[0].baseId,1573451);
 assert.equal(o.quarters[0].revenue,446006432-250818413);
 assert.equal(o.quarters[0].operating,215958453-99881485);
 const first=a.revisions.find(r=>r.id===1612233&&r.kind==='IncomeStatement');
 assert.equal(history([first],id=>data.grids(id,1)).adjustment.margin.toFixed(2),'35.02');
});
test('margin reconstruction on independent Codal figures in million rials',()=>{
 // Original filings 1565160, 1642468, 1603883, 1609145. Published margin precision differs.
 for(const [revenue,net,income,other,expected] of [
  [17197493,7421716,305429,697001,'37.27'],
  [35437549,17189234,182234,4064251,'36.5'],
  [156427793,48277377,2671420,8781185,'23.54'],
  [50299558,5096910,91535,150028,'9.66'],
 ]){
  assert.equal(adjusted({revenue,net,other},income).margin.toFixed(expected.split('.')[1].length),expected);
 }
 const kg=data.detail('کگاز').overview;
 assert.equal(kg.adjustment.nonOperatingIncome,0);
 assert.equal(kg.adjustment.profit,218);
 assert.equal(kg.adjustment.margin.toFixed(1),'12.8');
 assert.equal(kg.quarters[0].adjustedMargin,null);
 assert.equal(kg.quarters[0].operating,null);
 assert.equal(kg.projected,478);
});
test('missing and ambiguous data do not become zeroes or profits',()=>{
 const p={revenue:100000,net:60000,other:0};
 assert.equal(adjusted(p,null),null);
 assert.equal(adjusted({...p,other:null},0),null);
 assert.equal(adjusted({...p,revenue:0},0),null);
 assert.equal(adjusted({...p,net:-60000},0).margin,-60);
 assert.equal(adjusted({...p,net:0},0).margin,0);
 const [row]=data.detail('آریا').profits;
 const sheets=data.grids(row.id,1);
 assert.equal(history([row],()=>[...sheets,...sheets]).adjustment,null);
 const empty=data.detail('unknown').overview;
 assert.equal(empty.gauges.payout,null);
 assert.equal(empty.projected,null);
 assert.equal(empty.estimate,null);
 assert.deepEqual(empty.monthly,[]);
 assert.equal(data.detail('وبملت').overview.projected,null);
});
test('dated comparative columns fill gaps without changing the main financial series',()=>{
 const a=data.detail('آریا'),o=a.overview;
 assert.equal(a.quarters.length,6);
 assert.equal(o.quarters.length,8);
 assert.equal(o.quarters[6].revenue,504243307-333918695);
 assert.equal(o.quarters[7].operating,105833642-66999226);
 assert.equal(o.quarters[7].column,'C');
 assert.equal(o.quarters[0].adjustedMargin.toFixed(1),'19.5');
 assert.equal(o.adjustment.margin.toFixed(1),'17.9');
 assert.equal(o.projected,15269);
 assert.equal(o.comparisons[1].base,5713);
 assert.equal(o.gauges.payoutCount,1);
 const wrong=history(a.profits,id=>{
  const tables=data.grids(id,1);
  for(const g of tables)g.cells=g.cells.filter(([k])=>k!=='C1');
  return tables;
 });
 assert.ok(!wrong.quarters.some(q=>q.column==='C'));
});
test('valuation uses the last quote each quarter and only statements already published',()=>{
 const row={id:1,date:'1405/03/31',yearEnd:'1405/12/29',months:3,kind:'IncomeStatement',published:'1405/04/20 09:10:11',revenue:20,net:5,prior:{revenue:10,net:3},annual:{revenue:90,net:8}};
 assert.equal(trailing(row,'revenue'),100);
 assert.equal(trailing({...row,months:6},'revenue'),null);
 assert.equal(trailing({...row,prior:{}},'revenue'),null);
 const result=marketTrend(['1405/03/31','1405/04/30','1405/06/31','1405/07/30'].map((date,id)=>({cap:100,date,id})),
  [row,{...row,id:2,net:15,published:'1405/07/01 08:00:00'}],row.yearEnd);
 assert.deepEqual(result.map(q=>[q.id,q.pe,q.ps]),[[0,null,null],[2,10,1],[3,5,1]]);
 const copper=data.detail('فملی');
 assert.equal(copper.overview.market.at(-1).cap,37684800000);
 assert.equal(copper.overview.market.at(-1).pe,null);
 const k=data.detail('کلوند');
 assert.equal(k.overview.market.at(-1).pe,k.stats.pe);
});
test('a manual symbol request includes four distinct assemblies, once per collection window',()=>{
 const sql=new Database(':memory:'),e=exchangeModule.exchange(sql,[],issuers),now=Date.now();
 e.prioritize('فایرا',now);
 e.prioritize('فایرا',now+1);
 assert.equal(sql.prepare("SELECT count(*) n FROM ir_jobs WHERE k LIKE 'symbol:%'").get().n,4);
 sql.prepare("DELETE FROM ir_jobs WHERE k!='symbol:فایرا:20'").run();
 sql.prepare("INSERT OR REPLACE INTO ir_state VALUES('next',?)").run(now+1000);
 const task=e.claim('server',now);
 assert.equal(new URL(task.url).searchParams.get('LetterType'),'20');
 const Letters=[1404,1404,1403,1402,1401,1400].map((year,i)=>({
  Symbol:'فایرا',CompanyName:'آلومینیوم ایران',Title:'تصمیمات مجمع عمومی عادی سالیانه منتهی به '+year+'/12/29',
  TracingNo:8000000+i,PublishDateTime:'1405/05/01 13:00:00',Url:'/Reports/Decision.aspx?LetterSerial=abcabcabcabc&let=20'
 }));
 assert.ok(e.complete('server',task.token,JSON.stringify({Letters,Page:1}),0,0,now+1));
 assert.deepEqual(sql.prepare("SELECT k FROM ir_jobs WHERE k LIKE 'report:%' ORDER BY k").all().map(r=>r.k),
  [0,2,3,4].map(i=>'report:'+(8000000+i)+':-1'));
 sql.close();
});
