import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';import path from 'node:path';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),e=require('../engine/calendar-sources.cjs'),directory=mkdtempSync(path.join(os.tmpdir(),'chart-calendar-'));process.env.STORAGE_DIR=directory;
const {Db}=await import('../dist/db.js'),{CalendarService}=await import('../dist/calendar.js'),db=new Db(),service=new CalendarService(db),user={id:'calendar-editor'};
const bls=e.sources.find(s=>s.id==='bls'),ff=e.sources.find(s=>s.id==='forexfactory');
function ics(date='20261204T083000',uid='jobs',status='CONFIRMED'){return `BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:${uid}\nDTSTART;TZID=US-Eastern:${date}\nSUMMARY:Employment Situation\nSTATUS:${status}\nEND:VEVENT\nEND:VCALENDAR`;}
after(async()=>{await service.onModuleDestroy();db.onApplicationShutdown();rmSync(directory,{recursive:true,force:true});});
test('BLS legacy timezone resolves to New York, including US DST, independently of server timezone',()=>{
 assert.equal(e.parse(bls,ics())[0].startsAt,'2026-12-04T13:30:00.000Z');assert.equal(e.parse(bls,ics('20260702T083000'))[0].startsAt,'2026-07-02T12:30:00.000Z');
 assert.equal(e.zonedTime('2026-03-08','02:30'),null);assert.equal(e.zonedTime('2026-12-04','17:00','Asia/Tehran'),'2026-12-04T13:30:00.000Z');assert.equal(e.validDay('2026-02-31'),false);
});
test('official combined releases deduplicate secondary component entries without collapsing unrelated PMI releases',()=>{
 const official=e.parse(bls,ics()),secondary=e.parse(ff,JSON.stringify([{title:'Non-Farm Employment Change',country:'USD',date:'2026-12-04T08:30:00-05:00',impact:'High'},{title:'Unemployment Rate',country:'USD',date:'2026-12-04T08:30:00-05:00',impact:'High'},{title:'ISM Manufacturing PMI',country:'USD',date:'2026-12-04T10:00:00-05:00',impact:'High'},{title:'ISM Services PMI',country:'USD',date:'2026-12-04T11:00:00-05:00',impact:'High'}]));
 const result=e.deduplicate([...secondary,...official]);assert.equal(result.filter(r=>r.kind==='employment').length,1);assert.equal(result.find(r=>r.kind==='employment').sourceId,'bls');assert.equal(result.filter(r=>r.kind==='pmi').length,2);
});
test('calendar import is idempotent and preserves source attribution and exact original dates',()=>{
 service.import(bls,ics());const a=service.list().events.find(x=>x.sourceId==='bls');service.import(bls,ics());const b=service.list().events.find(x=>x.id===a.id);assert.equal(a.version,b.version);assert.equal(b.date,'2026-12-04');assert.ok(b.sourceUrl.startsWith('https://www.bls.gov/'));assert.equal(b.title,'گزارش اشتغال؛ NFP، بیکاری و دستمزد');
});
test('shared manual CRUD validates Persian-input ISO dates, avoids fake times and rejects stale versions',()=>{
 const created=service.create(user,{title:'رویداد آزمایشی',date:'2026-12-05',category:'manual',country:'IR',description:'توضیح'}).event;assert.equal(created.startsAt,null);assert.equal(created.timePrecision,'date');
 const changed=service.edit(user,created.id,{version:created.version,title:'عنوان جدید',time:'09:45'}).event;assert.equal(changed.startsAt,'2026-12-05T06:15:00.000Z');assert.throws(()=>service.edit(user,created.id,{version:created.version,title:'قدیمی'}),x=>x.getStatus()===409);
 assert.throws(()=>service.create(user,{title:'نامعتبر',date:'2026-02-31'}));assert.throws(()=>service.create(user,{title:{nested:'invalid'},date:'2026-12-05'}));
 const hidden=service.edit(user,created.id,{version:changed.version},true).event;assert.ok(hidden.hidden);assert.ok(!service.list().events.some(x=>x.id===created.id));const restored=service.edit(user,created.id,{version:hidden.version},false).event;assert.equal(restored.hidden,false);assert.equal(restored.title,'عنوان جدید');
});
test('official edits and deletion survive refetch; secondary copies cannot resurrect the hidden release',()=>{
 service.import(ff,JSON.stringify([{title:'Unemployment Rate',country:'USD',date:'2026-12-04T08:30:00-05:00',impact:'High'}]));
 let a=service.list().events.find(x=>x.sourceId==='bls');a=service.edit(user,a.id,{version:a.version,title:'توضیح مدیر',date:'2026-12-06'}).event;service.import(bls,ics());assert.equal(service.list().events.filter(x=>x.kind==='employment').length,1);assert.equal(service.list().events.find(x=>x.id===a.id).date,'2026-12-06');
 a=service.edit(user,a.id,{version:a.version},true).event;service.import(bls,ics());assert.ok(!service.list().events.some(x=>x.kind==='employment'));assert.ok(service.list({hidden:'true'}).events.some(x=>x.id===a.id));
 a=service.edit(user,a.id,{version:a.version},false).event;const reset=service.edit(user,a.id,{version:a.version},undefined,true).event;assert.equal(reset.date,'2026-12-04');assert.equal(reset.edited,false);assert.notEqual(reset.version,a.version);
});
test('malformed provider responses preserve old events and do not manufacture recurring future dates',()=>{
 const old=service.list().events.length;assert.throws(()=>service.import(bls,'<html>blocked</html>'));assert.equal(service.list().events.length,old);assert.throws(()=>e.parse(bls,ics().replace('SUMMARY:','RRULE:FREQ=DAILY\nSUMMARY:')),/RECURRENCE/);
});
test('calendar grants are explicit, writes require reads, and source URLs cannot be supplied by clients',async()=>{
 const policy=require('../engine/access.cjs');assert.deepEqual(policy.normalize(['calendar.write']),['calendar.read','calendar.write']);assert.equal(policy.can({role:'user',access:{permissions:['gold.chart.read']}},'calendar.read'),false);assert.equal(policy.presets.find(x=>x.id==='viewer').permissions.includes('calendar.read'),false);await assert.rejects(service.fetchText('https://untrusted.invalid/calendar'),/UNAPPROVED/);
});

