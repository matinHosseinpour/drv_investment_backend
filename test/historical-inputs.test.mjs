import {test} from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {readFileSync} from 'node:fs';import {gunzipSync} from 'node:zlib';
const require=createRequire(import.meta.url),{extendCpi,extendShanghai}=require('../engine/historical-inputs.cjs');
test('original monthly IMF history extends CPI with one validated rebase, retaining every current value and absent month',()=>{
 const raw={rows:Array.from({length:28},(_,i)=>({month:new Date(Date.UTC(2000,i,1)).toISOString().slice(0,7),value:100+i})),source:'fixture'},current={cpi:raw.rows.slice(3).map(r=>({...r,value:r.value*.2})),sources:[]},before=structuredClone(current),r=extendCpi(current,raw);
 assert.equal(r.cpi.length,28);assert.deepEqual(r.cpi.slice(3),current.cpi);assert.equal(r.cpi[0].value,20);assert.deepEqual(current,before);assert.equal(extendCpi(r,raw),r);
 const missing={...raw,rows:raw.rows.filter(r=>r.month!=='2000-02')};assert.ok(!extendCpi(current,missing).cpi.some(r=>r.month==='2000-02'));
 assert.throws(()=>extendCpi({...current,cpi:current.cpi.slice(0,23)},raw),/OVERLAP/);const mismatch=structuredClone(current);mismatch.cpi.at(-1).value*=1.1;assert.throws(()=>extendCpi(mismatch,raw),/MISMATCH/);
 const archive=JSON.parse(gunzipSync(readFileSync(new URL('../seed/iran-cpi-history.json.gz',import.meta.url)))),real=extendCpi(require('../seed/usd-models.json'));assert.equal(real.cpi[0].month,'1957-01');assert.ok(real.sources.at(-1).rebase.matchedMonths>=250);assert.equal(archive.rows[0].month,'1957-01');
});
test('SGE extension preserves known prices and premiums; only completed months with ten exact-date gold/FX observations qualify',()=>{
 const rows=Array.from({length:12},(_,i)=>({date:'2003-04-'+String(i+1).padStart(2,'0'),close:100})),data={gold:rows.slice(0,10).map(r=>[r.date,300]),series:{SGE_Au9999:[[rows[0].date,101]],DEXCHUS:rows.slice(0,10).map(r=>[r.date,8])},shanghaiPremium:{monthly:[],monthlyCoverage:[]}},archive={rows,retrievedAt:'fixture'},r=extendShanghai(data,archive,'2003-05-01');
 assert.equal(r.series.SGE_Au9999[0][1],101);assert.equal(r.shanghaiPremium.monthly.length,1);assert.equal(r.shanghaiPremium.daily.length,10);assert.equal(r.shanghaiPremium.monthlyCoverage[0].validSharedDays,10);assert.equal(extendShanghai(r,archive,'2003-05-01'),r);
 assert.equal(extendShanghai(data,archive,'2003-04-30').shanghaiPremium.monthly.length,0);assert.equal(extendShanghai({...data,gold:data.gold.slice(1)},archive,'2003-05-01').shanghaiPremium.monthly.length,0);
 const kept=extendShanghai({...data,shanghaiPremium:{monthly:[['2003-04',123]],monthlyCoverage:[]}},archive,'2003-05-01');assert.equal(kept.shanghaiPremium.monthly[0][1],123);assert.equal(data.series.SGE_Au9999.length,1);
});
test('USD unidentified all-zero inputs can contribute only exact zero; first unseen signal is unavailable and future outcomes never affect fitting',()=>{
 const {Engine,predict}=require('../engine/usd-models.cjs'),usd=Array.from({length:100},(_,i)=>({date:new Date(Date.UTC(1982,0,i+1)).toISOString().slice(0,10),close:100*Math.exp(i*.001)})),data={usd,aed:[],herat:[],cpi:[{month:'1981-10',value:100},{month:'1981-11',value:102}],sources:[],asOfDate:usd.at(-1).date},e=new Engine(data),origin=usd[80].date,fit=e.fitAt(origin);
 assert.deepEqual(fit.unidentifiedFeatures,['AEDgap','AEDchange','HeratGap','HeratChange']);assert.equal(fit.values.HeratGap,null);assert.ok(predict(e.origin(origin),5,fit).price>0);assert.equal(predict({...e.origin(origin),w0:.001},5,fit),null);assert.ok(fit.maxTrainingTarget<origin);
 const changed=structuredClone(data);for(const r of changed.usd)if(r.date>=origin)r.close*=9;assert.deepEqual(new Engine(changed).fitAt(origin),fit);assert.equal(e.fitAt(usd[20].date),null);
});
test('expanding square-root OLS matches independent least squares at earlier cutoffs and empirical bands retain exact prior samples',()=>{
 const {priorPrefixes,priorFit,leastSquares,errorPrefixes,quantile}=require('../engine/usd-models.cjs'),train=Array.from({length:160},(_,i)=>({x:[Math.sin(i*.17),i<90?0:Math.cos(i*.23)],y:Math.sin(i*.13)*.02,target:String(i).padStart(3,'0')})),prefixes=priorPrefixes(train,2);
 for(const n of [50,80,120,160]){const active=n<=90?[0]:[0,1],ref=leastSquares(train.slice(0,n).map(r=>active.map(j=>r.x[j])),train.slice(0,n).map(r=>r.y)),coef=priorFit(prefixes[n],['a','b']);for(const [i,j]of active.entries())assert.ok(Math.abs(coef[j]-ref[i])<1e-12);if(n<=90)assert.equal(coef[1],null);}
 const points=train.map((r,i)=>({date:r.target,error:Math.sin(i*.7)})),p=errorPrefixes(points);for(const n of [1,29,30,80,160]){const values=points.slice(0,n).map(r=>r.error);assert.equal(p.lower[n-1],quantile(values,.1));assert.equal(p.upper[n-1],quantile(values,.9));}
});
test('cached horizon weights preserve the original five-session recursion at every horizon',()=>{
 const {predict,spec,ids}=require('../engine/usd-models.cjs'),state={close:2950000,cpi:{u:.03},z0:.007,zprev:.008,w0:.001,wprev:.005};for(let h=0;h<=150;h++){const totals=Object.fromEntries(ids.map(id=>[id,0]));for(let s=0;s<h;s+=5){const part=Math.min(5,h-s)/5,z=s?spec.persistence.aed**s*state.z0:state.z0,zp=s?spec.persistence.aed**(s-1)*state.z0:state.zprev,w=s?spec.persistence.herat**s*state.w0:state.w0,wp=s?spec.persistence.herat**(s-1)*state.w0:state.wprev,v={CPI:state.cpi.u,AEDgap:z,AEDchange:z-zp,HeratGap:w,HeratChange:w-wp};for(const id of ids)totals[id]+=part*spec.coefficients[id]*v[id];}const p=predict(state,h,spec.coefficients);for(const id of ids)assert.ok(Math.abs(p.contributions[id]-totals[id])<1e-14);}
});
