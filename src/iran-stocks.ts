import {BadRequestException,Body,Controller,ForbiddenException,Get,Inject,Injectable,NotFoundException,Post,Query,Req} from '@nestjs/common';
import {Interval} from '@nestjs/schedule';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {join} from 'node:path';
import {Db} from './db';
import {AuthRequest} from './auth';
import {Require} from './access';
import {backendRoot} from './config';
const {exchange}=require('../engine/iran-exchange.cjs');
const {technical}=require('../engine/iran-technical.cjs');
const {clean}=require('../engine/iran-reports.cjs');

@Injectable()
export class IranStocks {
 readonly data;
 readonly prices;
 private priceTask?:Promise<void>;
 private stop=new AbortController();
 private active?:Promise<void>;
 private users=new Map<string,number>();
 constructor(@Inject(Db) db:Db){
  const seed=JSON.parse(gunzipSync(readFileSync(join(backendRoot,'seed/iran-stocks.json.gz'))).toString('utf8'));
  const issuers=JSON.parse(gunzipSync(readFileSync(join(backendRoot,'seed/iran-issuers.json.gz'))).toString('utf8'));
  this.data=exchange(db.sql,seed,issuers);
  const archive=JSON.parse(gunzipSync(readFileSync(join(backendRoot,'seed/iran-technical.json.gz'))).toString('utf8'));
  this.prices=technical(db.sql,archive,{signal:this.stop.signal});
 }
 get pricesEnabled(){
  return !this.stop.signal.aborted&&process.env.NODE_ENV!=='test'&&process.env.LIVE_MARKETS!=='false'&&
   process.env.AUTO_REFRESH!=='false'&&process.env.IRAN_STOCKS_ENABLED!=='false';
 }
 @Interval(2000)
 refreshPrices(){
  if(!this.pricesEnabled||this.priceTask)return;
  this.priceTask=this.prices.tick().catch(()=>console.warn('TSE archive worker failed')).finally(()=>{this.priceTask=undefined;});
 }
 @Interval(2000)
 tick(){
  if(process.env.NODE_ENV==='test'||process.env.LIVE_MARKETS==='false'||this.active||this.stop.signal.aborted||process.env.AUTO_REFRESH==='false'||process.env.IRAN_STOCKS_ENABLED==='false')return;
  this.active=this.run().catch(()=>{console.warn('Iran stocks collector paused: local processing failed');}).finally(()=>{this.active=undefined;});
 }
 private async run(){
  this.data.replay();
  const task=this.data.claim('server');
  if(!task)return;
  let error=-1,retry=0,body='';
  try{
   const response=await fetch(task.url,{redirect:'error',credentials:'omit',signal:AbortSignal.any([this.stop.signal,AbortSignal.timeout(40000)])});
   const delay=response.headers.get('retry-after');
   if(delay)retry=Math.max(0,(/^\d+$/.test(delay)?Number(delay)*1000:Date.parse(delay)-Date.now())||0);
   if(!response.ok||!response.body||Number(response.headers.get('content-length'))>task.limit){
    error=response.status;
    await response.body?.cancel();
   }else{
    const reader=response.body.getReader(),chunks:Uint8Array[]=[];
    let length=0;
    while(true){
     const {done,value}=await reader.read();
     if(done)break;
     length+=value.length;
     if(length>task.limit){await reader.cancel();throw Error('size');}
     chunks.push(value);
    }
    body=Buffer.concat(chunks).toString('utf8');error=0;
   }
  }catch{/* The queue retains this job. */}
  if(!this.stop.signal.aborted)this.data.complete('server',task.token,body,error,retry);
 }
 prioritize(user:string,symbol:string){
  if((this.users.get(user)||0)>Date.now())throw new BadRequestException('برای درخواست بعدی یک دقیقه صبر کنید.');
  try{this.data.prioritize(symbol);this.users.set(user,Date.now()+60000);}
  catch{throw new BadRequestException('نماد معتبر نیست یا ظرفیت صف تکمیل است.');}
 }
 async onModuleDestroy(){this.stop.abort();await Promise.all([this.active,this.priceTask]);}
}
@Controller('iran-stocks')
@Require('iran_stocks.read')
export class IranStocksController {
 constructor(@Inject(IranStocks) private service:IranStocks){}
 @Get() list(){return this.service.data.list();}
 @Get('technical') @Require('iran_stocks.read','iran_equities.chart.read')
 technical(@Req() req:AuthRequest,@Query('symbol') symbol:string){
  if(typeof symbol!=='string'||!symbol||symbol.length>100)throw new BadRequestException();
  const result=this.service.prices.read(clean(symbol),this.service.pricesEnabled&&!req.user.panelView);
  if(!result)throw new NotFoundException('نماد در فهرست ناشران نیست.');
  return result;
 }
 @Get('detail') detail(@Query('symbol') symbol:string){
  if(typeof symbol!=='string'||!symbol||symbol.length>100)throw new BadRequestException();
  return {...this.service.data.detail(clean(symbol)),...this.service.data.group(clean(symbol))};
 }
 @Get('cells') cells(@Query('id') id:string,@Query('sheet') sheet:string){
  if(!/^\d{1,12}$/.test(id)||!(/^(?:-1|0|1|4|9)$/).test(sheet))throw new BadRequestException();
  const result=this.service.data.grids(+id,+sheet);
  if(!result)throw new NotFoundException('جدول این گزارش در آرشیو موجود نیست.');
  return result;
 }
 @Post('lookup') @Require('iran_stocks.read','iran_stocks.collect')
 lookup(@Req() req:AuthRequest,@Body() body:any){
  if(req.user.panelView)throw new ForbiddenException();
  if(typeof body?.symbol!=='string')throw new BadRequestException();
  this.service.prioritize(req.user.id,clean(body.symbol));
  return {queued:true};
 }
 private participant(req:AuthRequest,body:any){
  if(req.user.panelView||body?.userId!==req.user.id||process.env.IRAN_STOCKS_ENABLED==='false')throw new ForbiddenException();
  return req.user.id;
 }
 @Post('claim') @Require('iran_stocks.relay')
 claim(@Req() req:AuthRequest,@Body() body:any){
  const via=this.participant(req,body);
  return {task:this.service.data.claim(via)};
 }
 @Post('result') @Require('iran_stocks.relay')
 result(@Req() req:AuthRequest,@Body() body:any){
  const via=this.participant(req,body);
  try{return {accepted:this.service.data.upload(via,body)};}
  catch{throw new BadRequestException('مهلت یا شناسهٔ گزارش معتبر نیست.');}
 }
}
