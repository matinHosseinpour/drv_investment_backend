"""Import an explicitly provided public historical CSV, with a matching saved SHA.

No credentials or runtime database are read. Only pre-TGJU observations are used.
"""
import argparse, csv, gzip, hashlib, io, json, pathlib
from datetime import datetime, timezone

p=argparse.ArgumentParser()
p.add_argument('--csv',type=pathlib.Path,required=True)
p.add_argument('--provenance',type=pathlib.Path,required=True)
args=p.parse_args()
raw=args.csv.read_bytes()
evidence=json.loads(args.provenance.read_text())
digest=hashlib.sha256(raw).hexdigest()
assert digest==evidence['dollar']['sha256'], 'ARCHIVE_HASH_MISMATCH'
rows={}
conflicts=set()
for row in csv.DictReader(io.StringIO(raw.decode('utf-8-sig'))):
    day=row['تاریخ میلادی']
    datetime.strptime(day,'%Y-%m-%d')
    if not '1999-01-01'<=day<'2011-11-26':
        continue
    close=float(row['پایانی (ریال)'])/10
    assert 0<close<1e12, 'INVALID_SOURCE_PRICE'
    if day in rows and rows[day]['close']!=close:
        conflicts.add(day)
    rows[day]={'date':day,'close':close,'ohlcValid':False,'source':'BourseEye','sourceUrl':evidence['dollar']['sourceUrl'],'quality':'provider_reported_archived_close','publicationAvailability':'not_original_vintage'}
rows=[v for k,v in sorted(rows.items()) if k not in conflicts]
file=pathlib.Path(__file__).resolve().parents[1]/'seed/iran-market-history.json.gz'
document=json.loads(gzip.decompress(file.read_bytes()))
document['assets']['usd_pre2011']={'id':'usd_pre2011','rows':rows,'source':'BourseEye','sourceUrls':[evidence['dollar']['sourceUrl']],'sourceUnit':'IRR','unit':'IRT','divisor':10,'rawSha256':digest,'retrievedAt':evidence['retrievedAt'],'liveCheckStatus':'HTTP_403_archived_copy_preserved','checkedAt':datetime.now(timezone.utc).isoformat(),'excludedConflictingDates':sorted(conflicts),'method':'Archived public CSV explicit report dates and prices. Repeated provider closes preserved, not independently interpolated or audited. Close-only; no generated USD candles.','coverage':{'first':rows[0]['date'],'last':rows[-1]['date'],'observations':len(rows),'requestedStart':'2000-01-01','warmupStart':'1999-01-01'}}
file.write_bytes(gzip.compress(json.dumps(document,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode(),mtime=0))
print(json.dumps(document['assets']['usd_pre2011']['coverage']))