test('UTF-8 BOM from the live Fed endpoint is normalized before JSON parsing',()=>{const fed=e.sources.find(x=>x.id==='fed'),rows=e.parse(fed,'\uFEFF'+JSON.stringify({events:[{title:'FOMC Minutes',month:'2026-12',days:'30',time:'2:00 p.m.'}]}));assert.equal(rows.length,1);assert.equal(rows[0].startsAt,'2026-12-30T19:00:00.000Z');});

test('ECB final-day parser excludes day-one and non-monetary meetings; BoE keeps explicit confirmed dates without invented hours',()=>{
 const ecb=e.sources.find(x=>x.id==='ecb'),boe=e.sources.find(x=>x.id==='boe');
 const eu=e.parse(ecb,'<main>03/02/2027 Governing Council: monetary policy meeting (Day 1) 04/02/2027 Governing Council: monetary policy meeting (Day 2), followed by press conference 24/02/2027 Governing Council: non-monetary policy meeting</main>');assert.equal(eu.length,1);assert.equal(eu[0].date,'2027-02-04');assert.equal(eu[0].startsAt,null);assert.equal(eu[0].country,'EUR');
 const uk=e.parse(boe,'<table><tr><td>Thursday 4 February</td><td><a href="/monetary-policy-summary-and-minutes/2027/february-2027">MPC</a></td></tr></table>');assert.equal(uk[0].date,'2027-02-04');assert.equal(uk[0].startsAt,null);assert.equal(uk[0].country,'GBP');
});
