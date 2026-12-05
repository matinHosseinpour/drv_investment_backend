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

const ice=e.sources.find(s=>s.id==='ice_announcements'),iceNews=e.sources.find(s=>s.id==='ice_news'),iran=require('../engine/calendar-iran.cjs');
function announcement(pk=713,body='بر اساس شیوه نامه حراج شماره BA/05 مورخ نهم اردیبهشت ماه ۱۴۰۵، جلسه حراج شمش در روز سه شنبه مورخ ۱۰ آذرماه ۱۴۰۵ برگزار می شود؛ مهلت واریز وجه تا ساعت ۲۴ روز دوشنبه نهم آذرماه ۱۴۰۵ است.'){return JSON.stringify({count:1,results:[{pk,title:'آگهی جلسه حراج شمش طلای استاندارد',body,published_at:'2026-11-29T16:51:27+03:30'}]});}
test('Iran auction dates exclude the cited policy date and deposit deadline and never invent a time',()=>{
 const [row]=e.parse(ice,announcement());assert.equal(row.date,'2026-12-01');assert.equal(row.startsAt,null);assert.equal(row.country,'IR');assert.equal(row.dateBasis,'announced_event');assert.equal(row.publishedDate,'2026-11-29');assert.equal(e.parse(ice,announcement(713,'جلسه حراج شمش روز ۱۲ آذرماه ۱۴۰۵ برگزار می شود.'))[0].id,row.id,'date corrections preserve the event and manual overrides');
 const [timed]=e.parse(ice,announcement(714,'جلسه حراج شمش روز ۱۰ آذرماه ۱۴۰۵ از ساعت ۱۴ تا ۱۷ برگزار می شود.'));assert.equal(timed.startsAt,'2026-12-01T10:30:00.000Z');
 assert.equal(iran.jalaliISO(1405,12,30),null);assert.equal(iran.jalaliISO(1403,12,30),'2025-03-20');
});
test('unannounced event dates remain explicitly dated publications and feeds reject foreign and opinion stories',()=>{
 const [row]=e.parse(ice,announcement(715,'حراج شمش به زودی برگزار می شود.'));assert.equal(row.date,'2026-11-29');assert.equal(row.dateBasis,'publication');assert.equal(row.status,'released');assert.match(row.title,/انتشار اطلاعیه/);
 const source=e.sources.find(s=>s.id==='ibena_iran'),rss=(title,body)=>`<rss><channel><item><title>${title}</title><link>https://www.ibena.ir/news/1/test</link><guid>1</guid><pubDate>Sat, 05 Dec 2026 10:00:00 GMT</pubDate><description>${body}</description></item></channel></rss>`;
 assert.equal(e.parse(source,rss('بانک مرکزی هند نرخ سود را افزایش داد','بانک مرکزی هند اعلام کرد')).length,0);assert.equal(e.parse(source,rss('ضرورت اصلاح نرخ سود','یک کارشناس بانک مرکزی معتقد است')).length,0);
 assert.equal(e.parse(source,rss('نرخ تورم آبان اعلام شد','مرکز آمار ایران نرخ تورم را منتشر کرد'))[0].country,'IR');assert.equal(e.parse(source,rss('نرخ تورم آبان اعلام شد','مرکز آمار ایران نرخ تورم را منتشر کرد').replace('https://www.ibena.ir','https://untrusted.invalid')).length,0);
 assert.throws(()=>e.parse(source,'<html>blocked</html>'),/FORMAT/);assert.throws(()=>e.parse(ice,'{"results":[]}'),/FORMAT/);
});
test('Iran feeds retain events after leaving a rolling page, respect edits and filter before response limits',()=>{
 service.import(ice,announcement());let a=service.list({region:'iran'}).events.find(x=>x.sourceId===ice.id);assert.ok(a);assert.ok(service.list({region:'iran'}).events.every(x=>x.country==='IR'));assert.ok(service.list({region:'global'}).events.every(x=>x.country!=='IR'));assert.throws(()=>service.list({region:'other'}),x=>x.getStatus()===400);
 a=service.edit(user,a.id,{version:a.version,title:'توضیح ایرانی مدیر'}).event;service.import(ice,announcement());assert.equal(service.list({region:'iran'}).events.find(x=>x.id===a.id).title,'توضیح ایرانی مدیر');service.import(ice,'{"count":0,"results":[]}');assert.equal(service.list({region:'iran'}).events.find(x=>x.id===a.id).status,'scheduled');
 assert.equal(service.status().intervalMs,3600000);assert.equal(service.status().sources.find(x=>x.id===ice.id).region,'iran');
});
test('the same Iranian auction across official feeds has one marker and publication notices stay distinct',()=>{
 const a=e.parse(ice,announcement())[0],b=e.parse(iceNews,announcement(7,'جلسه حراج شمش روز ۱۰ آذرماه ۱۴۰۵ از ساعت ۱۴ تا ۱۷ برگزار می شود.'))[0],publication={...b,id:'publication',dateBasis:'publication',startsAt:null};const rows=e.deduplicate([a,b,publication]);assert.equal(rows.length,2);const canonical=rows.find(x=>x.dateBasis==='announced_event');assert.equal(canonical.sourceId,ice.id);assert.equal(canonical.startsAt,'2026-12-01T10:30:00.000Z');assert.ok(canonical.timingSource);
});

