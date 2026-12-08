import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
process.env.NODE_ENV='test';process.env.CHART_ISOLATED_PREVIEW='true';
const require=createRequire(import.meta.url),policy=require('../engine/access.cjs'),{openStore,hash}=require('../tools/store.cjs');
const {AuthService,AuthGuard,AuthController}=await import('../dist/auth.js'),{AccessService}=await import('../dist/access.js'),{Reflector}=await import('@nestjs/core'),{auditContext}=await import('../dist/panel-context.js');

function fixture(t,grants=['users.panels.write']){
 const directory=mkdtempSync(path.join(tmpdir(),'panel-view-')),sql=openStore(directory),db={sql,get(key){return sql.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value;},set(key,value){sql.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key,value);}},access=new AccessService(db),auth=new AuthService(db,access),password=randomBytes(24).toString('base64url');
 t.after(()=>{auth.onModuleDestroy();sql.close();rmSync(directory,{recursive:true,force:true});});
 const actor=auth.create({username:'panel_operator',name:'مشاهده‌کننده',password},'user'),target=auth.create({username:'panel_target',name:'کاربر مقصد',password},'user');
 access.assign(actor.id,{roleIds:[],allow:access.permissions(grants),deny:[]});access.assign(target.id,{roleIds:['analyst'],allow:[],deny:[]});
 const parent=auth.session(actor),targetSession=auth.session(target),guard=new AuthGuard(new Reflector(),auth);
 const context=(token,method='GET',url='/api/auth/me',headers={})=>{
  const req={method,path:url,headers,cookies:{gold_session:token},body:{}};
  return {req,getHandler:()=>AuthController.prototype.me,getClass:()=>AuthController,switchToHttp:()=>({getRequest:()=>req,getResponse:()=>null})};
 };
 return {sql,db,directory,access,auth,actor,target,parent,targetSession,guard,context};
}

test('panel permissions require an explicit grant, including for platform admins, and writes depend on reads',t=>{
 const f=fixture(t,[]),admin=f.auth.create({username:'panel_admin',name:'مدیر اصلی',password:randomBytes(24).toString('base64url')},'admin');
 assert.equal(policy.can(f.auth.present(admin),'users.panels.read'),false);
 assert.equal(policy.can(f.auth.present(admin),'users.panels.write'),false);
 assert.deepEqual(policy.normalize(['users.panels.write']),['users.panels.read','users.panels.write','users.read']);
 assert.throws(()=>f.auth.startPanel(f.parent.token,{userId:f.target.id,mode:'read'}),e=>e.getStatus()===403);
 assert.ok(policy.presets.every(r=>!r.permissions.includes('users.panels.read')));
});

test('view sessions use the exact target identity and grants without exposing either session token',t=>{
 const f=fixture(t),view=f.auth.startPanel(f.parent.token,{userId:f.target.id,mode:'read'}),user=f.auth.user(view.token);
 assert.equal(user.id,f.target.id);assert.equal(user.panelView.actor.id,f.actor.id);assert.equal(user.panelView.mode,'read');
 assert.deepEqual(user.access,f.auth.present(f.target).access);
 assert.equal(f.auth.user(f.parent.token).id,f.actor.id);
 assert.ok(!JSON.stringify(user).includes(f.parent.token));assert.ok(!JSON.stringify(user).includes(view.token));
 assert.ok(Date.parse(user.panelView.expiresAt)<=Date.parse(f.parent.expires));
 assert.throws(()=>f.auth.startPanel(view.token,{userId:f.actor.id,mode:'write'}),e=>e.getStatus()===403);
});

test('read-only view denies content mutations across all services and permits navigation and display calculations',t=>{
 const f=fixture(t,['users.panels.read']),view=f.auth.startPanel(f.parent.token,{userId:f.target.id,mode:'read'}),headers={'x-panel-context':view.user.panelView.contextId};
 for(const [method,url] of [['PUT','/api/chart-board'],['PUT','/api/chart-workspaces/gold/layout'],['PATCH','/api/admin/users/target'],['POST','/api/admin/roles'],['POST','/api/auth/mobile'],['POST','/api/auth/password'],['POST','/api/chat/threads/x/read'],['POST','/api/chat/threads/x/messages'],['PUT','/api/chat/attachments/image'],['POST','/api/simulator/gold/orders'],['POST','/api/calendar/events'],['DELETE','/api/calendar/events/x'],['POST','/api/models/jobs/x/cancel']]){
  assert.throws(()=>f.guard.canActivate(f.context(view.token,method,url,headers)),e=>e.getStatus()===403&&e.getResponse().code==='PANEL_READ_ONLY',method+' '+url);
 }
 for(const [method,url] of [['GET','/api/chart-board'],['GET','/api/admin/users'],['GET','/api/chat/attachments/x'],['POST','/api/models/jobs/forecast'],['POST','/api/models/jobs/backtest'],['POST','/api/models/jobs/revision'],['POST','/api/models/jobs/horizons'],['POST','/api/usd-models/jobs/forecast'],['POST','/api/auth/television']])assert.equal(f.guard.canActivate(f.context(view.token,method,url,headers)),true);
 assert.throws(()=>f.auth.startPanel(f.parent.token,{userId:f.target.id,mode:'write'}),e=>e.getStatus()===403);
});

