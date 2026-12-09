import {createHash,randomUUID} from 'node:crypto';
import {link,lstat,mkdir,readFile,rename,unlink} from 'node:fs/promises';
import path from 'node:path';

// Only completed, immutable provider responses are eligible for shared storage.
export async function archiveRawResponses(directory, objects, sources) {
 const entries = sources.filter(source => source.status === 'downloaded')
  .flatMap(source => [source,...(source.catchupFiles || [])]);
 if (!entries.length) return;
 await mkdir(objects,{mode:0o700,recursive:true});
 for (const {file,sha256} of entries) {
  if (!file || file !== path.basename(file) || !/^[a-f0-9]{64}$/.test(sha256)) throw Error('INVALID_RAW_ARCHIVE_ENTRY');
  const source = path.join(directory,file);
  const object = path.join(objects,sha256);
  const original = await lstat(source);
  if (!original.isFile()) throw Error('INVALID_RAW_ARCHIVE_FILE');
  const bytes = await readFile(source);
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw Error('RAW_ARCHIVE_HASH_MISMATCH');
  try {
   await link(source,object);
   continue;
  } catch (error) {
   if (error.code !== 'EEXIST') throw error;
  }
  const stored = await lstat(object);
  if (!stored.isFile() || !bytes.equals(await readFile(object))) throw Error('RAW_ARCHIVE_OBJECT_MISMATCH');
  if (stored.mode !== original.mode || stored.uid !== original.uid || stored.gid !== original.gid) continue;
  if (stored.ino === original.ino && stored.dev === original.dev) continue;
  const temporary = path.join(directory,'.archive-'+randomUUID());
  await link(object,temporary);
  try { await rename(temporary,source); }
  catch (error) { await unlink(temporary); throw error; }
 }
}
