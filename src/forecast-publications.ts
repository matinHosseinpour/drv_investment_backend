import {BadRequestException, HttpException} from '@nestjs/common';
import {mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync, unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {storage} from './config';

export const FORECAST_INTERVAL = 12 * 60 * 60_000;
const directory = path.join(storage,'forecast-publications');
const {VersionedCache}=require('../engine/versioned-cache.cjs');
const cache=new VersionedCache({maxBytes:48*1024*1024,maxEntries:16});
type Publication = {publishedAt:string; value:any};

export function loadPublication(key:string):Publication|null {
 try {
  const file=path.join(directory,key+'.json'),stat=statSync(file),version=[stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
  const current=cache.get(key,version);
  if(current)return current;
  const saved = JSON.parse(readFileSync(file,'utf8'));
  return Number.isFinite(Date.parse(saved.publishedAt)) && saved.value && typeof saved.value==='object' ? cache.set(key,version,saved,stat.size) : null;
 } catch {return null;}
}

export function savePublication(key:string,value:any,at:number) {
 mkdirSync(directory,{recursive:true,mode:0o700});
 const target = path.join(directory,key+'.json'), temporary = target+'.'+randomUUID()+'.tmp';
 try {
  writeFileSync(temporary,JSON.stringify({publishedAt:new Date(at).toISOString(),value}),{mode:0o600});
  renameSync(temporary,target);
 } finally {
  try {unlinkSync(temporary);} catch {}
 }
}

export function unavailable():never {
 throw new HttpException({code:'FORECAST_NOT_PUBLISHED',message:'پیش‌بینی هنوز در سرور منتشر نشده است.'},503);
}

export function publicationView(saved:Publication, stale=false, now=Date.now()) {
 const published = Date.parse(saved.publishedAt);
 return {...saved.value,publication:{publishedAt:saved.publishedAt,nextAt:new Date(published+FORECAST_INTERVAL).toISOString(),
  status:stale||published>now||now-published>=FORECAST_INTERVAL?'stale':'current'}};
}

export function publicationMetadata(key:string,active?:string) {
 const saved=loadPublication(key);
 if(!saved)return null;
 return {snapshotId:saved.value.snapshotId,...publicationView(saved,!!active&&saved.value.snapshotId!==active).publication};
}

export function readPublication(key:string,active?:string) {
 const saved = loadPublication(key);
 if(!saved) return unavailable();
 return publicationView(saved,!!active&&active!==saved.value.snapshotId);
}

export function readFactorPublication(key:string,ids:string[],snapshot?:string,active?:string) {
 const saved = readPublication(key,active);
 if(!Array.isArray(saved.series)||snapshot&&snapshot!==saved.snapshotId) return unavailable();
 const byId = new Map<string,any>(saved.series.map((series:any)=>[series.id,series]));
 if(ids.length>byId.size||ids.some(id=>!byId.has(id))) throw new BadRequestException('عامل نامعتبر است.');
 return {...saved,series:[...new Set(ids)].map(id=>byId.get(id))};
}

export function pruneSelectionPublications(active:Set<string>,cutoff:number){
 let entries:string[];
 try {entries=readdirSync(directory);}catch{return;}
 for(const name of entries){
  if(!/^selection-[a-f0-9]{64}\.json$/.test(name)||active.has(name.slice(0,-5)))continue;
  const file=path.join(directory,name);
  try {if(statSync(file).mtimeMs<cutoff)unlinkSync(file);}catch{}
 }
}
