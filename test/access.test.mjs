import 'reflect-metadata';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),policy=require('../engine/access.cjs'),{forecastReport}=require('../engine/access-report.cjs');
const dir=mkdtempSync(path.join(tmpdir(),'chart-access-'));process.env.STORAGE_DIR=dir;
const {Db}=await import('../dist/db.js'),{AuthService,AuthGuard}=await import('../dist/auth.js'),{AccessService}=await import('../dist/access.js'),{UsersController}=await import('../dist/users.js'),{Reflector}=await import('@nestjs/core');
const db=new Db(),access=new AccessService(db),auth=new AuthService(db,access),users=new UsersController(db,auth,access),password=randomBytes(24).toString('base64url'),root=auth.create({username:'root_admin',name:'مدیر اصلی',password},'admin');
const request=(user,body={})=>({user,body}),create=(username,body={})=>users.create(request(root,{username,name:username,password,...body})).user;
after(()=>{auth.onModuleDestroy();db.onApplicationShutdown();rmSync(dir,{recursive:true,force:true});});
test('new users start as gold price viewers and invitation payloads cannot self-grant privileges',()=>{
 const fresh=create('new_viewer');assert.deepEqual(fresh.access.permissions,['gold.chart.read']);const invitation=auth.invite(root);const registered=auth.register({username:'invited_user',name:'Invited',password,invitation:invitation.invitation,role:'admin',roleIds:['analyst'],allow:['roles.write']},'unit');assert.equal(registered.role,'user');assert.deepEqual(auth.present(registered).access.permissions,['gold.chart.read']);
});
test('multiple role grants combine, explicit denies cascade, and malformed or future permissions fail closed',()=>{
 const r=users.createRole(request(root,{name:'Dollar viewer',permissions:['usd.chart.read']})).role;
 const u=create('multi_user',{roleIds:['forecast-viewer',r.id],deny:['gold.chart.read']});assert.deepEqual(u.access.permissions,['usd.chart.read']);assert.throws(()=>access.permissions(['unknown.chart.read']));assert.throws(()=>access.roleIds(['missing-role']));assert.throws(()=>access.roleIds(['viewer','viewer']));assert.equal(policy.can(u,'unknown.chart.read'),false);assert.equal(policy.can(root,'unknown.chart.read'),false);
});
test('custom roles are versioned, assigned role edits revoke sessions immediately, and stale edits are rejected',()=>{
 const role=users.createRole(request(root,{name:'Versioned role',permissions:['gold.forecast.read']})).role,u=create('role_user',{roleIds:[role.id]}),session=auth.session(u);
 let revoked=false;const stream=auth.events(session.token).subscribe(e=>{if(e.type==='revoked')revoked=true;});
 const result=users.updateRole(role.id,request(root,{name:'Versioned role',permissions:['usd.chart.read'],revision:role.revision}));assert.equal(result.affectedUsers,1);assert.equal(auth.user(session.token),null);assert.equal(revoked,true);stream.unsubscribe();assert.deepEqual(auth.present(u).access.permissions,['usd.chart.read']);assert.throws(()=>users.updateRole(role.id,request(root,{name:'stale',permissions:[],revision:role.revision})));assert.throws(()=>users.removeRole(role.id,request(root)));assert.throws(()=>users.removeRole('viewer',request(root)));
});
test('per-user edits revoke television sessions and retain other users sessions and role definitions',()=>{
 const u=create('override_user',{roleIds:['analyst']}),other=create('untouched_user'),s=auth.session(u),otherSession=auth.session(other);auth.television(s.token,true);
 users.assign(u.id,request(root,{roleIds:['forecast-viewer'],allow:[],deny:[],revision:u.access.revision}));assert.equal(auth.user(s.token),null);assert.ok(auth.user(otherSession.token));assert.deepEqual(auth.present(u).access.permissions,policy.normalize(['gold.forecast.read']));assert.throws(()=>users.assign(u.id,request(root,{roleIds:['viewer'],revision:u.access.revision})));assert.ok(access.role('analyst').permissions.includes('gold.factors.write'));
});
test('delegated managers cannot create admins, edit superior accounts, self-elevate, or grant permissions they lack',()=>{
 const role=users.createRole(request(root,{name:'Scoped manager',permissions:['users.write','users.sessions','roles.write','gold.chart.read']})).role,manager=create('scoped_manager',{roleIds:[role.id]}),target=create('managed_viewer');
 assert.equal(users.create(request(manager,{username:'managed_new',name:'Managed',password})).user.role,'user');assert.throws(()=>users.create(request(manager,{username:'bad_admin',name:'Bad',password,role:'admin'})));assert.throws(()=>users.update(root.id,request(manager,{name:'Stolen'})));assert.throws(()=>users.assign(manager.id,request(manager,{roleIds:['analyst'],revision:manager.access.revision})));assert.throws(()=>users.assign(target.id,request(manager,{roleIds:['analyst'],revision:target.access.revision})));assert.throws(()=>users.createRole(request(manager,{name:'Escalation',permissions:['roles.write','system.refresh']})));assert.throws(()=>users.reset(root.id,request(manager,{password})));assert.throws(()=>users.revoke(root.id,request(manager)));
});
test('HTTP guard checks fine-grained method permissions against current database grants',()=>{
 const guard=new AuthGuard(new Reflector(),auth),u=create('guard_viewer'),session=auth.session(u),context=handler=>({getHandler:()=>handler,getClass:()=>UsersController,switchToHttp:()=>({getRequest:()=>({cookies:{gold_session:session.token}})})});
 assert.throws(()=>guard.canActivate(context(UsersController.prototype.list)),e=>e.getStatus()===403);assert.throws(()=>guard.canActivate(context(UsersController.prototype.createRole)),e=>e.getStatus()===403);
});
test('forecast-only serialization omits coefficients, source factors, model inputs and nested audits',()=>{
 const r={schemaVersion:'gold_multi_horizon_forecast_1',settings:{start:'2026-01-01',featureIds:['SECRET'],futureY2:4},selection:{featureIds:['SECRET'],modelId:'V22'},modelSpecifications:[{id:'V22',featureIds:['SECRET'],coef:[999]}],inputAudit:{secret:1},treasuryYields:{secret:1},fittedModels:{secret:1},records:[{date:'2026-01-02',values:[999],predictions:{V22:{price:3000,coef:[999]}}}],horizons:[{id:'1m',points:[{date:'2026-01-02',value:3000,lower:2900,upper:3100,values:[999]}],endpoint:{price:3000,coef:[999]}}]};
 const result=forecastReport(r),text=JSON.stringify(result);assert.equal(text.includes('SECRET'),false);assert.equal(text.includes('coef'),false);assert.equal(text.includes('999'),false);assert.equal(text.includes('treasuryYields'),false);assert.equal(result.horizons[0].points[0].lower,2900);assert.equal(result.records[0].predictions.V22.price,3000);
});
test('a forecast-only gold backtest retains results and effective origin without exposing fit inputs',()=>{
 const report=forecastReport({
  schemaVersion:'gold_fixed_origin_five_month_backtest_1',
  settings:{originDate:'2024-02-04',effectiveOriginDate:'2024-02-02',trainingCutoff:'2024-02-02',featureIds:['PRIVATE']},
  summary:{V22:{n:2,mae:10,endpointActual:null,fit:{coef:[123]}}},
  modelSpecifications:[{id:'V22',featureIds:['PRIVATE']}],
 });
 assert.equal(report.settings.effectiveOriginDate,'2024-02-02');
 assert.deepEqual(report.summary,{V22:{n:2,mae:10,endpointActual:null}});
 assert.equal(report.settings.featureIds,undefined);
 assert.equal(report.modelSpecifications[0].featureIds,undefined);
});
test('reopening a migrated store does not restore denied permissions or assign roles to new users',()=>{
 const u=create('migration_user',{roleIds:[]}),{openStore}=require('../tools/store.cjs'),again=openStore(dir);try{assert.equal(again.prepare('SELECT count(*) n FROM user_roles WHERE user_id=?').get(u.id).n,0);assert.deepEqual(again.prepare('PRAGMA foreign_key_check').all(),[]);}finally{again.close();}
});