test('automatic tick fetches approved Iran and global sources and failed polls preserve the last good Iranian events',async()=>{
 const previousFetch=globalThis.fetch,env=process.env.NODE_ENV,calendarEnv=process.env.ECONOMIC_CALENDAR,calls=[];let fail=false;
 try{process.env.NODE_ENV='development';process.env.ECONOMIC_CALENDAR='true';globalThis.fetch=async url=>{calls.push(String(url));const source=e.sources.find(s=>s.url===url);let body='<html>Unavailable provider fixture</html>';if(source?.format==='ics')body=ics();if(source?.format==='iran-ice')body=fail?'<html>blocked</html>':announcement();if(source?.format==='iran-rss')body='<rss><channel></channel></rss>';if(source?.format==='iran-cbi')body='<main>بانک مرکزی<a href="/showitem/1.aspx">رشد نقدینگی اعلام شد<div class="date">۱۴۰۵/۰۹/۱۴</div></a></main>';return new Response(body);};
  db.set('calendar:lastAttempt','2000-01-01T00:00:00Z');await service.tick();for(const id of ['ice_announcements','ice_news','ibena_iran','cbi_iran','bls']){const source=e.sources.find(s=>s.id===id);assert.ok(calls.includes(source.url));assert.equal(service.status().sources.find(s=>s.id===id).status,'ready');}
  const before=service.list({region:'iran'}).events.map(x=>x.id).sort();fail=true;await service.sync();assert.equal(service.status().sources.find(s=>s.id===ice.id).status,'failed');assert.deepEqual(service.list({region:'iran'}).events.map(x=>x.id).sort(),before);
 }finally{globalThis.fetch=previousFetch;if(env===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=env;if(calendarEnv===undefined)delete process.env.ECONOMIC_CALENDAR;else process.env.ECONOMIC_CALENDAR=calendarEnv;}
});

test('new installations retain the global starter archive when Iranian seed records are installed, and repeated upgrades are idempotent',()=>{
 const store=mkdtempSync(path.join(os.tmpdir(),'calendar-bootstrap-')),oldDir=process.env.STORAGE_DIR,oldMode=process.env.NODE_ENV,oldEnabled=process.env.ECONOMIC_CALENDAR;let isolated;
 try{process.env.STORAGE_DIR=store;process.env.NODE_ENV='development';process.env.ECONOMIC_CALENDAR='false';isolated=Object.assign(Object.create(Db.prototype),{sql:require('../tools/store.cjs').openStore(store)});const calendar=new CalendarService(isolated);calendar.onApplicationBootstrap();const all=calendar.list(),global=calendar.list({region:'global'}),iran=calendar.list({region:'iran'});const expected=e.deduplicate(JSON.parse(require('node:fs').readFileSync(new URL('../seed/economic-calendar.json',import.meta.url),'utf8')).events.map(r=>r.event)).length;assert.equal(global.total,expected);assert.ok(expected>1000);assert.ok(iran.total>=20);assert.ok(iran.sources.filter(s=>s.region==='iran').every(s=>s.status==='archive'));calendar.onApplicationBootstrap();assert.equal(calendar.list().total,all.total);
 }finally{isolated?.onApplicationShutdown();rmSync(store,{recursive:true,force:true});process.env.STORAGE_DIR=oldDir;if(oldMode===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=oldMode;if(oldEnabled===undefined)delete process.env.ECONOMIC_CALENDAR;else process.env.ECONOMIC_CALENDAR=oldEnabled;}
});
