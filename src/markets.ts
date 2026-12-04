import {Controller,Get,Inject,Injectable,NotFoundException,OnApplicationBootstrap,OnModuleDestroy,Param,Req} from '@nestjs/common';
import {Interval} from '@nestjs/schedule';
import {Db} from './db';
import {AuthRequest} from './auth';
import {can,demand} from './access';
const {marketResource}=require('../engine/access.cjs');
const market=require('../engine/markets.cjs'),metals=require('../engine/commodities.cjs');
const allAssets=[...new Map([...market.assets,...metals.commodities,...metals.benchmarks,metals.rebarExchange].map((a:any)=>[a.id,a])).values()] as any[];
const cadence=require('../engine/data-cadence.cjs');
const QUOTE_MS=cadence.policy('quotes').intervalMs,HISTORY_MS=cadence.policy('history').intervalMs,INDUSTRIAL_MS=cadence.policy('industrial').intervalMs;
const health=require('../engine/data-health.cjs');

@Injectable()
export class MarketsService implements OnApplicationBootstrap,OnModuleDestroy{
 private quotes:Promise<void>|null=null;
 private industrial:Promise<void>|null=null;
 private histories=new Map<string,Promise<any>>();
 private requests=new Set<AbortController>();
 private stopped=false;private warming=false;
 constructor(@Inject(Db) private db:Db){}
 private enabled(){return process.env.LIVE_MARKETS!=='false'&&process.env.NODE_ENV!=='test';}
 private load(key:string){try{return JSON.parse(this.db.get('market:'+key)||'null');}catch{return null;}}
 private save(key:string,value:any){this.db.set('market:'+key,JSON.stringify(value));}
 private async fetchText(url:string,body?:any){
  const target=new URL(url);if(target.protocol!=='https:'||!['call1.tgju.org','api.tgju.org','www.ime.co.ir','ahanonline.com'].includes(target.hostname))throw Error('UNAPPROVED_MARKET_SOURCE');
  const controller=new AbortController();this.requests.add(controller);const timer=setTimeout(()=>controller.abort(),15_000);
  try{const r=await fetch(url,{headers:{'User-Agent':'Chart/1.0 (+https://gold.darvishipioneers.com)','Referer':target.origin+'/',...(body?{'Content-Type':'application/json; charset=utf-8'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{}),signal:controller.signal,cache:'no-store',redirect:'error'});if(!r.ok)throw Error('HTTP_'+r.status);
   const reader=r.body!.getReader(),chunks:Uint8Array[]=[];let size=0;
   while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4_000_000){controller.abort();throw Error('RESPONSE_TOO_LARGE');}chunks.push(value);}return Buffer.concat(chunks).toString('utf8');
  }finally{clearTimeout(timer);this.requests.delete(controller);}
 }
 private async fetchJson(url:string,body?:any){return JSON.parse(await this.fetchText(url,body));}
 onApplicationBootstrap(){if(this.enabled()){void this.refreshQuotes();void this.refreshIndustrial();void this.warmHistories();}}
 @Interval(2000) async tick(){if(!this.load('schedulerHeartbeat')||Date.now()-Date.parse(this.load('schedulerHeartbeat'))>=30000)this.save('schedulerHeartbeat',new Date().toISOString());if(this.enabled()&&!this.stopped){void this.refreshQuotes();void this.refreshIndustrial();void this.warmHistories();}}
 private async refreshQuotes(){
  if(this.quotes)return this.quotes;
  const state=this.load('quoteSchedule')||{lastAttemptAt:this.load('quotesAttempt')};if(!cadence.due('quotes',state))return;this.save('quotesAttempt',new Date().toISOString());
  this.quotes=(async()=>{const attempted=new Date().toISOString();try{
   const raw=await this.fetchJson('https://call1.tgju.org/ajax.json');let valid=0;
   for(const asset of allAssets.filter(a=>a.instrument)){const cached=this.load(asset.id)||{},quote=market.quote(raw,asset);if(!quote||cached.quote&&quote.observedAt<cached.quote.observedAt){this.save(asset.id,{...cached,error:true,lastAttemptAt:attempted});health.record(this.db.sql,{sourceId:asset.id,phase:'quote',status:'failed',code:'MISSING_QUOTE'});continue;}
    valid++;this.save(asset.id,{quote,error:false,lastAttemptAt:attempted});health.record(this.db.sql,{sourceId:asset.id,phase:'quote',status:'ok',observedThrough:quote.sourceDate});
    const sampledAt=this.load(asset.id+':sampleAt');if(!sampledAt||Date.parse(quote.observedAt)-Date.parse(sampledAt)>=30000){const samples=this.load(asset.id+':intraday')||[],last=samples.at(-1);if(!last||Date.parse(quote.observedAt)-Date.parse(last.observedAt)>=30000){samples.push(quote);this.save(asset.id+':intraday',samples.filter((p:any)=>Date.parse(p.observedAt)>Date.now()-7*86400000).slice(-20000));}this.save(asset.id+':sampleAt',last&&Date.parse(last.observedAt)>Date.parse(quote.observedAt)?last.observedAt:quote.observedAt);}
   }
   this.save('quoteSchedule',cadence.checked('quotes',state,valid>0,Date.parse(attempted),valid?null:'MISSING_QUOTE'));
  }catch(error){if(!this.stopped)this.save('quoteSchedule',cadence.checked('quotes',state,false,Date.now(),health.errorCode(error)));if(!this.stopped)for(const asset of allAssets.filter(a=>a.instrument)){this.save(asset.id,{...(this.load(asset.id)||{}),error:true,lastAttemptAt:attempted});health.record(this.db.sql,{sourceId:asset.id,phase:'quote',status:'failed',code:health.errorCode(error)});}}
  })();try{await this.quotes;}finally{this.quotes=null;}
 }
 private async warmHistories(){if(this.warming)return;this.warming=true;try{for(const asset of allAssets){if(this.stopped)return;await this.history(asset.id).catch(()=>{});}}finally{this.warming=false;}}
 private async ime(asset:any,days:number){const until=new Date(Date.now()+3.5*3600000),since=new Date(+until-days*86400000),format=(d:Date)=>{const p=metals.persianParts(d);return [p.year,String(p.month).padStart(2,'0'),String(p.day).padStart(2,'0')].join('/');};
  const body={Language:8,fari:false,GregorianFromDate:format(since),GregorianToDate:format(until),MainCat:1,Cat:asset.cat,SubCat:asset.subCat,Producer:asset.producer||0};
  return metals.imeHistory(await this.fetchJson('https://www.ime.co.ir/subsystems/ime/services/home/imedata.asmx/GetAmareMoamelatList',body),asset.id);
 }
 private persistObservation(asset:any,quote:any,attempted:string){if(!quote){health.record(this.db.sql,{sourceId:asset.id,phase:'quote',status:'failed',code:'MISSING_QUOTE'});return;}const cached=this.load(asset.id)||{};if(quote&&(!cached.quote||quote.observedAt>=cached.quote.observedAt)){this.save(asset.id,{quote,error:false,lastAttemptAt:attempted});health.record(this.db.sql,{sourceId:asset.id,phase:'quote',status:'ok',observedThrough:quote.sourceDate});}else if(cached.quote)this.save(asset.id,{...cached,error:false,lastAttemptAt:attempted});}
 private async refreshIndustrial(){
  if(this.industrial)return this.industrial;const previous=this.load('industrialAttempt');if(!cadence.due('industrial',{lastAttemptAt:previous}))return;this.save('industrialAttempt',new Date().toISOString());
  this.industrial=(async()=>{await Promise.allSettled(allAssets.filter(a=>['ime','ahanonline'].includes(a.provider)).map(async asset=>{const attempted=new Date().toISOString();try{
   if(asset.provider==='ahanonline'){this.persistObservation(asset,metals.ahanQuote(await this.fetchText(metals.REBAR_URL)),attempted);return;}
   const recent=await this.ime(asset,10),old=this.load(asset.id+':history'),merged=new Map((old?.rows||[]).map((r:any)=>[r.date,r]));for(const row of recent.rows)merged.set(row.date,row);const rows=[...merged.values()].sort((a:any,b:any)=>a.date.localeCompare(b.date));
   if(rows.length)this.save(asset.id+':history',{...old,...recent,rows,totalReported:rows.length,retrievedAt:old?.retrievedAt||recent.retrievedAt,latestCheckAt:recent.retrievedAt});this.persistObservation(asset,metals.quoteFromRows(rows),attempted);
  }catch(error){if(!this.stopped){this.save(asset.id,{...(this.load(asset.id)||{}),error:true,lastAttemptAt:attempted});health.record(this.db.sql,{sourceId:asset.id,phase:'quote',status:'failed',code:health.errorCode(error)});}}}));})();try{await this.industrial;}finally{this.industrial=null;}
 }
 private assetView(a:any){const value=market.view(a,this.load(a.id),this.load(a.id+':history'));return {...value,...(a.benchmark?{premium:metals.premium(a,(id:string)=>this.load(id))}:{})};}
 async summary(){if(this.enabled()&&!market.assets.some((a:any)=>this.load(a.id)?.quote))await this.refreshQuotes();return {pollIntervalMs:QUOTE_MS,industrialPollIntervalMs:INDUSTRIAL_MS,generatedAt:new Date().toISOString(),items:market.assets.map((a:any)=>this.assetView(a)),commodities:metals.commodities.map((a:any)=>this.assetView(a))};}
 async history(id:string){
  const asset=allAssets.find((a:any)=>a.id===id);if(!asset)throw new NotFoundException('بازار موردنظر موجود نیست.');
  const old=this.load(id+':history'),attempt=this.load(id+':historyAttempt');
  // Failed upstream requests have a shared cooldown; clients cannot cause a request storm.
  if(this.enabled()&&!this.stopped&&(!old||asset.provider==='ime'&&!old.archiveRetrievedAt||Date.now()-Date.parse(old.retrievedAt)>HISTORY_MS)&&(!attempt||Date.now()-Date.parse(attempt)>60_000)){
   if(!this.histories.has(id)){
    const promise=(async()=>{this.save(id+':historyAttempt',new Date().toISOString());try{if(asset.provider==='ime'){const parsed=await this.ime(asset,366);if(!parsed.rows.length)throw Error('EMPTY_MARKET_HISTORY');health.record(this.db.sql,{sourceId:id,phase:'history',status:'ok',observedThrough:parsed.rows.at(-1)?.date,rows:parsed.rows.length});if(!this.stopped&&parsed.rows.length){this.save(id+':history',{...parsed,archiveRetrievedAt:parsed.retrievedAt});this.persistObservation(asset,metals.quoteFromRows(parsed.rows),new Date().toISOString());}return;}if(asset.provider==='ahanonline'){const quote=metals.ahanQuote(await this.fetchText(metals.REBAR_URL)),parsed=metals.ahanHistory(await this.fetchText('https://ahanonline.com/chart/93408/365/'),quote.sourceDate);if(!parsed.rows.length)throw Error('EMPTY_MARKET_HISTORY');health.record(this.db.sql,{sourceId:id,phase:'history',status:'ok',observedThrough:parsed.rows.at(-1)?.date,rows:parsed.rows.length});if(!this.stopped){this.save(id+':history',parsed);this.persistObservation(asset,quote,new Date().toISOString());}return;}const url='https://api.tgju.org/v1/market/indicator/summary-table-data/'+asset.instrument+'?'+new URLSearchParams({lang:'fa',order_col:'timestamp',order_dir:'desc',start:'0',length:'10000'});const parsed=market.history(await this.fetchJson(url),Date.now(),asset.divisor||10);if(!this.stopped){this.save(id+':history',parsed);health.record(this.db.sql,{sourceId:id,phase:'history',status:'ok',observedThrough:parsed.rows.at(-1)?.date,rows:parsed.rows.length});}}catch(error){if(!this.stopped)health.record(this.db.sql,{sourceId:id,phase:'history',status:'failed',code:health.errorCode(error)});}finally{this.histories.delete(id);}})();this.histories.set(id,promise);
   }
   await this.histories.get(id);
  }else if(this.histories.has(id))await this.histories.get(id);
  const data=this.load(id+':history');
  return {asset:this.assetView(asset),status:!data?'unavailable':Date.now()-Date.parse(data.retrievedAt)>HISTORY_MS?'stale':'ready',...(data||{rows:[],retrievedAt:null}),intraday:this.load(id+':intraday')||[],method:data?.method||'Published TGJU daily prices; source values divided by the explicit instrument divisor. Missing dates are not filled; invalid OHLC remains close-only.'};
 }
 catalogue(){return allAssets;}
 cachedHistory(id:string){return this.load(id+':history');}
 cachedQuote(id:string){return this.load(id);}
 async quotesOnly(){return {pollIntervalMs:QUOTE_MS,generatedAt:new Date().toISOString(),items:allAssets.map(a=>market.view(a,this.load(a.id),null)),schedule:{...cadence.policy('quotes'),...this.load('quoteSchedule')}};}
 operational(){return {enabled:this.enabled(),heartbeat:this.load('schedulerHeartbeat'),quotesRunning:!!this.quotes,industrialRunning:!!this.industrial,historiesRunning:this.histories.size,quoteIntervalMs:QUOTE_MS,industrialIntervalMs:INDUSTRIAL_MS,historyIntervalMs:HISTORY_MS,quoteSchedule:{...cadence.policy('quotes'),...this.load('quoteSchedule')}};}
 async onModuleDestroy(){this.stopped=true;for(const c of this.requests)c.abort();await Promise.allSettled([this.quotes,this.industrial,...this.histories.values()].filter(Boolean) as Promise<any>[]);}
}
@Controller('markets')
export class MarketsController{
 constructor(@Inject(MarketsService) private service:MarketsService){}
 private view(user:any,item:any){if(item.premium?.inputs?.some((input:any)=>!can(user,(marketResource(input.id)||'invalid')+'.chart.read'))){const {premium,...clean}=item;return clean;}return item;}
 @Get() async summary(@Req() req:AuthRequest){const result=await this.service.summary(),filter=(items:any[])=>items.filter(item=>can(req.user,(marketResource(item.id)||'invalid')+'.chart.read')).map(item=>this.view(req.user,item));return {...result,items:filter(result.items),commodities:filter(result.commodities)};}
 @Get('quotes') async quotes(@Req() req:AuthRequest){const result=await this.service.quotesOnly();return {...result,items:result.items.filter((item:any)=>can(req.user,(marketResource(item.id)||'invalid')+'.chart.read'))};}
 @Get(':id/history') async history(@Param('id') id:string,@Req() req:AuthRequest){const resource=marketResource(id);if(!resource)throw new NotFoundException();demand(req.user,resource+'.chart.read');const result=await this.service.history(id);return {...result,asset:this.view(req.user,result.asset)};}
}
