import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,statSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
const require=createRequire(import.meta.url),policy=require('../engine/access.cjs'),{provisionSupport,validateLocalPassword}=require('../tools/provision-support.cjs');
const dir=mkdtempSync(path.join(tmpdir(),'chart-support-'));process.env.STORAGE_DIR=dir;
const {Db}=await import('../dist/db.js'),{AuthService}=await import('../dist/auth.js'),{AccessService}=await import('../dist/access.js'),{UsersController}=await import('../dist/users.js'),{ChatService}=await import('../dist/chat.js');
const db=new Db(),access=new AccessService(db),auth=new AuthService(db,access),users=new UsersController(db,auth,access),chat=new ChatService(db,auth),password=randomBytes(24).toString('base64url'),root=auth.create({username:'root_admin',name:'مدیر اصلی',password},'admin');
const create=(username,roles=[])=>users.create({user:root,body:{username,name:username,password,roleIds:roles}}).user;
const owner=create('reporter_one'),other=create('reporter_two'),send=(u,id,text,extra={})=>chat.send(u,id,{text,clientId:randomUUID(),...extra});
const first=chat.create(owner).id,second=chat.create(other).id;send(owner,first,'existing report before support provisioning');send(other,second,'another existing report');
const agent=create('support',['support-agent']),outsider=create('other_member',['chat-member']);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6vRkAAAAASUVORK5CYII=','base64');
after(()=>{chat.onModuleDestroy();auth.onModuleDestroy();db.onApplicationShutdown();rmSync(dir,{recursive:true,force:true});});
test('all existing reports form a shared support inbox without an administrator role or a named personal recipient',()=>{
 assert.equal(agent.role,'user');assert.deepEqual(agent.access.permissions,['support.inbox']);assert.deepEqual(chat.list(agent).threads.map(t=>t.id).sort(),[first,second].sort());assert.equal(chat.messages(agent,first).messages[0].text,'existing report before support provisioning');assert.equal(chat.details(agent,first).name,owner.name);assert.equal(chat.details(owner,first).name,'پشتیبانی');
 assert.equal(policy.can(root,'support.inbox'),false);assert.equal(chat.list(root).threads.length,0);assert.throws(()=>chat.messages(root,first));assert.throws(()=>chat.send(root,first,{text:'root is not support',clientId:randomUUID()}));assert.throws(()=>chat.read(root,first,{lastId:0}));assert.throws(()=>chat.messages(outsider,first));
 assert.throws(()=>chat.directory(agent));assert.throws(()=>chat.group(agent,{title:'not a support privilege',memberIds:[owner.id]}));assert.equal(policy.can(agent,'users.read'),false);assert.equal(policy.can(agent,'gold.chart.read'),false);
});
test('support media, read receipts and SSE go to explicit support recipients rather than all platform administrators',()=>{
 const s=auth.session(agent),r=auth.session(root),supportEvents=[],rootEvents=[],stream=chat.events(s.token).subscribe(e=>supportEvents.push(e)),rootStream=chat.events(r.token).subscribe(e=>rootEvents.push(e));supportEvents.length=0;rootEvents.length=0;
 try{const a=chat.upload(owner,'image','image/png',png),m=send(owner,first,'screen and note',{attachmentIds:[a.id]});assert.ok(supportEvents.some(e=>e.type==='change'));assert.equal(rootEvents.some(e=>e.type==='change'),false);assert.ok(chat.attachment(agent,a.id).data.equals(png));assert.throws(()=>chat.attachment(root,a.id));assert.throws(()=>chat.attachment(other,a.id));
  // Legacy administrator receipts must not imply that the new support account read it.
  db.sql.prepare('INSERT INTO chat_reads VALUES(?,?,?)').run(first,root.id,m.id);assert.equal(chat.messages(owner,first).seenThrough,0);chat.read(agent,first,{lastId:m.id});assert.equal(chat.messages(owner,first).seenThrough,m.id);send(agent,first,'پاسخ پشتیبانی');assert.equal(chat.messages(owner,first).messages.at(-1).authorId,agent.id);
 }finally{stream.unsubscribe();rootStream.unsubscribe();auth.logout(s.token);auth.logout(r.token);}
});
test('support privileges can be explicitly revoked and do not expose peer conversations',()=>{
 const pair=chat.direct(root,{userId:outsider.id}).id,attachment=chat.upload(root,'image','image/png',png);send(root,pair,'private peer message',{attachmentIds:[attachment.id]});assert.throws(()=>chat.messages(agent,pair));assert.throws(()=>chat.attachment(agent,attachment.id));
 const s=auth.session(agent);let revoked=false;const sub=chat.events(s.token).subscribe(e=>{if(e.type==='revoked')revoked=true;});try{const changed=users.assign(agent.id,{user:root,body:{roleIds:['support-agent'],allow:[],deny:['support.inbox'],revision:agent.access.revision}}).user;assert.equal(revoked,true);assert.equal(auth.user(s.token),null);assert.equal(chat.list(changed).threads.length,0);assert.throws(()=>chat.messages(changed,first));}finally{sub.unsubscribe();}
});
test('root can administer support grants and invitations without implicitly acquiring mailbox access',()=>{
 assert.equal(policy.can(root,'support.inbox'),false);const invitation=auth.invite(root,{roleIds:['support-agent']}),u=auth.register({username:'invited_support',name:'پشتیبانی دوم',password,invitation:invitation.invitation},'test');assert.deepEqual(auth.present(u).access.permissions,['support.inbox']);assert.equal(policy.can(root,'support.inbox'),false);
 assert.equal(policy.resolve('admin',[],[]).includes('support.inbox'),false);assert.equal(policy.resolve('admin',['support.inbox'],[]).includes('support.inbox'),true);assert.equal(policy.resolve('admin',['support.inbox'],['support.inbox']).includes('support.inbox'),false);
});
test('support provisioning writes private credentials and only the support role; reruns never reset an existing identity',()=>{
 const store=mkdtempSync(path.join(tmpdir(),'chart-support-provision-'));try{const result=provisionSupport({directory:store}),file=readFileSync(result.credentialFile,'utf8'),pw=/^Password: (.+)$/m.exec(file)[1];assert.equal(result.username,'support');assert.equal(result.localDevelopment,false);assert.equal(statSync(result.credentialFile).mode&0o777,0o600);assert.ok(pw.length>=32);const {openStore,verifyPassword}=require('../tools/store.cjs'),sql=openStore(store);try{const u=sql.prepare("SELECT * FROM users WHERE username='support'").get();assert.equal(u.role,'user');assert.ok(verifyPassword(pw,u.password));assert.deepEqual(sql.prepare('SELECT role_id FROM user_roles WHERE user_id=?').all(u.id).map(r=>r.role_id),['support-agent']);assert.ok(!JSON.stringify(sql.prepare('SELECT details FROM audit').all()).includes(pw));}finally{sql.close();}assert.throws(()=>provisionSupport({directory:store}));assert.ok(readFileSync(result.credentialFile,'utf8')===file);}finally{rmSync(store,{recursive:true,force:true});}
});
test('simple-password provisioning is refused for production or a different store and never prints credentials',()=>{
 assert.throws(()=>validateLocalPassword({directory:path.resolve('storage'),environment:'production',origin:'http://localhost:3000'}));assert.throws(()=>validateLocalPassword({directory:dir,environment:'development',origin:'https://gold.darvishipioneers.com'}));
 const store=mkdtempSync(path.join(tmpdir(),'chart-support-cli-')),input=randomBytes(24).toString('base64url');try{const r=spawnSync(process.execPath,[new URL('../tools/provision-support.cjs',import.meta.url).pathname,'--local-password-stdin'],{env:{...process.env,STORAGE_DIR:store,NODE_ENV:'production',APP_ORIGIN:'http://localhost:3000'},input,encoding:'utf8'});assert.notEqual(r.status,0);assert.ok(!(r.stdout+r.stderr).includes(input));}finally{rmSync(store,{recursive:true,force:true});}
});

test('Screenshot context accepts every registered workspace, preserves idempotency and rejects unknown screens',()=>{
 for(const screen of ['personal-charts','gold-options','usd','dashboard','changes','gold:forecast','usd:backtest','factor:Y2']){
  const a=chat.upload(owner,'image','image/png',png),clientId=randomUUID(),body={text:'',attachmentIds:[a.id],clientId,context:{screen,width:390,height:844,capturedAt:new Date().toISOString()}},sent=chat.send(owner,first,body);assert.equal(chat.send(owner,first,body).id,sent.id);assert.equal(chat.messages(owner,first).messages.find(m=>m.id===sent.id).context.screen,screen);
 }
 assert.throws(()=>chat.send(owner,first,{text:'unknown',clientId:randomUUID(),context:{screen:'arbitrary-route',width:390,height:844,capturedAt:new Date().toISOString()}}));
});
