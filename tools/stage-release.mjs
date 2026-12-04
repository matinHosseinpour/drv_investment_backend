// Capture locally, commit only clean preview PNGs to the PRIVATE frontend repository.
import {capture} from './capture-release.mjs';
import {execFileSync} from 'node:child_process';
import {readFile,mkdir,writeFile,rename} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const backend=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),front=path.resolve(backend,'../front'),directory=path.join(front,'releases/mobile');
export async function stage({reuse=false}={}){
 const notes=JSON.parse(await readFile(path.join(backend,'releases/next.json'),'utf8'));
 const app=JSON.parse(await readFile(path.join(front,'src/lib/app-version.json'),'utf8'));if(!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(notes.version)||notes.version!==app.version)throw Error('APP_RELEASE_SEMVER_MISMATCH');
 const bundle=reuse?JSON.parse(await readFile(path.join(backend,'artifacts/changelog-preview.json'),'utf8')):await capture({planFile:path.join(backend,'releases/next.json'),out:path.join(backend,'artifacts/changelog-preview.json'),working:true});
 if(bundle.manifest.version!==notes.version||bundle.manifest.title!==notes.title||JSON.stringify(bundle.manifest.changes.map(({target,summary})=>({target,summary})))!==JSON.stringify(notes.changes))throw Error('RECAPTURE_REQUIRED');
 // Bind the captured pictures to exact source contents, including uncommitted intended files.
 const digest=repo=>execFileSync('python3',[path.join(backend,'deploy/actions_release.py'),repo,'--working'],{encoding:'utf8'}).trim();
 const sourceDigests={front:digest(front),backend:digest(backend)};if(JSON.stringify(bundle.manifest.sourceDigests)!==JSON.stringify(sourceDigests))throw Error('SOURCE_CHANGED_RECAPTURE_REQUIRED');
 const metadata={schema:1,kind:'chart-mobile-stage',version:notes.version,title:notes.title,base:notes.base,capturedAt:bundle.manifest.capturedAt,sourceDigests,changes:bundle.manifest.changes,images:bundle.images.map(({data,...i})=>({...i,file:i.id+'.png'}))};
 await mkdir(directory,{recursive:true});
 for(const i of bundle.images)await writeFile(path.join(directory,i.id+'.png'),Buffer.from(i.data,'base64'));
 await writeFile(path.join(directory,'current.json.tmp'),JSON.stringify(metadata,null,2)+'\n');await rename(path.join(directory,'current.json.tmp'),path.join(directory,'current.json'));
 console.log('Staged mobile release in private front repository:',metadata.version,'screenshots:',metadata.images.length);
 return metadata;
}
if(process.argv[1]===fileURLToPath(import.meta.url))stage({reuse:process.argv.includes('--reuse-capture')}).catch(e=>{console.error(e.message);process.exitCode=1;});
