const fs=require('node:fs'),path=require('node:path'),{assemble}=require('../engine/staged-release.cjs');
let size=0;const chunks=[];
(async()=>{for await(const chunk of process.stdin){size+=chunk.length;if(size>45*1024*1024)throw Error('RELEASE_TOO_LARGE');chunks.push(chunk);}const input=JSON.parse(Buffer.concat(chunks).toString()),notes=JSON.parse(fs.readFileSync(path.join(__dirname,'../releases/next.json'),'utf8'));process.stdout.write(JSON.stringify(assemble(input,notes)));})().catch(()=>{console.error('Staged release validation failed.');process.exitCode=1;});
