import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require=createRequire(import.meta.url),e=require('../engine/releases.cjs'),{openStore}=require('../tools/store.cjs'),policy=require('../engine/access.cjs'),{coverage}=require('../engine/release-coverage.cjs');
import {png,bundle} from './release-fixtures.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
import {deploy,releasePlan} from '../tools/deploy-release.mjs';
import {execFileSync} from 'node:child_process';
const {assemble}=require('../engine/staged-release.cjs');
const runtime={verified:true,front:'a'.repeat(40),backend:'b'.repeat(40)},reader={role:'user',access:{permissions:['changes.read']}},admin={role:'admin'};
function store(fn){const dir=mkdtempSync(path.join(os.tmpdir(),'chart-releases-unit-')),db=openStore(dir);try{return fn(db);}finally{db.close();rmSync(dir,{force:true,recursive:true});}}
test('release coverage accepts Next catch-all route names and rejects path traversal',()=>{
 const path='src/app/vendor/tradingview/charting_library/[...asset]/route.ts',result=coverage([{repo:'front',path}],{['front/'+path]:['chart']});assert.deepEqual(result.targets,['chart']);
 for(const path of ['../secret.js','src/../../secret.js','/secret.js','src\\..\\secret.js'])assert.throws(()=>coverage([{repo:'front',path}]),/INVALID_PATH/);
});
test('staged mobile images affect release content without adding navigation changes',()=>{
 assert.deepEqual(coverage([{repo:'front',path:'releases/mobile/chart-mobile.png'},{repo:'front',path:'releases/mobile/current.json'}]).targets,['changes']);
});
test('new changelog permission starts denied, composes with user overrides, and has no implicit chart grants',()=>{
 assert.ok(policy.known.has('changes.read'));for(const r of policy.presets)assert.ok(!r.permissions.includes('changes.read'));
 assert.deepEqual(policy.normalize(['changes.read']),['changes.read']);assert.deepEqual(policy.effective(['changes.read'],['changes.read']),[]);
});
test('release publication is atomic, immutable, idempotent and fenced to the deployed pair; drafts stay private',()=>store(db=>{
 const b=bundle();for(const r of [{...runtime,verified:false},{...runtime,front:'c'.repeat(40)}])assert.throws(()=>e.publish(db,b,r),/DEPLOYED/);
 assert.throws(()=>e.publish(db,{...b,manifest:{...b.manifest,preview:true}},runtime),/PREVIEW/);assert.equal(db.prepare('SELECT count(*) n FROM software_releases').get().n,0);
 assert.equal(e.publish(db,b,runtime).created,true);assert.equal(e.publish(db,b,runtime).created,false);
 const edit=structuredClone(b);edit.manifest.title='تغییر بی‌اجازه';assert.throws(()=>e.publish(db,edit,runtime),/IMMUTABLE/);assert.equal(db.prepare('SELECT count(*) n FROM audit WHERE action=?').get('software_release_published').n,1);
}));
test('read and image endpoints apply current per-user feature grants and cannot leak administrative screenshots',()=>store(db=>{
 const b=bundle();e.publish(db,b,runtime);assert.throws(()=>e.list(db,{role:'user',access:{permissions:[]}}),/PERMISSION/);
 assert.deepEqual(e.list(db,reader).releases[0].changes.map(c=>c.target),['changes']);assert.equal(e.image(db,reader,b.manifest.id,'users-mobile'),null);assert.ok(e.image(db,reader,b.manifest.id,'changes-mobile'));
 assert.equal(e.list(db,admin).releases[0].changes.length,2);assert.ok(e.image(db,admin,b.manifest.id,'users-mobile'));
 const denied={role:'user',access:{permissions:['users.read','roles.read']}};assert.throws(()=>e.image(db,denied,b.manifest.id,'users-mobile'),/PERMISSION/);
}));
test('each leverage release destination requires the explicit grant for that asset',()=>store(db=>{
 const b=bundle();
 const targets=['simulator-leverage','usd-simulator-leverage'];
 const data=png();
 for(const target of targets){
  const imageId=target+'-mobile';
  b.manifest.requiredTargets.push(target);
  b.manifest.changes.push({target,summary:'اهرم آزمایشی',images:[imageId]});
  b.images.push({id:imageId,target,width:390,height:844,sha256:e.sha(data),data:data.toString('base64')});
 }
 e.publish(db,b,runtime);
 const goldReader={role:'user',access:{permissions:policy.normalize(['changes.read','gold.simulator.leverage','usd.simulator.trade'])}};
 assert.ok(e.image(db,goldReader,b.manifest.id,targets[0]+'-mobile'));
 assert.equal(e.image(db,goldReader,b.manifest.id,targets[1]+'-mobile'),null);
 assert.deepEqual(e.list(db,goldReader).releases[0].changes.map(c=>c.target),['changes',targets[0]]);
 assert.equal(e.image(db,admin,b.manifest.id,targets[0]+'-mobile'),null);
}));
test('coverage, mobile dimensions, exact integrity, image references, and destination allowlist fail closed',()=>{
 const change=fn=>{const b=bundle();fn(b);assert.throws(()=>e.validate(b));};
 change(b=>b.manifest.requiredTargets.push('calendar'));change(b=>b.images[0].sha256='0'.repeat(64));change(b=>b.images[0].width=1440);change(b=>b.manifest.changes[0].target='https://evil.example');change(b=>b.manifest.changes[0].images=['users-mobile']);
 assert.throws(()=>e.pngSize(png(1440,900)),/MOBILE/);assert.throws(()=>e.pngSize(Buffer.alloc(100)),/PNG/);
 assert.deepEqual(coverage([{repo:'front',path:'src/app/charts/[id]/page.tsx'}]).targets,['asset-tabs','chart','navigation','usd']);
 assert.throws(()=>coverage([{repo:'front',path:'src/components/NewUnmapped.tsx'}]),/UNMAPPED/);assert.deepEqual(coverage([{repo:'front',path:'src/components/NewUnmapped.tsx'}],{'front/src/components/NewUnmapped.tsx':['changes']}).targets,['changes']);
});
test('stable pagination never drops simultaneous releases and rejects malformed cursors',()=>store(db=>{
 for(let i=0;i<23;i++){const b=bundle();b.manifest.id='release-page-'+i;b.manifest.version='page-'+i;e.publish(db,b,runtime);}db.prepare('UPDATE software_releases SET published_at=?').run('2026-12-03T10:00:00.000Z');
 const ids=[];let before;do{const page=e.list(db,reader,{before});ids.push(...page.releases.map(r=>r.id));before=page.next;}while(before);assert.equal(ids.length,23);assert.equal(new Set(ids).size,23);assert.throws(()=>e.list(db,reader,{before:'bad'}),/CURSOR/);
}));
test('HTTP guard checks the changelog permission before either JSON or image lookup',async()=>{
 const {ChangesController}=await import('../dist/changes.js'),{AuthGuard}=await import('../dist/auth.js'),{Reflector}=await import('@nestjs/core');
 const guard=new AuthGuard(new Reflector(),{user:()=>({role:'user',access:{permissions:[]}})});for(const method of ['list','image'])assert.throws(()=>guard.canActivate({getHandler:()=>ChangesController.prototype[method],getClass:()=>ChangesController,switchToHttp:()=>({getRequest:()=>({cookies:{}})})}),e=>e.getStatus()===403);
});
test('deployment never publishes before mirror, build, HTTPS and revision checks; any failed gate blocks publication',async()=>{
 const notes=JSON.parse(readFileSync(new URL('../releases/next.json',import.meta.url))),b=bundle(),p=png();
 b.manifest={...b.manifest,version:notes.version,id:'release-'+notes.version,title:notes.title,base:notes.base,requiredTargets:notes.changes.map(c=>c.target),changes:notes.changes.map(c=>({...c,images:[c.target+'-mobile']})),coverage:[{repo:'backend',path:'docs/github-actions.md',targets:['changes']}]};
 b.images=notes.changes.map(c=>({id:c.target+'-mobile',target:c.target,width:390,height:844,sha256:e.sha(p),data:p.toString('base64')}));
 const dir=mkdtempSync(path.join(os.tmpdir(),'chart-release-deploy-')),file=path.join(dir,'release.json');writeFileSync(file,JSON.stringify(b));
 // Docker builds run the backend at /app; identify the repository by its real
 // module root instead of assuming that its directory is named "backend".
 const backendRoot=path.resolve(new URL('..',import.meta.url).pathname);
 const inspect=(repo,args)=>args[0]==='status'?'':args[0]==='rev-parse'?(repo===backendRoot?b.manifest.commits.backend:b.manifest.commits.front):args[0]==='diff'?(repo===backendRoot?'docs/github-actions.md\n':''):'';
 const sequences=[];try{
  for(const failure of ['verify-pole-mirrors.py','build','verify-live-deployment.py',null]){
   const commands=[];const execute=async(exe,args)=>{commands.push([exe,...args]);if(failure&&args.some(a=>a.endsWith(failure)))throw Error('CONTROLLED_GATE_FAILURE');};
   if(failure){await assert.rejects(deploy({bundleFile:file,inspect,execute}),/CONTROLLED/);assert.equal(commands.some(c=>c.includes('tools/publish-release.cjs')),false);}
   else{await deploy({bundleFile:file,inspect,execute});const check=commands.findIndex(c=>c.includes('tools/verify-live-deployment.py')),publish=commands.findIndex(c=>c.includes('tools/publish-release.cjs'));assert.ok(check>=0&&publish>check);assert.ok(commands.at(-1).includes('--stdin'));assert.equal(commands.some(c=>c.includes('cp')),false);}
   sequences.push(commands);
  }
  await assert.rejects(deploy({bundleFile:file,url:'http://example.test',inspect,execute:async()=>{}}),/HTTPS/);
  assert.throws(()=>releasePlan(b,{frontHead:'c'.repeat(40),backendHead:b.manifest.commits.backend,files:[]}),/COMMITS/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('container publisher uses the frontend commit contract and independently checks the running pair',async()=>{
 const {finalize}=require('../tools/publish-release.cjs'),dir=mkdtempSync(path.join(os.tmpdir(),'chart-release-publisher-')),file=path.join(dir,'bundle.json'),b=bundle(),fetchBefore=globalThis.fetch,envBefore={STORAGE_DIR:process.env.STORAGE_DIR,APP_REVISION:process.env.APP_REVISION};writeFileSync(file,JSON.stringify(b),{mode:0o600});process.env.STORAGE_DIR=dir;process.env.APP_REVISION=b.manifest.commits.backend;
 try{
  globalThis.fetch=async url=>({ok:true,json:async()=>url.includes('version.json')?{commit:'c'.repeat(40)}:{ok:true,revision:b.manifest.commits.backend}});await assert.rejects(finalize(file),/DEPLOYED/);
  globalThis.fetch=async url=>({ok:true,json:async()=>url.includes('version.json')?{commit:b.manifest.commits.front}:{ok:true,revision:b.manifest.commits.backend}});assert.equal((await finalize(file)).created,true);assert.equal((await finalize(file)).created,false);
 }finally{globalThis.fetch=fetchBefore;for(const [key,value] of Object.entries(envBefore))if(value===undefined)delete process.env[key];else process.env[key]=value;rmSync(dir,{force:true,recursive:true});}
});
test('publisher accepts a private stdin bundle without copying files into the non-root container',()=>{
 const dir=mkdtempSync(path.join(os.tmpdir(),'chart-release-stdin-')),b=bundle();
 const script="global.fetch=async url=>({ok:true,json:async()=>url.includes('version.json')?{commit:process.env.TEST_FRONT_COMMIT}:{ok:true,revision:process.env.APP_REVISION}});require('./tools/publish-release.cjs').finalize('--stdin').then(r=>console.log(JSON.stringify(r))).catch(()=>{process.exitCode=1;});";
 try{const result=execFileSync(process.execPath,['-e',script],{cwd:path.resolve(new URL('..',import.meta.url).pathname),env:{...process.env,STORAGE_DIR:dir,APP_REVISION:b.manifest.commits.backend,TEST_FRONT_COMMIT:b.manifest.commits.front},input:JSON.stringify(b),encoding:'utf8'});assert.equal(JSON.parse(result).created,true);const db=openStore(dir);try{assert.equal(db.prepare('SELECT count(*) n FROM release_images').get().n,b.images.length);}finally{db.close();}}
 finally{rmSync(dir,{recursive:true,force:true});}
});
test('staged local mobile images bind to final source digests, exact paired commits, coverage and committed notes',()=>{
 const notes=JSON.parse(readFileSync(new URL('../releases/next.json',import.meta.url))),image=png(),sourceDigests={front:'a'.repeat(64),backend:'b'.repeat(64)},images=notes.changes.map(c=>({id:c.target+'-mobile',target:c.target,width:390,height:844,sha256:e.sha(image),data:image.toString('base64')}));
 const input={staged:{schema:1,kind:'chart-mobile-stage',...notes,capturedAt:new Date().toISOString(),sourceDigests,changes:notes.changes.map(c=>({...c,images:[c.target+'-mobile']}))},sourceDigests,images,commits:{front:'a'.repeat(40),backend:'b'.repeat(40)},files:[{repo:'backend',path:'docs/github-actions.md'}]};
 const result=assemble(input,notes);assert.equal(result.manifest.preview,false);assert.deepEqual(result.manifest.commits,input.commits);assert.equal(result.images.length,images.length);
 assert.throws(()=>assemble({...input,sourceDigests:{front:'c'.repeat(64),backend:sourceDigests.backend}},notes),/SOURCE/);assert.throws(()=>assemble(input,{...notes,title:'Changed after capture'}),/NOTES/);assert.throws(()=>assemble({...input,files:[{repo:'front',path:'src/components/NewUnmapped.tsx'}]},notes),/UNMAPPED/);
});
test('production HTTPS auth probe uses a temporary viewer and always removes it without touching existing users',async()=>{
 const {verify}=require('../tools/verify-actions-auth.cjs'),directory=mkdtempSync(path.join(os.tmpdir(),'chart-probe-')),db=openStore(directory);let account,loggedOut=false;
 const fetcher=async(url,options)=>{const route=new URL(url).pathname;if(route.endsWith('/login')){account=db.prepare('SELECT * FROM users WHERE username=?').get(JSON.parse(options.body).username);assert.equal(account.role,'user');return {ok:true,headers:new Map([['set-cookie','__Host-gold_session=unit-test-only; Secure; HttpOnly']])};}if(route.endsWith('/me'))return {ok:!loggedOut,status:loggedOut?401:200,json:async()=>{const access=db.prepare('SELECT direct,allow FROM user_access WHERE user_id=?').get(account.id);return {user:{id:account.id,access:{direct:!!access.direct,permissions:JSON.parse(access.allow)}}};}};if(route.endsWith('/logout')){loggedOut=true;return {ok:true};}if(route.endsWith('/simulator')&&new URL(url).searchParams.get('asset')==='usd'&&JSON.parse(db.prepare('SELECT allow FROM user_access WHERE user_id=?').get(account.id)?.allow||'[]').includes('usd.simulator.read'))return {ok:true,status:200,json:async()=>({currency:'IRR'})};return {status:403};};
 try{assert.equal((await verify('https://example.invalid',{fetcher,directory})).status,'passed');assert.equal(db.prepare('SELECT count(*) n FROM users').get().n,0);await assert.rejects(verify('https://example.invalid',{fetcher:async()=>({ok:false}),directory}),/LOGIN/);assert.equal(db.prepare('SELECT count(*) n FROM users').get().n,0);await assert.rejects(verify('http://example.invalid',{fetcher,directory}),/HTTPS/);}finally{db.close();rmSync(directory,{recursive:true,force:true});}
});
