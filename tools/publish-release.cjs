// Executed inside the deployed backend, as node. Never accepts credentials or a web upload.
const fs=require('node:fs'),path=require('node:path');
const {openStore}=require('./store.cjs'),engine=require('../engine/releases.cjs');
async function finalize(file){
 let bytes;
 if(file==='--stdin'){const chunks=[];let size=0;for await(const chunk of process.stdin){size+=chunk.length;if(size>45*1024*1024)throw Error('INVALID_BUNDLE_FILE');chunks.push(chunk);}bytes=Buffer.concat(chunks).toString('utf8');}
 else{if(!file||fs.statSync(file).size>45*1024*1024)throw Error('INVALID_BUNDLE_FILE');bytes=fs.readFileSync(file,'utf8');}
 const bundle=JSON.parse(bytes);engine.validate(bundle);
 if(bundle.manifest.preview)throw Error('PREVIEW_CANNOT_BE_PUBLISHED');
 const r=await fetch('http://front:3000/version.json',{redirect:'error',signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error('FRONTEND_REVISION_UNAVAILABLE');const front=(await r.json()).commit;
 const health=await fetch('http://127.0.0.1:3401/api/health',{redirect:'error',signal:AbortSignal.timeout(10000)});if(!health.ok)throw Error('BACKEND_NOT_HEALTHY');const h=await health.json();
 const db=openStore(process.env.STORAGE_DIR||path.resolve(__dirname,'../storage'));
 try{return engine.publish(db,bundle,{front,backend:h.revision,verified:h.ok===true&&h.revision===process.env.APP_REVISION});}finally{db.close();}
}
if(require.main===module)finalize(process.argv[2]).then(r=>console.log(JSON.stringify({release:r.id,published:true,created:r.created}))).catch(()=>{console.error('Release publication failed; no unverified release was published.');process.exitCode=1;});
module.exports={finalize};
