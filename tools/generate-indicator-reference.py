#!/usr/bin/env python3
"""Generate synthetic oracle fixtures with verified TA-Lib, never market data.
Requires numpy and TA-Lib in a temporary environment. See docs/indicators.md.
"""
import argparse
import json,math,numpy as np,talib,pathlib
size=260;c=np.array([100+i*.13+7*math.sin(i/4)+2*math.cos(i/11) for i in range(size)],dtype=float);o=c+np.array([.4*math.cos(i) for i in range(size)]);h=np.maximum(o,c)+1+np.arange(size)%3*.2;l=np.minimum(o,c)-1-np.arange(size)%4*.1;v=np.array([1000+i%17*87 for i in range(size)],dtype=float)
functions={'sma':talib.SMA(c,14),'ema':talib.EMA(c,14),'wma':talib.WMA(c,14),'dema':talib.DEMA(c,14),'tema':talib.TEMA(c,14),'rsi':talib.RSI(c,14),'cmo':talib.CMO(c,14),'stddev':talib.STDDEV(c,14),'regression':talib.LINEARREG(c,14),'roc':talib.ROC(c,14),'momentum':talib.MOM(c,14),'trix':talib.TRIX(c,14),'atr':talib.ATR(h,l,c,14),'cci':talib.CCI(h,l,c,14),'williams':talib.WILLR(h,l,c,14),'mfi':talib.MFI(h,l,c,v,14),'obv':talib.OBV(c,v),'adx':(talib.ADX(h,l,c,14),talib.PLUS_DI(h,l,c,14),talib.MINUS_DI(h,l,c,14)),'macd':talib.MACD(c,12,26,9),'bb':tuple(reversed(talib.BBANDS(c,14,2,2,0))),'stochastic':talib.STOCH(h,l,c,14,3,0,3,0),'ppo':talib.PPO(c,12,26,1)}
def clean(a):return [float(x) if math.isfinite(x) else None for x in a]
outputs={k:[clean(s) for s in vals] if isinstance(vals,tuple) else [clean(vals)] for k,vals in functions.items()};outputs['bb']=[clean(x) for x in [talib.SMA(c,14),talib.BBANDS(c,14,2,2,0)[0],talib.BBANDS(c,14,2,2,0)[2]]]
data={'oracle':{'library':'TA-Lib','pythonVersion':talib.__version__,'coreVersion':str(talib.__ta_version__),'source':'https://github.com/TA-Lib/ta-lib','flatRSI':float(talib.RSI(np.ones(20),14)[-1])},'rows':[{'close':float(c[i]),'open':float(o[i]),'high':float(h[i]),'low':float(l[i]),'volume':float(v[i]),'ohlcValid':True} for i in range(size)],'outputs':outputs}
parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--out',type=pathlib.Path,default=pathlib.Path(__file__).resolve().parents[2]/'front/test/fixtures/ta-lib-reference.json');args=parser.parse_args();args.out.parent.mkdir(parents=True,exist_ok=True);args.out.write_text(json.dumps(data,separators=(',',':'))+'\n');print(data['oracle'])
