'use strict';
const dates=require('./gold-ridge-engine.js');
const DAY=86400000;
function tehranDay(now=new Date()){
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
 return ['year','month','day'].map(type=>parts.find(p=>p.type===type).value).join('-');
}
// Build one prediction input; never append carried prices, quotes or yields to
// training history. Different daily series need not share an observation date.
function liveOrigin(context,archive,date){
 const core=context.core,gold=dates.asof(core.gold,date,7);
 const quote=dates.displayQuotes(archive,gold?.date||'0000-01-01',date).filter(q=>Date.parse(date)-Date.parse(q.date)<=7*DAY&&(!q.observedAtUTC||Date.parse(q.observedAtUTC)<=Date.now())).at(-1);
 if(!gold&&!quote)throw Error('NO_RECENT_GOLD_FOR_LIVE_ORIGIN');
 const basis=quote?{date:quote.date,value:quote.value,status:'provisional',observedAtUTC:quote.observedAtUTC||null}:{date:gold.date,value:gold.value,status:gold.date===date?'observed':'carried_forward'};
 const two=dates.asof(core.series.DGS2,date,7),ten=dates.asof(core.series.DGS10,date,7),row={date,p:basis.value,y2:two?.value??NaN,y10:ten?.value??NaN};
 const previous=core.history.filter(r=>r.date<date).at(-1),features=core.features(row,{joint:core.joint,previousK:previous?.K||0}),featureCarry=[];
 // Monthly releases may not exist yet after a calendar rollover. Hold the last
 // computable monthly factor as an explicit live assumption; never manufacture
 // its missing month, a daily yield or a technical candle, or alter training.
 const monthly=new Set(['Q','Q3','Q6','E','C','T','Z','O','SP2','SP11','BD9','A']);
 for(const [index,id] of archive.featureIds.entries())if(monthly.has(id)&&!Number.isFinite(features.values[index])){
  const known=core.history.findLast(r=>r.date<=date&&Date.parse(date)-Date.parse(r.date)<=45*DAY&&Number.isFinite(r.values[index]));
  if(known){features.values[index]=known.values[index];featureCarry.push({id,value:known.values[index],featureDate:known.date,basis:known.basis,status:'last_available_monthly_factor'});}
 }
 return {...row,...features,epoch:Date.parse(date+'T00:00:00Z'),coverage:archive.policy.commonCoverageFilters.every(id=>dates.asof(core.series[id],date,7)!==null),extendedCoverage:core.extended?core.extendedCoverage(row):undefined,liveBasis:{gold:basis,treasuries:{DGS2:two,DGS10:ten},lastJointDate:core.lastJoint?.date||null,featureCarry}};
}
module.exports={tehranDay,liveOrigin};