test('write views fence stale tabs, attribute audits to the original operator, and return to the same original session',t=>{
 const f=fixture(t),view=f.auth.startPanel(f.parent.token,{userId:f.target.id,mode:'write'}),headers={'x-panel-context':view.user.panelView.contextId};
 assert.throws(()=>f.guard.canActivate(f.context(view.token,'PUT','/api/chart-board',{'x-panel-context':'own'})),e=>e.getResponse().code==='PANEL_CONTEXT_CHANGED');
 auditContext.run({},()=>{const ctx=f.context(view.token,'PUT','/api/chart-board',headers);assert.equal(f.guard.canActivate(ctx),true);f.auth.audit(ctx.req.user.id,f.target.id,'panel_unit_write',{value:'non-secret'});});
 const event=f.sql.prepare("SELECT * FROM audit WHERE action='panel_unit_write'").get();assert.equal(event.actor_id,f.actor.id);assert.equal(JSON.parse(event.details).panelUserId,f.target.id);
 const back=f.auth.stopPanel(view.token,f.parent.token);assert.equal(back.token,f.parent.token);assert.equal(back.user.id,f.actor.id);assert.equal(f.auth.user(view.token),null);assert.ok(f.auth.user(f.targetSession.token));
 assert.throws(()=>f.guard.canActivate(f.context(back.token,'PUT','/api/chart-board',headers)),e=>e.getResponse().code==='PANEL_CONTEXT_CHANGED');
});

test('actor grants, actor session expiry, and target disablement are rechecked on every request',t=>{
 const f=fixture(t),view=f.auth.startPanel(f.parent.token,{userId:f.target.id,mode:'write'});
 f.access.assign(f.actor.id,{roleIds:[],allow:policy.normalize(['users.panels.read']),deny:[]});assert.equal(f.auth.user(view.token),null);
 f.access.assign(f.actor.id,{roleIds:[],allow:policy.normalize(['users.panels.write']),deny:[]});assert.equal(f.auth.user(view.token),null,'revoked views never revive');const fresh=f.auth.startPanel(f.parent.token,{userId:f.target.id,mode:'write'});
 f.sql.prepare('UPDATE users SET disabled=1 WHERE id=?').run(f.target.id);assert.equal(f.auth.user(fresh.token),null);f.sql.prepare('UPDATE users SET disabled=0 WHERE id=?').run(f.target.id);
 f.sql.prepare('UPDATE sessions SET expires_at=? WHERE hash=?').run(new Date(Date.now()-1000).toISOString(),hash(f.parent.token));assert.equal(f.auth.user(fresh.token),null);
});

test('revoking an operator session cascades only its view sessions and not the target real sessions',t=>{
 const f=fixture(t),view=f.auth.startPanel(f.parent.token,{userId:f.target.id,mode:'read'});f.auth.revokeAll(f.actor.id);
 assert.equal(f.auth.user(view.token),null);assert.equal(f.sql.prepare('SELECT 1 FROM sessions WHERE hash=?').get(hash(view.token)),undefined);assert.ok(f.auth.user(f.targetSession.token));assert.deepEqual(f.sql.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('a revoked target view can return to its still-valid actor, but another actor cannot take over that view',t=>{
 const f=fixture(t),view=f.auth.startPanel(f.parent.token,{userId:f.target.id,mode:'read'});
 assert.throws(()=>f.auth.stopPanel(view.token,f.targetSession.token),e=>e.getStatus()===403);
 f.auth.revokeAll(f.target.id);assert.equal(f.auth.user(view.token),null);const back=f.auth.stopPanel(view.token,f.parent.token);assert.equal(back.user.id,f.actor.id);
});

test('invalid modes, forged fields, self views and blocked targets do not create view sessions',t=>{
 const f=fixture(t),before=f.sql.prepare('SELECT count(*) n FROM sessions').get().n;
 for(const body of [{userId:f.target.id,mode:'admin'},{userId:f.target.id,mode:'write',permissions:['users.write']},{userId:f.actor.id,mode:'read'}])assert.throws(()=>f.auth.startPanel(f.parent.token,body));
 f.sql.prepare('UPDATE users SET disabled=1 WHERE id=?').run(f.target.id);assert.throws(()=>f.auth.startPanel(f.parent.token,{userId:f.target.id,mode:'read'}),e=>e.getStatus()===404);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM sessions').get().n,before);
});


test('read-only cached display jobs never record personal forecast issues and retain a durable display-only marker',async t=>{
 const f=fixture(t),{ModelsService}=await import('../dist/models.js'),models=new ModelsService(f.db),file=path.join(f.directory,'display.json');writeFileSync(file,'{}');
 models.options=()=>({});models.current=()=>({id:'panel-test-snapshot'});models.horizonCache=()=>file;
 let recorded=0;models.recordHorizons=()=>recorded++;
 const display=models.create(f.target.id,'horizons',{},true);assert.equal(display.status,'complete');assert.equal(recorded,0);
 assert.equal(f.sql.prepare('SELECT display_only FROM jobs WHERE id=?').get(display.id).display_only,1);
 const ordinary=models.create(f.target.id,'horizons',{});assert.equal(recorded,1);assert.equal(f.sql.prepare('SELECT display_only FROM jobs WHERE id=?').get(ordinary.id).display_only,0);
});
