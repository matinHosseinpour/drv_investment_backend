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
test('chart groups enforce instrument, membership, creation and individual settings independently',()=>{
 function grant(u,charts,role='chat-organizer'){
  access.assign(u.id,{roleIds:[role],allow:charts.map(key=>key+'.chart.read'),deny:[]});
  return auth.present(u);
 }
 const parent=grant(user('chart_owner'),['usd','gold']),guest=grant(user('chart_guest'),['usd','gold'],'chat-member');
 const other=grant(user('chart_other'),['usd']),gold=grant(user('chart_gold'),['gold']);
 const create=(chartKey,title,member=guest)=>chat.group(parent,{title,chartKey,memberIds:[member.id]}).id;
 for(const invalid of ['','not-a-chart',null,{},'premium:usd','factor.gold.Y2','gold_funds','__proto__'])assert.throws(()=>create(invalid,'invalid'));
 assert.throws(()=>create('usd','wrong grant',gold));
 assert.throws(()=>chat.list(gold,undefined,'usd'));
 assert.throws(()=>chat.directory(gold,'','usd'));
 assert.throws(()=>chat.group(guest,{title:'no',chartKey:'usd',memberIds:[parent.id]}));
 const directory=chat.directory(parent,'chart_','usd').users;
 assert.ok(directory.some(u=>u.id===guest.id));assert.ok(!directory.some(u=>u.id===gold.id));
 const one=create('usd','one'),two=create('usd','two'),three=create('gold','three');
 assert.throws(()=>chat.details(other,one));assert.throws(()=>chat.messages(root,one));
 assert.deepEqual(chat.list(guest,undefined,'gold').threads.map(t=>t.id),[three]);
 assert.equal(chat.details(parent,one).myRole,'owner');
 const revision=chat.details(parent,one).revision;
 assert.throws(()=>chat.updateGroup(parent,one,{revision,chartKey:'gold'}));
 assert.throws(()=>chat.updateGroup(parent,one,{revision,add:[gold.id]}));
 assert.throws(()=>chat.updateGroup(guest,one,{revision,add:[other.id]}));
 chat.updateGroup(parent,one,{revision,add:[other.id]});
 const pic=chat.upload(parent,'image','image/png',png);
 send(parent,one,'first',{attachmentIds:[pic.id]});send(parent,two,'second');send(parent,three,'third');
 assert.deepEqual(chat.list(guest).chartUnread,{usd:2,gold:1});
 chat.preferences(guest,one,{preferred:true,muted:true});
 chat.preferences(guest,three,{preferred:true});
 chat.preferences(other,one,{preferred:true});
 assert.equal(chat.list(guest,undefined,'usd').threads[0].id,one);
 assert.deepEqual(chat.list(guest).chartUnread,{usd:1,gold:1});
 assert.equal(chat.details(parent,one).preferred,false);
 chat.preferences(guest,two,{preferred:true});
 assert.equal(chat.details(guest,one).preferred,false);
 assert.equal(chat.details(guest,three).preferred,true);
 chat.preferences(guest,two,{archived:true});
 assert.equal(chat.details(guest,two).preferred,false);
 assert.ok(chat.attachment(guest,pic.id));
 const revoked=grant(guest,['gold'],'chat-member');
 assert.equal(chat.list(revoked).unread,1);assert.deepEqual(chat.list(revoked).chartUnread,{gold:1});
 assert.deepEqual(chat.list(revoked).threads.map(t=>t.id),[three]);
 for(const read of [()=>chat.attachment(revoked,pic.id),()=>chat.messages(revoked,one),()=>chat.details(revoked,one),()=>send(revoked,one,'blocked'),()=>chat.preferences(revoked,one,{preferred:true})])assert.throws(read);
 chat.updateGroup(parent,one,{revision:chat.details(parent,one).revision,remove:[other.id]});
 assert.throws(()=>chat.messages(other,one));
 assert.equal(db.sql.prepare('SELECT count(*) n FROM chat_chart_defaults WHERE user_id=?').get(other.id).n,0);
 assert.equal(db.sql.prepare('PRAGMA foreign_key_check').all().length,0);
});
test('chart identities cover market cards, premiums and catalogue grants without accepting arbitrary chart keys',()=>{
 const {chartFor}=require('../engine/chart-chat.cjs'),{cards}=require('../engine/dashboard-assets.cjs');
 for(const card of cards){
  assert.ok(chartFor(root,card.id)?.name,card.id);
  assert.equal(!!chartFor(root,'premium:'+card.id),!!card.reference,card.id);
 }
 for(const id of ['factor.gold.v24.Y2','factor.usd.'+require('../engine/usd-models.cjs').factors[0].id,'market.silver_world','gold_funds','gold_fund_flow_iran'])assert.ok(chartFor(root,id)?.name,id);
 assert.equal(chartFor(a,'usd'),null);
});
test('inbox flags, pins, read receipts, vote rules and media filters stay scoped to the viewer',()=>{
 const owner=user('ballotowner',['chat-organizer']),peer=user('ballotmember',['chat-member']);
 const thread=chat.group(owner,{title:'team',memberIds:[peer.id]}).id;
 const list=u=>chat.list(u).threads.find(t=>t.id===thread);
 chat.preferences(peer,thread,{favorite:true,manualUnread:true});
 assert.equal(list(peer).favorite,true);assert.equal(list(owner).favorite,false);
 assert.equal(list(peer).manualUnread,true);
 assert.equal(chat.list(peer).unread,0);
 const poll={options:['امروز','فردا'],multiple:false};
 const msg=send(owner,thread,'زمان جلسه',{poll}),id=String(msg.id);
 assert.equal(chat.messages(peer,thread).unreadFrom,msg.id);
 assert.throws(()=>send(peer,thread,'تکراری',{poll:{...poll,options:[' a','a']}}));
 assert.throws(()=>chat.vote(peer,thread,id,{choices:[0,1]}));
 assert.throws(()=>chat.vote(peer,thread,id,{choices:[2]}));
 assert.throws(()=>chat.vote(c,thread,id,{choices:[0]}));
 chat.vote(peer,thread,id,{choices:[0]});chat.vote(peer,thread,id,{choices:[1]});
 const tally=u=>chat.messages(u,thread).messages[0].poll.votes;
 assert.deepEqual(tally(peer).map(v=>[v.choice,v.mine]),[[1,1]]);
 assert.equal(tally(owner)[0].mine,0);
 chat.vote(peer,thread,id,{choices:[]});assert.equal(tally(peer).length,0);
 assert.throws(()=>chat.edit(owner,thread,id,{text:'different question'}));
 assert.throws(()=>chat.forward(peer,thread,id,{threadId:thread,clientId:randomUUID()}));
 chat.react(peer,thread,id,{emoji:'🔥'});
 assert.equal(chat.info(owner,thread,id).readers.length,0);
 chat.read(peer,thread,{lastId:msg.id});
 assert.equal(list(peer).manualUnread,false);
 assert.equal(chat.messages(peer,thread).unreadFrom,null);
 assert.equal(chat.info(peer,thread,id).readers,null);
 assert.equal(chat.info(owner,thread,id).readers[0].name,peer.name);
 assert.equal(chat.info(owner,thread,id).reactions[0].emoji,'🔥');
 assert.throws(()=>chat.info(c,thread,id));
 const attachment=chat.upload(owner,'image','image/png',png);
 const pic=send(owner,thread,'photo',{attachmentIds:[attachment.id]});
 const link=send(owner,thread,'https://example.org/');
 const more=send(owner,thread,'more');
 const category=k=>chat.messages(peer,thread,undefined,'','false',k).messages.map(m=>m.id);
 assert.deepEqual(category('media'),[pic.id]);assert.deepEqual(category('links'),[link.id]);
 assert.deepEqual(category('files'),[]);assert.throws(()=>category('invalid'));
 for(const m of [msg,pic,link])chat.pin(owner,thread,String(m.id),{days:7});
 assert.throws(()=>chat.pin(peer,thread,String(more.id),{days:7}));
 assert.throws(()=>chat.pin(peer,thread,id,{days:5}));
 assert.throws(()=>chat.pin(c,thread,id,{days:0}));
 chat.remove(peer,thread,String(pic.id),{});
 assert.equal(chat.messages(peer,thread).pinned.length,2);
 assert.equal(chat.messages(owner,thread).pinned.length,3);
 assert.deepEqual(category('media'),[]);
 chat.pin(owner,thread,id,{days:0});
 chat.pin(owner,thread,String(more.id),{days:1});
 db.sql.prepare('UPDATE chat_pins SET expires_at=0 WHERE message_id=?').run(more.id);
 assert.equal(chat.messages(owner,thread).pinned.length,2);
 chat.remove(owner,thread,id,{everyone:true});
 assert.equal(chat.messages(peer,thread).messages[0].poll,null);
 assert.throws(()=>chat.vote(peer,thread,id,{choices:[0]}));
});
