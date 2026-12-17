import 'reflect-metadata';import {createRequire} from 'node:module';const require=createRequire(import.meta.url);
import {test,after} from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';import path from 'node:path';import os from 'node:os';import {randomBytes} from 'node:crypto';
const dir=mkdtempSync(path.join(os.tmpdir(),'gold-core-'));process.env.STORAGE_DIR=dir;process.env.AUTO_REFRESH='false';process.env.BOOTSTRAP_TOKEN=randomBytes(32).toString('base64url');
const {Db}=await import('../dist/db.js');const {AuthService}=await import('../dist/auth.js');const {ModelsService}=await import('../dist/models.js');const {RefreshService}=await import('../dist/refresh.js');const {passwordHash,verifyPassword,hash}=require('../tools/store.cjs');
const v24=require('../engine/gold-v24.cjs');
const db=new Db(),auth=new AuthService(db),models=new ModelsService(db);let owner,member;
const password='unit-'+randomBytes(20).toString('hex');
after(()=>{auth.onModuleDestroy();models.onModuleDestroy();db.onApplicationShutdown();rmSync(dir,{recursive:true,force:true});});
test('passwords are salted scrypt hashes and do not contain plaintext',()=>{const a=passwordHash(password),b=passwordHash(password);assert.notEqual(a,b);assert.ok(!a.includes(password));assert.ok(verifyPassword(password,a));assert.equal(verifyPassword('wrong',a),false);});
test('only the private bootstrap token can create the first administrator',()=>{assert.equal(auth.status().needsSetup,true);assert.throws(()=>auth.setup({name:'مدیر تست',username:'test_admin',password,bootstrapToken:'invalid-token-value'},'unit-a'));owner=auth.setup({name:'مدیر تست',username:'test_admin',password,bootstrapToken:process.env.BOOTSTRAP_TOKEN},'unit-b');assert.equal(owner.role,'admin');assert.throws(()=>auth.setup({name:'مدیر دوم',username:'other_admin',password,bootstrapToken:process.env.BOOTSTRAP_TOKEN},'unit-c'));});
test('invitations are single use, expire, and cannot grant administrator privileges',()=>{const invite=auth.invite(owner);member=auth.register({name:'کاربر تست',username:'test_member',password,invitation:invite.invitation,role:'admin'},'unit-d');assert.equal(member.role,'user');assert.throws(()=>auth.register({name:'تست دیگر',username:'third_member',password,invitation:invite.invitation},'unit-e'));const expired=auth.invite(owner);db.sql.prepare('UPDATE invites SET expires_at=? WHERE hash=?').run('2000-01-01',hash(expired.invitation));assert.throws(()=>auth.register({name:'تست دیگر',username:'third_member',password,invitation:expired.invitation},'unit-f'));});
test('sessions store only token hashes; logout, expiry and password changes revoke access',()=>{const session=auth.login({username:owner.username,password},'unit-login');assert.equal(auth.user(session.token)?.id,owner.id);const stored=db.sql.prepare('SELECT hash FROM sessions WHERE user_id=?').get(owner.id);assert.notEqual(stored.hash,session.token);assert.equal(stored.hash,hash(session.token));auth.logout(session.token);assert.equal(auth.user(session.token),null);const expired=auth.session(owner);db.sql.prepare('UPDATE sessions SET expires_at=? WHERE hash=?').run('2000-01-01',hash(expired.token));assert.equal(auth.user(expired.token),null);const current=auth.session(member);auth.change(member,{currentPassword:password,password:password+'-new'});assert.equal(auth.user(current.token),null);});
test('jobs enforce ownership and validate dates and scenario values before computing',async()=>{await models.onModuleInit();const initial=JSON.parse(readFileSync(models.current().default_path,'utf8'));
 assert.equal(initial.settings.horizonMonths,3);assert.equal(initial.settings.model,v24.ID);
 assert.equal(initial.records.at(-1).horizon,'63D');assert.equal(initial.calendarRecords.at(-1).horizon,'3M');
 const id='unit-private';db.sql.prepare('INSERT INTO jobs(id,user_id,snapshot_id,type,status,created_at) VALUES(?,?,?,?,?,?)').run(id,owner.id,models.current().id,'forecast','complete',new Date().toISOString());assert.equal(models.owned(id,owner.id).id,id);assert.throws(()=>models.owned(id,member.id));assert.throws(()=>models.options({targetDate:'2026-02-30'},'revision'));assert.throws(()=>models.options({start:'2025-01-01',end:'2026-01-01',cnyEnd:-1},'forecast'));const job=models.create(owner.id,'revision',{targetDate:'2026-11-27'});models.cancel(job.id,owner.id);for(let n=0;n<50&&models.job(job.id,owner.id).status==='running';n++)await new Promise(r=>setTimeout(r,20));assert.equal(models.job(job.id,owner.id).status,'cancelled');});
