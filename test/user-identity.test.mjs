import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),identity=require('../tools/user-identity.cjs'),{openStore,passwordHash,hash}=require('../tools/store.cjs');
const directory=mkdtempSync(path.join(tmpdir(),'chart-user-identity-'));process.env.STORAGE_DIR=directory;
const {Db}=await import('../dist/db.js'),{AuthService,AuthController,device,deviceInfo}=await import('../dist/auth.js'),{AccessService}=await import('../dist/access.js'),{UsersController}=await import('../dist/users.js');
const {cookieName}=await import('../dist/config.js');
const db=new Db(),access=new AccessService(db),auth=new AuthService(db,access),users=new UsersController(db,auth,access),controller=new AuthController(auth),password=randomBytes(24).toString('base64url'),root=auth.create({username:'identity_admin',name:'مدیر آزمایشی',password},'admin');
const req=(user,body={})=>({user,body}),create=(username,body={})=>users.create(req(root,{username,name:username,password,...body})).user;
after(()=>{auth.onModuleDestroy();db.onApplicationShutdown();rmSync(directory,{recursive:true,force:true});});
test('Persian names generate bounded ASCII usernames and collisions stay atomic without changing manual names',()=>{
 assert.equal(identity.usernameStem('constructor'),'constructor');assert.equal(identity.usernameStem('متین حسینپور'),'matin_hosseinpour');assert.equal(identity.usernameStem('علی رضا'),'ali_reza');assert.match(identity.usernameStem('ژینای کُرد ۱۲۳'),/^[a-z0-9._-]{3,40}$/);
 assert.equal(users.suggest(req(root,{name:'متین حسینپور'})).username,'matin_hosseinpour');
 const a=create('ignored',{name:'متین حسینپور',usernameAuto:true}),b=create('ignored',{name:'متین حسینپور',usernameAuto:true});assert.equal(a.username,'matin_hosseinpour');assert.equal(b.username,'matin_hosseinpour_2');assert.equal(auth.login({username:b.username,password},'auto_username_login').user.id,b.id);
 const custom=create('chosen_handle',{name:'متین حسینپور'});assert.equal(custom.username,'chosen_handle');assert.throws(()=>create('chosen_handle',{name:'نام دیگر'}));
 assert.ok(!JSON.stringify(a).includes(password));
});
test('mobile normalization accepts Persian digits and E164, validates updates, searches and never changes identity or password',()=>{
 assert.equal(identity.normalizeMobile('۰۹۱۲ ۳۴۵ ۶۷۸۹'),'+989123456789');assert.equal(identity.normalizeMobile('۰۰۹۸۹۱۲۳۴۵۶۷۸۹'),'+989123456789');assert.equal(identity.normalizeMobile('٩١٢٣٤٥٦٧٨٩'),'+989123456789');assert.equal(identity.normalizeMobile(''),null);
 for(const value of ['0912abc6789','+982112345678','09;body=x','123',{},'1'.repeat(100)])assert.throws(()=>identity.normalizeMobile(value));
 const u=create('phone_owner',{mobile:'۰۹۱۲۳۴۵۶۷۸۹'}),other=create('other_phone');assert.equal(u.mobile,'+989123456789');assert.equal(users.list({search:'۰۹۱۲۳۴۵۶۷۸۹'}).users[0].id,u.id);const s=auth.session(u),hashBefore=db.sql.prepare('SELECT password FROM users WHERE id=?').get(u.id).password;
 users.update(u.id,req(root,{mobile:'+447700900123'}));assert.equal(users.list({search:'۷۷۰۰۹۰۰۱۲۳'}).users[0].id,u.id);assert.ok(auth.user(s.token));assert.throws(()=>users.update(u.id,req(root,{mobile:'bad'})));
 controller.contact(req(auth.present(u),{mobile:'09123456789',id:other.id,role:'admin'}));assert.equal(auth.user(s.token).mobile,'+989123456789');assert.equal(auth.present(other).mobile,null);assert.equal(auth.present(u).role,'user');assert.equal(db.sql.prepare('SELECT password FROM users WHERE id=?').get(u.id).password,hashBefore);
 const audit=JSON.stringify(db.sql.prepare('SELECT details FROM audit').all());assert.ok(!audit.includes(password));assert.ok(!audit.includes('989123456789'));
});
test('device metadata, current session flags and individual/all revocation never expose bearer tokens or affect another user',()=>{
 const iphone={'user-agent':'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Version/18.2 Mobile/15E148 Safari/604.1'},android={'user-agent':'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP3A) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36'};
 assert.equal(deviceInfo({headers:{'user-agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Safari/605.1'},body:{clientDevice:{touchPoints:5}}}).model,'iPad');assert.equal(deviceInfo({headers:iphone}).kind,'phone');assert.equal(deviceInfo({headers:iphone}).osVersion,'18.2');assert.equal(deviceInfo({headers:android}).model,'Pixel 9');assert.equal(identity.deviceInfo('Mozilla/5.0 (iPad; CPU OS 18_2 like Mac OS X) Safari/605.1').kind,'tablet');assert.equal(identity.deviceInfo('Mozilla/5.0 Windows Edg/130').browser,'Edge');
 const u=create('session_owner'),v=create('untouched_owner'),one=auth.login({username:u.username,password},'identity-test-one',device({headers:iphone}),deviceInfo({headers:iphone})),two=auth.login({username:u.username,password},'identity-test-two',device({headers:android}),deviceInfo({headers:android})),separate=auth.session(v);
 const sessionId=auth.sessionInfo(one.token).id;
 const request=req(root);request.cookies={};
 const adminSession=auth.session(root);assert.equal(users.sessions(root.id,{...req(root),cookies:{[cookieName]:adminSession.token}}).sessions.find(s=>s.id===auth.sessionInfo(adminSession.token).id).current,true);
 const sessions=users.sessions(u.id,request).sessions;assert.equal(sessions.length,2);assert.ok(sessions.some(s=>s.deviceInfo.model==='Pixel 9'));const serialized=JSON.stringify(sessions);assert.ok(!serialized.includes(one.token)&&!serialized.includes(two.token)&&!serialized.includes(hash(one.token)));assert.ok(sessions.every(s=>!('hash'in s)));
 assert.throws(()=>users.revokeOne(v.id,sessionId,req(root)));users.revokeOne(u.id,sessionId,req(root));assert.equal(auth.user(one.token),null);assert.ok(auth.user(two.token));assert.ok(auth.user(separate.token));assert.equal(users.list({search:'session_owner'}).users[0].activeSessions,1);
 users.revoke(u.id,req(root));assert.equal(auth.user(two.token),null);assert.equal(users.sessions(u.id,req(root)).sessions.length,0);assert.ok(auth.user(separate.token));
 const expired=auth.session(u);db.sql.prepare('UPDATE sessions SET expires_at=? WHERE id=?').run('2000-01-01T00:00:00.000Z',auth.sessionInfo(expired.token).id);assert.equal(users.list({search:'session_owner'}).users[0].activeSessions,0);
});
test('the additive schema migration retains existing password hashes, user IDs and active sessions on repeated opens',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'chart-identity-migrate-')),Database=require('better-sqlite3'),old=new Database(path.join(dir,'gold.sqlite')),pw=passwordHash(password),tokenHash=hash(randomBytes(32).toString('hex'));
 try{
  old.exec("CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT NOT NULL COLLATE NOCASE UNIQUE,email TEXT UNIQUE,name TEXT NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL,created_at TEXT NOT NULL,disabled INTEGER NOT NULL DEFAULT 0);CREATE TABLE sessions(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires_at TEXT NOT NULL)");
  old.prepare('INSERT INTO users(id,username,email,name,password,role,created_at,disabled) VALUES(?,?,?,?,?,?,?,?)').run('kept-id','kept_user',null,'کاربر موجود',pw,'user',new Date().toISOString(),0);old.prepare('INSERT INTO sessions VALUES(?,?,?)').run(tokenHash,'kept-id','2099-01-01T00:00:00.000Z');old.close();
  for(let i=0;i<2;i++){const sql=openStore(dir);try{const u=sql.prepare('SELECT * FROM users').get(),s=sql.prepare('SELECT * FROM sessions').get();assert.equal(u.id,'kept-id');assert.equal(u.password,pw);assert.equal(u.mobile,null);assert.equal(s.hash,tokenHash);assert.equal(s.device_info,null);assert.ok(s.id);}finally{sql.close();}}
 }finally{if(old.open)old.close();rmSync(dir,{recursive:true,force:true});}
});
