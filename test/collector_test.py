#!/usr/bin/env python3
"""Exercise normalization with actual archived responses, not fabricated prices."""
from pathlib import Path
import hashlib,json,shutil,subprocess,tempfile
ROOT=Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='gold-normalize-') as tmp:
 raw=Path(tmp);seed=ROOT/'seed/models.json';base=json.loads(seed.read_text());archive=ROOT/'test/fixtures/archived'
 sources=[]
 for id,name in [('cot','cot-gold.json'),('cpi','CPIAUCNS-initial-release.zip'),('MTSDS133FMS','MTSDS133FMS.csv'),('MTSR133FMS','MTSR133FMS.csv')]:
  shutil.copy2(archive/name,raw/name);sources.append({'id':id,'file':name,'url':'https://example.test/fixture','status':'downloaded','retrievedAtUTC':'2026-12-01T00:00:00+00:00','sha256':hashlib.sha256((raw/name).read_bytes()).hexdigest()})
 shutil.copy2(ROOT/'test/fixtures/cftc-legacy-gold.txt',raw/'cot-live.txt')
 sources.append({'id':'cot','file':'cot-live.txt','url':'https://www.cftc.gov/dea/newcot/deafut.txt','format':'cftc_legacy_futures_only_csv','status':'downloaded','retrievedAtUTC':'2026-12-01T00:00:00+00:00'})
 sources.append({'id':'gold','file':'unavailable.json','url':'https://example.test/fixture','status':'failed','error':'download_unavailable','retrievedAtUTC':'2026-12-01T00:00:00+00:00'})
 (raw/'manifest.json').write_text(json.dumps({'asOfDate':'2026-12-01','retrievedAtUTC':'2026-12-01T00:00:00+00:00','sources':sources}))
 output=raw/'candidate.json';command=[str(ROOT/'.venv/bin/python'),str(ROOT/'collector/normalize.py'),'--base',str(seed),'--dir',str(raw),'--out',str(output)]
 subprocess.run(command,check=True,capture_output=True);data=json.loads(output.read_text())
 assert data['gold']==base['gold'];assert len(data['v20Inputs']['cot'])>=len(base['v20Inputs']['cot'])
 cpi={r['period']:r for r in data['v20Inputs']['cpiFirstRelease']};assert cpi['2025-10']['value'] is None
 assert data['asOfDate']=='2026-12-01';assert data['coefficientReferenceDate']=='2026-11-27'
 assert data['live']['status']=='partial';assert data['live']['successfulSources']==5
 cot=next(r for r in data['v20Inputs']['cot'] if r['reportDate']=='2026-11-24');assert cot['openInterest']==373563 and cot['nonCommercialLong']==202707 and cot['nonCommercialShort']==45358;assert cot['availableDate']=='2026-12-01' and cot['publicationBasis']=='first_seen_at_ingestion'
 assert all(r[0]<'2026-12-01' for r in data['gold']);assert all(r[0]<'2026-12' for r in data['shanghaiPremium']['monthly'])
 assert [m['id'] for m in data['models']]==[m['id'] for m in base['models']]
 # An all-failed pass must not create a replacement candidate.
 output.unlink();(raw/'manifest.json').write_text(json.dumps({'asOfDate':'2026-12-01','retrievedAtUTC':'2026-12-01T00:00:00+00:00','sources':[sources[-1]]}))
 failed=subprocess.run(command,capture_output=True);assert failed.returncode!=0 and not output.exists()
print('PASS archived public-source parsing, partial-source preservation, CPI initial-release missingness, calendar boundaries and all-failed publication refusal')