let collectorCalls=0,fail=false;
const collector={async collect(base,raw,out,onSource){collectorCalls++;if(fail)throw Error('offline');const d=JSON.parse(readFileSync(base,'utf8'));d.live={status:'partial',successfulSources:1,totalSources:19,sources:[{id:'gold',status:'fresh'}],asOfDate:d.asOfDate};writeFileSync(out,JSON.stringify(d));onSource({id:'gold',status:'downloaded'});},onModuleDestroy(){}};
const refresh=new RefreshService(db,models,collector);
test('publishing is atomic, refreshes are locked, and failure preserves the last good snapshot',async()=>{db.sql.prepare('INSERT INTO leases(key,owner,expires) VALUES(?,?,?)').run('refresh','other',Date.now()+10000);await assert.rejects(()=>refresh.run());db.sql.prepare('DELETE FROM leases').run();const r=await refresh.run();assert.equal(r.status,'partial');const published=models.current();assert.ok(published.default_path);assert.ok(readFileSync(published.default_path).length>1000);assert.ok(Math.abs(Date.parse(r.nextAt)-Date.parse(r.startedAt)-15*60*1000)<20);fail=true;const bad=await refresh.run();assert.equal(bad.status,'failed');assert.equal(models.current().id,published.id);assert.ok(Date.parse(bad.nextAt)-Date.parse(bad.finishedAt)<=5*60000+100);assert.ok(Date.parse(bad.nextAt)>Date.parse(bad.finishedAt));fail=false;});

// Compute this explicitly before the scheduler test starts background prewarming.
test('the 18-karat input stays on the archived V22 model with its five calendar months',async()=>{
 const snapshot=models.current(),day=JSON.parse(readFileSync(snapshot.dataset_path,'utf8')).asOfDate;
 const {report}=await models.prepareIranHorizons(snapshot,day,new AbortController().signal);
 assert.equal(report.modelSpecifications[0].id,'V22');
 assert.equal(report.horizons.at(-1).id,'m5');
 assert.equal(report.settings.end,require('../engine/gold-ridge-engine.js').addMonths(day,5));
 assert.equal(db.sql.prepare("SELECT COUNT(*) n FROM forecast_issues WHERE model_id='V22'").get().n,0);
});
test('precomputed horizon cache matches the default applied factor selection',async()=>{
 // Use the fixture's published date so the seven-day live price fence is deterministic.
 const snapshot=models.current(),dataset=JSON.parse(readFileSync(snapshot.dataset_path,'utf8')),features=models.metadata().defaultFeatureIds;
 const originDate=dataset.asOfDate,options={...models.options({featureIds:features},'horizons'),originDate};
 const file=await models.prepareHorizons(snapshot.dataset_path,snapshot.id,undefined,originDate);assert.equal(file,models.horizonCache(snapshot.id,options));const report=JSON.parse(readFileSync(file,'utf8'));assert.deepEqual(report.selection.featureIds,features);assert.equal(report.modelSpecifications.length,1);assert.deepEqual(report.horizons.map(h=>h.id),v24.DEFAULTS);
});

