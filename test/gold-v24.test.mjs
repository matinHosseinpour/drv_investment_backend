import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const v=require('../engine/gold-v24.cjs'),report=require('../engine/gold-v24-report.cjs');
const dates=require('../engine/gold-ridge-engine.js');
const data=require('../engine/model-history-tail.cjs').extend(require('../engine/gold-v22.cjs').upgrade(
 require('../seed/models.json'),require('../seed/v22-inputs.json')),'2026-12-17');
const input=v.snapshot(data),rows=v.prepare(input);
const near=(x,y,tol=1e-10)=>assert.ok(Math.abs(x-y)<tol,x+' != '+y);

test('all five worked prices and both 3M bands follow the dated document tables',()=>{
 const tables=require('./fixtures/gpp-v24-december.json'),prices=[3647.26,3654.73,3741.75,3819.07,3854.29];
 for(const [i,h] of v.DEFAULTS.entries()){
  const x=[4.72,.14,.07,-.18,Math.log(6.6844/7),.0210263,Math.log(2*3645.39/(3987.53+3532.85)),v.january('2026-12-16',h)];
  const p=v.predict(3645.39,x,tables[h]);
  assert.equal(p.price.toFixed(2),prices[i].toFixed(2));
  if(h==='3M'){
   near(p.logReturn,.0557234243,1e-7);
   for(const [q,lo,hi] of [[9.908697,3232.37,4595.87],[15.512751,2926.16,5076.81]]){
    const band=v.bounds(p.price,.01775930283,q);
    near(band[0],lo,.01);near(band[1],hi,.01);
   }
  }
 }
});

test('session labels, clamp, January weekday exposure and rolling close transforms',()=>{
 assert.equal(v.shiftWeekdays('2026-12-14',-2),'2026-12-10');
 assert.equal(v.january('2026-12-31','1D'),1);
 assert.equal(v.january('2026-12-16','3M'),21);
 assert.equal(v.projectedDates('2026-12-31')['1D'],'2027-01-04');
 assert.equal(v.projectedDates('2026-08-31')['3M'],'2026-11-30');
 assert.equal(v.projectedDates('2026-12-16')['1M'],'2027-01-18');
 const i=rows.findIndex(r=>r.date==='2024-02-29'),r=rows[i];
 assert.equal(r.basis.cutoff,'2024-02-27');assert.equal(r.basis.previousCutoff,'2023-11-27');
 assert.equal(r.basis.fx,'2023-12-01');
 const prices=rows.slice(i-25,i+1).map(r=>r.p);
 near(r.x[6],Math.log(2*r.p/(Math.max(...prices)+Math.min(...prices))));
 near(r.x[5],Math.max(0,Math.log(r.p/rows.find(d=>d.date===r.basis.sixMonth).p)-.2306209763211177,rows[i-1].x[5]*2**(-1/63)));
 const squares=rows.slice(1,i+1).map((r,k)=>Math.log(r.p/rows[k].p)**2);
 const weights=squares.map((_,k)=>2**(-(i-1-k)/21)),sum=a=>a.reduce((s,n)=>s+n,0);
 near(r.vol,Math.sqrt(.5*sum(squares.map((s,k)=>s*weights[k]))/sum(weights)+sum(squares.slice(-252))/504));
});

test('the three month rate cutoff uses the scheduled day and joint rows only',()=>{
 const modified=structuredClone(data);
 modified.series.DGS10=modified.series.DGS10.filter(([d])=>d!=='2024-02-27');
 const r=v.prepare(v.snapshot(modified,'2024-02-29')).at(-1);
 assert.equal(r.basis.rates,'2024-02-26');
 assert.equal(r.basis.previousRates,'2023-11-27');
 const two=new Map(modified.series.DGS2),ten=new Map(modified.series.DGS10);
 near(r.x[0],two.get('2024-02-26'));
 near(r.x[3],ten.get('2024-02-26')-r.x[0]-ten.get('2023-11-27')+two.get('2023-11-27'));
});

test('a missing macro series stops the V24 issue without switching to another model',()=>{
 for(const key of ['DGS2','DGS10','EXCHUS']){
  const missing={...data,series:{...data.series,[key]:undefined}};
  const selection=report.resolve(missing);
  assert.equal(selection.model.id,v.ID);
  assert.throws(()=>report.build(missing,'forecast',{},selection),new RegExp('V24_MISSING_'+key));
 }
});

test('bad dates, finals, prices, stale rates, missing exact FX and short inputs fail closed',()=>{
 const change=gold=>v.prepare({...input,gold});
 assert.throws(()=>change([...input.gold,input.gold.at(-1)]),/INVALID_GOLD/);
 assert.throws(()=>change([...input.gold,['2026-12-05',42]]),/INVALID_GOLD/);
 assert.throws(()=>change([...input.gold,['2026-12-07',42,false]]),/INVALID_GOLD/);
 assert.throws(()=>change([...input.gold,['2026-12-07',0]]),/INVALID_GOLD/);
 assert.throws(()=>change([...input.gold,['2026-12-14',42]]),/SESSION_GAP/);
 assert.throws(()=>change(input.gold.slice(-1653)),/SHORT_HISTORY/);
 assert.throws(()=>v.prepare(input,'2026-12-16'),/AS_OF/);
 assert.throws(()=>v.prepare({...input,fx:input.fx.filter(([m])=>m!=='2024-05-01')}),/MISSING_EXCHUS/);
 assert.throws(()=>v.prepare({...input,rates:input.rates.slice(0,-12)}),/MISSING_JOINT_RATE/);
});

