import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
const dir=mkdtempSync(path.join(tmpdir(),'gold-chat-'));process.env.STORAGE_DIR=dir;
const {Db}=await import('../dist/db.js'),{AuthService}=await import('../dist/auth.js'),{ChatService}=await import('../dist/chat.js'),{AccessService}=await import('../dist/access.js');
const db=new Db(),auth=new AuthService(db),chat=new ChatService(db,auth),password=randomBytes(24).toString('hex');
const owner=auth.create({username:'reporter',name:'گزارش‌دهنده',password},'user'),other=auth.create({username:'other_user',name:'کاربر دیگر',password},'user'),agent=auth.create({username:'support',name:'پشتیبانی',password},'user'),admin=auth.create({username:'root_admin',name:'مدیر',password},'admin');
const access=new AccessService(db);access.assign(agent.id,{roleIds:['support-agent'],allow:[],deny:[]});const support=auth.present(agent);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6vRkAAAAASUVORK5CYII=','base64');
after(()=>{auth.onModuleDestroy();db.onApplicationShutdown();rmSync(dir,{recursive:true,force:true});});
test('private reports remain scoped to their owner and the dedicated support mailbox',()=>{
 const t=chat.create(owner);assert.equal(chat.create(owner).id,t.id);assert.equal(chat.list(other).threads.length,0);assert.equal(chat.list(admin).threads.length,0);assert.equal(admin.access.permissions.includes('support.inbox'),false);assert.throws(()=>chat.messages(admin,t.id));assert.throws(()=>chat.send(admin,t.id,{text:'admin is not support',clientId:randomUUID()}));assert.throws(()=>chat.read(admin,t.id,{lastId:0}));assert.equal(chat.list(support).threads[0].id,t.id);assert.throws(()=>chat.messages(other,t.id));assert.throws(()=>chat.send(other,t.id,{text:'unauthorized',clientId:randomUUID()}));assert.throws(()=>chat.read(other,t.id,{lastId:0}));
});
test('uploads validate type and size; attachment use is atomic, owned, private and idempotent',()=>{
 const t=chat.create(owner),attachment=chat.upload(owner,'image','image/png',png);assert.throws(()=>chat.attachment(other,attachment.id));assert.throws(()=>chat.attachment(support,attachment.id));assert.throws(()=>chat.upload(owner,'image','image/svg+xml',Buffer.from('<svg onload="bad()"></svg>')));assert.throws(()=>chat.upload(owner,'audio','audio/mp4',png));assert.throws(()=>chat.upload(owner,'image','image/png',Buffer.alloc(7*1024*1024)));
 const foreign=chat.upload(other,'image','image/png',png);assert.throws(()=>chat.send(owner,t.id,{text:'invalid',attachmentIds:[foreign.id],clientId:randomUUID()}));assert.equal(chat.messages(owner,t.id).messages.length,0);
 const body={text:'نمودار مشکل دارد',attachmentIds:[attachment.id],clientId:randomUUID(),context:{screen:'forecast',width:390,height:844,capturedAt:new Date().toISOString(),secret:'not persisted'}};const sent=chat.send(owner,t.id,body);assert.equal(chat.send(owner,t.id,body).id,sent.id);assert.equal(chat.messages(owner,t.id).messages.length,1);assert.equal(chat.messages(support,t.id).messages[0].attachments[0].id,attachment.id);assert.equal(chat.messages(owner,t.id).messages[0].context.secret,undefined);assert.ok(chat.attachment(support,attachment.id).data.equals(png));assert.throws(()=>chat.attachment(admin,attachment.id));assert.throws(()=>chat.attachment(other,attachment.id));assert.throws(()=>chat.send(owner,t.id,{...body,clientId:randomUUID()}));
});
test('unread and seen status reflect actual reads; pagination preserves older messages',()=>{
 const t=chat.create(owner),first=chat.messages(support,t.id).messages.at(-1).id;assert.equal(chat.list(support).unread,1);chat.read(support,t.id,{lastId:first});assert.equal(chat.list(support).unread,0);assert.equal(chat.messages(owner,t.id).seenThrough,first);assert.throws(()=>chat.read(support,t.id,{lastId:99999}));
 chat.send(support,t.id,{text:'در حال بررسی',clientId:randomUUID()});assert.equal(chat.list(owner).unread,1);for(let n=0;n<55;n++)chat.send(owner,t.id,{text:'پیام '+n,clientId:randomUUID()});const latest=chat.messages(owner,t.id);assert.equal(latest.messages.length,50);assert.equal(latest.hasMore,true);const old=chat.messages(owner,t.id,String(latest.messages[0].id));assert.equal(old.messages.length,7);assert.equal(old.hasMore,false);assert.ok(old.messages.at(-1).id<latest.messages[0].id);
});
