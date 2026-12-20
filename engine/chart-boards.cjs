// Personal chart arrangement only. Prices, forecasts and grants never come from a board.
const {randomUUID,createHash}=require('node:crypto');
const policy=require('./access.cjs');
const dashboard=require('./dashboard-assets.cjs');
const series=require('./series-catalogue.cjs');
class BoardError extends Error{constructor(code,status=400){super(code);this.code=code;this.status=status;}}
const fail=(code,status)=>{throw new BoardError(code,status);};
const hash=b=>createHash('sha256').update(JSON.stringify(b,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest('hex');
const fields=(b,allowed)=>{if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!allowed.includes(k)))fail('INVALID_BOARD_REQUEST');};
const columns=v=>{if(v!==1&&v!==2)fail('INVALID_COLUMNS');return v;};
class ChartBoards{
 constructor(db){this.db=db;db.exec(`CREATE TABLE IF NOT EXISTS chart_boards(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,payload TEXT NOT NULL,revision INTEGER NOT NULL,updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS dashboard_cards(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,ids TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS chart_board_actions(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,request_id TEXT NOT NULL,request_hash TEXT NOT NULL,revision INTEGER NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(user_id,request_id));`);}
 load(user){const row=this.db.prepare('SELECT * FROM chart_boards WHERE user_id=?').get(user.id);return row?{sections:JSON.parse(row.payload),revision:row.revision,updatedAt:row.updated_at}:{sections:[],revision:0,updatedAt:null};}
 permitted(user,resource){if(!series.definition(resource))fail('INVALID_RESOURCE');if(!series.permitted(user,resource))fail('RESOURCE_FORBIDDEN',403);return resource;}
 cards(user){return JSON.parse(this.db.prepare('SELECT ids FROM dashboard_cards WHERE user_id=?').get(user.id)?.ids||'[]');}
 view(user){
  const state=this.load(user),cardOptions=dashboard.catalogue(user);
  const cards=this.cards(user).filter(id=>dashboard.allowed(user,dashboard.byId.get(id)));
  return {cards,cardOptions,schema:'personal_chart_board_1',...state,limits:{sections:16,chartsPerSection:2},sections:state.sections.map(s=>({...s,charts:s.charts.map(c=>series.permitted(user,c.resource)?{...c,preferences:policy.can(user,c.resource+'.factors.read')?c.preferences:{}}:{id:c.id,unavailable:true})}))};}
 change(user,b){
  fields(b,['requestId','expectedRevision','operation']);if(typeof b.requestId!=='string'||!/^[a-zA-Z0-9_-]{16,80}$/.test(b.requestId)||!Number.isInteger(b.expectedRevision)||b.expectedRevision<0)fail('INVALID_BOARD_REQUEST');
  const op=b.operation;if(!op||typeof op.type!=='string')fail('INVALID_BOARD_REQUEST');const digest=hash(b);
  return this.db.transaction(()=>{const prior=this.db.prepare('SELECT request_hash FROM chart_board_actions WHERE user_id=? AND request_id=?').get(user.id,b.requestId);if(prior){if(prior.request_hash!==digest)fail('IDEMPOTENCY_CONFLICT',409);return this.view(user);}
   const state=this.load(user);if(state.revision!==b.expectedRevision)fail('BOARD_CHANGED',409);const sections=state.sections;
   const section=()=>{const s=sections.find(s=>s.id===op.sectionId);if(!s)fail('SECTION_NOT_FOUND',404);return s;};
   const chart=(read=true)=>{for(const s of sections){const c=s.charts.find(c=>c.id===op.chartId);if(c){if(read)this.permitted(user,c.resource);return c;}}fail('CHART_NOT_FOUND',404);};
   switch(op.type){
    case 'setCards':{
     fields(op,['type','ids']);
     if(!Array.isArray(op.ids)||op.ids.length>dashboard.cards.length||new Set(op.ids).size!==op.ids.length)fail('INVALID_BOARD_REQUEST');
     if(user.panelView?.mode==='read'||op.ids.some(id=>!dashboard.allowed(user,dashboard.byId.get(id))))fail('RESOURCE_FORBIDDEN',403);
     // A temporarily revoked permission should not erase a saved preference.
     const retained=this.cards(user).filter(id=>!dashboard.allowed(user,dashboard.byId.get(id)));
     this.db.prepare('INSERT INTO dashboard_cards(user_id,ids) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET ids=excluded.ids')
      .run(user.id,JSON.stringify([...op.ids,...retained]));break;
    }
    case 'addSection':{fields(op,['type','columns','resource']);if(sections.length>=16)fail('BOARD_LIMIT');const s={id:randomUUID(),columns:columns(op.columns),charts:[]};if(op.resource)s.charts.push({id:randomUUID(),resource:this.permitted(user,op.resource),preferences:{}});sections.push(s);break;}
    case 'addChart':{fields(op,['type','sectionId','resource']);const s=section();if(s.charts.length>=s.columns)fail('SECTION_FULL');s.charts.push({id:randomUUID(),resource:this.permitted(user,op.resource),preferences:{}});break;}
    case 'replaceChart':{fields(op,['type','chartId','resource']);const c=chart(false);c.resource=this.permitted(user,op.resource);c.preferences={};break;}
    case 'removeChart':{fields(op,['type','chartId']);chart(false);for(const s of sections)s.charts=s.charts.filter(c=>c.id!==op.chartId);break;}
    case 'setColumns':{fields(op,['type','sectionId','columns']);section().columns=columns(op.columns);break;}
    case 'moveSection':{fields(op,['type','sectionId','direction']);const s=section(),i=sections.indexOf(s);if(!['up','down'].includes(op.direction))fail('INVALID_BOARD_REQUEST');const j=i+(op.direction==='up'?-1:1);if(j>=0&&j<sections.length)[sections[i],sections[j]]=[sections[j],sections[i]];break;}
    case 'swapCharts':{fields(op,['type','sectionId']);const s=section();s.charts.reverse();break;}
    case 'removeSection':{fields(op,['type','sectionId']);const s=section();sections.splice(sections.indexOf(s),1);break;}
    case 'preferences':{fields(op,['type','chartId','patch']);const c=chart();fields(op.patch,['featureIds','plotIds','dailyFeatureIds','dailyPlotIds']);for(const key of ['featureIds','plotIds','dailyFeatureIds','dailyPlotIds'])if(op.patch[key]!==undefined){const formula=key==='featureIds'||key==='dailyFeatureIds';if(!policy.can(user,c.resource+'.factors.'+(formula?'write':'read')))fail('PREFERENCES_FORBIDDEN',403);const ids=op.patch[key];if(!Array.isArray(ids)||ids.length>120||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(id)))fail('INVALID_PREFERENCES');if(key.startsWith('daily')){if(c.resource!=='gold')fail('INVALID_PREFERENCES');const daily=require('./gold-d1-factors.cjs'),allowed=formula?daily.DEFAULT_FEATURES:daily.catalogue().map(f=>f.id);if(ids.some(id=>!allowed.includes(id)))fail('INVALID_PREFERENCES');}c.preferences={...c.preferences,[key]:ids};}break;}
    default:fail('INVALID_BOARD_REQUEST');
   }
   const at=new Date().toISOString(),revision=state.revision+1;this.db.prepare('INSERT INTO chart_boards VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET payload=excluded.payload,revision=excluded.revision,updated_at=excluded.updated_at').run(user.id,JSON.stringify(sections),revision,at);
   this.db.prepare('INSERT INTO chart_board_actions VALUES(?,?,?,?,?)').run(user.id,b.requestId,digest,revision,at);
   // Keep retry receipts bounded; the board is the authoritative current state.
   this.db.prepare('DELETE FROM chart_board_actions WHERE user_id=? AND request_id NOT IN (SELECT request_id FROM chart_board_actions WHERE user_id=? ORDER BY revision DESC LIMIT 500)').run(user.id,user.id);
   return this.view(user);
  }).immediate();
 }
}
module.exports={ChartBoards,BoardError};
