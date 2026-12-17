import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),registry=require('../engine/series-catalogue.cjs'),policy=require('../engine/access.cjs');
const {SeriesService}=await import('../dist/series.js');
const user=(permissions=[])=>({role:'user',access:{permissions:policy.normalize(permissions)}}),admin={role:'admin'};
test('one catalogue includes every packaged series plus operational markets and independently protected factors',()=>{
 const all=registry.catalogue(admin),archive=require('../seed/series-catalogue.json');assert.equal(new Set(all.map(e=>e.id)).size,all.length);for(const entry of archive.entries)assert.ok(all.some(e=>e.id===entry.id));
 for(const id of ['usd','usdt','factor.gold.Y2','factor.usd.CPI','data.gold.miningInputs.electricity','source.model.DGS2'])assert.ok(all.some(e=>e.id===id));
 assert.equal(registry.definition('factor.gold.C').featureProfile,'v22');
 for(const id of ['Y2','S','U','V','C','K','B','J']){
  const entry=registry.definition('factor.gold.v24.'+id);
  assert.equal(entry.featureProfile,'v24');assert.equal(entry.permission,'gold.factors.read');
 }
 for(const id of ['PHILC','BS','BL','BC','IGLN','GCNY','FXECB'])assert.ok(all.some(e=>e.id==='factor.gold.d1.'+id));
 const price=registry.catalogue(user(['gold.chart.read']));assert.deepEqual(price.map(e=>e.id),['gold']);assert.ok(!JSON.stringify(price).includes('nominal2y'));
 const macro=registry.catalogue(user(['datasets.chart.read']));assert.ok(macro.length>=300);assert.ok(macro.every(e=>e.kind==='archive'));assert.deepEqual(registry.catalogue(user()),[]);
 assert.ok(registry.catalogue(admin,'نرخ بهره دوساله').some(e=>e.id==='factor.gold.Y2'));
});
test('collected electricity and two-year observations retain precision, gaps, original units and provenance',()=>{
 for(const id of ['data.gold.miningInputs.electricity','data.gold.nominal2y']){const d=registry.definition(id),raw=registry.observations(id);assert.ok(raw.points.length>300);assert.ok(raw.points.some(p=>p[1]!==null&&p[1]!==Math.trunc(p[1])));assert.equal(d.observations,raw.points.filter(p=>Number.isFinite(p[1])).length);assert.equal(raw.points[0][0],d.firstDate);assert.ok(d.sourceUrl);assert.ok(d.archiveFile);assert.ok(d.contentSha256);assert.ok(raw.points.every((p,i)=>!i||p[0]>raw.points[i-1][0]));}
 const events=registry.observations('data.gold.akshayaTritiya');assert.deepEqual(events.points,[]);assert.ok(events.events.length);assert.equal(registry.definition('data.gold.akshayaTritiya').dataKind,'events');
});
test('series history enforces each actual source grant, including direct IDs and catalogue filters',()=>{
 const service=new SeriesService(null,null,null);assert.throws(()=>service.history(user(['gold.forecast.read']),'data.gold.nominal2y'),e=>e.getStatus()===403);assert.throws(()=>service.history(user(['datasets.chart.read']),'factor.gold.Y2'),e=>e.getStatus()===403);assert.throws(()=>service.history(admin,'../../.env'),e=>e.getStatus()===404);assert.throws(()=>service.catalogue(admin,{q:'x'}),e=>e.getStatus()===400);
 assert.throws(()=>service.history(user(['gold.forecast.read']),'factor.gold.d1.PHILC'),e=>e.getStatus()===403);
 const result=service.history(user(['datasets.chart.read']),'data.gold.nominal2y');assert.ok(result.points.length>6000);assert.equal(result.status,'archive');assert.ok(!('rows' in result));
});