test('market premium payloads cannot reveal a denied benchmark or FX series through an allowed commodity',async()=>{
 const {MarketsController}=await import('../dist/markets.js');
 const commodity={id:'gold18',value:900,premium:{fairValue:888,inputs:[{id:'gold18',value:900},{id:'gold_world',value:3000},{id:'usd',value:100000}]}},controller=new MarketsController({summary:async()=>({items:[{id:'usd',value:100000},{id:'silver',value:30}],commodities:[commodity]}),history:async()=>({asset:commodity,rows:[]})}),limited={role:'user',access:{permissions:['gold18.chart.read','usd.chart.read']}};
 const result=await controller.summary({user:limited});assert.equal(result.commodities[0].value,900);assert.equal(result.commodities[0].premium,undefined);assert.deepEqual(result.items.map(x=>x.id),['usd']);assert.equal((await controller.history('gold18',{user:limited})).asset.premium,undefined);await assert.rejects(controller.history('gold_world',{user:limited}),e=>e.getStatus()===403);assert.equal((await controller.summary({user:root})).commodities[0].premium.inputs[1].value,3000);
});

test('user list filters and statistics use the full authorized dataset with stable pagination',()=>{
 const role=users.createRole(request(root,{name:'Filter role',permissions:['usd.chart.read']})).role,a=create('filter_active',{roleIds:[role.id]}),b=create('filter_blocked',{roleIds:[role.id]});users.update(b.id,request(root,{disabled:true}));
 const active=users.list({search:'filter_',roleId:role.id,status:'active',sort:'name'});assert.deepEqual(active.users.map(u=>u.id),[a.id]);assert.equal(active.total,1);assert.equal(active.stats.total,db.sql.prepare('SELECT count(*) n FROM users').get().n);assert.equal(active.stats.active+active.stats.blocked,active.stats.total);
 const blocked=users.list({search:'filter_',roleId:role.id,status:'blocked',page:9000});assert.deepEqual(blocked.users.map(u=>u.id),[b.id]);assert.equal(blocked.page,1);assert.equal(blocked.pages,1);
 assert.equal(users.list({search:"' OR 1=1 --"}).total,0);assert.throws(()=>users.list({status:'unknown'}));assert.throws(()=>users.list({sort:'name;DROP TABLE users'}));assert.throws(()=>users.list({roleId:'unknown-role'}));
});
test('role assignment counts require user-reading permission and do not widen role-only readers',()=>{
 const reader=create('role_counts_reader',{roleIds:[],allow:['roles.read']}),counts=users.roles(request(root)).roles;assert.ok(counts.every(r=>Number.isSafeInteger(r.assignedUsers)));assert.ok(users.roles(request(reader)).roles.every(r=>r.assignedUsers===undefined));
});

