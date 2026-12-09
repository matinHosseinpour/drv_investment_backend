"""Read cached OOXML cells from a Codal gold-fund workbook without running formulas."""

import io
import json
import posixpath
import re
import sys
import zipfile
from decimal import Decimal, InvalidOperation
from xml.etree import ElementTree as ET

MAX_BYTES = 8 * 1024 * 1024
MAX_EXPANDED = 32 * 1024 * 1024
TRANSLATION = str.maketrans('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩يىك', '01234567890123456789ییک')
MONTHS = 'فروردین اردیبهشت خرداد تیر مرداد شهریور مهر آبان آذر دی بهمن اسفند'.split()
DATE = re.compile(r'(?<!\d)(1[34]\d{2})[/.-](\d{1,2})[/.-](\d{1,2})(?!\d)')
UNIT = re.compile(r'(میلیارد |میلیون |هزار )?ریال')
TOTAL = ('جمع', 'جمع کل', 'مجموع')


def clean(value):
    value = str(value or '').translate(TRANSLATION)
    value = re.sub(r'[\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069]', ' ', value)
    return ' '.join(value.split())


def section_date(value):
    match = DATE.search(clean(value))
    return '/'.join(part.zfill(2) for part in match.groups()) if match else None


def number(cell):
    if not cell or not cell['number']:
        return None
    try:
        result = Decimal(cell['value'])
    except InvalidOperation:
        return None
    if not result.is_finite() or result.adjusted() > 25 or result.adjusted() < -35 and result:
        return None
    return result


def rendered(number_value):
    return format(number_value, 'f') if number_value is not None else None


def source(sheet, cell):
    return {'sheet': sheet, 'cell': cell['address']} if cell else None


def unit_for(header, unit_cell, context):
    match = re.search(r'\(\s*' + UNIT.pattern + r'\s*\)\s*$', clean(header['value']))
    if match:
        evidence = header
    elif unit_cell:
        evidence = unit_cell
        match = UNIT.fullmatch(label(unit_cell))
    else:
        for evidence in context:
            match = re.search(r'(?:کلیه )?(?:ارقام|مبالغ) (?:درج شده )?(?:به|بر حسب) ' + UNIT.pattern, clean(evidence['value']))
            if match:
                break
        else:
            return None, None
    return {'هزار ': 1000, 'میلیون ': 1000000, 'میلیارد ': 1000000000, None: 1}[match.group(1)], evidence


def amount(sheet, header, cell, context, unit_cell):
    value = number(cell)
    scale, evidence = unit_for(header, unit_cell, context)
    return {'valueRial': rendered(value * scale) if value is not None and scale else None,
            'reportedValue': rendered(value), 'source': source(sheet, cell),
            'unitSource': source(sheet, evidence), 'rialMultiplier': scale}


def category(name, deposit):
    if re.search(r'(?:قرارداد\s*آتی|اختیار معامله|سواپ|اوراق مشتقه|اختیار (?:خرید|فروش))', name):
        return 'derivatives'
    if deposit or re.match(r'^سپرده بانکی(?:\s|$)', name):
        return 'bank_deposits'
    if re.match(r'^(?:وجه نقد|موجودی نقد|مانده وجه نقد)(?:\s|$)', name):
        return 'cash'
    if re.match(r'^(?:واحد(?:های)? سرمایه گذاری (?:در )?صندوق|صندوق سرمایه گذاری)', name):
        return 'fund_units'
    commodity = re.sub(r'^CD1G[A-Z0-9]{6}\s+', '', name.lstrip('"« '), flags=re.I)
    commodity = re.sub(r'^گواهی (?:سپرده (?:کالایی |پیوسته )*)?', '', commodity)
    if re.match(r'^(?:(?:تمام )?سکه (?:طلا|بهار آزادی)\b|تمام سکه طرح جدید(?=$|[\s\d]))', commodity):
        return 'gold_coin'
    if re.match(r'^شمش طلا\b', commodity):
        return 'gold_bar'
    if re.search(r'شمش نقره|سلف استاندارد|تسهیلات مسکن|میلگرد|اوراق خزانه', name):
        return 'other'
    return 'unclassified'


