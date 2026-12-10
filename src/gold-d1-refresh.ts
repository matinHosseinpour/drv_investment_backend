import {Inject,Injectable,OnApplicationBootstrap,OnModuleDestroy} from '@nestjs/common';
import {Interval} from '@nestjs/schedule';
import {spawn,type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {Db} from './db';
import {FORECAST_INTERVAL} from './forecast-publications';
import {ModelsService} from './models';
import {backendRoot,python,storage} from './config';

const POLL = 60000;
const MAX_RUN = 5 * POLL;

@Injectable()
export class GoldD1Refresh implements OnApplicationBootstrap,OnModuleDestroy {
 private readonly owner = randomUUID();
 private child:ChildProcess|null = null;
 private stopped = false;

 constructor(@Inject(Db) private db:Db,@Inject(ModelsService) private models:ModelsService) {}

 onApplicationBootstrap(){this.tick();}

 @Interval(POLL) tick(){
  if(this.stopped || this.child || process.env.AUTO_REFRESH === 'false')return;
  const snapshot = this.models.current();
  if(!snapshot?.dataset_path)return;
  const now = Date.now();
  let previous;
  try {previous=JSON.parse(this.db.get('gold-d1:last-run') || 'null');} catch {}
  const checkedAt = Date.parse(previous?.checkedAt || '');
  if (checkedAt<=now && now-checkedAt<(previous.ok ? FORECAST_INTERVAL : MAX_RUN))return;
  const lease = this.db.sql.prepare(
   "INSERT INTO leases(key,owner,expires) VALUES('gold-d1',?,?) "+
   'ON CONFLICT(key) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE leases.expires<=?',
  ).run(this.owner, now + MAX_RUN + POLL, now);
  if(!lease.changes)return;

  const child = spawn(process.execPath,[path.join(backendRoot,'tools/refresh-gold-d1.cjs'),snapshot.dataset_path,storage,python],
   {stdio:'ignore',detached:true});
  this.child = child;
  const timeout = setTimeout(()=>this.signal(child,'SIGTERM'), MAX_RUN);
  child.once('close',code=>{
   clearTimeout(timeout);
   if(this.child===child)this.child=null;
   if(this.stopped)return;
   this.db.set('gold-d1:last-run',JSON.stringify({checkedAt:new Date().toISOString(),ok:code===0}));
   this.db.sql.prepare("DELETE FROM leases WHERE key='gold-d1' AND owner=?").run(this.owner);
  });
  child.on('error',()=>{});
 }

 private signal(child:ChildProcess,signal:NodeJS.Signals){
  if(child.pid && child.exitCode===null){
   try {process.kill(-child.pid,signal);} catch(error) {
    if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;
   }
  }
 }

 async onModuleDestroy(){
  this.stopped=true;
  const child=this.child;
  if(!child)return;
  await new Promise<void>(resolve=>{
   const timeout=setTimeout(()=>this.signal(child,'SIGKILL'),3000);
   child.once('close',()=>{clearTimeout(timeout);resolve();});
   this.signal(child,'SIGTERM');
  });
 }
}
