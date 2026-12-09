import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {archiveRawResponses} from '../collector/raw-archive.mjs';

test('immutable raw downloads share an inode without losing run paths or manifests',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'raw-archive-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const objects=path.join(root,'.objects');
 const runs=['first','second','corrected'].map(name=>path.join(root,name));
 const bodies=['one quote\n','one quote\n','a corrected quote\n'];
 for (let index=0;index<runs.length;index++) {
  const run=runs[index],body=bodies[index];
  await mkdir(run);
  await writeFile(path.join(run,'gold.json'),body);
  await writeFile(path.join(run,'manifest.json'),JSON.stringify({run:index}));
 }
 const sources=bodies.map(body=>[{status:'downloaded',file:'gold.json',sha256:createHash('sha256').update(body).digest('hex')}]);
 await Promise.all(runs.map((run,index)=>archiveRawResponses(run,objects,sources[index])));
 await archiveRawResponses(runs[0],objects,sources[0]);
 const stored=await Promise.all(runs.map(run=>stat(path.join(run,'gold.json'))));
 assert.equal(stored[0].ino,stored[1].ino);
 assert.notEqual(stored[0].ino,stored[2].ino);
 assert.equal(stored[0].nlink,3);
 for (let index=0;index<runs.length;index++) {
  assert.equal(await readFile(path.join(runs[index],'gold.json'),'utf8'),bodies[index]);
  assert.deepEqual(JSON.parse(await readFile(path.join(runs[index],'manifest.json'),'utf8')),{run:index});
 }
 await assert.rejects(archiveRawResponses(runs[2],objects,sources[0]),/RAW_ARCHIVE_HASH_MISMATCH/);
 assert.equal(await readFile(path.join(runs[2],'gold.json'),'utf8'),bodies[2]);
});
