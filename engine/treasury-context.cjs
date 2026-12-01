/* Observed market context for the chart only; never supplied to model training. */
const definitions=[['DGS2','بازده اوراق ۲ساله آمریکا'],['DGS10','بازده اوراق ۱۰ساله آمریکا']];
function treasuryContext(data,settings,snapshotId){
 const start=settings.start,end=settings.end< data.asOfDate?settings.end:data.asOfDate;
 return {snapshotId,sourceAsOfDate:data.asOfDate,unit:'percent_per_annum',purpose:'observed_chart_context',series:definitions.map(([id,nameFa])=>{
  const rows=(data.series?.[id]||[]).filter(row=>Array.isArray(row)&&typeof row[0]==='string'&&row[0]<=data.asOfDate&&typeof row[1]==='number'&&Number.isFinite(row[1])).sort((a,b)=>a[0].localeCompare(b[0]));
  const inRange=rows.filter(([day])=>day>=start&&day<=end),values=new Map(inRange),last=inRange.at(-1),points=[];
  // Explicit nulls preserve non-publication days; no forward fill or future scenario.
  for(let day=start;last&&day<=last[0];){points.push([day,values.get(day)??null]);const next=new Date(day+'T00:00:00Z');next.setUTCDate(next.getUTCDate()+1);day=next.toISOString().slice(0,10);}
  return {id,nameFa,unit:'percent_per_annum',sourceUrl:'https://fred.stlouisfed.org/series/'+id,observedThrough:rows.at(-1)?.[0]??null,firstInRange:inRange[0]?.[0]??null,lastInRange:last?.[0]??null,observations:inRange.length,points};
 })};
}
module.exports={treasuryContext};
