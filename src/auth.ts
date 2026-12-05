import {BadRequestException,CanActivate,Controller,ExecutionContext,ForbiddenException,Get,Inject,Injectable,OnModuleDestroy,Post,Req,Res,SetMetadata,Sse,UnauthorizedException} from '@nestjs/common';
import type {MessageEvent} from '@nestjs/common';
import {Reflector} from '@nestjs/core';
import type {Request,Response} from 'express';
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {Observable} from 'rxjs';
import {Db} from './db';
import {AccessService,Require,can,demand} from './access';
import {bootstrapToken,cookieName,secureCookie} from './config';
const {hash,passwordHash,verifyPassword}=require('../tools/store.cjs');
const identity=require('../tools/user-identity.cjs');
export type Person={id:string;username:string;email:string|null;mobile:string|null;name:string;role:'admin'|'user';access?:{roles:{id:string;name:string}[];permissions:string[];allow:string[];deny:string[];revision:number}};
export type AuthRequest=Request&{user:Person};
export const Public=()=>SetMetadata('public',true);
export const Admin=()=>SetMetadata('admin',true);
export function field(value:unknown,label:string,min=1,max=128){if(typeof value!=='string'||value.trim().length<min||value.length>max)throw new BadRequestException(label+' معتبر وارد کنید.');return value;}
export function username(body:any){const value=field(body?.username,'نام کاربری',3,40).trim().toLowerCase();if(!/^[a-z0-9._-]{3,40}$/.test(value))throw new BadRequestException('نام کاربری باید ۳ تا ۴۰ حرف انگلیسی، عدد، نقطه، خط تیره یا زیرخط باشد.');return value;}
export function email(body:any){if(body?.email==null||body.email==='')return null;const value=field(body.email,'ایمیل',3,254).trim().toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))throw new BadRequestException('ایمیل معتبر وارد کنید یا خالی بگذارید.');return value;}
export function mobile(body:any){try{return identity.normalizeMobile(body?.mobile);}catch{throw new BadRequestException('شمارهٔ موبایل معتبر وارد کنید؛ مانند 09123456789 یا شماره با کد کشور.');}}
export function password(body:any){return field(body?.password,'رمز عبور با حداقل ۱۲ نویسه',12,128);}
export const safe=(u:any):Person=>({id:u.id,username:u.username,email:u.email,mobile:u.mobile??null,name:u.name,role:u.role});
export const sessionToken=(req:Request)=>req.cookies?.[cookieName];
export const deviceInfo=(req:Request)=>identity.deviceInfo(req.headers['user-agent'],req.body?.clientDevice?.touchPoints);
export function device(req:Request){const d=deviceInfo(req);return d.browser+' · '+(d.os||'Unknown');}
@Injectable()
export class AuthService implements OnModuleDestroy{
 private readonly dummy=passwordHash(randomBytes(32).toString('hex'));
 private readonly changes=new EventEmitter().setMaxListeners(0);
 private readonly streams=new Set<()=>void>();
 constructor(@Inject(Db) private db:Db,@Inject(AccessService) private access:AccessService=new AccessService(db)){}
 status(){return {needsSetup:this.db.sql.prepare('SELECT count(*) n FROM users').get().n===0};}
 limit(key:string,max=10){const now=Date.now(),k=hash(key),r=this.db.sql.prepare('SELECT * FROM attempts WHERE key=?').get(k);if(r&&r.until_at>now&&r.count>=max)throw new ForbiddenException('تلاش‌های زیادی انجام شده؛ چند دقیقه بعد دوباره امتحان کنید.');this.db.sql.prepare('INSERT INTO attempts(key,count,until_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN until_at<? THEN 1 ELSE count+1 END,until_at=CASE WHEN until_at<? THEN excluded.until_at ELSE until_at END').run(k,now+15*60*1000,now,now);}
 audit(actor:string|null,target:string|null,action:string,details:any={}){this.db.sql.prepare('INSERT INTO audit(actor_id,target_id,action,created_at,details) VALUES(?,?,?,?,?)').run(actor,target,action,new Date().toISOString(),JSON.stringify(details));}
 create(body:any,role:'admin'|'user'){
  const name=field(body?.name,'نام',2,80).trim(),handle=username(body),mail=email(body),phone=mobile(body),pw=password(body);
  if(this.db.sql.prepare('SELECT id FROM users WHERE username=? OR (? IS NOT NULL AND email=?)').get(handle,mail,mail))throw new BadRequestException('نام کاربری یا ایمیل قبلاً ثبت شده است.');
  const id=randomUUID();this.db.sql.prepare('INSERT INTO users(id,username,email,mobile,name,password,role,created_at) VALUES(?,?,?,?,?,?,?,?)').run(id,handle,mail,phone,name,passwordHash(pw),role,new Date().toISOString());if(role==='user')this.db.sql.prepare("INSERT INTO user_roles VALUES(?,'viewer')").run(id);return this.present({id,username:handle,email:mail,mobile:phone,name,role});
 }
 setup(body:any,ip:string){this.limit('setup:'+ip,5);if(!this.status().needsSetup)throw new ForbiddenException('راه‌اندازی اولیه قبلاً انجام شده است.');if(!bootstrapToken)throw new ForbiddenException('حساب مدیر باید روی سرور ساخته شود.');const token=field(body?.bootstrapToken,'کد راه‌اندازی',10,256),a=Buffer.from(hash(token)),b=Buffer.from(hash(bootstrapToken));if(a.length!==b.length||!timingSafeEqual(a,b))throw new UnauthorizedException('کد راه‌اندازی معتبر نیست.');return this.db.sql.transaction(()=>{if(!this.status().needsSetup)throw new ForbiddenException('راه‌اندازی قبلاً انجام شده است.');const user=this.create(body,'admin');this.audit(user.id,user.id,'admin_bootstrap');return user;})();}
 login(body:any,ip:string,source='Browser',details:any=null){const handle=username(body),pw=field(body?.password,'رمز عبور',1,128);this.limit('login-ip:'+ip,30);this.limit('login:'+ip+':'+handle,10);const u=this.db.sql.prepare('SELECT * FROM users WHERE username=?').get(handle),valid=verifyPassword(pw,u?.password||this.dummy);if(!valid||!u||u.disabled)throw new UnauthorizedException('نام کاربری یا رمز عبور درست نیست.');return this.session(safe(u),source,details);}
 updateMobile(user:Person,value:string|null){this.db.sql.transaction(()=>{this.db.sql.prepare('UPDATE users SET mobile=? WHERE id=?').run(value,user.id);this.audit(user.id,user.id,'user_updated',{fields:['mobile']});})();}
 present(user:any):Person{return {...safe(user),access:this.access.describe(user)};}
 session(user:Person,source='Browser',details:any=null){user=this.present(user);const token=randomBytes(32).toString('base64url'),expires=new Date(Date.now()+24*60*60*1000),now=new Date().toISOString();this.db.sql.prepare('INSERT INTO sessions(hash,user_id,expires_at,id,created_at,last_seen_at,device,device_info) VALUES(?,?,?,?,?,?,?,?)').run(hash(token),user.id,expires.toISOString(),randomUUID(),now,now,source,details?JSON.stringify(details):null);return {user,token,expires};}
 user(token:string|undefined):Person|null{if(!token||token.length>128)return null;const now=new Date().toISOString(),u=this.db.sql.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=? AND s.expires_at>? AND u.disabled=0').get(hash(token),now);if(!u)return null;this.db.sql.prepare('UPDATE sessions SET last_seen_at=? WHERE hash=? AND (last_seen_at IS NULL OR last_seen_at<?)').run(now,hash(token),new Date(Date.now()-15000).toISOString());return this.present(u);}
 sessionInfo(token:string|undefined){if(!token)return null;return this.db.sql.prepare('SELECT id,expires_at AS expiresAt,television_until AS televisionUntil FROM sessions WHERE hash=?').get(hash(token));}
 notify(userId:string){this.changes.emit(userId);}
 revokeAll(userId:string){const result=this.db.sql.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);this.notify(userId);return result.changes;}
 logout(token:string|undefined){if(token){const row=this.db.sql.prepare('SELECT user_id FROM sessions WHERE hash=?').get(hash(token));this.db.sql.prepare('DELETE FROM sessions WHERE hash=?').run(hash(token));if(row)this.notify(row.user_id);}}
 television(token:string,enabled:unknown){if(typeof enabled!=='boolean')throw new BadRequestException('وضعیت نمایش معتبر نیست.');const user=this.user(token);if(!user)throw new UnauthorizedException();const expires=new Date(Date.now()+24*60*60*1000),until=enabled?new Date(Date.now()+120000).toISOString():null;this.db.sql.prepare('UPDATE sessions SET expires_at=?,television_until=?,last_seen_at=? WHERE hash=?').run(expires.toISOString(),until,new Date().toISOString(),hash(token));return {user,token,expires,enabled};}
 events(token:string){return new Observable<MessageEvent>(observer=>{const initial=this.user(token);if(!initial){observer.next({type:'revoked',data:{reason:'session_invalid'}});observer.complete();return;}
  const check=()=>{const u=this.user(token);if(!u){observer.next({type:'revoked',data:{reason:'session_invalid'}});observer.complete();}else observer.next({type:'session',data:{valid:true}});};
  const timer=setInterval(check,15000);timer.unref();const close=()=>observer.complete();this.streams.add(close);this.changes.on(initial.id,check);check();
  return ()=>{clearInterval(timer);this.streams.delete(close);this.changes.off(initial.id,check);};
 });}
 onModuleDestroy(){for(const close of this.streams)close();}
 register(body:any,ip:string){this.limit('register:'+ip,10);const token=field(body?.invitation,'کد دعوت',10,128);return this.db.sql.transaction(()=>{const inv=this.db.sql.prepare('SELECT * FROM invites WHERE hash=? AND used=0 AND expires_at>?').get(hash(token),new Date().toISOString());if(!inv)throw new BadRequestException('کد دعوت معتبر نیست یا منقضی شده است.');const user=this.create(body,'user');const roles=JSON.parse(inv.role_ids||'["viewer"]');this.access.assign(user.id,{roleIds:this.access.roleIds(roles),allow:[],deny:[]});this.db.sql.prepare('UPDATE invites SET used=1 WHERE hash=?').run(hash(token));this.audit(user.id,user.id,'registered');return user;})();}
 invite(actor:Person,body:any={}){const roles=this.access.roleIds(body.roleIds??['viewer']);for(const id of roles)for(const p of this.access.role(id).permissions)if(actor.role!=='admin'&&!can(actor,p))throw new ForbiddenException('نقش دعوت خارج از دسترسی شماست.');const token=randomBytes(24).toString('base64url'),expires=new Date(Date.now()+48*60*60*1000).toISOString();this.db.sql.prepare('INSERT INTO invites(hash,expires_at,role_ids) VALUES(?,?,?)').run(hash(token),expires,JSON.stringify(roles));return {invitation:token,expiresAt:expires};}
 change(user:Person,body:any){if(!verifyPassword(field(body?.currentPassword,'رمز فعلی',1,128),this.db.sql.prepare('SELECT password FROM users WHERE id=?').get(user.id).password))throw new UnauthorizedException('رمز فعلی درست نیست.');const pw=password(body);this.db.sql.transaction(()=>{this.db.sql.prepare('UPDATE users SET password=? WHERE id=?').run(passwordHash(pw),user.id);this.db.sql.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);this.audit(user.id,user.id,'password_changed');})();this.notify(user.id);return {ok:true};}
}
@Injectable()
export class AuthGuard implements CanActivate{
 constructor(@Inject(Reflector) private reflector:Reflector,@Inject(AuthService) private auth:AuthService){}
 canActivate(ctx:ExecutionContext){if(this.reflector.getAllAndOverride('public',[ctx.getHandler(),ctx.getClass()]))return true;const req=ctx.switchToHttp().getRequest<AuthRequest>(),user=this.auth.user(sessionToken(req));if(!user)throw new UnauthorizedException('برای ادامه وارد حساب شوید.');req.user=user;for(const permission of this.reflector.getAllAndOverride<string[]>('permissions',[ctx.getHandler(),ctx.getClass()])||[])demand(user,permission);if(this.reflector.getAllAndOverride('admin',[ctx.getHandler(),ctx.getClass()])&&user.role!=='admin')throw new ForbiddenException('دسترسی مدیر لازم است.');return true;}
}
@Controller('auth')
export class AuthController{
 constructor(@Inject(AuthService) private auth:AuthService){}
 @Public() @Get('status') status(){return this.auth.status();}
 private send(res:Response,result:{user:Person;token:string;expires:Date}){res.cookie(cookieName,result.token,{httpOnly:true,secure:secureCookie,sameSite:'lax',path:'/',expires:result.expires});return {user:result.user};}
 @Public() @Post('setup') setup(@Req() req:Request,@Res({passthrough:true}) res:Response){return this.send(res,this.auth.session(this.auth.setup(req.body,req.ip||'unknown'),device(req),deviceInfo(req)));}
 @Public() @Post('login') login(@Req() req:Request,@Res({passthrough:true}) res:Response){return this.send(res,this.auth.login(req.body,req.ip||'unknown',device(req),deviceInfo(req)));}
 @Public() @Post('register') register(@Req() req:Request,@Res({passthrough:true}) res:Response){return this.send(res,this.auth.session(this.auth.register(req.body,req.ip||'unknown'),device(req),deviceInfo(req)));}
 @Get('me') me(@Req() req:AuthRequest){return {user:req.user,session:this.auth.sessionInfo(sessionToken(req))};}
 @Post('television') television(@Req() req:AuthRequest,@Res({passthrough:true}) res:Response){const result=this.auth.television(sessionToken(req),req.body?.enabled);this.send(res,result);return {enabled:result.enabled,expiresAt:result.expires.toISOString()};}
 @Sse('events') events(@Req() req:Request,@Res({passthrough:true}) res:Response){res.setHeader('X-Accel-Buffering','no');return this.auth.events(sessionToken(req));}
 @Post('logout') logout(@Req() req:Request,@Res({passthrough:true}) res:Response){this.auth.logout(sessionToken(req));res.clearCookie(cookieName,{httpOnly:true,secure:secureCookie,sameSite:'lax',path:'/'});return {ok:true};}
 @Post('mobile') contact(@Req() req:AuthRequest){const value=mobile(req.body);this.auth.updateMobile(req.user,value);return {mobile:value};}
 @Post('password') change(@Req() req:AuthRequest){return this.auth.change(req.user,req.body);}
 @Require('invites.create') @Post('invitation') invitation(@Req() req:AuthRequest){return this.auth.invite(req.user,req.body);}
}
