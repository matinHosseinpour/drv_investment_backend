// Stable instrument identity, independent of the member's layout or time window.
// Never accept a display label or an authorization rule from the client.
const series=require('./series-catalogue.cjs');
const dashboard=require('./dashboard-assets.cjs');
const {can}=require('./access.cjs');

function chartFor(user,id){
 if(typeof id!=='string'||!id||id.length>160||!can(user,'chat.read'))return null;
 const entry=series.definition(id);
 if(entry)return series.permitted(user,id)?{id,name:entry.name}:null;
 if(id==='gold_funds')return can(user,'gold_funds.read')?{id,name:'مقایسهٔ صندوق‌های طلا'}:null;
 const premium=id.startsWith('premium:'),card=dashboard.byId.get(premium?id.slice(8):id);
 if(!card||!(premium?dashboard.benchmarkAllowed(user,card):dashboard.allowed(user,card)))return null;
 return {id,name:(premium?(card.metric||'حباب')+' ':'')+card.name};
}
module.exports={chartFor};
