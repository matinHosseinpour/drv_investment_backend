// Run on Pole from its authorized shell. Fetch is verified; checkout changes stay explicit.
import {execFileSync} from 'node:child_process';
import {readFile,stat} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const backend=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),front=path.resolve(backend,'../front'),require=createRequire(import.meta.url),engine=require('../engine/releases.cjs'),{coverage}=require('../engine/release-coverage.cjs');
export function releasePlan(bundle,{frontHead,backendHead,files}){
 const {manifest}=engine.validate(bundle);
 if(manifest.preview)throw Error('PREVIEW_CANNOT_BE_PUBLISHED');
 if(manifest.commits.front!==frontHead||manifest.commits.backend!==backendHead)throw Error('BUNDLE_COMMITS_MISMATCH');
 if(!Array.isArray(manifest.coverage)||manifest.coverage.length!==files.length||files.some(f=>!manifest.coverage.some(c=>c.repo===f.repo&&c.path===f.path)))throw Error('COVERAGE_MISMATCH');
 const overrides=Object.fromEntries(manifest.coverage.map(c=>[c.repo+'/'+c.path,c.targets]));const required=coverage(files,overrides).targets;
 if(required.some(id=>!manifest.requiredTargets.includes(id)||!manifest.changes.some(c=>c.target===id)))throw Error('COVERAGE_MISMATCH');
 return manifest;
}
export async function deploy({bundleFile,url='https://gold.darvishipioneers.com',execute=run,inspect=git}){
 const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.port||u.pathname!=='/')throw Error('VERIFIED_HTTPS_ORIGIN_REQUIRED');
 if((await stat(bundleFile)).size>45*1024*1024)throw Error('INVALID_BUNDLE_FILE');const bundle=JSON.parse(await readFile(bundleFile,'utf8'));
 const heads={},files=[];
 for(const [name,repo] of [['front',front],['backend',backend]]){
  if(inspect(repo,['status','--porcelain']).trim())throw Error('DIRTY_CHECKOUT');
  await execute('git',['fetch','origin','main'],{cwd:repo,env:process.env});
  heads[name]=inspect(repo,['rev-parse','HEAD']).trim();if(heads[name]!==inspect(repo,['rev-parse','origin/main']).trim())throw Error('REMOTE_COMMIT_MISMATCH');
  const base=bundle.manifest?.base?.[name];if(!/^[a-f0-9]{40}$/.test(base||''))throw Error('BASE_COMMIT_REQUIRED');inspect(repo,['merge-base','--is-ancestor',base,heads[name]]);
  files.push(...inspect(repo,['diff','--name-only','--diff-filter=ACDMRT',base,heads[name]]).trim().split('\n').filter(Boolean).map(p=>({repo:name,path:p})));
 }
 const manifest=releasePlan(bundle,{frontHead:heads.front,backendHead:heads.backend,files});
 // The reviewed, committed plan is authoritative for any exceptional coverage mapping.
 const notes=JSON.parse(await readFile(path.join(backend,'releases/next.json'),'utf8')),expected=coverage(files,notes.coverageOverrides);
 if(notes.version!==manifest.version||notes.title!==manifest.title||notes.changes.length!==manifest.changes.length||JSON.stringify(notes.base)!==JSON.stringify(manifest.base)||expected.targets.some(id=>!manifest.requiredTargets.includes(id))||manifest.changes.some(c=>!notes.changes.some(n=>n.target===c.target&&n.summary===c.summary)))throw Error('COMMITTED_RELEASE_PLAN_MISMATCH');
 const env={...process.env,BACKEND_COMMIT:heads.backend,FRONTEND_COMMIT:heads.front},compose=['compose','--env-file','.env','--env-file','deploy/iran.env'];
 // All credentials remain server-local. No config/environment dump, backups, or port changes.
 await execute('python3',['tools/verify-pole-mirrors.py','--env-file','deploy/iran.env','--write-platform-env'],{env});
 await execute('docker',[...compose,'config','--quiet'],{env});
 await execute('docker',[...compose,'build','--pull','backend','front'],{env});
 await execute('python3',['deploy/chart_workspace_nginx.py','--apply'],{env});
 await execute('docker',[...compose,'up','-d','--wait','--wait-timeout','240','backend','front'],{env});
 await execute('python3',['tools/verify-live-deployment.py','--url',u.origin],{env});
 // Publication happens only after HTTPS, health, image revisions and private APIs pass.
 await execute('docker',[...compose,'exec','-T','backend','node','tools/publish-release.cjs','--stdin'],{env,input:JSON.stringify(bundle)});
 return {release:manifest.id,front:heads.front,backend:heads.backend};
}
function git(repo,args){return execFileSync('git',args,{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','pipe']});}
function run(exe,args,{env,cwd=backend,input}){execFileSync(exe,args,{cwd,env,...(input?{input,stdio:['pipe','inherit','inherit']}:{stdio:'inherit'})});}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2),i=args.indexOf('--bundle'),j=args.indexOf('--url');
 const prepared=async()=>{if(i>=0)return args[i+1];const {capture}=await import('./capture-release.mjs');const out=path.join(backend,'artifacts/release.json');await capture({planFile:path.join(backend,'releases/next.json'),out});return out;};
 prepared().then(bundleFile=>deploy({bundleFile,...(j<0?{}:{url:args[j+1]})})).then(r=>console.log(JSON.stringify({deployed:true,...r}))).catch(e=>{console.error('Deployment stopped:',String(e.message).split('\n')[0]);process.exitCode=1;});
}
