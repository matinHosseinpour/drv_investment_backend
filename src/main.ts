import 'reflect-metadata';
import {Controller,Get,Module,RequestMethod} from '@nestjs/common';
import {APP_GUARD,NestFactory} from '@nestjs/core';
import {ScheduleModule} from '@nestjs/schedule';
import cookieParser from 'cookie-parser';
import {json,raw} from 'express';
import helmet from 'helmet';
import {IranPaperController,IranPaperService} from './iran-paper';
import {IranStocks,IranStocksController} from './iran-stocks';
import {PriceAlerts,PriceAlertsController} from './price-alerts';
import {HamsafarSms} from './sms';
import {Db} from './db';
import {DashboardService,DashboardController} from './dashboard';
import {ChartBoardsService,ChartBoardsController} from './chart-boards';
import {SeriesService,SeriesController} from './series';
import {ChartWorkspacesService,ChartWorkspacesController} from './chart-workspaces';
import {GoldOptionsController} from './gold-options';
import {GoldFundsController,GoldFundsService} from './gold-funds';
import {GoldFundsPaperController,GoldFundsPaperService} from './gold-funds-paper';
import {IranGoldService,IranGoldController} from './iran-gold';
import {UsdModelsService,UsdModelsController} from './usd-models';
import {ChangesController} from './changes';
import {SimulatorService,SimulatorController} from './simulator';
import {LeverageService,LeverageController} from './leverage';
import {CalendarService,CalendarController} from './calendar';
import {TechnicalService,TechnicalController,MonitoringController} from './technical';
import {AccessService} from './access';
import {MarketsController,MarketsService} from './markets';import {AuthController,AuthGuard,AuthService,Public,sessionToken} from './auth';import {ModelsController,ModelsService} from './models';import {RefreshController,RefreshService,SourceCollector} from './refresh';
import {ChatController,ChatService} from './chat';
import {ForecastScheduler} from './forecast-scheduler';
import {GoldD1Refresh} from './gold-d1-refresh';
import {auditContext} from './panel-context';
import {origin} from './config';import {UsersController,AccessController} from './users';
@Controller()
class HealthController{@Public() @Get('health') health(){return {ok:true,service:'gpp-gold',revision:/^[a-f0-9]{40}$/.test(process.env.APP_REVISION||'')?process.env.APP_REVISION:null};}}
@Module({imports:[ScheduleModule.forRoot()],providers:[IranStocks,IranPaperService,PriceAlerts,HamsafarSms,DashboardService,GoldFundsService,GoldFundsPaperService,IranGoldService,SeriesService,ChartBoardsService,ChartWorkspacesService,UsdModelsService,SimulatorService,LeverageService,CalendarService,Db,AccessService,MarketsService,AuthService,ModelsService,RefreshService,SourceCollector,ForecastScheduler,GoldD1Refresh,ChatService,TechnicalService,{provide:APP_GUARD,useClass:AuthGuard}],controllers:[IranStocksController,IranPaperController,PriceAlertsController,DashboardController,GoldFundsController,GoldFundsPaperController,GoldOptionsController,IranGoldController,SeriesController,ChartBoardsController,ChartWorkspacesController,UsdModelsController,ChangesController,SimulatorController,LeverageController,CalendarController,AccessController,MarketsController,HealthController,AuthController,ModelsController,RefreshController,UsersController,ChatController,TechnicalController,MonitoringController]})
export class AppModule{}
export async function bootstrap(){const app=await NestFactory.create(AppModule,{logger:['error','warn','log'],bodyParser:false});app.setGlobalPrefix('api');app.enableShutdownHooks();const express=app.getHttpAdapter().getInstance();express.disable('x-powered-by');
 // Only the deployment's trusted reverse proxy may supply client-address headers.
 if(process.env.TRUST_PROXY==='true')express.set('trust proxy',Number(process.env.TRUST_PROXY_HOPS||2));
 app.use(helmet({contentSecurityPolicy:false,strictTransportSecurity:process.env.NODE_ENV==='production'?{maxAge:31536000,includeSubDomains:false}:false}));app.use(cookieParser());app.use((_req:any,_res:any,next:any)=>auditContext.run({},next));
 app.use((req:any,res:any,next:any)=>{res.setHeader('Cache-Control','private, no-store');if(!['GET','HEAD','OPTIONS'].includes(req.method)){if(req.headers.origin!==origin){res.status(403).json({message:'مبدأ درخواست مجاز نیست.'});return;}const upload=req.method==='PUT'&&/^\/api\/chat\/attachments\/(image|audio|file|video)$/.test(req.path);if(!upload&&req.headers['content-type']&&!req.headers['content-type'].startsWith('application/json')){res.status(415).json({message:'درخواست JSON لازم است.'});return;}}next();});
 const attachmentBody=raw({type:()=>true,limit:'6mb'}),auth=app.get(AuthService);
 app.use('/api/chat/attachments',(req:any,res:any,next:any)=>{if(req.method!=='PUT')return next();if(!auth.user(sessionToken(req))){res.status(401).json({message:'برای ادامه وارد حساب شوید.'});return;}attachmentBody(req,res,next);});
 app.use('/api/chart-workspaces',json({limit:'512kb'}));
 app.use(json({limit:'32kb'}));
 await app.listen(Number(process.env.PORT||3401),process.env.HOST||'127.0.0.1');return app;}
if(require.main===module)void bootstrap();
