import {BadRequestException,CanActivate,Controller,ExecutionContext,ForbiddenException,Get,Inject,Injectable,Post,Req,Res,SetMetadata,UnauthorizedException} from '@nestjs/common';
import {Reflector} from '@nestjs/core';
import type {Request,Response} from 'express';
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {Db} from './db';
import {bootstrapToken,cookieName,secureCookie} from './config';
const {hash,passwordHash,verifyPassword}=require('../tools/store.cjs');
export type Person={id:string;email:string;name:string;role:'admin'|'user'};
export type AuthRequest=Request&{user:Person};
export const Public=()=>SetMetadata('public',true);
export const Admin=()=>SetMetadata('admin',true);
function field(value:unknown,label:string,min=1,max=128){if(typeof value!=='string'||value.trim().length<min||value.length>max)throw new BadRequestException(label+' معتبر وارد کنید.');return value;}
function email(body:any){const value=field(body.email,'ایمیل',3,254).trim().toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))throw new BadRequestException('ایمیل معتبر وارد کنید.');return value;}
function password(body:any){return field(body.password,'رمز عبور با حداقل ۱۲ نویسه',12,128);}
const safe=(u:any):Person=>({id:u.id,email:u.email,name:u.name,role:u.role});
@Injectable()
export class AuthService{
 private readonly dummy=passwordHash(randomBytes(32).toString('hex'));
 constructor(@Inject(Db) private db:Db){}
 status(){return {needsSetup:this.db.sql.prepare('SELECT count(*) n FROM users').get().n===0};}
 limit(key:string,max=10){const now=Date.now(),k=hash(key),r=this.db.sql.prepare('SELECT * FROM attempts WHERE key=?').get(k);if(r&&r.until_at>now&&r.count>=max)throw new ForbiddenException('تلاش‌های زیادی انجام شده؛ چند دقیقه بعد دوباره امتحان کنید.');this.db.sql.prepare('INSERT INTO attempts(key,count,until_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN until_at<? THEN 1 ELSE count+1 END,until_at=CASE WHEN until_at<? THEN excluded.until_at ELSE until_at END').run(k,now+15*60*1000,now,now);}
 setup(body:any,ip:string){this.limit('setup:'+ip,5);if(!this.status().needsSetup)throw new ForbiddenException('راه‌اندازی اولیه قبلاً انجام شده است.');if(!bootstrapToken)throw new ForbiddenException('راه‌اندازی وب فعال نیست؛ حساب مدیر باید روی سرور ساخته شود.');const token=field(body.bootstrapToken,'کد راه‌اندازی',10,256),a=Buffer.from(hash(token)),b=Buffer.from(hash(bootstrapToken));if(a.length!==b.length||!timingSafeEqual(a,b))throw new UnauthorizedException('کد راه‌اندازی معتبر نیست.');const name=field(body.name,'نام',2,80).trim(),mail=email(body),pw=password(body);return this.db.sql.transaction(()=>{if(!this.status().needsSetup)throw new ForbiddenException('راه‌اندازی قبلاً انجام شده است.');const id=randomUUID();this.db.sql.prepare('INSERT INTO users(id,email,name,password,role,created_at) VALUES(?,?,?,?,?,?)').run(id,mail,name,passwordHash(pw),'admin',new Date().toISOString());return {id,email:mail,name,role:'admin'};})();}
 login(body:any,ip:string){const mail=email(body),pw=field(body.password,'رمز عبور',1,128);this.limit('login-ip:'+ip,30);this.limit('login:'+ip+':'+mail,10);const u=this.db.sql.prepare('SELECT * FROM users WHERE email=?').get(mail),valid=verifyPassword(pw,u?.password||this.dummy);if(!valid||!u||u.disabled)throw new UnauthorizedException('ایمیل یا رمز عبور درست نیست.');return this.session(safe(u));}
 session(user:Person){const token=randomBytes(32).toString('base64url'),expires=new Date(Date.now()+24*60*60*1000);this.db.sql.prepare('INSERT INTO sessions(hash,user_id,expires_at) VALUES(?,?,?)').run(hash(token),user.id,expires.toISOString());return {user,token,expires};}
 user(token:string|undefined):Person|null{if(!token||token.length>128)return null;const u=this.db.sql.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=? AND s.expires_at>? AND u.disabled=0').get(hash(token),new Date().toISOString());return u?safe(u):null;}
 logout(token:string|undefined){if(token)this.db.sql.prepare('DELETE FROM sessions WHERE hash=?').run(hash(token));}
 register(body:any,ip:string){this.limit('register:'+ip,10);const token=field(body.invitation,'کد دعوت',10,128),mail=email(body),pw=password(body),name=field(body.name,'نام',2,80).trim();return this.db.sql.transaction(()=>{const inv=this.db.sql.prepare('SELECT * FROM invites WHERE hash=? AND used=0 AND expires_at>?').get(hash(token),new Date().toISOString());if(!inv)throw new BadRequestException('کد دعوت معتبر نیست یا منقضی شده است.');if(this.db.sql.prepare('SELECT id FROM users WHERE email=?').get(mail))throw new BadRequestException('ایمیل قابل استفاده نیست.');const id=randomUUID();this.db.sql.prepare('INSERT INTO users(id,email,name,password,role,created_at) VALUES(?,?,?,?,?,?)').run(id,mail,name,passwordHash(pw),'user',new Date().toISOString());this.db.sql.prepare('UPDATE invites SET used=1 WHERE hash=?').run(hash(token));return {id,email:mail,name,role:'user'};})();}
 invite(){const token=randomBytes(24).toString('base64url'),expires=new Date(Date.now()+48*60*60*1000).toISOString();this.db.sql.prepare('INSERT INTO invites(hash,expires_at) VALUES(?,?)').run(hash(token),expires);return {invitation:token,expiresAt:expires};}
 change(user:Person,body:any){if(!verifyPassword(field(body.currentPassword,'رمز فعلی',1,128),this.db.sql.prepare('SELECT password FROM users WHERE id=?').get(user.id).password))throw new UnauthorizedException('رمز فعلی درست نیست.');const pw=password(body);this.db.sql.transaction(()=>{this.db.sql.prepare('UPDATE users SET password=? WHERE id=?').run(passwordHash(pw),user.id);this.db.sql.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);})();return {ok:true};}
}
@Injectable()
export class AuthGuard implements CanActivate{
 constructor(@Inject(Reflector) private reflector:Reflector,@Inject(AuthService) private auth:AuthService){}
 canActivate(ctx:ExecutionContext){if(this.reflector.getAllAndOverride('public',[ctx.getHandler(),ctx.getClass()]))return true;const req=ctx.switchToHttp().getRequest<AuthRequest>(),user=this.auth.user(req.cookies?.[cookieName]);if(!user)throw new UnauthorizedException('برای ادامه وارد حساب شوید.');req.user=user;if(this.reflector.getAllAndOverride('admin',[ctx.getHandler(),ctx.getClass()])&&user.role!=='admin')throw new ForbiddenException('دسترسی مدیر لازم است.');return true;}
}
@Controller('auth')
export class AuthController{
 constructor(@Inject(AuthService) private auth:AuthService){}
 @Public() @Get('status') status(){return this.auth.status();}
 private send(res:Response,result:{user:Person;token:string;expires:Date}){res.cookie(cookieName,result.token,{httpOnly:true,secure:secureCookie,sameSite:'lax',path:'/',expires:result.expires});return {user:result.user};}
 @Public() @Post('setup') setup(@Req() req:Request,@Res({passthrough:true}) res:Response){return this.send(res,this.auth.session(this.auth.setup(req.body,req.ip||'unknown') as Person));}
 @Public() @Post('login') login(@Req() req:Request,@Res({passthrough:true}) res:Response){return this.send(res,this.auth.login(req.body,req.ip||'unknown'));}
 @Public() @Post('register') register(@Req() req:Request,@Res({passthrough:true}) res:Response){return this.send(res,this.auth.session(this.auth.register(req.body,req.ip||'unknown') as Person));}
 @Get('me') me(@Req() req:AuthRequest){return {user:req.user};}
 @Post('logout') logout(@Req() req:Request,@Res({passthrough:true}) res:Response){this.auth.logout(req.cookies?.[cookieName]);res.clearCookie(cookieName,{httpOnly:true,secure:secureCookie,sameSite:'lax',path:'/'});return {ok:true};}
 @Post('password') change(@Req() req:AuthRequest){return this.auth.change(req.user,req.body);}
 @Admin() @Post('invitation') invitation(){return this.auth.invite();}
}
