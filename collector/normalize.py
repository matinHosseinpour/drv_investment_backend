#!/usr/bin/env python3
"""Normalize public source observations; preserve missingness and immutable snapshots."""
from pathlib import Path
import argparse,calendar,copy,csv,datetime as dt,html,io,json,math,re,zipfile,xml.etree.ElementTree as ET
from zoneinfo import ZoneInfo
p=argparse.ArgumentParser();p.add_argument('--base',required=True);p.add_argument('--dir',required=True);p.add_argument('--out',required=True);a=p.parse_args();raw=Path(a.dir);data=copy.deepcopy(json.loads(Path(a.base).read_text()));manifest=json.loads((raw/'manifest.json').read_text());asof=manifest['asOfDate'];sources=[];revisions=[]
def xlsx_rows(file):
 ns={'m':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
 with zipfile.ZipFile(file) as z:
  strings=[]
  if 'xl/sharedStrings.xml'in z.namelist():
   strings=[''.join(t.text or '' for t in s.findall('.//m:t',ns)) for s in ET.fromstring(z.read('xl/sharedStrings.xml')).findall('m:si',ns)]
  for f in [n for n in z.namelist() if re.fullmatch(r'xl/worksheets/sheet\d+\.xml',n)]:
   for row in ET.fromstring(z.read(f)).findall('.//m:sheetData/m:row',ns):
    out=[]
    for cell in row.findall('m:c',ns):
     index=0
     for c in re.match('[A-Z]+',cell.attrib['r'])[0]:index=index*26+ord(c)-64
     while len(out)<index:out.append(None)
     v=cell.find('m:v',ns);value=v.text if v is not None else None
     if cell.attrib.get('t')=='s':value=strings[int(value)] if value is not None else None
     elif cell.attrib.get('t')=='inlineStr':value=''.join(x.text or '' for x in cell.findall('.//m:t',ns))
     out[index-1]=value
    yield out

def merge(old,new,key):
 result=dict(old)
 for date,value in new:
  if value is None and result.get(date) is not None:continue
  if date in result and result[date]!=value:revisions.append({'series':key,'date':date,'before':result[date],'after':value})
  result[date]=value
 return sorted(result.items())
def num(x):
 value=float(str(x).replace(',',''))
 if not math.isfinite(value):raise ValueError('nonfinite source value')
 return value
def parse_fred(source):
 code=source['id'];monthly=code in ['USEPUINDXM','EXCHUS','EPUTRADE','MCOILWTICO','MTSDS133FMS','MTSR133FMS','CPIAUCNS'];rows=[]
 for r in csv.DictReader((raw/source['file']).read_text().splitlines()):
  date=r.get('observation_date') or r.get('DATE');value=r[code]
  dt.date.fromisoformat(date)
  if date>=asof or (monthly and date[:7]>=asof[:7]):continue
  rows.append([date[:7] if monthly else date,None if value in ['', '.', 'ND'] else num(value)])
 assert len(rows)>100
 data['series'][code]=merge(data['series'].get(code,[]),rows,code);return rows

def parse_source(s):
 id=s['id'];file=raw/s['file']
 if id in ['DGS2','DGS10','DFII10','DTWEXBGS','VIXCLS','DEXCHUS','USEPUINDXM','EXCHUS','EPUTRADE','MCOILWTICO','MTSDS133FMS','MTSR133FMS','CPIAUCNS']:return parse_fred(s)
 if id=='gold_intraday':
  text=file.read_text();match=re.search(re.escape('$("#ChartBlock-0")')+r'\.msHighcharts\(\{\s*chartData:\s*(\[\[.*?\]\])',text,re.S)
  if not match:raise ValueError('timestamped quote unavailable')
  points=json.loads(match.group(1));stamp,price=max(points,key=lambda r:r[0]);observed=dt.datetime.fromtimestamp(stamp/1000,dt.timezone.utc);retrieved=dt.datetime.fromisoformat(s['retrievedAtUTC'].replace('Z','+00:00'))
  assert observed<=retrieved+dt.timedelta(minutes=5)
  date=observed.astimezone(ZoneInfo('Asia/Tehran')).date().isoformat()
  if date==asof and isinstance(price,(int,float)) and price>0:data['provisionalQuotes']=[{'date':asof,'value':price,'status':'provisional','kind':'intraday','observedAtUTC':observed.isoformat(),'timezone':'Asia/Tehran','retrievedAtUTC':s['retrievedAtUTC'],'sourceUrl':s['url'],'useForTraining':False,'useForEvaluation':False}]
  return [[date,price]]
 if id=='gold':
  rows=[];flags=set(data['goldFlaggedDates']);technical={r[0]:r for r in data.get('v22Inputs',{}).get('goldOhlc',[])}
  for r in json.loads(file.read_text())['data']:
   date=r[6].replace('/','-');dt.date.fromisoformat(date)
   if date>=asof:continue
   op,lo,hi,close=map(num,r[:4]);assert close>0 and all(math.isfinite(v) for v in [op,lo,hi,close]);rows.append([date,close])
   if 0<lo<=op<=hi and lo<=close<=hi:
    flags.discard(date)
    if hi>lo and dt.date.fromisoformat(date).weekday()<5:technical[date]=[date,op,hi,lo,close]
    else:technical.pop(date,None)
   else:flags.add(date);technical.pop(date,None)
  data.setdefault('v22Inputs',{})['goldOhlc']=sorted(technical.values());assert rows;data['gold']=merge(data['gold'],rows,'gold');data['goldFlaggedDates']=sorted(flags);return rows
 if id=='silver':
  rows=[];col=None
  for r in xlsx_rows(file):
   if col is None:
    if 'Silver'in r and r.index('Silver')>10:col=r.index('Silver')
   elif len(r)>col and re.fullmatch(r'\d{4}M\d{2}',str(r[0])):
    period=str(r[0]).replace('M','-')
    if period>=asof[:7]:continue
    try:value=num(r[col])
    except (ValueError,TypeError):continue
    if value>0:rows.append([period,value])
  assert len(rows)>400;data['silverMonthly']=merge(data['silverMonthly'],rows,'Silver');return rows
 if id=='gld':
  rows=[];columns=None
  for r in xlsx_rows(file):
   if columns is None:
    lower=[str(v or '').lower().replace('\n',' ').strip() for v in r];oi=next((i for i,v in enumerate(lower) if 'total'in v and ('ounces'in v or 'oz'in v)),None);si=next((i for i,v in enumerate(lower) if ('ounce'in v or 'oz'in v) and 'share'in v and 'basket' not in v),None);di=next((i for i,v in enumerate(lower) if v=='date'),None)
    if None not in [oi,si,di]:columns=di,oi,si
   else:
    di,oi,si=columns
    if len(r)<=max(columns) or any(r[i] is None for i in columns):continue
    try:
     try:date=(dt.datetime(1899,12,30)+dt.timedelta(days=float(r[di]))).date().isoformat()
     except ValueError:
      date=None
      for f in ['%Y-%m-%d','%d-%b-%Y','%d-%b-%y','%m/%d/%Y','%d/%m/%Y']:
       try:date=dt.datetime.strptime(str(r[di]),f).date().isoformat();break
       except ValueError:pass
     x,y=num(r[oi]),num(r[si])
     if date and date<asof and x>0 and y>0:rows.append([date,x/y,x,y])
    except (ValueError,TypeError,OverflowError):continue
  assert len(rows)>1000;old={r[0]:r for r in data['gld']};old.update({r[0]:r for r in rows});data['gld']=sorted(old.values());return [[r[0],r[1]] for r in rows]
 if id=='gpr':
  import xlrd
  wb=xlrd.open_workbook(str(file));sheet=wb.sheet_by_index(0);head=sheet.row_values(0);di=head.index('month');vi=head.index('GPR');rows=[]
  for i in range(1,sheet.nrows):
   date=xlrd.xldate_as_datetime(sheet.cell_value(i,di),wb.datemode).strftime('%Y-%m');value=sheet.cell_value(i,vi)
   if date<asof[:7] and isinstance(value,(int,float)) and value>0:rows.append([date,value])
  assert len(rows)>300;data['series']['GPR']=merge(data['series'].get('GPR',[]),rows,'GPR');return rows
 if id=='sge':
  rows=[]
  for r in json.loads(file.read_text())['time']:
   date=r[0];dt.date.fromisoformat(date);value=r[2]
   if date<asof and isinstance(value,(int,float)) and value>0:rows.append([date,value])
  assert len(rows)>100;data['series']['SGE_Au9999']=merge(data['series'].get('SGE_Au9999',[]),rows,'SGE_Au9999');return rows
 if id=='cot':
  old={r['reportDate']:r for r in data['v20Inputs']['cot']};rows=[]
  if s.get('format')=='cftc_legacy_futures_only_csv':
   native=[]
   for row in csv.reader(file.read_text().splitlines()):
    if len(row)>10 and row[3].strip()=='088691':native.append({'cftc_contract_market_code':'088691','report_date_as_yyyy_mm_dd':row[2].strip(),'open_interest_all':row[7].strip(),'noncomm_positions_long_all':row[8].strip(),'noncomm_positions_short_all':row[9].strip()})
   for extra in s.get('catchupFiles',[]):
    with zipfile.ZipFile(raw/extra['file']) as z:
     for name in z.namelist():
      if not name.lower().endswith('.txt'):continue
      assert z.getinfo(name).file_size<50000000
      for r in csv.DictReader(io.StringIO(z.read(name).decode('utf-8-sig'))):
       if r['CFTC Contract Market Code'].strip()=='088691':native.append({'cftc_contract_market_code':'088691','report_date_as_yyyy_mm_dd':r['As of Date in Form YYYY-MM-DD'].strip(),'open_interest_all':r['Open Interest (All)'].strip(),'noncomm_positions_long_all':r['Noncommercial Positions-Long (All)'].strip(),'noncomm_positions_short_all':r['Noncommercial Positions-Short (All)'].strip()})
  else:native=json.loads(file.read_text())
  for r in native:
   assert r['cftc_contract_market_code']=='088691';date=r['report_date_as_yyyy_mm_dd'][:10];interest=int(r['open_interest_all']);long=int(r['noncomm_positions_long_all']);short=int(r['noncomm_positions_short_all']);assert interest>0 and long>=0 and short>=0
   if date>=asof:continue
   prior=old.get(date);available=prior['availableDate'] if prior else asof
   record={**(prior or {}),'reportDate':date,'availableDate':available,'availableAtUTC':prior.get('availableAtUTC') if prior else s['retrievedAtUTC'],'publicationBasis':prior.get('publicationBasis') if prior else 'first_seen_at_ingestion','publicationTimeAssumption':prior.get('publicationTimeAssumption') if prior else 'Conservative first-seen retrieval timestamp; no backdating to report Tuesday.','openInterest':interest,'nonCommercialLong':long,'nonCommercialShort':short,'value':100*(long-short)/interest}
   old[date]=record;rows.append([date,record['value']])
  assert len(rows)>0;data['v20Inputs']['cot']=sorted(old.values(),key=lambda r:(r['availableDate'],r['reportDate']));return rows
 if id=='cpi':
  old={r['period']:r for r in data['v20Inputs']['cpiFirstRelease']};rows=[]
  with zipfile.ZipFile(file) as z:
   names=[n for n in z.namelist() if n.lower().endswith('.csv')];assert len(names)==1
   for r in csv.DictReader(io.StringIO(z.read(names[0]).decode('utf-8-sig'))):
    date=r['period_start_date'];release=r['realtime_start_date'];v=r['CPIAUCNS'];assert release
    if date>=asof or release>asof:continue
    value=None if v in ['','.','NA'] else num(v);record={'period':date[:7],'value':value,'releaseDate':release,'firstRelease':True}
    # Keep an already archived FIRST release; never silently replace it with a revision.
    old.setdefault(date[:7],record);rows.append([date[:7],value])
  assert len(rows)>300;data['v20Inputs']['cpiFirstRelease']=sorted(old.values(),key=lambda r:r['period']);data['v20Inputs']['cpiMissingPeriods']=[r['period'] for r in old.values() if r['value'] is None];return rows
 raise ValueError('unknown source')

for source in manifest['sources']:
 status=dict(source)
 if source['status']=='downloaded':
  before=copy.deepcopy(data)
  try:
   rows=parse_source(source);valid=[r for r in rows if r[1] is not None];assert valid
   status.update(status='fresh',observations=len(rows),observedThrough=max(r[0] for r in valid),first=min(r[0] for r in valid))
  except Exception:
   data=before;status.update(status='failed',error='parse_invalid')
 sources.append(status)
required=[s for s in sources if not s.get('optional')];optional=[s for s in sources if s.get('optional')];success=sum(s['status']=='fresh' for s in required);available=sum(s['status'] in ('fresh','cached') for s in required)
if not available:print(json.dumps({'type':'error','error':'all_sources_unavailable'}));raise SystemExit(2)
# Exclude all unfinished current-day quotes even when the vendor labels them close.
data['gold']=[r for r in data['gold'] if r[0]<asof];data['provisionalQuotes']=[q for q in data.get('provisionalQuotes',[]) if q['date']==asof]
data['asOfDate']=asof;data['referenceDate']=asof;data['refreshedAtUTC']=manifest['retrievedAtUTC']
gold=dict(data['gold']);fx=dict(data['series']['DEXCHUS']);groups={};daily=[]
for date,value in data['series']['SGE_Au9999']:
 if date[:7]>=asof[:7] or date[:7]<data['shanghaiPremium']['firstFullMonth']:continue
 world=gold.get(date);rate=fx.get(date)
 if world and rate and world>0 and rate>0 and value>0:
  usd=31.1034768*value/rate;premium=100*math.log(usd/world);daily.append([date,value,rate,world,usd,premium]);groups.setdefault(date[:7],[]).append(premium)
monthly=[[m,sum(values)/len(values)] for m,values in sorted(groups.items())];data['shanghaiPremium'].update(daily=daily,monthly=monthly,lastCompleteMonth=monthly[-1][0],monthlyCoverage=[{'period':m,'value':v,'validSharedDays':len(groups[m])} for m,v in monthly])
all_series={**data['series'],'gold_ohlc_daily':[[r[0],r[4]] for r in data.get('v22Inputs',{}).get('goldOhlc',[])],'gold':data['gold'],'gld':[[r[0],r[1]] for r in data['gld']],'silver_monthly':data['silverMonthly'],'shanghai_premium_monthly':monthly,'CPIAUCNS_first_release':[[r['period'],r['value']] for r in data['v20Inputs']['cpiFirstRelease']],'COT_Gold_088691':[[r['reportDate'],r['value']] for r in data['v20Inputs']['cot']]}
for key,rows in all_series.items():
 valid=[r for r in rows if r[1] is not None];data['coverage'][key]={'rows':len(rows),'first':min(r[0] for r in valid) if valid else None,'last':max(r[0] for r in valid) if valid else None}
previous={s['id']:s for s in data.get('live',{}).get('sources',[])+data.get('live',{}).get('optionalSources',[])}
for source in sources:
 key={'silver':'silver_monthly','gpr':'GPR','sge':'SGE_Au9999','cot':'COT_Gold_088691','cpi':'CPIAUCNS_first_release'}.get(source['id'],source['id']);coverage=data['coverage'].get(key,{})
 source.setdefault('observedThrough',coverage.get('last'));source.setdefault('observations',coverage.get('rows'))
 source['lastSuccessfulAtUTC']=source['retrievedAtUTC'] if source['status']=='fresh' else source.get('lastSuccessfulAtUTC') or previous.get(source['id'],{}).get('lastSuccessfulAtUTC')
health={'asOfDate':asof,'retrievedAtUTC':manifest['retrievedAtUTC'],'status':'complete' if available==len(required) else 'partial','successfulSources':success,'availableSources':available,'cachedSources':sum(s['status']=='cached' for s in required),'totalSources':len(required),'sources':required,'optionalSources':optional,'calendar':{'status':'fixed_research_calendar','knownThrough':data['festivals']['knownThrough'],'message':'Dates in the supplied research document; unknown future festivals are not fabricated.'},'revisionCount':len(revisions),'revisions':revisions[:1000]}
data['live']=health;data['sources']=[s for s in data['sources'] if s.get('role')!='live_refresh']+[dict(s,role='live_refresh',file='raw/'+raw.name+'/'+s['file']) for s in sources if s['status']=='fresh']
Path(a.out).write_text(json.dumps(data,ensure_ascii=False,allow_nan=False));(raw/'health.json').write_text(json.dumps(health,ensure_ascii=False,indent=2));print(json.dumps({'type':'normalized','successfulSources':success,'totalSources':len(required),'status':health['status']}))