test('population-scale ridge with a constant column, an unclipped training outlier and clipped issue',()=>{
 const stats=new v.Moments(2);
 const x=Array.from({length:1000},(_,i)=>i===0?10000:i%5);
 for(let i=0;i<999;i++)stats.add([x[i],7],.001*x[i],i,i+1);
 assert.equal(stats.fit(),null);stats.add([x[999],7],.001*x[999],999,1000);
 const model=stats.fit(),mean=x.reduce((s,a)=>s+a,0)/x.length;
 const sd=Math.sqrt(x.reduce((s,a)=>s+(a-mean)**2,0)/x.length);
 near(model.means[0],mean);near(model.scales[0],sd);assert.equal(model.scales[1],1);
 near(model.coef[0],.001*sd/1.25);near(model.coef[1],0);
 assert.deepEqual(v.predict(2000,[1e6,-100],model).z,[4,-4]);
 const scores=Array.from({length:1261},(_,i)=>({score:i===0?9999:i}));
 const c=v.calibrate(scores,1,.001);
 assert.equal(c.n,1260);assert.equal(c.q80,1009);assert.equal(c.q95,1198);
 assert.equal(v.calibrate(scores.slice(0,503),1,.001),null);
});

test('truncated forecasts and widths equal full replay at three cutoffs, including leap day',()=>{
 const stops=['2019-12-31','2024-02-29','2026-03-02'];
 for(const h of v.DEFAULTS){
  const points=v.replay(rows,h,v.FEATURES,r=>stops.includes(r.date));
  assert.equal(points.length,3);
  for(const p of points){
   const cut=v.prepare(v.snapshot(data,p.origin),p.origin);
   const other=v.issue(cut,[h])[h];
   assert.deepEqual(other.prediction,p.prediction);
   assert.deepEqual(other.calibration,p.calibration);
   assert.ok(p.fit.maxTargetDate<p.cutoff);
   assert.ok(p.calibration.lastOutcomeDate<=p.origin);
  }
 }
});

test('calendar targets retain all origins and monthly parameters are fixed',()=>{
 const points=v.replay(rows,'1M',v.FEATURES,r=>r.date.startsWith('2024-01'));
 assert.equal(points.at(-1).target,'2024-02-29');
 assert.equal(points.at(-2).target,'2024-02-29');
 assert.notEqual(points.at(-1).origin,points.at(-2).origin);
 assert.equal(points[0].fit,points.at(-1).fit);
 assert.equal(points[0].cutoff,'2024-01-01');
 const last=rows.at(-1);
 const eligible=rows.filter(r=>r.date>=v.TRAIN&&r.x&&dates.addMonths(r.date,3)<=rows.findLast(r=>r.date<last.date.slice(0,7)+'-01').date);
 assert.equal(v.issue(rows,['3M'])['3M'].fit.n,eligible.length);
});

test('default, subset and archived formula identity stay separate, both interval levels survive RBAC',()=>{
 const sel=report.resolve(data);
 assert.equal(sel.model.id,v.ID);assert.deepEqual(sel.featureIds,v.FEATURES);
 const custom=report.resolve(data,['J','B']);
 assert.deepEqual(custom.featureIds,['B','J']);assert.equal(custom.custom,true);
 assert.equal(report.resolve(data,data.models[0].featureIds).model.id,'V22');
 const result=report.build(data,'horizons',{live:true},sel);
 assert.equal(result.records.length,63);assert.equal(result.calendarRecords.length,3);
 assert.deepEqual(result.horizons.map(r=>r.id),v.DEFAULTS);
 assert.equal(new Set(result.records.map(r=>r.originGold)).size,1);
 assert.equal(result.models.length,66);
 assert.ok(result.records.every(r=>r.date>result.settings.start&&r.actual===null));
 const view=require('../engine/access-report.cjs').forecastReport(result);
 assert.deepEqual(view.horizons.at(-1).endpoint.band95,result.horizons.at(-1).endpoint.band95);
 assert.equal(view.horizons[0].endpoint.terms,undefined);assert.equal(view.models,undefined);
 assert.ok(!JSON.stringify(view).includes('contributions'));
});

test('fixed-origin and revision jobs cannot read future macro values into fitted points',()=>{
 const originDate='2024-02-29',targetDate='2024-03-01';
 const selection=report.resolve(data,['Y2','C','B','J']);
 const altered=structuredClone(data);
 for(const r of altered.series.DGS2)if(r[0]>originDate)r[1]=99;
 for(const r of altered.gold)if(r[0]>originDate)r[1]*=2;
 const a=report.build(data,'backtest',{originDate},selection);
 const b=report.build(altered,'backtest',{originDate},selection);
 const id=selection.model.id;
 assert.equal(a.forecastFingerprint,b.forecastFingerprint);
 assert.notEqual(a.records[0].actual,b.records[0].actual);
 assert.ok(a.models.every(m=>m.coef.length===4&&m.maxTargetDate<'2024-02-01'));
 const revision=report.build(altered,'revision',{targetDate},selection);
 assert.equal(revision.records.at(-1).date,originDate);
 assert.equal(revision.records.at(-1).predictions[id].price,a.records[0].predictions[id].price);
 assert.ok(revision.records.every(r=>r.originDate<targetDate&&r.calibration.lastOutcomeDate<=r.originDate));
});
