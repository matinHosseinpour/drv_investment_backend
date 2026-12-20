import {BadRequestException,Controller,Get,Header,Inject,Injectable,NotFoundException,OnApplicationBootstrap,OnModuleDestroy,Param,Query,Req} from '@nestjs/common';
import {Interval} from '@nestjs/schedule';
import {Db} from './db';
import {GoldFundsService} from './gold-funds';
import {MarketsService} from './markets';
import type {AuthRequest} from './auth';
const assets=require('../engine/dashboard-assets.cjs');
const pricing=require('../engine/dashboard-prices.cjs');
const {tehranDate}=require('../engine/iran-market-sources.cjs');
type Point=[string,number];

@Injectable()
export class DashboardService implements OnApplicationBootstrap,OnModuleDestroy {
 private pending:Promise<void>|null=null;
 private archives=new Map<string,Promise<any>>();
 private stopped=false;
 private abort=new AbortController();
 constructor(@Inject(Db) private db:Db,@Inject(MarketsService) private markets:MarketsService,@Inject(GoldFundsService) private funds:GoldFundsService){
  db.sql.exec('CREATE TABLE IF NOT EXISTS dashboard_ticks(asset TEXT NOT NULL, stamp INTEGER NOT NULL, price REAL NOT NULL, premium REAL, PRIMARY KEY(asset,stamp)) WITHOUT ROWID');
 }
 private load(id:string){return JSON.parse(this.db.get('dashboard:'+id)||'null');}
 private save(id:string,data:any){if(!this.stopped)this.db.set('dashboard:'+id,JSON.stringify(data));}
 private enabled(){return !this.stopped&&process.env.LIVE_MARKETS!=='false'&&process.env.NODE_ENV!=='test';}
 private async fetchPublic(url:string){
  const u=new URL(url);
  if(url!==assets.cdcUrl&&!(u.origin==='https://bubbletime.info'&&u.pathname==='/api/history'))throw Error('INVALID_DASHBOARD_SOURCE');
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.any([this.abort.signal,AbortSignal.timeout(12000)]),headers:{Accept:'application/json'}});
  if(!response.ok||!response.body)throw Error('UNAVAILABLE');
  const reader=response.body.getReader(),parts:Uint8Array[]=[];let total=0;
  try{
   while(true){
    const {value,done}=await reader.read();if(done)break;
    total+=value.byteLength;if(total>3000000)throw Error('TOO_LARGE');
    parts.push(value);
   }
   return JSON.parse(Buffer.concat(parts).toString('utf8'));
  }finally{await reader.cancel().catch(()=>{});}
 }
 private async certificates(){
  const incoming=pricing.certificateBoard(await this.fetchPublic(assets.cdcUrl));
  const previous=this.load('cdc')||{};
  for(const [id,q] of Object.entries<any>(incoming))if(!previous[id]||q.observedAt>=previous[id].observedAt)previous[id]=q;
  this.save('cdc',previous);
 }
 alertInput(id:string){return id==='ayar'?this.funds.ayarCard().quote:this.load('cdc')?.[id];}
 private inputs(){
  const board=this.load('cdc')||{},cache=new Map<string,any>();
  let fund:any;
  return (key:string)=>{
   if(cache.has(key))return cache.get(key);
   let q;
   if(key==='ayar'||key==='nav'){
    fund??=this.funds.ayarCard();
    q=key==='nav'?fund.nav:fund.quote;
   }else if(assets.byId.get(key)?.contract)q=board[key];
   else{
    const item=this.markets.cachedQuote(key),a=this.markets.catalogue().find((x:any)=>x.id===key);
    if(item?.quote)q={source:a?.source,sourceUrl:a?.sourceUrl,...item.quote,error:item.error,previous:item.previous};
    else{
     const rows=this.markets.cachedHistory(key)?.rows,last=rows?.at(-1);
     if(last)q={value:last.close,sourceDate:last.date,timePrecision:'day',source:'آرشیو · '+(last.source||a.source),sourceUrl:a.sourceUrl,previous:rows.at(-2)?.close};
    }
   }
   cache.set(key,q||null);
   return q||null;
  };
 }
 onApplicationBootstrap(){void this.collect();}
 @Interval(30000)
 async collect(){
  if(!this.enabled()||this.pending)return;
  this.pending=(async()=>{
   await Promise.allSettled([this.certificates(),this.funds.refreshAyarCard()]);
   if(this.stopped)return;
   const now=Date.now(),read=this.inputs();
   // Only changed, verified observations. The clock describes our sample time, never an exchange execution.
   const last=this.db.sql.prepare('SELECT price,premium FROM dashboard_ticks WHERE asset=? ORDER BY stamp DESC LIMIT 1');
   const add=this.db.sql.prepare('INSERT OR IGNORE INTO dashboard_ticks(asset,stamp,price,premium) VALUES(?,?,?,?)');
   this.db.sql.transaction(()=>{
    for(const c of assets.cards){
     const x=pricing.snapshot({role:'admin'},c,read,now),prev=last.get(c.id);
     if(!x.price||x.price===prev?.price&&x.premium===prev?.premium)continue;
     if(c.contract||x.status==='fresh'||x.premium!==null)add.run(c.id,now,x.price,x.premium);
    }
    if(!this.lastPrune||now-this.lastPrune>3600000){
     this.db.sql.prepare('DELETE FROM dashboard_ticks WHERE stamp<?').run(now-7*86400000);
     this.lastPrune=now;
    }
   })();
  })();
  try{await this.pending;}finally{this.pending=null;}
 }
 private lastPrune=0;
 list(user:any,ids:string){
  if(typeof ids!=='string'||!ids||ids.length>500)throw new BadRequestException();
  const requested=[...new Set(ids.split(','))];
  if(requested.some(id=>!assets.allowed(user,assets.byId.get(id))))throw new NotFoundException();
  const read=this.inputs(),now=Date.now();
  return {items:requested.map(id=>pricing.snapshot(user,assets.byId.get(id),read,now)),generatedAt:new Date(now).toISOString()};
 }
 private async certificateArchive(c:any){
  const key='history:'+c.id,old=this.load(key);
  if(!this.enabled()||old&&Date.now()-old.checked<300000)return old;
  if(!this.archives.has(key)){
   const pending=this.fetchPublic('https://bubbletime.info/api/history?id=ime-'+c.history+'&range=1Y&metric=price')
    .then(data=>pricing.certificateHistory(c,data))
    .catch(()=>old)
    .then(result=>{const cache={...result,checked:Date.now()};this.save(key,cache);return cache;})
    .finally(()=>this.archives.delete(key));
   this.archives.set(key,pending);
  }
  return this.archives.get(key);
 }
 async history(user:any,id:string){
  const c=assets.byId.get(id);
  if(!assets.allowed(user,c))throw new NotFoundException();
  const allowed=assets.benchmarkAllowed(user,c);
  const daily=(key:string,scale:number):Point[]=>{
   const rows=key==='ayar'?this.funds.ayarCard().rows:this.markets.cachedHistory(key)?.rows;
   if(key==='ayar')scale=10; // Settlement rows are in toman. The live fund quote is already in rial.
   const today=tehranDate(Date.now());
   return (rows||[]).filter((r:any)=>r.date<=today&&Number.isFinite(r.close)&&r.close>0)
    .map((r:any)=>[r.date,r.close*scale]);
  };
  const archive=c.contract?await this.certificateArchive(c):null;
  if(!c.contract&&this.enabled()&&c.id!=='ayar'&&!this.markets.cachedHistory(c.market)?.rows?.length){
   // Share the existing per-market request and cooldown, including during application startup.
   await this.markets.history(c.market).catch(()=>null);
  }
  const ticks=this.db.sql.prepare('SELECT stamp,price,premium FROM dashboard_ticks WHERE asset=? ORDER BY stamp DESC LIMIT 2000').all(c.id).reverse();
  // A change in the reference alone is not a new price observation.
  const samples:Point[]=ticks.filter((r:any,i:number)=>!i||r.price!==ticks[i-1].price)
   .map((r:any)=>[new Date(r.stamp).toISOString(),r.price]);
  const ratios:Point[]=allowed?ticks.filter((r:any)=>Number.isFinite(r.premium)).map((r:any)=>[new Date(r.stamp).toISOString(),r.premium]):[];
  let prices:Point[]=c.contract?archive?.rows||[]:daily(c.market,c.scale);
  let intraday=!!archive?.intraday;
  const current=pricing.snapshot(user,c,this.inputs());
  let source=archive?.source|| (c.contract?'مشاهدات ثبت‌شدهٔ تابلو':c.id==='ayar'?'پایانی عیار · TSETMC و الان چند':'آرشیو روزانهٔ TGJU');
  const premium:Point[]=allowed&&!intraday&&c.reference!=='nav'?pricing.history(c,prices,daily(c.reference,1),c.factor?daily('usd',1):[]):[];
  if(!c.contract&&current.price&&(!prices.length||current.date>=prices.at(-1)![0])){
   if(prices.at(-1)?.[0]===current.date)prices.pop();
   prices.push([current.date,current.price]);
  }
  if(intraday||prices.length<2&&samples.length>=2){
   if(!intraday){prices=[];source='مشاهدات ثبت‌شدهٔ سامانه';}
   const last=prices.at(-1)?.[0]||'';
   prices=prices.concat(samples.filter(([time])=>time>last));intraday=true;
  }
  const useRecorded=premium.length<2;
  return {id,prices,intraday,source,premium:useRecorded?ratios:premium,premiumIntraday:useRecorded,
   premiumSource:useRecorded?'مقایسه در لحظهٔ ثبت سامانه':'قیمت و مرجع هم‌تاریخ در آرشیو روزانه',current};
 }
 async onModuleDestroy(){
  this.stopped=true;this.abort.abort();
  await Promise.allSettled([this.pending,...this.archives.values()].filter(Boolean));
 }
}
@Controller('dashboard-cards')
export class DashboardController{
 constructor(@Inject(DashboardService) private dashboard:DashboardService){}
 @Get() @Header('Cache-Control','private, no-store')
 quotes(@Req() req:AuthRequest,@Query('ids') ids:string){return this.dashboard.list(req.user,ids);}
 @Get(':id/history') @Header('Cache-Control','private, no-store')
 history(@Req() req:AuthRequest,@Param('id') id:string){return this.dashboard.history(req.user,id);}
}
