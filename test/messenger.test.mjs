import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),dir=mkdtempSync(path.join(tmpdir(),'gold-messenger-'));process.env.STORAGE_DIR=dir;
const {Db}=await import('../dist/db.js'),{AuthService}=await import('../dist/auth.js'),{AccessService}=await import('../dist/access.js'),{ChatService}=await import('../dist/chat.js');
const db=new Db(),auth=new AuthService(db),access=new AccessService(db),chat=new ChatService(db,auth),password=randomBytes(24).toString('hex');
function user(username,roles=[]){const u=auth.create({username,name:username,password},'user');access.assign(u.id,{roleIds:roles,allow:[],deny:[]});return auth.present(u);}
const a=user('alice',['chat-organizer']),b=user('bob',['chat-member']),c=user('carol',['chat-organizer']),denied=user('denied'),root=auth.create({username:'support',name:'مدیر',password},'admin');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6vRkAAAAASUVORK5CYII=','base64'),pdf=Buffer.from('%PDF-1.7\nminimal test document\n%%EOF');
const send=(u,id,text,extra={})=>chat.send(u,id,{text,clientId:randomUUID(),...extra});
after(()=>{chat.onModuleDestroy();auth.onModuleDestroy();db.onApplicationShutdown();rmSync(dir,{recursive:true,force:true});});
test('direct messaging is explicit opt-in, pair-idempotent, private even from an unrelated platform admin',()=>{
 assert.throws(()=>chat.directory(denied));assert.throws(()=>chat.direct(denied,{userId:a.id}));assert.throws(()=>chat.direct(a,{userId:denied.id}));
 const d=chat.direct(a,{userId:b.id});assert.equal(chat.direct(b,{userId:a.id}).id,d.id);assert.equal(chat.direct(a,{userId:b.id}).id,d.id);
 send(a,d.id,'hello');assert.equal(chat.list(b).threads.find(t=>t.id===d.id).unread,1);assert.throws(()=>chat.messages(c,d.id));assert.throws(()=>chat.messages(root,d.id));assert.throws(()=>chat.read(root,d.id,{lastId:0}));assert.equal(chat.list(root).threads.some(t=>t.id===d.id),false);
 const directory=chat.directory(a).users;assert.ok(directory.some(u=>u.id===b.id));assert.equal(directory.some(u=>u.id===denied.id),false);assert.equal(directory.some(u=>'email'in u||'role'in u||'access'in u),false);
});
test('replies, reactions, personal stars, search, editing and deletions preserve ownership and media privacy',()=>{
 const d=chat.direct(a,{userId:b.id}).id,attachment=chat.upload(a,'image','image/png',png),m=send(a,d,'original',{attachmentIds:[attachment.id]});
 const answer=send(b,d,'answer',{replyTo:m.id});assert.equal(chat.messages(b,d).messages.at(-1).reply.text,'original');assert.throws(()=>chat.edit(b,d,String(m.id),{text:'stolen'}));chat.edit(a,d,String(m.id),{text:'edited'});
 chat.react(b,d,String(m.id),{emoji:'❤️'});assert.equal(chat.messages(a,d).messages.find(x=>x.id===m.id).reactions[0].count,1);chat.react(b,d,String(m.id),{emoji:'❤️'});assert.equal(chat.messages(a,d).messages.find(x=>x.id===m.id).reactions.length,0);assert.throws(()=>chat.react(b,d,String(m.id),{emoji:'<script>'}));
 chat.star(a,d,String(m.id),{enabled:true});assert.equal(chat.messages(a,d,undefined,'','true').messages.length,1);assert.equal(chat.messages(b,d,undefined,'','true').messages.length,0);assert.equal(chat.messages(a,d,undefined,'edited').messages.length,1);
 chat.remove(b,d,String(answer.id),{});assert.equal(chat.messages(b,d).messages.some(x=>x.id===answer.id),false);assert.equal(chat.messages(a,d).messages.some(x=>x.id===answer.id),true);
 assert.throws(()=>chat.attachment(root,attachment.id));chat.remove(a,d,String(m.id),{everyone:true});const deleted=chat.messages(b,d).messages.find(x=>x.id===m.id);assert.equal(deleted.deleted,true);assert.equal(deleted.text,'');assert.equal(deleted.attachments.length,0);assert.throws(()=>chat.attachment(a,attachment.id));assert.throws(()=>chat.attachment(b,attachment.id));assert.throws(()=>chat.edit(a,d,String(m.id),{text:'resurrect'}));assert.throws(()=>chat.forward(b,d,String(m.id),{threadId:d,clientId:randomUUID()}));
});
test('forwarding re-authorizes both conversations, copies private attachments and remains idempotent',()=>{
 const ab=chat.direct(a,{userId:b.id}).id,ac=chat.direct(a,{userId:c.id}).id,attachment=chat.upload(a,'file','application/pdf',pdf,'report.pdf'),m=send(a,ab,'forward me',{attachmentIds:[attachment.id]});
 assert.throws(()=>chat.forward(c,ab,String(m.id),{threadId:ac,clientId:randomUUID()}));const body={threadId:ac,clientId:randomUUID()},forwarded=chat.forward(a,ab,String(m.id),body);assert.equal(chat.forward(a,ab,String(m.id),body).id,forwarded.id);const copy=chat.messages(c,ac).messages.at(-1);assert.equal(copy.forwarded,true);assert.notEqual(copy.attachments[0].id,attachment.id);assert.ok(chat.attachment(c,copy.attachments[0].id).data.equals(pdf));assert.throws(()=>chat.attachment(b,copy.attachments[0].id));assert.throws(()=>chat.attachment(c,attachment.id));
});
test('group creation and management require both system grants and membership roles',()=>{
 assert.throws(()=>chat.group(b,{title:'bad',memberIds:[a.id]}));const g=chat.group(a,{title:'پژوهش',memberIds:[b.id,c.id]}).id;assert.equal(chat.details(a,g).myRole,'owner');assert.throws(()=>chat.messages(root,g));assert.throws(()=>chat.updateGroup(c,g,{revision:1,title:'hijacked'}));assert.throws(()=>chat.updateGroup(a,g,{revision:1,promote:[b.id]}));
 let group=chat.updateGroup(a,g,{revision:1,promote:[c.id],adminsOnly:true});assert.equal(group.revision,2);assert.throws(()=>chat.updateGroup(a,g,{revision:1,title:'stale'}));assert.throws(()=>send(b,g,'blocked by admins only'));assert.ok(send(c,g,'admin announcement').id);
 group=chat.updateGroup(a,g,{revision:2,adminsOnly:false});const image=chat.upload(a,'image','image/png',png),m=send(a,g,'image',{attachmentIds:[image.id]});assert.ok(chat.attachment(b,image.id));assert.throws(()=>chat.updateGroup(c,g,{revision:group.revision,remove:[a.id]}));assert.throws(()=>chat.updateGroup(c,g,{revision:group.revision,promote:[b.id]}));
 group=chat.updateGroup(a,g,{revision:group.revision,remove:[b.id]});assert.throws(()=>chat.messages(b,g));assert.throws(()=>send(b,g,'gone'));assert.throws(()=>chat.attachment(b,image.id));assert.throws(()=>chat.react(b,g,String(m.id),{emoji:'👍'}));assert.equal(chat.list(b).threads.some(t=>t.id===g),false);
 assert.throws(()=>chat.leave(a,g));group=chat.updateGroup(a,g,{revision:group.revision,transferTo:c.id});assert.equal(group.myRole,'admin');chat.leave(a,g);assert.throws(()=>chat.messages(a,g));assert.equal(chat.details(c,g).myRole,'owner');
});
test('blocking, revoked recipient grants, readonly group membership and personal inbox preferences fail closed',()=>{
 const d=chat.direct(a,{userId:b.id}).id;chat.block(b,a.id,{enabled:true});assert.throws(()=>send(a,d,'blocked'));assert.throws(()=>chat.direct(a,{userId:b.id}));assert.throws(()=>chat.group(a,{title:'invite despite block',memberIds:[b.id]}));chat.block(b,a.id,{enabled:false});assert.ok(send(a,d,'unblocked').id);
 access.assign(b.id,{roleIds:['chat-member'],allow:[],deny:['chat.direct.send']});assert.throws(()=>send(a,d,'recipient revoked'));access.assign(b.id,{roleIds:['chat-member'],allow:[],deny:[]});
 const reader=user('readonly');access.assign(reader.id,{roleIds:[],allow:['chat.read'],deny:[]});const ro=auth.present(reader),g=chat.group(a,{title:'readonly group',memberIds:[ro.id]}).id;send(a,g,'read only');assert.equal(chat.messages(ro,g).messages.length,1);assert.equal(chat.details(ro,g).canSend,false);assert.throws(()=>send(ro,g,'no write'));
 chat.preferences(a,d,{archived:true,pinned:true,muted:true});const own=chat.list(a).threads.find(t=>t.id===d);assert.equal(own.archived,true);assert.equal(own.pinned,true);assert.equal(chat.list(b).threads.find(t=>t.id===d).archived,false);assert.throws(()=>chat.preferences(c,d,{archived:true}));assert.throws(()=>chat.preferences(a,d,{unexpected:true}));
});
test('message edits expire; group receipts require all current members and typing is membership scoped',()=>{
 const g=chat.group(a,{title:'receipts',memberIds:[b.id,c.id]}).id,m=send(a,g,'receipt');chat.read(b,g,{lastId:m.id});assert.equal(chat.messages(a,g).seenThrough,0);chat.read(c,g,{lastId:m.id});assert.equal(chat.messages(a,g).seenThrough,m.id);chat.typing(b,g,{active:true});assert.deepEqual(chat.messages(a,g).typing,[b.name]);assert.throws(()=>chat.typing(root,g,{active:true}));chat.typing(b,g,{active:false});assert.deepEqual(chat.messages(a,g).typing,[]);
 db.sql.prepare('UPDATE chat_messages SET created_at=? WHERE id=?').run(new Date(Date.now()-16*60000).toISOString(),m.id);assert.throws(()=>chat.edit(a,g,String(m.id),{text:'too late'}));
 const other=chat.direct(a,{userId:c.id}).id;assert.throws(()=>send(a,other,'cross-thread reply',{replyTo:m.id}));
});
test('SSE contains only invalidation events and closes immediately when its authenticated session is revoked',()=>{
 const session=auth.session(a),events=[];let closed=false;const sub=chat.events(session.token).subscribe({next:e=>events.push(e),complete:()=>{closed=true;}});const d=chat.direct(a,{userId:b.id}).id;send(b,d,'realtime');assert.ok(events.some(e=>e.type==='change'));assert.ok(events.every(e=>Object.keys(e.data).length===0));auth.revokeAll(a.id);assert.equal(closed,true);assert.ok(events.some(e=>e.type==='revoked'));sub.unsubscribe();
});
test('migration preserves support histories, binary attachments and foreign keys and can be reopened',()=>{
 const legacyDir=mkdtempSync(path.join(tmpdir(),'gold-chat-legacy-')),Database=require('better-sqlite3'),legacy=new Database(path.join(legacyDir,'gold.sqlite')),uid=randomUUID(),tid=randomUUID(),aid=randomUUID(),now=new Date().toISOString();
 legacy.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT NOT NULL COLLATE NOCASE UNIQUE,email TEXT UNIQUE,name TEXT NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL,created_at TEXT NOT NULL,disabled INTEGER NOT NULL DEFAULT 0);CREATE TABLE chat_threads(id TEXT PRIMARY KEY,user_id TEXT NOT NULL UNIQUE REFERENCES users(id),created_at TEXT NOT NULL,updated_at TEXT NOT NULL);CREATE TABLE chat_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,thread_id TEXT NOT NULL REFERENCES chat_threads(id),author_id TEXT NOT NULL REFERENCES users(id),author_role TEXT NOT NULL,text TEXT NOT NULL,context TEXT,client_id TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(author_id,client_id));CREATE TABLE chat_attachments(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id),message_id INTEGER REFERENCES chat_messages(id),kind TEXT NOT NULL,mime TEXT NOT NULL,bytes INTEGER NOT NULL,data BLOB NOT NULL,created_at TEXT NOT NULL);`);
 legacy.prepare('INSERT INTO users VALUES(?,?,NULL,?,?,?,?,0)').run(uid,'legacy','Legacy','unused','user',now);legacy.prepare('INSERT INTO chat_threads VALUES(?,?,?,?)').run(tid,uid,now,now);legacy.prepare('INSERT INTO chat_messages VALUES(1,?,?,?, ?,NULL,?,?)').run(tid,uid,'user','preserved',randomUUID(),now);legacy.prepare('INSERT INTO chat_attachments VALUES(?,?,1,?,?,?,?,?)').run(aid,uid,'image','image/png',png.length,png,now);legacy.close();
 try{const {openStore}=require('../tools/store.cjs');for(let i=0;i<2;i++){const migrated=openStore(legacyDir);assert.equal(migrated.prepare('SELECT kind FROM chat_threads WHERE id=?').get(tid).kind,'support');assert.equal(migrated.prepare('SELECT text FROM chat_messages WHERE id=1').get().text,'preserved');assert.ok(migrated.prepare('SELECT data FROM chat_attachments WHERE id=?').get(aid).data.equals(png));assert.deepEqual(migrated.prepare('PRAGMA foreign_key_check').all(),[]);migrated.close();}}finally{rmSync(legacyDir,{recursive:true,force:true});}
});

test('support reports from scoped chart/detail screens remain usable; directory limits count eligible members',()=>{
 const t=chat.create(denied).id;
 for(const screen of ['charts','factor:Y2','access-denied']){const m=send(denied,t,'report from '+screen,{context:{screen,width:390,height:844,capturedAt:new Date().toISOString(),token:'discarded'}});assert.equal(chat.messages(denied,t).messages.find(x=>x.id===m.id).context.token,undefined);}
 assert.throws(()=>send(denied,t,'bad context',{context:{screen:'/private/token',width:390,height:844,capturedAt:new Date().toISOString()}}));
 db.sql.transaction(()=>{for(let n=0;n<105;n++)db.sql.prepare('INSERT INTO users(id,username,name,password,role,created_at) VALUES(?,?,?,?,?,?)').run(randomUUID(),'no_chat_'+n,'000 no chat '+n,'unused','user',new Date().toISOString());})();
 assert.ok(chat.directory(a).users.some(u=>u.id===b.id));assert.equal(chat.directory(a).users.some(u=>u.username.startsWith('no_chat_')),false);
});
