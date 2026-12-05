"""Collect public H.15 yields; no credentials, interpolation or historical refits."""
import csv, datetime, gzip, hashlib, io, json, pathlib, urllib.request
today=datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=3,minutes=30))).date().isoformat()
out={'schema':'model_history_tail_1','retrievedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'series':{},'sources':[]}
for key in ['DGS2','DGS10','DFII10','DTWEXBGS','VIXCLS']:
    url='https://fred.stlouisfed.org/graph/fredgraph.csv?id='+key+'&cosd=1998-01-01&coed='+today
    with urllib.request.urlopen(url,timeout=25) as response:
        raw=response.read(4_000_001)
    assert len(raw)<=4_000_000, 'SOURCE_TOO_LARGE'
    rows=[]
    for r in csv.DictReader(io.StringIO(raw.decode('utf-8-sig'))):
        day=r.get('observation_date',r.get('DATE'))
        if r[key] in ['', '.'] or not day or day>=today:
            continue
        datetime.date.fromisoformat(day)
        value=float(r[key]);assert (-20<value<100 if key in ['DGS2','DGS10','DFII10'] else 0<value<1000)
        rows.append([day,value])
    assert rows and rows[-1][0]>='2026-11-20', 'STALE_PUBLIC_SOURCE'
    out['series'][key]=rows
    out['sources'].append({'id':key,'source':'FRED / CBOE' if key=='VIXCLS' else 'FRED / Federal Reserve','sourceUrl':url,'unit':'percent' if key in ['DGS2','DGS10','DFII10'] else 'index','retrievedAt':out['retrievedAt'],'sha256':hashlib.sha256(raw).hexdigest(),'first':rows[0][0],'last':rows[-1][0],'observations':len(rows),'publicationAvailability':'current_retrieved_archive_not_original_vintage'})
    print(key,len(rows),rows[0][0],rows[-1][0],flush=True)
file=pathlib.Path(__file__).resolve().parents[1]/'seed/model-history-tail.json.gz'
file.write_bytes(gzip.compress(json.dumps(out,separators=(',',':'),allow_nan=False).encode(),mtime=0))
