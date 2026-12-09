import {BadRequestException,ForbiddenException,Inject,Injectable,NotFoundException,SetMetadata} from '@nestjs/common';
import {Db} from './db';
const policy=require('../engine/access.cjs');
const legacyPermissions=['roles.read','roles.write'];
const administratorMinimum=['users.read','users.write'];
type Assignment={roleIds:string[];allow:string[];deny:string[];direct?:boolean};
export const Require=(...permissions:string[])=>SetMetadata('permissions',permissions);
export const can=(user:any,permission:string):boolean=>policy.can(user,permission);
export function demand(user:any,permission:string){if(!can(user,permission))throw new ForbiddenException('دسترسی لازم برای این عملیات را ندارید.');}
@Injectable()
export class AccessService{
 constructor(@Inject(Db) private db:Db){}
 permissions(values:any){try{return policy.normalize(values);}catch{throw new BadRequestException('فهرست دسترسی‌ها معتبر نیست.');}}
 denials(values:any){if(!Array.isArray(values)||values.length>policy.permissions.length||values.some((v:any)=>typeof v!=='string'||!policy.known.has(v)))throw new BadRequestException('فهرست منع دسترسی معتبر نیست.');return [...new Set(values)].sort();}
 roles(){return this.db.sql.prepare('SELECT * FROM access_roles ORDER BY system DESC,name,id').all().map((r:any)=>({...r,permissions:JSON.parse(r.permissions),system:!!r.system}));}
 roleIds(ids:any){if(!Array.isArray(ids)||ids.length>100||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!this.db.sql.prepare('SELECT 1 FROM access_roles WHERE id=?').get(id)))throw new BadRequestException('نقش‌های انتخاب‌شده معتبر نیستند.');return ids;}
 describe(user:any){
  const overrides=this.db.sql.prepare('SELECT allow,deny,revision,direct FROM user_access WHERE user_id=?').get(user.id);
  const allow=JSON.parse(overrides?.allow||'[]'),deny=JSON.parse(overrides?.deny||'[]'),revision=overrides?.revision||0;
  if(overrides?.direct)return {roles:[],allow,deny,revision,direct:true,permissions:policy.effective(user.role==='admin'?[...new Set([...allow,...administratorMinimum])]:allow,deny)};
  const roles=this.db.sql.prepare('SELECT r.id,r.name,r.permissions FROM user_roles u JOIN access_roles r ON r.id=u.role_id WHERE u.user_id=? ORDER BY r.name').all(user.id);
  return {roles:roles.map(({id,name}:any)=>({id,name})),allow,deny,revision,direct:false,permissions:policy.resolve(user.role,[...new Set([...roles.flatMap((r:any)=>JSON.parse(r.permissions)),...allow])],deny)};
 }
 catalogue(){return {resources:policy.resources,permissions:policy.permissions.map((p:any)=>({...p,requires:policy.dependencies(p.id),explicitOnly:policy.explicitOnly.has(p.id),legacyOnly:legacyPermissions.includes(p.id),lockedForAdmin:administratorMinimum.includes(p.id)}))};}
 validateDirect(actor:any,target:any,requested:unknown):Assignment{
  this.assertManage(actor,target);
  const previous=this.describe(target).permissions as string[];
  const normalized=this.permissions(requested) as string[];
  const allow=[...new Set([...normalized.filter(id=>id!=='roles.write'),...previous.filter(id=>legacyPermissions.includes(id))])].sort();
  if(target.role==='admin'&&administratorMinimum.some(id=>!normalized.includes(id)))throw new BadRequestException('دسترسی پایهٔ مدیریت کاربران برای مدیر اصلی لازم است.');
  if(actor.role!=='admin'&&allow.some(id=>!can(actor,id)))throw new ForbiddenException('نمی‌توانید دسترسی بالاتر از دسترسی خودتان واگذار کنید.');
  return {roleIds:[],allow,deny:[],direct:true};
 }
 validateAssignment(actor:any,old:any,body:any):Assignment{const roleIds=body.roleIds===undefined?this.describe(old).roles.map((r:any)=>r.id):this.roleIds(body.roleIds),allow=body.allow===undefined?this.describe(old).allow:this.permissions(body.allow),deny=body.deny===undefined?this.describe(old).deny:this.denials(body.deny);
  if(actor.role!=='admin'){
   if(old.role==='admin'||actor.id===old.id)throw new ForbiddenException('تغییر دسترسی مدیر یا دسترسی خودتان فقط برای مدیر اصلی مجاز است.');
   const grants=[...new Set([...roleIds.flatMap((id:string)=>this.roles().find((r:any)=>r.id===id).permissions),...allow])];
   if(grants.some(p=>!can(actor,p)))throw new ForbiddenException('نمی‌توانید دسترسی بالاتر از دسترسی خودتان واگذار کنید.');
   if(this.describe(old).permissions.some((p:string)=>!can(actor,p)))throw new ForbiddenException('این حساب خارج از حوزهٔ مدیریت شماست.');
  }return {roleIds,allow,deny};
 }
 assign(id:string,assignment:Assignment){this.db.sql.prepare('DELETE FROM user_roles WHERE user_id=?').run(id);for(const role of assignment.roleIds)this.db.sql.prepare('INSERT INTO user_roles VALUES(?,?)').run(id,role);this.db.sql.prepare('INSERT INTO user_access(user_id,allow,deny,direct) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET allow=excluded.allow,deny=excluded.deny,direct=excluded.direct,revision=revision+1').run(id,JSON.stringify(assignment.allow),JSON.stringify(assignment.deny),assignment.direct?1:0);}
 advanceRevision(id:string){this.db.sql.prepare('INSERT INTO user_access(user_id) VALUES(?) ON CONFLICT(user_id) DO UPDATE SET revision=revision+1').run(id);}
 assertManage(actor:any,target:any){if(actor.role==='admin')return;if(actor.id===target.id||target.role==='admin'||this.describe(target).permissions.some((p:string)=>!can(actor,p)))throw new ForbiddenException('این حساب خارج از حوزهٔ مدیریت شماست.');}
 role(id:string){const r=this.roles().find((r:any)=>r.id===id);if(!r)throw new NotFoundException('نقش پیدا نشد.');return r;}
}
