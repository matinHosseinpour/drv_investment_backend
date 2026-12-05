import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),v22=require('../engine/gold-v22.cjs'),core=require('../engine/gold-models-engine.js'),factors=require('../engine/factor-selection.cjs'),fixed=require('../engine/gold-fixed-origin-engine.js'),dates=require('../engine/gold-ridge-engine.js'),seed=require('../seed/models.json'),supplement=require('../seed/v22-inputs.json');
const data=v22.upgrade(seed,supplement),near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
test('V22 preserves all 25 raw coefficients, rejects DXY, and archives earlier formulas without mutating data',()=>{
 assert.equal(v22.spec.model.coef.length,25);assert.equal(v22.spec.model.intercept,-28.4495942429);assert.deepEqual(v22.spec.model.featureIds.slice(-2),['IK','IM']);assert.deepEqual(v22.spec.model.coef.slice(-2),[-.4034206264,.039335329]);assert.equal(v22.spec.model.featureIds.includes('DXY'),false);
 assert.equal(data.models[0].id,'V22');assert.equal(data.modelArchive.length,14);assert.equal(seed.models.at(-1).id,'V20');assert.equal(v22.upgrade(data,supplement),data);assert.equal(factors.resolve(data).model.id,'V22');
 const model=v22.spec.model,x=Array(25).fill(1),R=-28.4495942429+model.coef.reduce((a,b)=>a+b,0);near(core.prediction(1000,x,model).price,1000*Math.exp(R/100));
});
test('daily Kijun uses only 26 valid completed weekday candles before origin and refuses stale history',()=>{
 const rows=[];for(let d='2025-01-01';rows.length<30;d=dates.addDays(d,1)){if([0,6].includes(new Date(d+'T00:00:00Z').getUTCDay()))continue;const c=100+rows.length;rows.push([d,c,c+2,c-2,c]);}
 const d={referenceDate:'2025-03-01',v22Inputs:{goldOhlc:rows},v20Inputs:{cot:[]},series:{CPIAUCNS:[]}},inputs=new v22.Inputs(d),last=rows.at(-1),at=inputs.at(last[0]);
 assert.equal(at.daily.date,rows.at(-2)[0]);near(at.daily.kijun,((128+2)+(103-2))/2);near(at.daily.value,100*Math.log(128/115.5));assert.equal(inputs.at('2025-03-01').daily.value,null);
 const corrupt=[...rows.slice(0,-1),[last[0],1000,900,1100,1000]];assert.equal(v22.candles(corrupt,d.referenceDate).length,29);assert.equal(v22.validCandle(['2025-02-01',100,110,90,100]),false);
});
test('monthly cloud respects the 26-month displacement, all confirmations, and 78 consecutive months',()=>{
 const months=new Map();for(let i=0;i<78;i++){const m=dates.addMonths('2000-01-01',i).slice(0,7),c=100+i;months.set(m,{high:c+2,low:c-2,close:c,lastDate:m+'-28'});}
 const last=[...months.keys()].at(-1),r=v22.cloud(months,last);near(r.T,173);near(r.K,164.5);near(r.A,142.75);near(r.B,125.5);assert.equal(r.bullish,true);near(r.value,100*Math.log(177/142.75));
 const flat=new Map([...months].map(([m,r])=>[m,{...r,high:110,low:90,close:100}]));assert.equal(v22.cloud(flat,last).value,0);
 const bearish=new Map([...months].map(([m,r],i)=>{const c=1000-i;return [m,{...r,high:c+2,low:c-2,close:c}];}));assert.equal(v22.cloud(bearish,last).bearish,true);assert.ok(v22.cloud(bearish,last).value<0);
 months.delete('2000-01');assert.equal(v22.cloud(months,last).value,null);
});
test('COT buffers include exceptional releases and CPI fallback never takes a later month',()=>{
 assert.equal(v22.cotAvailability({reportDate:'2018-12-24'}),'2019-02-02');assert.equal(v22.cotAvailability({reportDate:'2013-10-01'}),'2013-11-12');assert.equal(v22.cotAvailability({reportDate:'2026-11-17',availableDate:'2026-11-20',publicationBasis:'official_2026_publication_schedule'}),'2026-11-27');
 const inputs=new v22.Inputs({referenceDate:'2026-01-01',series:{CPIAUCNS:[['2024-09',100],['2024-11',100],['2025-09',110],['2025-11',150]]},v20Inputs:{cot:[]}}),r=inputs.inflationAt('2025-12-10');assert.equal(r.period,'2025-09');assert.equal(r.fallback,true);near(r.value,100*Math.log(1.1));
});
test('explicit future CPI and COT assumptions remain scenarios and never invent technical candles',()=>{
 const engine=new core.Engine(data),source=engine.joint.at(-1),row={...source,date:'2027-01-15'};
 const result=engine.features(row,{joint:engine.joint,previousK:engine.lastK,cot:date=>({value:date>='2027-01-01'?50:30,projected:true}),monthly:(key,m)=>({period:m,value:key==='cpi'?(m==='2026-11'?400:350):key==='gold'?3500:100,projected:true})});
 near(result.values[20],20);near(result.values[22],100*Math.log(400/350));assert.equal(result.basis.cpiInflation.projected,true);assert.equal(result.values[23],null);assert.equal(result.values[24],null);
});
test('V22 final factors are fitted at each daily origin using matured labels, while matching legacy factors retain their original semantics',()=>{
 const engine=new core.Engine(data),row=engine.history.at(-1),model=engine.models('2026-11-27')[0];assert.equal(row.values.length,25);assert.ok(row.values.every(Number.isFinite));assert.equal(model.featureIds.length,25);assert.ok(model.n>=252&&model.n!==4837);assert.ok(model.maxTargetDate<'2026-11-27');assert.equal(model.cutoff,'2026-11-26');assert.equal(model.lambda,.25);assert.notEqual(engine.models('2026-11-01')[0].cutoff,engine.models('2026-11-27')[0].cutoff);
 const oldSelection=factors.resolve(data,data.featureIds.slice(0,23)),legacy=factors.dataset(data,oldSelection);assert.equal(oldSelection.model.id,'V20');assert.equal(legacy.featureProfile,'legacy');const old=new core.Engine(seed).models('2026-11-27').at(-1),matching=new core.Engine(legacy).models('2026-11-27').find(m=>m.version==='V20');assert.deepEqual(matching.coef,old.coef);assert.equal(matching.intercept,old.intercept);const context=factors.factorContext(legacy,['X','A'],'2026-01-01','2026-11-27','old'),original=factors.factorContext(seed,['X','A'],'2026-01-01','2026-11-27','old');assert.deepEqual(context,original);const technical=factors.factorContext(legacy,['IK','IM'],'2026-01-01','2026-11-27','old'),finalTechnical=factors.factorContext(data,['IK','IM'],'2026-01-01','2026-11-27','old');assert.deepEqual(technical,finalTechnical);assert.ok(technical.series.every(s=>s.observations>100));assert.equal(factors.selectReport(new core.Engine(data).run({start:'2026-01-01',end:'2026-11-30'}),factors.resolve(data)).settings.featureProfile,'v22');
 const custom=factors.resolve(data,['IK','Y2']);assert.equal(custom.custom,true);const selected=new core.Engine(factors.dataset(data,custom)).models('2026-11-27')[0];assert.deepEqual(selected.featureIds,['Y2','IK']);assert.ok(selected.n>252);
});
test('frozen V22 forecasts exclude all later OHLC, CPI, macro inputs and outcomes before fitting',async()=>{
 const start='2024-02-01',frozen=fixed.freezeData(data,start);assert.equal(frozen.featureProfile,'v22');assert.ok(frozen.v22Inputs.goldOhlc.every(r=>r[0]<=start));assert.ok(frozen.series.CPIAUCNS.every(r=>r[0]<'2024-02'));assert.equal(frozen.models[0].coef,undefined);
 const changed=structuredClone(data);changed.gold=changed.gold.map(([d,p])=>[d,d>start?p*5:p]);changed.v22Inputs.goldOhlc=changed.v22Inputs.goldOhlc.map(r=>r[0]>start?[r[0],...r.slice(1).map(v=>v*20)]:r);changed.series.CPIAUCNS=changed.series.CPIAUCNS.map(([d,p])=>[d,d>='2024-02'?p*9:p]);
 const a=await new fixed.Engine(data).run({originDate:start}),b=await new fixed.Engine(changed).run({originDate:start});assert.equal(a.forecastFingerprint,b.forecastFingerprint);assert.ok(a.models.length>100);assert.ok(a.models.every(m=>m.featureIds.length===25&&m.maxTargetDate<=start));
});
