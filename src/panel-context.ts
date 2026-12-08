import {AsyncLocalStorage} from 'node:async_hooks';

export type PanelView={mode:'read'|'write';contextId:string;actor:{id:string;username:string;name:string};expiresAt:string};
export const auditContext=new AsyncLocalStorage<{panel?:{actorId:string;userId:string;mode:'read'|'write'}}>();
export const panelActorCookie=(secure:boolean)=>secure?'__Host-gold_panel_actor':'gold_panel_actor';

// Calculations are transient display jobs. They cannot save layouts, send
// messages, place orders, edit users or alter a selected formula preference.
export function readOnlyPanelOperation(method:string,path:string){
 if(['GET','HEAD','OPTIONS'].includes(method))return true;
 return method==='POST'&&(
  ['/api/auth/panel/stop','/api/auth/logout','/api/auth/television'].includes(path)||
  /^\/api\/(models|usd-models)\/jobs\/(forecast|revision|backtest)$/.test(path)||
  path==='/api/models/jobs/horizons'
 );
}
