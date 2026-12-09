const {createHash} = require('node:crypto');
const {createReadStream} = require('node:fs');
const {readdir,lstat} = require('node:fs/promises');
const path = require('node:path');

const areas = ['snapshots','raw','gold-d1-online','usd-models','jobs','backups'];

async function* files(directory) {
 let entries;
 try { entries = await readdir(directory,{withFileTypes:true}); }
 catch (error) { if (error.code === 'ENOENT') return; throw error; }
 for (const entry of entries) {
  const file = path.join(directory,entry.name);
  if (entry.isDirectory()) yield* files(file);
  else if (entry.isFile()) yield file;
 }
}

async function digest(file) {
 const sha = createHash('sha256');
 for await (const bytes of createReadStream(file)) sha.update(bytes);
 return sha.digest('hex');
}

async function audit(directory, verifyDuplicates) {
 if (!(await lstat(directory)).isDirectory()) throw Error('STORAGE_DIRECTORY_REQUIRED');
 const result = {};
 for (const area of areas) {
  const physical = new Map(), sizes = new Map();
  const totals = {references:0,logicalBytes:0,allocatedBytes:0,physicalFiles:0};
  for await (const file of files(path.join(directory,area))) {
   const stat = await lstat(file);
   if (!stat.isFile()) continue;
   const identity = stat.dev+':'+stat.ino;
   totals.references++;
   totals.logicalBytes += stat.size;
   if (physical.has(identity)) continue;
   physical.set(identity,file);
   totals.allocatedBytes += stat.blocks*512;
   if (!sizes.has(stat.size)) sizes.set(stat.size,[]);
   sizes.get(stat.size).push({file,allocatedBytes:stat.blocks*512});
  }
  totals.physicalFiles = physical.size;
  if (verifyDuplicates) {
   totals.duplicateCopies = 0;
   totals.duplicateAllocatedBytes = 0;
   for (const candidates of sizes.values()) {
    if (candidates.length<2) continue;
    const hashes = new Set();
    for (const {file,allocatedBytes} of candidates) {
     const hash = await digest(file);
     if (hashes.has(hash)) {
      totals.duplicateCopies++;
      totals.duplicateAllocatedBytes += allocatedBytes;
     }
     hashes.add(hash);
    }
   }
  }
  result[area] = totals;
 }
 return result;
}

if (require.main === module) {
 const [directory,...options] = process.argv.slice(2);
 if (!directory || options.length>1 || (options.length && options[0]!=='--verify-duplicates')) {
  console.error('Usage: node tools/storage-audit.cjs <storage-directory> [--verify-duplicates]');
  process.exitCode = 2;
 } else {
  audit(directory,options.length===1).then(result=>console.log(JSON.stringify(result,null,2)),error=>{
   console.error(error.code || error.message);
   process.exitCode = 1;
  });
 }
}
