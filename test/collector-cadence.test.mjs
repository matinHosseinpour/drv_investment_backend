import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import os from 'node:os';import path from 'node:path';
const require=createRequire(import.meta.url),c=require('../engine/data-cadence.cjs');
test('a cached-source collection makes no download and does not invent a successful check',()=>{
 const root=path.resolve(import.meta.dirname,'..'),tmp=mkdtempSync(path.join(os.tmpdir(),'chart-cadence-')),raw=path.join(tmp,'raw'),snapshots=path.join(tmp,'snapshots'),seed=JSON.parse(readFileSync(path.join(root,'seed/models.json'))),now=Date.now(),stamp=new Date(now).toISOString();mkdirSync(raw);mkdirSync(snapshots);
 const ids=Object.keys(c.policies).filter(id=>!['quotes','industrial','history','model_cycle','calendar'].includes(id)&&!id.startsWith('usd_')),states=Object.fromEntries(ids.map(id=>[id,c.checked(id,{},true,now)]));
 seed.live={sources:ids.filter(id=>id!=='gold_intraday').map(id=>({id,file:id+'.fixture',status:'fresh',retrievedAtUTC:stamp,lastSuccessfulAtUTC:stamp})),optionalSources:[{id:'gold_intraday',file:'gold.fixture',status:'fresh',optional:true,retrievedAtUTC:stamp,lastSuccessfulAtUTC:stamp}]};
 const base=path.join(snapshots,'base.json'),out=path.join(snapshots,'out.json'),state=path.join(tmp,'state.json');writeFileSync(base,JSON.stringify(seed));writeFileSync(state,JSON.stringify({sources:states}));
 const python=process.env.PYTHON_BIN||(existsSync(path.join(root,'.venv/bin/python'))?path.join(root,'.venv/bin/python'):'python3');
 try{const r=spawnSync(process.execPath,['collector/download.mjs','--base',base,'--dir',raw,'--out',out,'--state',state,'--python',python],{cwd:root,encoding:'utf8',timeout:45000});assert.equal(r.status,0,r.stderr.slice(-500));const d=JSON.parse(readFileSync(out));assert.equal(d.live.status,'complete');assert.ok(d.live.sources.every(s=>s.status==='cached'&&s.lastSuccessfulAtUTC===stamp));assert.ok(!r.stdout.includes('"type":"source"'),'no HTTP download attempt');assert.deepEqual(JSON.parse(readFileSync(state)).sources,states);assert.equal(d.gold.at(-1)[1],seed.gold.at(-1)[1]);d.pendingPublicationProbe=true;writeFileSync(out,JSON.stringify(d));const retry=path.join(snapshots,'retry.json'),again=spawnSync(process.execPath,['collector/download.mjs','--base',base,'--dir',raw,'--out',retry,'--state',state,'--python',python],{cwd:root,encoding:'utf8',timeout:45000});assert.equal(again.status,0,again.stderr.slice(-500));assert.equal(JSON.parse(readFileSync(retry)).pendingPublicationProbe,true,'successful normalized data survives a failed model publication');}
 finally{rmSync(tmp,{recursive:true,force:true});}
});
