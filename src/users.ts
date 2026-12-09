import {BadRequestException,Controller,Delete,Get,Inject,NotFoundException,Param,Patch,Post,Query,Req} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {AuthRequest,AuthService,email,field,password,username,mobile,sessionToken} from './auth';
import {AccessService,Require,demand,can} from './access';
import {Db} from './db';
const {passwordHash}=require('../tools/store.cjs');
const {usernameStem,asciiDigits,normalizeMobile}=require('../tools/user-identity.cjs');
@Controller('access')
export class AccessController{
 constructor(@Inject(AccessService) private access:AccessService){}
 @Get('catalogue') catalogue(@Req() req:AuthRequest){return {...this.access.catalogue(),effective:req.user.access};}
}
@Controller('admin')
export class UsersController{
 constructor(@Inject(Db) private db:Db,@Inject(AuthService) private auth:AuthService,@Inject(AccessService) private access:AccessService=new AccessService(db)){}
 private find(id:string){const u=this.db.sql.prepare('SELECT * FROM users WHERE id=?').get(id);if(!u)throw new NotFoundException('کاربر پیدا نشد.');return u;}
 private manageable(req:AuthRequest,id:string){const u=this.find(id);this.access.assertManage(req.user,u);return u;}
 private present(u:any){return {...this.auth.present(u),disabled:!!u.disabled,createdAt:u.createdAt||u.created_at,activeSessions:u.activeSessions};}
 @Require('users.read') @Get('users') list(@Query() q:any={}){
  let search=asciiDigits(q.search||'').trim().toLowerCase().slice(0,100);try{search=normalizeMobile(search)||search;}catch{}const status=q.status||'all',roleId=q.roleId||'all',sort=q.sort||'recent';
  if(!['all','active','blocked'].includes(status)||typeof roleId!=='string'||roleId.length>100||!['recent','oldest','name'].includes(sort))throw new BadRequestException('فیلتر کاربران معتبر نیست.');
  const filters=["instr(lower(username||' '||name||' '||coalesce(email,'')||' '||coalesce(mobile,'')),?)>0"],params:any[]=[search];
  if(status!=='all'){filters.push('disabled=?');params.push(status==='blocked'?1:0);}
  if(roleId==='admin')filters.push("role='admin'");else if(roleId!=='all'){this.access.roleIds([roleId]);filters.push('EXISTS(SELECT 1 FROM user_roles ur WHERE ur.user_id=users.id AND ur.role_id=?)');params.push(roleId);}
  const where=filters.join(' AND '),total=this.db.sql.prepare('SELECT count(*) n FROM users WHERE '+where).get(...params).n,pages=Math.max(1,Math.ceil(total/25)),page=Math.min(pages,Math.max(1,Math.min(10000,Math.floor(Number(q.page)||1)))),order=sort==='name'?'name COLLATE NOCASE,id':sort==='oldest'?'created_at,id':'created_at DESC,id',now=new Date().toISOString();
  const users=this.db.sql.prepare('SELECT id,username,email,mobile,name,role,created_at AS createdAt,disabled,(SELECT count(*) FROM sessions s WHERE s.user_id=users.id AND s.expires_at>?) AS activeSessions FROM users WHERE '+where+' ORDER BY '+order+' LIMIT 25 OFFSET ?').all(now,...params,(page-1)*25);
  const stats=this.db.sql.prepare("SELECT count(*) total,coalesce(sum(disabled=0),0) active,coalesce(sum(disabled=1),0) blocked,coalesce(sum(role='admin'),0) admins FROM users").get();
  return {users:users.map((u:any)=>this.present(u)),total,page,pages,stats};
 }
 private availableUsername(name:string){const stem=usernameStem(field(name,'نام',2,80));let candidate=stem,n=1;while(this.db.sql.prepare('SELECT 1 FROM users WHERE username=?').get(candidate)){const suffix='_'+(++n);candidate=stem.slice(0,40-suffix.length)+suffix;}return candidate;}
 @Require('users.write') @Post('users/username') suggest(@Req() req:AuthRequest){return {username:this.availableUsername(req.body?.name)};}
 @Require('users.write') @Post('users') create(@Req() req:AuthRequest){const b=req.body||{},role=b.role??'user';if(!['admin','user'].includes(role))throw new BadRequestException('نقش معتبر انتخاب کنید.');if(role==='admin'&&req.user.role!=='admin')throw new BadRequestException('ساخت مدیر اصلی فقط برای مدیر اصلی مجاز است.'); // Only the platform administrator can create another administrator.
  const assignment=b.permissions===undefined
   ?this.access.validateAssignment(req.user,{id:'new',role:'user'},{roleIds:b.roleIds??['viewer'],allow:b.allow??[],deny:b.deny??[]})
   :this.access.validateDirect(req.user,{id:'new',role},b.permissions);
  const user=this.db.sql.transaction(()=>{const u=this.auth.create({...b,...(b.usernameAuto===true?{username:this.availableUsername(b.name)}:{})},role);this.access.assign(u.id,assignment);this.auth.audit(req.user.id,u.id,'user_created',assignment.direct?{role,permissions:assignment.allow}:{role,roleIds:assignment.roleIds});return this.present(this.find(u.id));})();return {user};
 }
 @Require('users.write') @Patch('users/:id') update(@Param('id') id:string,@Req() req:AuthRequest){const old=this.manageable(req,id),b=req.body||{},next={username:b.username===undefined?old.username:username(b),email:b.email===undefined?old.email:email(b),mobile:b.mobile===undefined?old.mobile:mobile(b),name:b.name===undefined?old.name:field(b.name,'نام',2,80).trim(),role:b.role===undefined?old.role:b.role,disabled:b.disabled===undefined?!!old.disabled:b.disabled};
  if(!['admin','user'].includes(next.role)||typeof next.disabled!=='boolean')throw new BadRequestException('نقش یا وضعیت معتبر نیست.');if(next.role!==old.role&&req.user.role!=='admin')throw new BadRequestException('تغییر مدیر اصلی فقط برای مدیر اصلی مجاز است.');if(req.user.id===id&&(next.disabled||next.role!=='admin'))throw new BadRequestException('حساب مدیریتی فعلی را نمی‌توانید مسدود یا تنزل دهید.');
  this.db.sql.transaction(()=>{if(old.role==='admin'&&!old.disabled&&(next.disabled||next.role!=='admin')&&this.db.sql.prepare("SELECT count(*) n FROM users WHERE role='admin' AND disabled=0").get().n<=1)throw new BadRequestException('حداقل یک مدیر فعال لازم است.');if(this.db.sql.prepare('SELECT id FROM users WHERE id<>? AND (username=? OR (? IS NOT NULL AND email=?))').get(id,next.username,next.email,next.email))throw new BadRequestException('نام کاربری یا ایمیل تکراری است.');this.db.sql.prepare('UPDATE users SET username=?,email=?,mobile=?,name=?,role=?,disabled=? WHERE id=?').run(next.username,next.email,next.mobile,next.name,next.role,next.disabled?1:0,id);if(next.role!==old.role)this.access.advanceRevision(id);if(next.disabled||next.role!==old.role||next.username!==old.username)this.db.sql.prepare('DELETE FROM sessions WHERE user_id=?').run(id);this.auth.audit(req.user.id,id,'user_updated',{fields:Object.keys(b).filter(k=>['username','email','mobile','name','role','disabled'].includes(k)),disabled:next.disabled,role:next.role});})();this.auth.notify(id);return {user:this.present(this.find(id))};
 }
 @Require('users.write') @Patch('users/:id/access') assign(@Param('id') id:string,@Req() req:AuthRequest){
  const body=req.body||{};
  const user=this.db.sql.transaction(()=>{
   const old=this.manageable(req,id);
   if(body.revision!==this.access.describe(old).revision)throw new BadRequestException('دسترسی کاربر تغییر کرده؛ دوباره دریافت کنید.');
   const assignment=body.permissions===undefined?this.access.validateAssignment(req.user,old,body):this.access.validateDirect(req.user,old,body.permissions);
   this.access.assign(id,assignment);
   this.db.sql.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
   this.auth.audit(req.user.id,id,'user_access_changed',assignment.direct?{permissions:assignment.allow}:{roleIds:assignment.roleIds,allow:assignment.allow,deny:assignment.deny});
   return this.present(this.find(id));
  }).immediate();
  this.auth.notify(id);
  return {user};
 }
 @Require('users.sessions') @Get('users/:id/sessions') sessions(@Param('id') id:string,@Req() req:AuthRequest){this.manageable(req,id);const current=this.auth.sessionInfo(sessionToken(req))?.id;return {sessions:this.db.sql.prepare('SELECT id,created_at AS createdAt,last_seen_at AS lastSeenAt,expires_at AS expiresAt,device,device_info AS deviceInfo,television_until AS televisionUntil FROM sessions WHERE user_id=? AND expires_at>? ORDER BY last_seen_at DESC').all(id,new Date().toISOString()).map((s:any)=>({...s,deviceInfo:s.deviceInfo?JSON.parse(s.deviceInfo):null,current:s.id===current}))};}
 @Require('users.sessions') @Post('users/:id/revoke') revoke(@Param('id') id:string,@Req() req:AuthRequest){this.manageable(req,id);const count=this.auth.revokeAll(id);this.auth.audit(req.user.id,id,'sessions_revoked',{count});return {ok:true,count};}
 @Require('users.sessions') @Post('users/:id/sessions/:sessionId/revoke') revokeOne(@Param('id') id:string,@Param('sessionId') sessionId:string,@Req() req:AuthRequest){this.manageable(req,id);const count=this.db.sql.prepare('DELETE FROM sessions WHERE user_id=? AND id=?').run(id,sessionId).changes;if(!count)throw new NotFoundException('نشست پیدا نشد.');this.auth.audit(req.user.id,id,'session_revoked',{sessionId});this.auth.notify(id);return {ok:true};}
 @Require('users.passwords') @Post('users/:id/password') reset(@Param('id') id:string,@Req() req:AuthRequest){this.manageable(req,id);if(id===req.user.id)throw new BadRequestException('رمز خودتان را از بخش حساب تغییر دهید.');const pw=password(req.body);this.db.sql.transaction(()=>{this.db.sql.prepare('UPDATE users SET password=? WHERE id=?').run(passwordHash(pw),id);this.db.sql.prepare('DELETE FROM sessions WHERE user_id=?').run(id);this.auth.audit(req.user.id,id,'password_reset');})();this.auth.notify(id);return {ok:true};}
 @Require('audit.read') @Get('audit') audit(){return {events:this.db.sql.prepare('SELECT a.id,a.action,a.created_at AS createdAt,a.details,u.username AS actor,t.username AS target FROM audit a LEFT JOIN users u ON u.id=a.actor_id LEFT JOIN users t ON t.id=a.target_id ORDER BY a.id DESC LIMIT 100').all().map((r:any)=>({...r,details:JSON.parse(r.details)}))};}
 @Require('roles.read') @Get('roles') roles(@Req() req?:AuthRequest){return {...this.access.catalogue(),roles:this.access.roles().map((role:any)=>({...role,...(can(req?.user,'users.read')?{assignedUsers:this.db.sql.prepare('SELECT count(*) n FROM user_roles WHERE role_id=?').get(role.id).n}:{})}))};}
 @Require('roles.write') @Post('roles') createRole(@Req() req:AuthRequest){return this.saveRole(req);}
 @Require('roles.write') @Patch('roles/:id') updateRole(@Param('id') id:string,@Req() req:AuthRequest){return this.saveRole(req,id);}
 private saveRole(req:AuthRequest,id?:string){const b=req.body||{},name=field(b.name,'نام نقش',2,80).trim(),description=typeof b.description==='string'?b.description.trim():'',permissions=this.access.permissions(b.permissions);if(description.length>500)throw new BadRequestException();const old=id?this.access.role(id):null;if(id&&(!Number.isSafeInteger(b.revision)||b.revision<1))throw new BadRequestException('نسخهٔ نقش معتبر نیست.');if(this.db.sql.prepare('SELECT 1 FROM access_roles WHERE name=? AND id<>?').get(name,id||''))throw new BadRequestException('نام نقش تکراری است.');if(old?.system)throw new BadRequestException('نقش پایه ثابت است؛ یک کپی جدید بسازید.');if(req.user.role!=='admin'&&[...permissions,...(old?.permissions||[])].some(p=>!req.user.access?.permissions.includes(p)))throw new BadRequestException('دسترسی نقش خارج از حوزهٔ شماست.');
  const affected:string[]=id?this.db.sql.prepare('SELECT user_id FROM user_roles WHERE role_id=?').all(id).map((u:any)=>u.user_id):[],key=id||randomUUID(),now=new Date().toISOString();
  this.db.sql.transaction(()=>{if(id){const changed=this.db.sql.prepare('UPDATE access_roles SET name=?,description=?,permissions=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?').run(name,description,JSON.stringify(permissions),now,id,b.revision);if(!changed.changes)throw new BadRequestException('نقش تغییر کرده؛ دوباره دریافت کنید.');}else{if(this.db.sql.prepare('SELECT 1 FROM access_roles WHERE name=?').get(name))throw new BadRequestException('نام نقش تکراری است.');this.db.sql.prepare('INSERT INTO access_roles(id,name,description,permissions,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(key,name,description,JSON.stringify(permissions),now,now);}for(const uid of affected){this.access.advanceRevision(uid);this.db.sql.prepare('DELETE FROM sessions WHERE user_id=?').run(uid);}this.auth.audit(req.user.id,null,id?'role_updated':'role_created',{roleId:key,name,permissions,affectedUsers:affected.length});})();for(const uid of affected)this.auth.notify(uid);return {role:this.access.role(key),affectedUsers:affected.length};
 }
 @Require('roles.write') @Delete('roles/:id') removeRole(@Param('id') id:string,@Req() req:AuthRequest){const old=this.access.role(id);if(old.system)throw new BadRequestException('نقش پایه حذف نمی‌شود.');if(req.user.role!=='admin'&&old.permissions.some((p:string)=>!req.user.access?.permissions.includes(p)))throw new BadRequestException('نقش خارج از حوزهٔ شماست.');if(this.db.sql.prepare('SELECT 1 FROM user_roles WHERE role_id=?').get(id))throw new BadRequestException('ابتدا این نقش را از کاربران بردارید.');this.db.sql.prepare('DELETE FROM access_roles WHERE id=?').run(id);this.auth.audit(req.user.id,null,'role_deleted',{roleId:id,name:old.name});return {ok:true};}
}
