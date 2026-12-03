const {createHash}=require('node:crypto');
const {inflateSync}=require('node:zlib');
const policy=require('./access.cjs'),targets=require('./release-targets.json');
const sha=data=>createHash('sha256').update(data).digest('hex');
const target=id=>targets.find(t=>t.id===id);
const fullWorkspace=user=>['gold.factors.write','gold.backtest.run','gold.export',...['usd','silver','copper','eur','usdt','mithqal','gold18','rebar','zinc'].flatMap(id=>[id+'.chart.read',id+'.export'])].every(p=>policy.can(user,p));
const visible=(user,id)=>!!target(id)&&target(id).permissions.every(p=>policy.can(user,p))&&(target(id).workspace!=='full'||fullWorkspace(user));
const commit=s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s);
function text(s,max){return typeof s==='string'&&s.trim().length>0&&s.length<=max&&!/[\x00-\x08\x0b-\x1f<>]/.test(s);}
function pngSize(data){
 if(!Buffer.isBuffer(data)||data.length<45||data.length>4*1024*1024||data.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||data.toString('ascii',12,16)!=='IHDR')throw Error('INVALID_PNG');
 const width=data.readUInt32BE(16),height=data.readUInt32BE(20);
 if(width<320||width>480||height<400||height>1400)throw Error('MOBILE_SCREENSHOT_REQUIRED');
 // Require actual PNG pixel data rather than a header masquerading as a screenshot.
 let offset=8,ended=false;const chunks=[];
 while(offset+12<=data.length){const size=data.readUInt32BE(offset),type=data.toString('ascii',offset+4,offset+8);if(size>data.length-offset-12)throw Error('INVALID_PNG');if(type==='IDAT')chunks.push(data.subarray(offset+8,offset+8+size));offset+=size+12;if(type==='IEND'){ended=true;break;}}
 if(!ended||!chunks.length||offset!==data.length)throw Error('INVALID_PNG');
 const raw=inflateSync(Buffer.concat(chunks),{maxOutputLength:width*height*8+height});if(raw.length<height*(width+1))throw Error('INVALID_PNG');
 return {width,height};
}
function validate(bundle){
 const m=bundle?.manifest;
 if(!m||m.schema!==1||!/^release-[a-zA-Z0-9._-]{1,70}$/.test(m.id)||!text(m.version,40)||!text(m.title,140)||!commit(m.commits?.front)||!commit(m.commits?.backend)||!Number.isFinite(Date.parse(m.capturedAt))||!Array.isArray(m.changes)||!m.changes.length||m.changes.length>40||new Set(m.changes.map(c=>c.target)).size!==m.changes.length||!Array.isArray(bundle.images)||bundle.images.length>80)throw Error('INVALID_RELEASE');
 if(!Array.isArray(m.requiredTargets)||!m.requiredTargets.length||m.requiredTargets.some(id=>!target(id)||!m.changes.some(c=>c.target===id)))throw Error('INCOMPLETE_COVERAGE');
 const images=new Map();let total=0;
 for(const i of bundle.images){if(!/^[a-z0-9-]{1,80}$/.test(i.id)||images.has(i.id)||!target(i.target)||typeof i.data!=='string')throw Error('INVALID_IMAGE');const data=Buffer.from(i.data,'base64');total+=data.length;if(total>30*1024*1024||sha(data)!==i.sha256)throw Error('IMAGE_INTEGRITY');const size=pngSize(data);if(i.width!==size.width||i.height!==size.height)throw Error('IMAGE_DIMENSIONS');images.set(i.id,{...i,...size,data});}
 const used=new Set();
 for(const c of m.changes){if(!target(c.target)||!text(c.summary,500)||!Array.isArray(c.images)||!c.images.length||c.images.length>4)throw Error('INVALID_CHANGE');for(const id of c.images){if(used.has(id)||images.get(id)?.target!==c.target)throw Error('INVALID_IMAGE_REFERENCE');used.add(id);}}
 if(used.size!==images.size)throw Error('UNREFERENCED_IMAGE');
 return {manifest:m,images:[...images.values()],digest:sha(JSON.stringify(bundle))};
}
function publish(db,bundle,runtime){
 const {manifest:m,images,digest}=validate(bundle);
 if(m.preview)throw Error('PREVIEW_CANNOT_BE_PUBLISHED');
 if(!runtime?.verified||runtime.front!==m.commits.front||runtime.backend!==m.commits.backend)throw Error('DEPLOYED_COMMITS_MISMATCH');
 return db.transaction(()=>{
  const prior=db.prepare('SELECT digest FROM software_releases WHERE id=? OR version=?').get(m.id,m.version);
  if(prior){if(prior.digest!==digest)throw Error('IMMUTABLE_RELEASE');return {id:m.id,created:false};}
  const publishedAt=new Date().toISOString();db.prepare('INSERT INTO software_releases VALUES(?,?,?,?,?,?,?)').run(m.id,m.version,publishedAt,m.commits.front,m.commits.backend,digest,JSON.stringify(m));
  for(const image of images)db.prepare('INSERT INTO release_images VALUES(?,?,?,?,?)').run(m.id,image.id,image.target,image.sha256,image.data);
  db.prepare('INSERT INTO audit(actor_id,target_id,action,created_at,details) VALUES(NULL,?,?,?,?)').run(m.id,'software_release_published',publishedAt,JSON.stringify({front:m.commits.front,backend:m.commits.backend,digest}));
  return {id:m.id,created:true};
 })();
}
function list(db,user,{before,limit=10}={}){
 if(!policy.can(user,'changes.read'))throw Error('PERMISSION_DENIED');
 let cursor={at:'9999',id:'~'};
 if(before){try{cursor=JSON.parse(Buffer.from(before,'base64url').toString());}catch{throw Error('INVALID_CURSOR');}if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(cursor.at)||!/^release-[a-zA-Z0-9._-]{1,70}$/.test(cursor.id))throw Error('INVALID_CURSOR');}
 const rows=db.prepare('SELECT * FROM software_releases WHERE published_at<? OR (published_at=? AND id<?) ORDER BY published_at DESC,id DESC LIMIT ?').all(cursor.at,cursor.at,cursor.id,limit+1);
 const releases=rows.slice(0,limit).map(r=>{const m=JSON.parse(r.payload);return {id:r.id,version:r.version,publishedAt:r.published_at,title:m.title,commits:m.commits,changes:m.changes.filter(c=>visible(user,c.target)).map(c=>({...c,label:target(c.target).name,href:target(c.target).href,images:c.images.map(id=>({id,src:'/api/changes/'+r.id+'/images/'+id,alt:c.summary}))}))};}).filter(r=>r.changes.length);
 const last=rows[limit-1];return {releases,next:rows.length>limit?Buffer.from(JSON.stringify({at:last.published_at,id:last.id})).toString('base64url'):null};
}
function image(db,user,release,id){if(!policy.can(user,'changes.read'))throw Error('PERMISSION_DENIED');const row=db.prepare('SELECT * FROM release_images WHERE release_id=? AND id=?').get(release,id);if(!row||!visible(user,row.target))return null;return row.data;}
module.exports={targets,target,visible,sha,pngSize,validate,publish,list,image};
