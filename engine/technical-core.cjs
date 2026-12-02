/* Portable, causal indicator core. Conventions and independent oracle: docs/indicators.md.
 * Vendored identically in backend/engine/technical-core.cjs. No prices or credentials. */
const VERSION='wilder-ohlcv-2026-12-03';
const finite=x=>typeof x==='number'&&Number.isFinite(x),empty=n=>Array(n).fill(null),mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
function sma(a,n){const out=empty(a.length);let q=[],sum=0;for(let i=0;i<a.length;i++){if(!finite(a[i])){q=[];sum=0;continue;}q.push(a[i]);sum+=a[i];if(q.length>n)sum-=q.shift();if(q.length===n)out[i]=sum/n;}return out;}
function ema(a,n){const out=empty(a.length),alpha=2/(n+1);let seed=[],last=null;for(let i=0;i<a.length;i++){if(!finite(a[i])){seed=[];last=null;continue;}if(last===null){seed.push(a[i]);if(seed.length===n)last=mean(seed);}else last+=alpha*(a[i]-last);if(last!==null)out[i]=last;}return out;}
function rma(a,n){const out=empty(a.length);let seed=[],last=null;for(let i=0;i<a.length;i++){if(!finite(a[i])){seed=[];last=null;continue;}if(last===null){seed.push(a[i]);if(seed.length===n)last=mean(seed);}else last=(last*(n-1)+a[i])/n;if(last!==null)out[i]=last;}return out;}
function wma(a,n){const out=empty(a.length);for(let i=n-1;i<a.length;i++){const w=a.slice(i-n+1,i+1);if(w.every(finite))out[i]=w.reduce((s,v,j)=>s+v*(j+1),0)/(n*(n+1)/2);}return out;}
function deviation(a,n){return sma(a,n).map((m,i)=>m===null?null:Math.sqrt(a.slice(i-n+1,i+1).reduce((s,v)=>s+(v-m)**2,0)/n));}
const combine=(a,b,fn)=>a.map((v,i)=>finite(v)&&finite(b[i])?fn(v,b[i]):null);
function changes(a){return a.map((v,i)=>i&&finite(v)&&finite(a[i-1])?v-a[i-1]:null);}
function rsi(a,n){const d=changes(a),up=rma(d.map(v=>finite(v)?Math.max(v,0):null),n),down=rma(d.map(v=>finite(v)?Math.max(-v,0):null),n);return combine(up,down,(u,d)=>u+d===0?50:100*u/(u+d));}
function candle(r){return r&&[r.open,r.high,r.low,r.close].every(finite)&&r.low<=Math.min(r.open,r.close)&&r.high>=Math.max(r.open,r.close)&&r.high>=r.low&&r.ohlcValid!==false;}
function rolling(a,n,fn){return a.map((_,i)=>{if(i<n-1)return null;const w=a.slice(i-n+1,i+1);return w.every(finite)?fn(w):null;});}
function hlMid(rows,n){const hi=rows.map(r=>candle(r)?r.high:null),lo=rows.map(r=>candle(r)?r.low:null);return combine(rolling(hi,n,w=>Math.max(...w)),rolling(lo,n,w=>Math.min(...w)),(h,l)=>(h+l)/2);}
function trueRanges(rows){return rows.map((r,i)=>i&&candle(r)&&finite(rows[i-1]?.close)?Math.max(r.high-r.low,Math.abs(r.high-rows[i-1].close),Math.abs(r.low-rows[i-1].close)):null);}
function directional(rows,n){const tr=trueRanges(rows),plus=empty(rows.length),minus=empty(rows.length),dx=empty(rows.length);let st=0,sp=0,sm=0,count=0;
 for(let i=1;i<rows.length;i++){if(!candle(rows[i])||!candle(rows[i-1])){st=sp=sm=count=0;continue;}const up=rows[i].high-rows[i-1].high,down=rows[i-1].low-rows[i].low,p=up>down&&up>0?up:0,m=down>up&&down>0?down:0;if(count<n-1){st+=tr[i];sp+=p;sm+=m;count++;continue;}st=st-st/n+tr[i];sp=sp-sp/n+p;sm=sm-sm/n+m;plus[i]=st===0?0:100*sp/st;minus[i]=st===0?0:100*sm/st;dx[i]=plus[i]+minus[i]===0?0:100*Math.abs(plus[i]-minus[i])/(plus[i]+minus[i]);}
 return {plus,minus,adx:rma(dx,n)};
}
function calculate(a,c,rows=[]){const n=c.period,one=(values,name='',extra={})=>[{values,name,...extra}],e1=()=>ema(a,n),pct={unit:'٪'},tp=rows.map(r=>candle(r)?(r.high+r.low+r.close)/3:null),vol=rows.map(r=>finite(r.volume)&&r.volume>=0?r.volume:null);
 switch(c.type){
 case 'sma':return one(sma(a,n));case 'ema':return one(e1());case 'wma':return one(wma(a,n));
 case 'dema':{const e=e1(),e2=ema(e,n);return one(combine(e,e2,(x,y)=>2*x-y));}
 case 'tema':{const e=e1(),e2=ema(e,n),e3=ema(e2,n);return one(e.map((v,i)=>finite(v)&&finite(e2[i])&&finite(e3[i])?3*v-3*e2[i]+e3[i]:null));}
 case 'hma':{const full=wma(a,n),half=wma(a,Math.max(1,Math.floor(n/2)));return one(wma(combine(half,full,(x,y)=>2*x-y),Math.max(1,Math.floor(Math.sqrt(n)))));}
 case 'bb':{const mid=sma(a,n),sd=deviation(a,n);return [{values:mid,name:'میانی'},{values:combine(mid,sd,(x,y)=>x+c.multiplier*y),name:'بالا'},{values:combine(mid,sd,(x,y)=>x-c.multiplier*y),name:'پایین'}];}
 case 'envelope':{const mid=sma(a,n);return [{values:mid,name:'میانی'},{values:mid.map(v=>v===null?null:v*(1+c.multiplier/100)),name:'بالا'},{values:mid.map(v=>v===null?null:v*(1-c.multiplier/100)),name:'پایین'}];}
 case 'channel':return [{name:'بالاترین پایانی',values:rolling(a,n,w=>Math.max(...w))},{name:'پایین‌ترین پایانی',values:rolling(a,n,w=>Math.min(...w))}];
 case 'donchian':return [{name:'بالا',values:rolling(rows.map(r=>candle(r)?r.high:null),n,w=>Math.max(...w))},{name:'پایین',values:rolling(rows.map(r=>candle(r)?r.low:null),n,w=>Math.min(...w))}];
 case 'regression':return one(rolling(a,n,w=>{const mx=(n-1)/2,my=mean(w),slope=w.reduce((s,v,j)=>s+(j-mx)*(v-my),0)/(n*(n*n-1)/12);return my+slope*mx;}));
 case 'rsi':return one(rsi(a,n),'RSI',{unit:'امتیاز',levels:[30,50,70],bounded:true});
 case 'macd':case 'ppo':{const slow=ema(a,c.slow),offset=c.type==='macd'?c.slow-c.fast:0,fast=[...empty(offset),...ema(a.slice(offset),c.fast)],line=combine(fast,slow,(x,y)=>c.type==='ppo'?(y===0?null:100*(x-y)/y):x-y),signal=ema(line,c.signal),show=c.type==='macd'?line.map((v,i)=>finite(signal[i])?v:null):line;return [{values:show,name:c.type.toUpperCase(),levels:[0],unit:c.type==='ppo'?'٪':undefined},{values:signal,name:'سیگنال',pattern:'dashed',unit:c.type==='ppo'?'٪':undefined},{values:combine(line,signal,(x,y)=>x-y),name:'هیستوگرام',histogram:true,unit:c.type==='ppo'?'٪':undefined}];}
 case 'roc':return one(a.map((v,i)=>i<n||!finite(v)||!finite(a[i-n])||a[i-n]===0?null:100*(v/a[i-n]-1)),'',{...pct,levels:[0]});
 case 'momentum':return one(a.map((v,i)=>i<n||!finite(v)||!finite(a[i-n])?null:v-a[i-n]),'',{levels:[0]});
 case 'trix':{const e3=ema(ema(e1(),n),n);return one(e3.map((v,i)=>!finite(v)||!finite(e3[i-1])||e3[i-1]===0?null:100*(v/e3[i-1]-1)),'',{...pct,levels:[0]});}
 case 'stddev':return one(deviation(a,n));
 case 'volatility':{const d=a.map((v,i)=>i&&v>0&&a[i-1]>0?Math.log(v/a[i-1]):null);return one(deviation(d,n).map(v=>v===null?null:v*Math.sqrt(c.annualization||252)*100),'',{...pct});}
 case 'zscore':{const m=sma(a,n),sd=deviation(a,n);return one(a.map((v,i)=>!finite(m[i])||!finite(sd[i])||sd[i]===0?null:(v-m[i])/sd[i]),'',{levels:[-2,0,2]});}
 case 'cmo':{const d=changes(a),u=rma(d.map(v=>finite(v)?Math.max(0,v):null),n),l=rma(d.map(v=>finite(v)?Math.max(0,-v):null),n);return one(combine(u,l,(x,y)=>x+y===0?0:100*(x-y)/(x+y)),'',{...pct,levels:[-50,0,50]});}
 case 'stochrsi':{const rs=rsi(a,n),raw=rs.map((v,i)=>{if(i<c.slow-1)return null;const w=rs.slice(i-c.slow+1,i+1);if(!w.every(finite))return null;const lo=Math.min(...w),hi=Math.max(...w);return hi===lo?0:100*(v-lo)/(hi-lo);}),k=sma(raw,c.fast);return [{values:k,name:'K',unit:'امتیاز',levels:[20,80],bounded:true},{values:sma(k,c.signal),name:'D',pattern:'dashed',unit:'امتیاز',bounded:true}];}
 case 'tsi':{const d=changes(a),num=ema(ema(d,c.slow),c.fast),den=ema(ema(d.map(v=>finite(v)?Math.abs(v):null),c.slow),c.fast),line=combine(num,den,(x,y)=>y===0?0:100*x/y);return [{values:line,name:'TSI',levels:[0],unit:'٪'},{values:ema(line,c.signal),name:'سیگنال',pattern:'dashed',unit:'٪'}];}
 case 'atr':return one(rma(trueRanges(rows),n),'ATR');
 case 'adx':{const d=directional(rows,n);return [{values:d.adx,name:'ADX',levels:[20,25],unit:'امتیاز'},{values:d.plus,name:'+DI',unit:'امتیاز'},{values:d.minus,name:'−DI',unit:'امتیاز'}];}
 case 'cci':{const avg=sma(tp,n);return one(tp.map((v,i)=>{if(!finite(avg[i]))return null;const dev=mean(tp.slice(i-n+1,i+1).map(x=>Math.abs(x-avg[i])));return dev===0?0:(v-avg[i])/(.015*dev);}),'CCI',{levels:[-100,0,100],unit:'امتیاز'});}
 case 'stochastic':case 'williams':{const high=rolling(rows.map(r=>candle(r)?r.high:null),n,w=>Math.max(...w)),low=rolling(rows.map(r=>candle(r)?r.low:null),n,w=>Math.min(...w)),raw=a.map((v,i)=>!finite(high[i])||!finite(low[i])?null:high[i]===low[i]?0:100*(v-low[i])/(high[i]-low[i]));if(c.type==='williams')return one(raw.map((v,i)=>v===null?null:high[i]===low[i]?0:v-100),'Williams %R',{levels:[-80,-20],unit:'امتیاز'});const k=sma(raw,c.fast),d=sma(k,c.signal);return [{values:k.map((v,i)=>finite(d[i])?v:null),name:'K',levels:[20,80],bounded:true,unit:'امتیاز'},{values:d,name:'D',bounded:true,unit:'امتیاز'}];}
 case 'ichimoku':{const tenkan=hlMid(rows,c.tenkan||9),kijun=hlMid(rows,c.kijun||26),a=combine(tenkan,kijun,(x,y)=>(x+y)/2);return [{values:tenkan,name:'تنکان‌سن'},{values:kijun,name:'کیجون‌سن'},{values:a,name:'سنکو A',shift:c.displacement||26,cloud:'a'},{values:hlMid(rows,c.senkou||52),name:'سنکو B',shift:c.displacement||26,cloud:'b'},{values:rows.map(r=>finite(r.close)?r.close:null),name:'چیکو',shift:-(c.displacement||26),lagging:true}];}
 case 'obv':{let last=null;const values=a.map((v,i)=>{if(!finite(v)||!finite(vol[i])){last=null;return null;}if(last===null)last=vol[i];else if(finite(a[i-1]))last+=v>a[i-1]?vol[i]:v<a[i-1]?-vol[i]:0;return last;});return one(values,'OBV',{unit:'حجم'});}
 case 'vwma':{const numerator=sma(combine(a,vol,(x,y)=>x*y),n),den=sma(vol,n);return one(combine(numerator,den,(x,y)=>y===0?null:x/y),'VWMA');}
 case 'mfi':{const positive=empty(rows.length),negative=empty(rows.length);for(let i=1;i<rows.length;i++){if(!finite(tp[i])||!finite(tp[i-1])||!finite(vol[i]))continue;positive[i]=tp[i]>tp[i-1]?tp[i]*vol[i]:0;negative[i]=tp[i]<tp[i-1]?tp[i]*vol[i]:0;}return one(combine(sma(positive,n),sma(negative,n),(x,y)=>x+y===0?0:100*x/(x+y)),'MFI',{bounded:true,levels:[20,80],unit:'امتیاز'});}
 case 'cmf':{const money=rows.map((r,i)=>!candle(r)||!finite(vol[i])?null:r.high===r.low?0:((2*r.close-r.high-r.low)/(r.high-r.low))*vol[i]);return one(combine(sma(money,n),sma(vol,n),(x,y)=>y===0?null:x/y),'CMF',{levels:[0],unit:'نسبت'});}
 case 'vwap':{let session=null,total=0,volume=0,broken=false;return one(rows.map((r,i)=>{const day=String(r.time||r.date||'').slice(0,10);if(day!==session){session=day;total=volume=0;broken=false;}if(!finite(tp[i])||!finite(vol[i]))broken=true;if(broken)return null;total+=tp[i]*vol[i];volume+=vol[i];return volume?total/volume:null;}),'VWAP نشست');}
 default:return [];
 }
}
module.exports={VERSION,sma,ema,rma,wma,deviation,rsi,calculate,candle,hlMid,directional,trueRanges};
