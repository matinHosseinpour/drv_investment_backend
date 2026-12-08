// Isolated browser/release fixtures only. Never grant permissions in the live app.
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {randomBytes,randomUUID} from 'node:crypto';
const require=createRequire(import.meta.url),policy=require('../engine/access.cjs'),{openStore}=require('./store.cjs');
export async function panelPreview(session){
 if(path.dirname(session.directory)!==tmpdir()||!path.basename(session.directory).startsWith('chart-release-'))throw Error('ISOLATED_PREVIEW_REQUIRED');
 const request=async(cookie,route,method='GET',body)=>{const r=await fetch(session.origin+'/api'+route,{method,headers:{Cookie:cookie,Origin:session.origin,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok)throw Error('PANEL_PREVIEW_SETUP_FAILED: '+route);return {body:await r.json(),cookie:r.headers.getSetCookie().find(c=>c.startsWith('gold_session='))?.split(';')[0]};};
 const actor=(await request(session.cookie,'/auth/me')).body.user;
 const db=openStore(session.directory);try{db.prepare("INSERT INTO user_access(user_id,allow,deny) VALUES(?,?,'[]') ON CONFLICT(user_id) DO UPDATE SET allow=excluded.allow,revision=revision+1").run(actor.id,JSON.stringify(policy.normalize(['users.panels.write'])));}finally{db.close();}
 const password=randomBytes(32).toString('base64url'),username='panel_preview_'+randomBytes(4).toString('hex');
 const target=(await request(session.cookie,'/admin/users','POST',{name:'کاربر آزمایشی پنل',username,password,role:'admin',roleIds:[],allow:[],deny:[]})).body.user;
 const own=(await request('', '/auth/login','POST',{username,password})).cookie;
 let board=(await request(own,'/chart-board')).body;
 const change=async operation=>{board=(await request(own,'/chart-board','PUT',{requestId:randomUUID(),expectedRevision:board.revision,operation})).body;};
 await change({type:'addSection',columns:1,resource:'gold'});
 const meta=(await request(own,'/models/metadata')).body,features=meta.defaultFeatureIds||meta.modelSpecifications?.find(m=>m.id==='V22')?.featureIds;
 if(features?.length)await change({type:'preferences',chartId:board.sections[0].charts[0].id,patch:{featureIds:features.filter(id=>id!=='H'),plotIds:['Y2']}});
 return {actor,target,own,board};
}
