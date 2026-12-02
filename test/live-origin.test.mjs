import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{liveOrigin}=require('../engine/live-origin.cjs'),{freezeData}=require('../engine/gold-fixed-origin-engine.js'),{Engine}=require('../engine/gold-target-revision-engine.js'),v22=require('../engine/gold-v22.cjs');
const seed=require('../seed/models.json'),supplement=require('../seed/v22-inputs.json');
test('today uses independently dated Treasury observations and a genuine quote without extending observed history',()=>{
 const archive=structuredClone(seed),date='2026-12-02';archive.series.DGS2.push(['2026-12-01',4.5]);archive.series.DGS10.push(['2026-11-30',4.8]);archive.provisionalQuotes=[{date,value:3700,status:'provisional',observedAtUTC:'2026-12-01T22:00:00Z'}];
 const context=new Engine(freezeData(archive,date)),before=JSON.stringify(archive),n=context.history.length,row=liveOrigin(context,archive,date);
 assert.equal(row.y2,4.5);assert.equal(row.y10,4.8);assert.equal(row.liveBasis.treasuries.DGS2.date,'2026-12-01');assert.equal(row.liveBasis.treasuries.DGS10.date,'2026-11-30');assert.equal(row.p,3700);assert.equal(context.history.length,n);assert.equal(JSON.stringify(archive),before);assert.equal(context.historyMap.has(date),false);
});
test('missing or stale daily inputs and technical candles remain unavailable rather than being monthly-carried',()=>{
 const archive=v22.upgrade(structuredClone(seed),supplement),date='2026-12-02';archive.v22Inputs.goldOhlc=[];archive.series.DGS2=archive.series.DGS2.filter(r=>r[0]<'2026-11-24');
 const row=liveOrigin(new Engine(freezeData(archive,date)),archive,date);
 assert.ok(!Number.isFinite(row.y2));for(const id of ['IK','IM'])assert.ok(!Number.isFinite(row.values[archive.featureIds.indexOf(id)]));assert.equal(row.liveBasis.featureCarry.some(r=>['Y2','IK','IM'].includes(r.id)),false);
});