test('direct access starts from the legacy effective view, then only changes the selected account',()=>{
 const role=users.createRole(request(root,{name:'Direct transition',permissions:['gold.forecast.read']})).role;
 const target=create('direct_transition',{roleIds:[role.id]});
 const peer=create('direct_peer',{roleIds:[role.id]});
 assert.deepEqual(target.access.permissions,['gold.chart.read','gold.forecast.read']);
 const session=auth.session(target),peerSession=auth.session(peer);
 const saved=users.assign(target.id,request(root,{permissions:['usd.chart.read'],revision:target.access.revision})).user;
 assert.equal(saved.access.direct,true);
 assert.deepEqual(saved.access.roles,[]);
 assert.deepEqual(saved.access.permissions,['usd.chart.read']);
 assert.equal(auth.user(session.token),null);
 assert.ok(auth.user(peerSession.token));
 assert.throws(()=>users.assign(target.id,request(root,{permissions:[],revision:target.access.revision})),e=>e.getStatus()===400);
 users.updateRole(role.id,request(root,{name:role.name,permissions:['silver.chart.read'],revision:role.revision}));
 assert.deepEqual(auth.present(target).access.permissions,['usd.chart.read']);
 assert.deepEqual(auth.present(peer).access.permissions,['silver.chart.read']);
 assert.throws(()=>users.assign(peer.id,request(root,{permissions:[],revision:peer.access.revision})),e=>e.getStatus()===400);
});

test('direct access respects delegate scope and validates prerequisite grants on the server',()=>{
 const manager=create('direct_manager',{permissions:['users.write','gold.chart.read']});
 const target=create('direct_managed',{permissions:[]});
 assert.equal(target.access.direct,true);
 assert.deepEqual(target.access.permissions,[]);
 assert.throws(()=>users.assign(target.id,request(manager,{permissions:['gold.forecast.read'],revision:target.access.revision})),e=>e.getStatus()===403);
 assert.throws(()=>users.assign(manager.id,request(manager,{permissions:[],revision:manager.access.revision})),e=>e.getStatus()===403);
 const saved=users.assign(target.id,request(root,{permissions:['gold.forecast.read'],revision:target.access.revision})).user;
 assert.deepEqual(saved.access.permissions,['gold.chart.read','gold.forecast.read']);
 assert.throws(()=>users.assign(saved.id,request(root,{permissions:['unknown.read'],revision:saved.access.revision})),e=>e.getStatus()===400);
});

test('a primary administrator can disable ordinary permissions while access recovery remains available',()=>{
 const admin=auth.create({username:'direct_admin',name:'مدیر آزمایشی',password},'admin');
 assert.equal(policy.can(admin,'usd.chart.read'),true);
 assert.throws(()=>users.assign(admin.id,request(root,{permissions:[],revision:admin.access.revision})),e=>e.getStatus()===400);
 const saved=users.assign(admin.id,request(root,{permissions:['users.write','gold.chart.read'],revision:admin.access.revision})).user;
 assert.equal(policy.can(saved,'usd.chart.read'),false);
 assert.equal(policy.can(saved,'support.inbox'),false);
 assert.equal(policy.can(saved,'gold.chart.read'),true);
 assert.equal(policy.can(saved,'users.read'),true);
 assert.equal(policy.can(saved,'users.write'),true);
});