def workbook(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        entries = archive.infolist()
        if (len(entries) > 400 or sum(x.file_size for x in entries) > MAX_EXPANDED
                or len({x.filename for x in entries}) != len(entries)):
            raise ValueError('WORKBOOK_LIMIT')

        def xml(path):
            data = archive.read(path)
            if re.search(rb'<!DOCTYPE|<!ENTITY', data, re.I):
                raise ValueError('UNSUPPORTED_XML')
            return ET.fromstring(data)

        shared = []
        if 'xl/sharedStrings.xml' in archive.namelist():
            shared = [''.join(t.text or '' for t in s.iterfind('.//{*}t')) for s in xml('xl/sharedStrings.xml')]
        styles = []
        percent_ids = {'9', '10'}
        if 'xl/styles.xml' in archive.namelist():
            style = xml('xl/styles.xml')
            for fmt in style.findall('.//{*}numFmt'):
                if '%' in re.sub(r'"[^"]*"|\\.', '', fmt.get('formatCode', '')):
                    percent_ids.add(fmt.get('numFmtId'))
            styles = [f.get('numFmtId') in percent_ids for f in style.findall('./{*}cellXfs/{*}xf')]
        relations = {r.get('Id'): r.get('Target') for r in xml('xl/_rels/workbook.xml.rels')
                     if r.get('Type', '').endswith('/worksheet') and r.get('TargetMode') != 'External'}
        for sheet in xml('xl/workbook.xml').findall('.//{*}sheet'):
            if sheet.get('state', 'visible') != 'visible':
                continue
            relation = next((v for k, v in sheet.attrib.items() if k.endswith('}id')), None)
            target = relations.get(relation, '')
            path = posixpath.normpath(target.lstrip('/') if target.startswith('/') else 'xl/' + target)
            if not re.fullmatch(r'xl/worksheets/[A-Za-z0-9_-]+\.xml', path):
                raise ValueError('WORKBOOK_SHEET_REFERENCE')
            rows = []
            for row in xml(path).findall('./{*}sheetData/{*}row'):
                cells = {}
                for cell in row.findall('./{*}c'):
                    address = cell.get('r', '')
                    match = re.fullmatch(r'([A-Z]{1,3})[1-9]\d{0,6}', address)
                    if not match:
                        continue
                    typ, value = cell.get('t', 'n'), cell.findtext('./{*}v')
                    if typ == 's' and value is not None:
                        value = shared[int(value)]
                    if typ == 'inlineStr':
                        value = ''.join(t.text or '' for t in cell.iterfind('.//{*}t'))
                    if value is None or not value.strip() or typ not in ('n', 's', 'str', 'inlineStr'):
                        continue
                    col = 0
                    for letter in match.group(1):
                        col = 26 * col + ord(letter) - 64
                    style = int(cell.get('s', '0'))
                    cells[col] = {'value': value, 'number': typ == 'n', 'address': address,
                                  'ratio': 0 <= style < len(styles) and styles[style]}
                rows.append(dict(sorted(cells.items())))
                if len(rows) > 3000:
                    raise ValueError('WORKBOOK_ROW_LIMIT')
            yield sheet.get('name'), rows


def label(cell):
    return clean(cell['value']) if cell else ''


def column_unit(rows, header_index, column):
    for row in rows[header_index + 1:header_index + 3]:
        if label(row.get(1)):
            break
        cell = row.get(column)
        if UNIT.fullmatch(label(cell)):
            return cell
    return None


def column_group(rows, header_index, matches):
    # Codal may place a row of purchase/sale subheadings between group and column headers.
    for row in reversed(rows[max(0, header_index - 2):header_index]):
        columns = [column for column, cell in row.items() if matches(label(cell))]
        if columns:
            return row, columns
    return {}, []


def holdings(sheet, rows, period, context):
    result = []
    portfolio = any(re.search(r'صورت وضعیت پ[و]?رتفوی', label(cell)) for cell in context)
    if not portfolio:
        return result
    deposit = any('سرمایه گذاری در سپرده بانکی' in label(cell) for cell in context)
    for i, header in enumerate(rows[:250]):
        weight_cols = [c for c, cell in header.items() if re.search(r'(?:درصد (?:به|از)|نسبت به) کل دارایی\s*ها', label(cell))]
        if len(weight_cols) != 1:
            continue
        weight_col = weight_cols[0]
        _, close_cols = column_group(rows, i, lambda text: section_date(text) == period)
        if len(close_cols) != 1:
            continue
        value_cols = [c for c, cell in header.items() if close_cols[0] <= c < weight_col
                      and re.match(r'^(?:خالص ارزش فروش|ارزش روز|مبلغ)(?:\s*\([^)]*\))?$', label(cell))]
        if len(value_cols) != 1:
            continue
        value_col = value_cols[0]
        unit_cell = column_unit(rows, i, value_col)
        for row in rows[i + 1:]:
            name = label(row.get(1))
            if name in TOTAL:
                break
            if not name or row[1]['number'] or not (row.get(value_col) or row.get(weight_col)):
                continue
            weight_cell = row.get(weight_col)
            weight = number(weight_cell)
            if weight is not None and not weight_cell['ratio']:
                weight /= 100
            if weight is not None and abs(weight) > 1:
                weight = None
            result.append({'label': name, 'category': category(name, deposit),
                           **amount(sheet, header[value_col], row.get(value_col), context, unit_cell),
                           'weight': float(weight) if weight is not None else None,
                           'weightSource': source(sheet, weight_cell),
                           'weightBasis': 'total_assets', 'valueBasis': label(header[value_col])})
    return result


def current_month_group(text, period):
    year, month, day = map(int, period.split('/'))
    month_name = MONTHS[month - 1]
    if re.fullmatch(rf'طی (?:دوره(?: جاری)?|ماه|{month_name} ماه)', text):
        return True
    previous_month = MONTHS[month - 2]
    previous_year = year - (month == 1)
    return bool(re.fullmatch(rf'طی 0?{day + 1}\s*{previous_month}(?:\s*ماه)? {previous_year}'
                             rf' تا 0?{day}\s*{month_name}(?:\s*ماه)? {year}', text))


def pnl_total(rows, column):
    values = []
    for row in rows:
        name, cell = label(row.get(1)), row.get(column)
        if name in TOTAL:
            return cell
        if re.search(r'(?:درآمد ناشی|سود\s*\(زیان\) حاصل)', name):
            return None
        value = number(cell)
        if not name and value is not None:
            if len(values) >= 2 and all(item is not None for item in values) and value == sum(values):
                return cell
            return None
        if name:
            values.append(value)
    return None


def pnl(sheet, rows, period, context):
    result = []
    for i, header in enumerate(rows[:250]):
        groups, starts = column_group(rows, i, lambda text: current_month_group(text, period))
        if len(starts) != 1:
            continue
        start = starts[0]
        stop = next((c for c in groups if c > start), 16385)
        for col, cell in header.items():
            heading = label(cell)
            match = re.fullmatch(r'سود\s*(?:و زیان|\(زیان\)) ناشی از (فروش|تغییر قیمت)(?:\s*\([^()]+\))?', heading)
            if not start <= col < stop or not match:
                continue
            total = pnl_total(rows[i + 1:], col)
            item = amount(sheet, cell, total, context, column_unit(rows, i, col))
            if item['reportedValue'] is not None:
                result.append({'metric': 'realized' if match[1] == 'فروش' else 'unrealized',
                               'scope': 'reported_monthly_investment_schedule', **item})
    return result


def parse(raw, period):
    result = {'rows': [], 'pnl': [], 'derivativesSchedules': [], 'verifiedPeriod': False}
    for name, rows in workbook(raw):
        context = [cell for row in rows[:5] for cell in row.values() if not cell['number']]
        titles = [label(cell) for cell in context if 'منتهی به' in label(cell)]
        if not any(section_date(title) == period for title in titles):
            continue
        result['verifiedPeriod'] = True
        result['rows'].extend(holdings(name, rows, period, context))
        result['pnl'].extend(pnl(name, rows, period, context))
        for cell in context:
            if re.search(r'اطلاعات آماری .*اوراق (?:اختیار|مشتقه)|اطلاعات آماری .*قراردادهای آتی', label(cell)):
                result['derivativesSchedules'].append(source(name, cell))
    return result


if __name__ == '__main__':
    try:
        period = sys.argv[1]
        raw = sys.stdin.buffer.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES or not re.fullmatch(r'1[34]\d{2}/(?:0[1-9]|1[0-2])/\d{2}', period):
            raise ValueError('INVALID_WORKBOOK_INPUT')
        print(json.dumps(parse(raw, period), ensure_ascii=False))
    except (ValueError, KeyError, IndexError, OSError, RuntimeError, zipfile.BadZipFile, ET.ParseError):
        sys.exit('UNSUPPORTED_CODAL_WORKBOOK')