test('the persisted hourly schedule recovers an interrupted run after its lease expires',async()=>{const previous=collectorCalls;db.sql.prepare("UPDATE refreshes SET status='running',next_at=? WHERE id=(SELECT id FROM refreshes ORDER BY started_at DESC, rowid DESC LIMIT 1)").run(new Date(Date.now()+3600000).toISOString());db.sql.prepare('INSERT OR REPLACE INTO leases(key,owner,expires) VALUES(?,?,?)').run('refresh','crashed',Date.now()-1);process.env.AUTO_REFRESH='true';await refresh.tick();process.env.AUTO_REFRESH='false';assert.equal(collectorCalls,previous+1);assert.equal(refresh.status().status,'partial');});

test('username login is case-insensitive, email is optional, and disabled users cannot authenticate',()=>{const u=auth.create({username:'optional_email',name:'بدون ایمیل',password},'user');assert.equal(u.email,null);const s=auth.login({username:'OPTIONAL_EMAIL',password},'optional-login');assert.equal(s.user.id,u.id);assert.throws(()=>auth.create({username:'Optional_Email',name:'تکراری',password},'user'));db.sql.prepare('UPDATE users SET disabled=1 WHERE id=?').run(u.id);assert.equal(auth.user(s.token),null);assert.throws(()=>auth.login({username:u.username,password},'disabled-login'));});
test('television renews only a valid revocable session and emits immediate revocation',()=>{const s=auth.session(owner);const h=hash(s.token);db.sql.prepare('UPDATE sessions SET expires_at=? WHERE hash=?').run(new Date(Date.now()+10000).toISOString(),h);const tv=auth.television(s.token,true);assert.ok(tv.expires.getTime()>Date.now()+23*3600000);assert.ok(Date.parse(auth.sessionInfo(s.token).televisionUntil)>Date.now());let revoked=false;const sub=auth.events(s.token).subscribe(e=>{if(e.type==='revoked')revoked=true;});assert.ok(auth.revokeAll(owner.id)>=1);assert.equal(revoked,true);assert.equal(auth.user(s.token),null);assert.throws(()=>auth.television(s.token,true));sub.unsubscribe();const fresh=auth.session(owner);auth.television(fresh.token,true);auth.television(fresh.token,false);assert.equal(auth.sessionInfo(fresh.token).televisionUntil,null);});
test('legacy email accounts migrate without losing users, sessions or foreign keys',()=>{const legacyDir=mkdtempSync(path.join(os.tmpdir(),'gold-legacy-')),Database=require('better-sqlite3'),file=path.join(legacyDir,'gold.sqlite'),legacy=new Database(file);const token=randomBytes(32).toString('hex'),encoded=passwordHash(password);legacy.exec("CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,name TEXT NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL,created_at TEXT NOT NULL,disabled INTEGER NOT NULL DEFAULT 0); CREATE TABLE sessions(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires_at TEXT NOT NULL);");const insert=legacy.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?)');insert.run('one','legacy@example.test','Old',encoded,'admin','2025-01-01',0);insert.run('two','legacy@another.test','Other',encoded,'user','2025-01-02',0);legacy.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash(token),'one','2099-01-01');legacy.close();const migrated=require('../tools/store.cjs').openStore(legacyDir);try{const rows=migrated.prepare('SELECT * FROM users ORDER BY id').all();assert.equal(rows[0].username,'legacy');assert.equal(rows[1].username,'legacy_2');assert.equal(rows[0].password,encoded);assert.equal(migrated.prepare('SELECT user_id,id FROM sessions').get().user_id,'one');assert.ok(migrated.prepare('SELECT id FROM sessions').get().id);assert.deepEqual(migrated.prepare('PRAGMA foreign_key_check').all(),[]);assert.equal(migrated.prepare('PRAGMA table_info(users)').all().find(c=>c.name==='email').notnull,0);}finally{migrated.close();rmSync(legacyDir,{recursive:true,force:true});}});

test('refresh status consistently selects the newest attempt even with identical timestamps',()=>{const stamp=new Date().toISOString();db.sql.prepare('INSERT INTO refreshes(id,started_at,status,next_at) VALUES(?,?,?,?)').run('tie-first',stamp,'failed',stamp);db.sql.prepare('INSERT INTO refreshes(id,started_at,status,next_at) VALUES(?,?,?,?)').run('tie-second',stamp,'partial',stamp);assert.equal(refresh.status().id,'tie-second');});


test('fixed-origin jobs validate dates, keep result/point/export ownership and omit future reference data',async()=>{
 assert.throws(()=>models.options({originDate:'2099-01-01'},'backtest'));
 assert.throws(()=>models.options({originDate:'2024-02-30'},'backtest'));
 assert.deepEqual(models.options({originDate:'2024-02-01',mode:'reference',futureY2:999},'backtest'),{originDate:'2024-02-01',excludeFlagged:false});
 const created=models.create(owner.id,'backtest',{originDate:'2024-02-01'});
 let result;
 const deadline=Date.now()+120000;
 do{result=models.job(created.id,owner.id);if(result.status!=='running')break;await new Promise(r=>setTimeout(r,100));}while(Date.now()<deadline);
 assert.equal(result.status,'complete');assert.equal(result.report.schemaVersion,'gold_fixed_origin_v24_1');assert.equal(result.report.settings.trainingCutoff,'2024-02-01');assert.equal(result.report.records.length,63);const endpoint=result.report.records.at(-1).date;
 assert.throws(()=>models.job(created.id,member.id));assert.throws(()=>models.point(created.id,member.id,endpoint,v24.ID));assert.throws(()=>models.download(created.id,member.id,'json',{}));
 const p=models.point(created.id,owner.id,endpoint,v24.ID);assert.equal(p.model.fittedAt,'2024-02-01');assert.ok(p.model.maxTargetDate<'2024-02-01');assert.ok(p.row.predictions[v24.ID].contributions.length===8);
 const full=JSON.parse(readFileSync(models.owned(created.id,owner.id).result_path,'utf8'));assert.ok(full.modelSpecifications.every(m=>m.coef===undefined&&m.intercept===undefined));assert.equal(full.v20Inputs,undefined);assert.equal(full.shanghaiPremium,undefined);
 let csvText='';const response={type(){return this;},attachment(){return this;},send(text){csvText=text;return this;}};models.download(created.id,owner.id,'csv',response);assert.ok(csvText.includes('training_cutoff')&&csvText.includes(v24.ID+'_price')&&csvText.includes('2024-02-01'));
});


test('latest-formula defaults and Treasury overlays preserve fitted predictions and frozen backtests',()=>{
 const snapshot=models.current(),raw=JSON.parse(readFileSync(snapshot.default_path,'utf8')),report=models.reportFor(snapshot.default_path,snapshot.id),dataset=JSON.parse(readFileSync(snapshot.dataset_path,'utf8'));
 const latest=models.metadata().activeModelId;assert.equal(latest,v24.ID);assert.equal(report.selection.matchedVersion,latest);assert.equal(report.treasuryYields.snapshotId,snapshot.id);assert.equal(report.records.length,raw.records.length);assert.deepEqual(report.models,raw.models.filter(m=>m.version===latest));
 for(let i=0;i<raw.records.length;i++){assert.deepEqual(report.records[i].predictions[latest],raw.records[i].predictions[latest]);assert.deepEqual(Object.keys(report.records[i].predictions),[latest]);assert.equal(report.records[i].actual,raw.records[i].actual);assert.equal(report.records[i].targetDate,raw.records[i].targetDate);}
 for(const series of report.treasuryYields.series){const expected=dataset.series[series.id].filter(([day,value])=>day>=raw.settings.start&&day<=raw.settings.end&&day<=dataset.asOfDate&&typeof value==='number'&&Number.isFinite(value));assert.equal(series.observations,expected.length);assert.deepEqual(series.points.filter(([,value])=>value!==null),expected);}
 const frozen=path.join(dir,'frozen-overlay-test.json');writeFileSync(frozen,JSON.stringify({schemaVersion:'gold_fixed_origin_five_month_backtest_1',settings:{start:'2024-01-01',end:'2024-06-01'},records:[]}));assert.equal(models.reportFor(frozen,snapshot.id).treasuryYields,undefined);
});

test('authenticated factor history accepts observations before 2000 and rejects dates outside the supported calendar',async()=>{
 if(!models.current())await models.onModuleInit();
 const snapshot=models.current(),context=models.factorSeries(['Y2'],'2000-01-01','2026-11-27',snapshot.id,false,'v22');
 assert.ok(context.series[0].observations>5000);assert.ok(context.series[0].points[0][0]<'2015-01-01');
 assert.ok(models.factorSeries(['Y2'],'1979-12-26','2026-11-27',snapshot.id).series[0].observations>5000);assert.throws(()=>models.factorSeries(['Y2'],'1899-12-31','2026-11-27',snapshot.id));
 assert.throws(()=>models.factorSeries(['Y2'],'2000-01-01','2026-11-27',snapshot.id,false,'unknown'));
});

test('live horizons use the server Tehran day and a separate daily cache without changing historical origins',()=>{
 const {tehranDay}=require('../engine/live-origin.cjs'),date=tehranDay(),options=models.options({},'horizons'),snapshot=models.current();
 assert.equal(options.live,true);assert.equal(options.originDate,date);assert.equal(models.metadata().liveForecastOriginDate,models.metadata().lastGoldDate);assert.equal(models.metadata().refreshHours,.25);
 const tomorrow=require('../engine/gold-ridge-engine.js').addDays(date,1);assert.notEqual(models.horizonCache(snapshot.id,options),models.horizonCache(snapshot.id,{...options,originDate:tomorrow}));
 assert.equal(models.options({originDate:'2024-02-01'},'horizons').live,undefined);assert.throws(()=>models.options({originDate:tomorrow},'horizons'));
});

test('automatic published horizon outputs enter the persistent history without needing a browser or another fit',async()=>{
 const snapshot=models.current(),originDate=JSON.parse(readFileSync(snapshot.dataset_path,'utf8')).asOfDate;
 const file=await models.prepareHorizons(snapshot.dataset_path,snapshot.id,undefined,originDate),report=JSON.parse(readFileSync(file,'utf8')),projected=report.records.at(-1);
 const before=models.predictionHistory(member.id,projected.targetDate,undefined,'false');assert.ok(before.total>=1);
 assert.equal(before.daily.at(-1).price,projected.predictions[v24.ID].price);
 const issued=before.daily.at(-1),endpoint={training:report.models.find(m=>m.id===projected.modelIds[v24.ID])};
 assert.equal(issued.snapshotId,snapshot.id);assert.equal(issued.originDate,report.settings.start);assert.equal(issued.maxTrainingTarget,endpoint.training?.maxTargetDate??null);
 if(endpoint.training)assert.ok(issued.maxTrainingTarget<report.settings.start);
 else{assert.equal(issued.price,null);assert.equal(issued.reason,endpoint.reason);assert.ok(issued.reason,'Unavailable forecasts must retain their source reason without inventing training');}
 await models.prepareHorizons(snapshot.dataset_path,snapshot.id,undefined,originDate);assert.equal(models.predictionHistory(member.id,projected.targetDate,undefined,'false').total,before.total);
 const frozen=models.options({originDate:'2024-02-01'},'horizons');assert.equal(frozen.live,undefined);
});
