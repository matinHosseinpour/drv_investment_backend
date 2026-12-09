import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);

test('horizon jobs and their cache share one file while ownership remains separate',async t=>{
 const directory=await mkdtemp(path.join(tmpdir(),'horizon-storage-'));
 process.env.STORAGE_DIR=directory;
 process.env.CHART_ISOLATED_PREVIEW='true';
 process.env.NODE_ENV='test';
 const {Db}=require('../dist/db.js');
 const {ModelsService}=require('../dist/models.js');
 const db=new Db();
 const service=new ModelsService(db);
 t.after(async()=>{
  await service.onModuleDestroy();
  db.onApplicationShutdown();
  await rm(directory,{recursive:true,force:true});
 });
 await mkdir(path.join(directory,'snapshots'));
 await mkdir(path.join(directory,'jobs'));
 for (const id of ['one','two']) db.sql.prepare(`INSERT INTO users (id,username,name,password,role,created_at)
  VALUES (?,?,?,?,?,?)`).run(id,id,id,'fixture','user','2026-01-01');
 const seedPath=fileURLToPath(new URL('../seed/models.json',import.meta.url));
 db.sql.prepare('INSERT INTO snapshots VALUES(?,?,?,?,?,?)')
  .run('fixture',seedPath,null,'2026-01-01','seed','{}');
 db.set('active_snapshot','fixture');
 const options={model:'V20',originDate:'2024-02-01'};
 const first=service.create('one','horizons',options);
 const row=db.sql.prepare('SELECT status,result_path FROM jobs WHERE id=?');
 const deadline=Date.now()+25_000;
 while(row.get(first.id).status==='running'&&Date.now()<deadline) await delay(50);
 assert.equal(row.get(first.id).status,'complete');
 const second=service.create('two','horizons',options);
 assert.equal(second.status,'complete');
 assert.notEqual(first.id,second.id);
 assert.throws(()=>service.owned(first.id,'two'));
 const original=row.get(first.id).result_path,cached=row.get(second.id).result_path;
 assert.notEqual(original,cached);
 assert.equal((await stat(original)).ino,(await stat(cached)).ino);
 assert.deepEqual(await readFile(original),await readFile(cached));
});
