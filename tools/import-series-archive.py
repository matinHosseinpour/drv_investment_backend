"""Package the collected, named time series without changing their values or dates.

Run with --source-dir pointing at the existing html/data research archive.
Only the explicit public research files below are read; no runtime DB or secrets.
"""
import argparse
import gzip
import hashlib
import json
import pathlib
import re

parser = argparse.ArgumentParser()
parser.add_argument('--source-dir', type=pathlib.Path, required=True)
args = parser.parse_args()
destination = pathlib.Path(__file__).resolve().parents[1] / 'seed'
entries, payloads, inputs = [], {}, []
units = {'percent': '%', 'percentage_points': 'واحد درصد', 'tonnes': 'تن',
         'usd_per_troy_ounce': 'دلار / اونس تروا', 'usd_per_barrel': 'دلار / بشکه',
         'usd_per_metric_tonne': 'دلار / تن متریک', 'toman_per_usd': 'تومان / دلار',
         'billion_toman': 'میلیارد تومان', 'toman_per_gram': 'تومان / گرم', 'event': 'رویداد', 'contracts': 'قرارداد',
         'rebased_index_100': 'شاخص؛ پایه 100', 'dimensionless_ratio': 'نسبت'}

def read(name):
    file = args.source_dir / name
    raw = file.read_bytes()
    inputs.append({'file': name, 'sha256': hashlib.sha256(raw).hexdigest()})
    return json.loads(raw)

def valid_date(value):
    return isinstance(value, str) and bool(re.fullmatch(r'\d{4}-\d{2}-\d{2}', value))

def add(key, obj, parent=None, *, name=None, group='آرشیو پژوهش', file=None, path=None, points=None):
    parent = parent or {}
    source = {**parent, **obj}
    key = 'data.' + re.sub(r'[^a-zA-Z0-9_.-]', '_', key)
    assert key not in payloads, key
    rows = points if points is not None else obj.get('observations', obj.get('prices', obj.get('rows', [])))
    values = {}
    for row in rows:
        date, value = (row[:2] if isinstance(row, list) else (row.get('date'), row.get('value', row.get('close'))))
        if not valid_date(date):
            continue
        assert value is None or isinstance(value, (int, float)), (key, date)
        assert date not in values or values[date] == value, ('conflicting observation', key, date)
        values[date] = value
    points = sorted(values.items())
    events = [e for e in obj.get('events', []) if valid_date(e.get('date', e.get('startDate')))]
    finite = [r for r in points if r[1] is not None]
    raw_unit = source.get('unit', 'مقدار منبع')
    entry = {'id': key, 'name': name or source.get('nameFa') or source.get('name') or source.get('label') or key,
             'group': group, 'kind': 'archive', 'permissionResource': 'datasets', 'permission': 'datasets.chart.read',
             'unit': units.get(raw_unit, raw_unit), 'sourceUnit': raw_unit,
             'frequency': source.get('nativeFrequency', source.get('frequency', 'native')),
             'sourceName': source.get('sourceName', source.get('originalSource', 'آرشیو پژوهش')),
             'sourceUrl': source.get('sourceUrl'), 'description': source.get('descriptionFa', ''),
             'dateBasis': source.get('dateBasisFa', source.get('dateBasis', 'source_observation_date_not_release_date')),
             'retrievedAt': source.get('retrievedAt', source.get('builtAt')),
             'coverageNote': source.get('coverageNoteFa', ''), 'coverageStatus': source.get('coverageStatus'),
             'observations': len(finite), 'missing': len(points) - len(finite), 'eventCount': len(events),
             'firstDate': finite[0][0] if finite else None, 'lastDate': finite[-1][0] if finite else None,
             'dataKind': 'numeric' if finite else 'events' if events else 'unavailable',
             'status': 'archive' if finite or events else 'unavailable',
             'archiveFile': file, 'archivePath': path,
             'contentSha256': hashlib.sha256(json.dumps(points, separators=(',', ':')).encode()).hexdigest()}
    entries.append(entry)
    payloads[key] = {'points': points, 'events': events}
    # Release dates, assumed availability and source-period fields remain available.
    if obj.get('rows') and isinstance(obj['rows'][0], dict):
        payloads[key]['observationMetadata'] = obj['rows']

file = 'gold-drivers-all.json'
gold = read(file)
for index, factor in enumerate(gold['factors']):
    base = 'gold.' + factor['id']
    add(base, factor, group='عوامل طلا', file=file, path=f'factors/{index}')
    for variant, data in factor.get('variants', {}).items():
        add(base + '.' + variant, data, factor,
            name=factor['name'] + ' · ' + (data.get('label') or data.get('shortName') or variant),
            group='عوامل طلا', file=file, path=f'factors/{index}/variants/{variant}')

file = 'us-rate-drivers.json'
rates = read(file)
for index, indicator in enumerate(rates['indicators']):
    add('rates.' + indicator['id'], indicator, group='عوامل نرخ بهره', file=file, path=f'indicators/{index}')
for key, data in rates['sourceSeries'].items():
    add('source.' + key, data, group='سری‌های منبع اقتصاد', file=file, path='sourceSeries/' + key)
for key, data in rates['targets'].items():
    add('rates.target.' + key, data, group='نرخ هدف و مؤثر', file=file, path='targets/' + key,
        points=[[e['date'], e['midpoint']] for e in data['events']] if key == 'policy' else None)

file = 'us-macro.json'
for key, data in read(file)['series'].items():
    add('macro.' + key, data, group='اقتصاد کلان', file=file, path='series/' + key)
file = 'market-prices.json'
for key, data in read(file).items():
    add('market.' + key, data, group='آرشیو قیمت بازار', file=file, path=key)
file = 'gold-tree-native-10y.json'
domestic = read(file)['marketPrices']['gold18k']
add('market.gold18k', domestic, name='طلای 18 عیار؛ آرشیو تاریخی', group='آرشیو قیمت بازار', file=file, path='marketPrices/gold18k')
file = 'gold-silver-ratio.json'
ratio = read(file)
add('ratio.gold-silver', ratio, group='نسبت بازارها', file=file, path='series', points=ratio['series'])
file = 'gold-funds.json'
funds = read(file)
for index, fund in enumerate(funds['funds']):
    for metric, label in [('retail', 'جریان پول حقیقی'), ('subscription', 'صدور و ابطال')]:
        if metric in fund:
            add('fund.' + fund['id'] + '.' + metric, {**fund, 'unit': funds['unit']},
                name=fund['name'] + ' · ' + label, group='صندوق‌های طلا', file=file,
                path=f'funds/{index}/{metric}', points=fund[metric])

document = {'schema': 'collected_series_catalogue_1', 'policy': 'Immutable collected observations; no interpolation, zero filling, automatic refresh or point-in-time claim. Operational series use their own live adapters.',
            'sources': inputs, 'entries': entries}
(destination / 'series-catalogue.json').write_text(json.dumps(document, ensure_ascii=False, indent=2) + '\n')
with (destination / 'series-archive.json.gz').open('wb') as file:
    with gzip.GzipFile(fileobj=file, mode='wb', filename='', mtime=0) as zipped:
        zipped.write(json.dumps(payloads, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode())
print(json.dumps({'series': len(entries), 'observations': sum(e['observations'] for e in entries), 'events': sum(e['eventCount'] for e in entries), 'compressedBytes': (destination / 'series-archive.json.gz').stat().st_size}))
