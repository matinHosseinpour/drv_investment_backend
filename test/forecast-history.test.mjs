import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import os from 'node:os';import path from 'node:path';
const require=createRequire(import.meta.url),{openStore}=require('../tools/store.cjs'),{ForecastHistory}=await import('../dist/forecast-history.js');
const dir=mkdtempSync(path.join(os.tmpdir(),'gold-issued-history-')),db={sql:openStore(dir)},history=new ForecastHistory(db);
const data={featureIds:['Y2','S'],models:[{id:'V1',featureIds:['Y2','S']}],gold:[['2026-12-09',4100]]},dataset=path.join(dir,'dataset.json');writeFileSync(dataset,JSON.stringify(data));
db.sql.prepare('INSERT INTO snapshots VALUES(?,?,?,?,?,?)').run('published',dataset,null,'2026-11-29T10:00:00Z','complete','{}');
let n=0;
function save(at,price,{live=true,features=['Y2','S'],model='V1',quality=false,snapshot='published',owner,reason=null}={}){
 const file=path.join(dir,'report-'+(++n)+'.json'),origin=at.slice(0,10),report={schemaVersion:'gold_multi_horizon_forecast_1',settings:{live,start:origin,featureProfile:'legacy',excludeFlagged:quality},calculatedAtUTC:at,forecastFingerprint:'fp-'+n,sourceAsOfDate:origin,originGold:3900,originBasis:{gold:{date:origin,status:'observed'}},inputAudit:{maxTrainingTarget:'2026-11-28'},modelSpecifications:[{id:model,featureIds:features}],selection:{featureIds:features},models:[{id:'m',maxTargetDate:'2026-11-28'}],records:[{targetDate:'2026-12-09',horizonDays:7,trainingCutoff:'2026-11-28',predictions:{[model]:{price}},modelIds:{[model]:'m'},lower:price==null?null:price-100,upper:price==null?null:price+100,calibration:{n:40},reasons:reason?{[model]:reason}:{}}]};
 writeFileSync(file,JSON.stringify(report));history.record(file,snapshot,owner);return {file,report};
}
const query=(owner='member',features,quality=false,cursor)=>history.query(owner,data,'2026-12-09',features,quality,cursor,new Date('2026-12-10T12:00:00Z'));
after(()=>{db.sql.close();rmSync(dir,{recursive:true,force:true});});
test('only published live outputs are archived, exactly once; historical refits and failed candidates never enter history',()=>{
 save('2026-11-29T11:00:00Z',1,{live:false});save('2026-11-29T12:00:00Z',2,{snapshot:'failed-candidate'});assert.equal(query().total,0);
 const first=save('2026-11-30T10:00:00Z',4000);history.record(first.file,'published');history.record(first.file,'published','another-member');assert.equal(query().total,1);
 assert.equal(query().updates[0].price,4000);assert.equal(query().actual.value,4100);
 // Editing the underlying dataset cannot rewrite an already issued forecast.
 writeFileSync(dataset,JSON.stringify({...data,gold:[['2026-12-09',9999]]}));assert.equal(query().updates[0].price,4000);writeFileSync(dataset,JSON.stringify(data));
});
test('the chart keeps the last issue per Tehran day while all hourly revisions remain immutable and persist after reopening',()=>{
 save('2026-12-01T10:00:00Z',4010);save('2026-12-01T21:00:00Z',4020);save('2026-12-02T10:00:00Z',4030);
 const r=query();assert.equal(r.total,4);assert.equal(r.timeline.length,4);assert.deepEqual(r.timeline.map(x=>x.price),[4000,4010,4020,4030]);assert.deepEqual(r.daily.map(x=>[x.issuedDay,x.price]),[['2026-11-30',4000],['2026-12-01',4010],['2026-12-02',4030]]);assert.equal(r.updates[1].issuedDay,'2026-12-02');assert.equal(r.daily.at(-1).targetDate,'2026-12-09');assert.equal(r.daily.at(-1).maxTrainingTarget,'2026-11-28');
 const second=openStore(dir);assert.equal(second.prepare('SELECT COUNT(*) n FROM forecast_issues').get().n,4);second.close();
});
test('custom factor histories are owner scoped and quality/model profiles never mix with the default public forecast',()=>{
 const selection=require('../engine/factor-selection.cjs').resolve(data,['Y2']);save('2026-12-02T11:00:00Z',5000,{features:['Y2'],model:selection.model.id,owner:'alice'});
 assert.equal(query('alice',['Y2']).total,1);assert.equal(query('bob',['Y2']).total,0);assert.equal(query('bob').total,4);
 save('2026-12-02T12:00:00Z',5100,{quality:true,owner:'alice'});assert.equal(query('alice',undefined,true).total,1);assert.equal(query('bob',undefined,true).total,0);
 assert.throws(()=>history.query('alice',data,'2026-02-30'));assert.throws(()=>query('alice',['INVALID']));assert.throws(()=>query('alice',undefined,false,'bad-cursor'));
});
test('stable bounded pagination retains every revision and missing predictions stay unavailable',()=>{
 for(let i=0;i<103;i++)save(new Date(Date.UTC(2026,11,3,0,i)).toISOString(),4200+i);
 save('2026-12-03T03:00:00Z',null,{reason:'missing_features:IM'});
 const all=[],seen=new Set();let cursor;
 do{const page=query('member',undefined,false,cursor);assert.ok(page.updates.length<=100);for(const row of page.updates){assert.ok(!seen.has(row.id));seen.add(row.id);all.push(row);}cursor=page.nextCursor;}while(cursor);
 assert.equal(all.length,108);assert.equal(all[0].price,null);assert.equal(all[0].reason,'missing_features:IM');assert.equal(query().daily.at(-1).price,null);
});

test('history uses an explicit Tehran server clock; future issues and unclosed target prices cannot leak',()=>{
 const at=new Date('2026-12-02T10:30:00Z'),r=history.query('member',data,'2026-12-09',undefined,false,undefined,at);
 assert.equal(r.serverNow,at.toISOString());assert.equal(r.today,'2026-12-02');assert.equal(r.timeZone,'Asia/Tehran');assert.equal(r.actual,null);assert.ok(r.timeline.every(p=>p.issuedAt<=r.serverNow));assert.ok(r.updates.every(p=>p.calculatedAtUTC<=r.serverNow));assert.equal(r.daily.at(-1).issuedDay,'2026-12-02');assert.equal(r.timeline.at(-1).issuedAt,'2026-12-02T10:00:00.000Z');assert.equal(r.timeline.at(-1).inputGold.value,3900);assert.equal(r.timeline.at(-1).sourceAsOfDate,'2026-12-02');
 const afterMidnight=history.query('member',data,'2026-12-09',undefined,false,undefined,new Date('2026-12-02T21:15:00Z'));assert.equal(afterMidnight.today,'2026-12-03');assert.equal(afterMidnight.actual,null);
 const flagged=history.query('member',{...data,goldFlaggedDates:['2026-12-09']},'2026-12-09',undefined,false,undefined,new Date('2026-12-10T12:00:00Z'));assert.equal(flagged.actual,null);
});

test('an explicit job with the default factors is private until a server publication exists',()=>{
 const before=query('other-account').total;
 save('2026-12-04T10:00:00Z',4900,{owner:'request-owner'});
 assert.equal(query('request-owner').updates[0].price,4900);
 assert.equal(query('other-account').total,before);
});
