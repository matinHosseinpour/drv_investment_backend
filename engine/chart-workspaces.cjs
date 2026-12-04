// Personal chart state only. It never writes prices, factors, forecasts or orders.
const {randomUUID}=require('node:crypto');
const policy=require('./access.cjs');
const contracts=require('./drawing-contracts.json'),kinds=new Set(require('./drawing-kinds.json'));
const finite=x=>typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)<=1e15;
function fail(code){const e=Error(code);e.code=code;throw e;}
function day(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const d=new Date(value+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===value&&Number(value.slice(0,4))>=1900&&Number(value.slice(0,4))<=2200;}
function payload(value){
 if(!value||Object.getPrototypeOf(value)!==Object.prototype||value.schema!==1)fail('INVALID_WORKSPACE');
 const encoded=JSON.stringify(value);if(Buffer.byteLength(encoded)>450000)fail('WORKSPACE_TOO_LARGE');
 let nodes=0;function inspect(v,depth=0){if(++nodes>55000||depth>14)fail('WORKSPACE_TOO_COMPLEX');if(v===null||typeof v==='boolean')return;if(typeof v==='number'){if(!finite(v))fail('INVALID_NUMBER');return;}if(typeof v==='string'){if(v.length>260000)fail('TEXT_TOO_LONG');return;}if(!v||typeof v!=='object')fail('INVALID_VALUE');for(const [k,item] of Object.entries(v)){if(['__proto__','prototype','constructor'].includes(k))fail('INVALID_KEY');inspect(item,depth+1);}}
 inspect(value);
 if(!Array.isArray(value.drawings)||value.drawings.length>250||!Array.isArray(value.studies)||value.studies.length>20||!value.settings||Array.isArray(value.settings))fail('INVALID_WORKSPACE');
 const ids=new Set();let points=0;
 for(const d of value.drawings){
  if(!d||!kinds.has(d.kind)||typeof d.id!=='string'||d.id.length>120||ids.has(d.id)||!Array.isArray(d.points)||!d.points.length||d.points.length>2000)fail('INVALID_DRAWING');const contract=contracts[d.kind];if(d.points.length<contract.minimum||!contract.variable&&d.points.length!==contract.minimum||!d.style||typeof d.style!=='object'||Array.isArray(d.style))fail('INVALID_DRAWING');if(d.style.width!==undefined&&(!finite(d.style.width)||d.style.width<.1||d.style.width>20)||d.style.fontSize!==undefined&&(!finite(d.style.fontSize)||d.style.fontSize<1||d.style.fontSize>200))fail('INVALID_STYLE');ids.add(d.id);points+=d.points.length;
  for(const p of d.points){if(!p||!finite(p.price))fail('INVALID_POINT');const t=p.time;if(!(day(t)||finite(t)&&t>=0&&t<=7258118400||t&&typeof t==='object'&&Number.isInteger(t.year)&&Number.isInteger(t.month)&&Number.isInteger(t.day)&&day(`${t.year}-${String(t.month).padStart(2,'0')}-${String(t.day).padStart(2,'0')}`)))fail('INVALID_TIME');}
  if(d.glyph!==undefined&&(typeof d.glyph!=='string'||d.glyph.length>50||/[<>]/.test(d.glyph)))fail('INVALID_GLYPH');
  if(d.text!==undefined&&(typeof d.text!=='string'||d.text.length>4000))fail('INVALID_TEXT');
  if(d.image&&(!/^[a-zA-Z0-9_-]{1,100}$/.test(d.image.name)||!finite(d.image.cssWidth)||!finite(d.image.cssHeight)||d.image.cssWidth<1||d.image.cssHeight<1||d.image.cssWidth>2000||d.image.cssHeight>2000))fail('INVALID_IMAGE');
 }
 if(points>15000)fail('TOO_MANY_POINTS');
 if(value.images&&(!Array.isArray(value.images)||value.images.length>8))fail('INVALID_IMAGES');
 const imageNames=new Set();for(const image of value.images||[]){if(!image||imageNames.has(image.name)||!/^[a-zA-Z0-9_-]{1,100}$/.test(image.name)||typeof image.data!=='string'||!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(image.data)||image.data.length>170000)fail('INVALID_IMAGE');imageNames.add(image.name);}
 if(value.drawings.some(d=>d.image&&!imageNames.has(d.image.name)))fail('MISSING_IMAGE');
 if(value.templates&&(!Array.isArray(value.templates)||value.templates.length>20||value.templates.some(t=>!t||typeof t.name!=='string'||t.name.length>100||!Array.isArray(t.studies)||t.studies.length>20)))fail('INVALID_TEMPLATES');
 return JSON.parse(encoded);
}
class ChartWorkspaces{
 constructor(db){this.db=db;db.exec(`CREATE TABLE IF NOT EXISTS chart_workspaces(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,resource TEXT NOT NULL,surface TEXT NOT NULL,name TEXT NOT NULL,payload TEXT NOT NULL,revision INTEGER NOT NULL,updated_at TEXT NOT NULL);CREATE INDEX IF NOT EXISTS chart_workspaces_owner ON chart_workspaces(user_id,resource,surface,updated_at);`);}
 scope(user,resource,surface,write=false){if(!policy.resources.some(r=>r.id===resource))fail('NOT_FOUND');if(!policy.can(user,resource+'.'+(write?'drawings.write':'chart.read')))fail('PERMISSION_DENIED');if(typeof surface!=='string'||!surface.trim()||surface.length>180)fail('INVALID_SURFACE');}
 list(user,resource,surface){this.scope(user,resource,surface);return {writable:policy.can(user,resource+'.drawings.write'),layouts:this.db.prepare('SELECT id,name,revision,updated_at FROM chart_workspaces WHERE user_id=? AND resource=? AND surface=? ORDER BY updated_at DESC,id LIMIT 30').all(user.id,resource,surface)};}
 get(user,resource,surface,id){this.scope(user,resource,surface);const row=this.db.prepare('SELECT * FROM chart_workspaces WHERE id=? AND user_id=? AND resource=? AND surface=?').get(id,user.id,resource,surface);if(!row)fail('NOT_FOUND');return {id:row.id,name:row.name,revision:row.revision,updatedAt:row.updated_at,payload:JSON.parse(row.payload)};}
 save(user,resource,surface,id,body){this.scope(user,resource,surface,true);if(id!=='default'&&!/^[a-zA-Z0-9_-]{1,100}$/.test(id))fail('INVALID_ID');if(!body||typeof body.name!=='string'||!body.name.trim()||body.name.length>100||!Number.isInteger(body.expectedRevision)||body.expectedRevision<0)fail('INVALID_WORKSPACE');const data=payload(body.payload),name=body.name.trim();
  return this.db.transaction(()=>{const row=id==='new'?null:this.db.prepare('SELECT * FROM chart_workspaces WHERE id=? AND user_id=? AND resource=? AND surface=?').get(id,user.id,resource,surface);
   if(row?row.revision!==body.expectedRevision:body.expectedRevision!==0)fail('REVISION_CONFLICT');
   if(!row&&this.db.prepare('SELECT count(*) n FROM chart_workspaces WHERE user_id=? AND resource=? AND surface=?').get(user.id,resource,surface).n>=30)fail('LAYOUT_LIMIT');
   // UUID IDs prevent another user's default row colliding with this user.
   const next=row?.id||randomUUID(),revision=(row?.revision||0)+1,at=new Date().toISOString();
   this.db.prepare('INSERT INTO chart_workspaces VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,payload=excluded.payload,revision=excluded.revision,updated_at=excluded.updated_at').run(next,user.id,resource,surface,name,JSON.stringify(data),revision,at);
   return {id:next,name,revision,updatedAt:at};
  })();
 }
 remove(user,resource,surface,id,revision){this.scope(user,resource,surface,true);return this.db.transaction(()=>{const row=this.get(user,resource,surface,id);if(!Number.isInteger(revision)||row.revision!==revision)fail('REVISION_CONFLICT');const result=this.db.prepare('DELETE FROM chart_workspaces WHERE id=? AND user_id=? AND resource=? AND surface=? AND revision=?').run(id,user.id,resource,surface,revision);if(!result.changes)fail('REVISION_CONFLICT');return {removed:true};})();}
}
module.exports={ChartWorkspaces,validateWorkspace:payload};
