import 'reflect-metadata';
import {Controller,Get,Module,RequestMethod} from '@nestjs/common';
import {APP_GUARD,NestFactory} from '@nestjs/core';
import {ScheduleModule} from '@nestjs/schedule';
import cookieParser from 'cookie-parser';
import {json} from 'express';
import helmet from 'helmet';
import {Db} from './db';
import {MarketsController,MarketsService} from './markets';import {AuthController,AuthGuard,AuthService,Public} from './auth';import {ModelsController,ModelsService} from './models';import {RefreshController,RefreshService,SourceCollector} from './refresh';
import {origin} from './config';import {UsersController} from './users';
@Controller()
class HealthController{@Public() @Get('health') health(){return {ok:true,service:'gpp-gold',revision:/^[a-f0-9]{40}$/.test(process.env.APP_REVISION||'')?process.env.APP_REVISION:null};}}
@Module({imports:[ScheduleModule.forRoot()],providers:[Db,MarketsService,AuthService,ModelsService,RefreshService,SourceCollector,{provide:APP_GUARD,useClass:AuthGuard}],controllers:[MarketsController,HealthController,AuthController,ModelsController,RefreshController,UsersController]})
export class AppModule{}
export async function bootstrap(){const app=await NestFactory.create(AppModule,{logger:['error','warn','log'],bodyParser:false});app.setGlobalPrefix('api');app.enableShutdownHooks();const express=app.getHttpAdapter().getInstance();express.disable('x-powered-by');
 // Only the deployment's trusted reverse proxy may supply client-address headers.
 if(process.env.TRUST_PROXY==='true')express.set('trust proxy',Number(process.env.TRUST_PROXY_HOPS||2));
 app.use(json({limit:'32kb'}));app.use(helmet({contentSecurityPolicy:false,strictTransportSecurity:process.env.NODE_ENV==='production'?{maxAge:31536000,includeSubDomains:false}:false}));app.use(cookieParser());
 app.use((req:any,res:any,next:any)=>{res.setHeader('Cache-Control','private, no-store');if(!['GET','HEAD','OPTIONS'].includes(req.method)){if(req.headers.origin!==origin){res.status(403).json({message:'مبدأ درخواست مجاز نیست.'});return;}if(req.headers['content-type']&&!req.headers['content-type'].startsWith('application/json')){res.status(415).json({message:'درخواست JSON لازم است.'});return;}}next();});
 await app.listen(Number(process.env.PORT||3401),process.env.HOST||'127.0.0.1');return app;}
if(require.main===module)void bootstrap();
