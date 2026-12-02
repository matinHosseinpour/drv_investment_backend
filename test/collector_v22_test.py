#!/usr/bin/env python3
"""Verify V22 collection against archived, genuine provider responses."""
from pathlib import Path
import json,shutil,subprocess,tempfile
ROOT=Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='gold-v22-normalize-') as tmp:
 raw=Path(tmp);base=raw/'base.json';out=raw/'candidate.json'
 subprocess.run(['node','-e',"const fs=require('node:fs'),m=require('./engine/gold-v22.cjs');fs.writeFileSync(process.argv[1],JSON.stringify(m.upgrade(require('./seed/models.json'),require('./seed/v22-inputs.json'))))",str(base)],cwd=ROOT,check=True,capture_output=True)
 old=json.loads(base.read_text());sources=[]
 for id,name in [('gold','gold-ohlc-v22.json'),('CPIAUCNS','CPIAUCNS-revised-v22.csv')]:
  shutil.copy2(ROOT/'test/fixtures/archived'/name,raw/name);sources.append({'id':id,'file':name,'url':'https://example.test/archived-public-response','status':'downloaded','retrievedAtUTC':'2026-12-02T00:00:00+00:00'})
 (raw/'manifest.json').write_text(json.dumps({'asOfDate':'2026-12-02','retrievedAtUTC':'2026-12-02T00:00:00+00:00','sources':sources}))
 subprocess.run([str(ROOT/'.venv/bin/python'),str(ROOT/'collector/normalize.py'),'--base',str(base),'--dir',str(raw),'--out',str(out)],check=True,capture_output=True)
 data=json.loads(out.read_text());assert data['models'][0]['id']=='V22' and len(data['featureIds'])==25
 assert data['gold'][-1][0]=='2026-12-01';assert data['v22Inputs']['goldOhlc'][-1][0]=='2026-12-01'
 assert all(r[0]<'2026-12-02' and 0<r[3]<r[2] and r[3]<=r[1]<=r[2] and r[3]<=r[4]<=r[2] for r in data['v22Inputs']['goldOhlc'])
 assert len(data['series']['CPIAUCNS'])>300;assert data['series']['CPIAUCNS'][-1][0]=='2026-10'
 assert data['v20Inputs']['cpiFirstRelease']==old['v20Inputs']['cpiFirstRelease']
 assert data['coverage']['gold_ohlc_daily']['last']=='2026-12-01';assert data['live']['successfulSources']==2
print('PASS V22 genuine OHLC, revised CPI refresh, legacy first-release isolation and coverage')
