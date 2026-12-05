import {test} from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{Engine}=require('../engine/gold-models-engine.js'),dates=require('../engine/gold-ridge-engine.js'),data=require('../seed/models.json');
test('gold refits at each daily origin using only matured earlier labels, independently of later outcomes',()=>{
 const origin='2024-02-13',engine=new Engine(data),models=engine.models(origin),next=engine.models(dates.addDays(origin,1));
 for(let i=0;i<models.length;i++){if(!models[i])continue;assert.equal(models[i].cutoff,'2024-02-12');assert.ok(models[i].maxTargetDate<origin);assert.equal(next[i].cutoff,'2024-02-13');assert.notEqual(models[i].id,next[i].id);}
 const changed=structuredClone(data);for(const row of changed.gold)if(row[0]>=origin)row[1]*=7;for(const rows of Object.values(changed.series))for(const row of rows)if(row[0]>origin)row[1]*=9;
 const again=new Engine(changed).models(origin);for(let i=0;i<models.length;i++)if(models[i]){assert.deepEqual(again[i].coef,models[i].coef);assert.equal(again[i].intercept,models[i].intercept);assert.equal(again[i].n,models[i].n);}
});
test('collected H15 tails retain old snapshot values, include pre-2000 warm-up and exclude target-day data',()=>{
 const {extend}=require('../engine/model-history-tail.cjs'),original={series:{DGS2:[['2026-12-03',123]],DGS10:[]},sources:[]},before=JSON.stringify(original),r=extend(original,'2026-12-04');assert.equal(r.series.DGS2.find(([d])=>d==='2026-12-03')[1],123);assert.ok(r.series.DGS2[0][0]<'2000-01-01');assert.ok(r.series.DGS10.at(-1)[0]<'2026-12-04');assert.equal(JSON.stringify(original),before);assert.equal(extend(r,'2026-12-04'),r);
});
