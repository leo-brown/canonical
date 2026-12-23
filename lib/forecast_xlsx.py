"""Package the displayed forecast as XLSX using only Python's standard library.

This is an output snapshot, not a second forecasting engine. All monthly values
come from the existing table. Financial-year flow totals sum selected months;
opening/closing cash use the first/last balance instead. No files are retained.
"""
import datetime as dt
from decimal import Decimal, ROUND_HALF_UP
from html import escape
import json
import math
import re
import sys
import zipfile

NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
CURRENCY_FORMAT = '"£"#,##0;[Red]-"£"#,##0;"—"'
INVALID_XML = re.compile('[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]')


def text(value):
    return escape(INVALID_XML.sub(' ', value), quote=True)


def column(number):
    out = ''
    while number:
        number, digit = divmod(number - 1, 26)
        out = chr(65 + digit) + out
    return out


# Check the exported dimensions and values before producing any workbook XML.
def validate(data):
    if not isinstance(data, dict) or type(data.get('version')) is not int or data['version'] != 1:
        raise ValueError('Unknown export version')
    months = data.get('months')
    if not isinstance(months, list) or not 1 <= len(months) <= 60:
        raise ValueError('Choose one to sixty months')
    previous = None
    for month in months:
        if not isinstance(month, str) or not re.fullmatch(r'20\d\d-(0[1-9]|1[0-2])', month):
            raise ValueError('Invalid month')
        index = int(month[:4]) * 12 + int(month[5:])
        if previous is not None and index != previous + 1:
            raise ValueError('Months must be consecutive')
        previous = index
    dt.date.fromisoformat(data['as_of'])
    end = data.get('year_end_month')
    if type(end) is not int or not 1 <= end <= 12:
        raise ValueError('Invalid financial year end')
    models = data.get('funding_models', [])
    if not isinstance(models, list) or len(models) > 40 or any(not isinstance(n, str) or len(n) > 200 for n in models):
        raise ValueError('Invalid model names')
    updated = data.get('xero_updated', '')
    if not isinstance(updated, str) or len(updated) > 100:
        raise ValueError('Invalid source date')
    rows = data.get('rows')
    if not isinstance(rows, list) or not 3 <= len(rows) <= 6000:
        raise ValueError('Invalid row count')
    known, ancestors = set(), []
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError('Invalid row')
        id, depth, kind = row.get('id'), row.get('depth'), row.get('kind')
        if not isinstance(id, str) or not 1 <= len(id) <= 300 or id in known:
            raise ValueError('Invalid or duplicate row identifier')
        if type(depth) is not int or not 0 <= depth <= 30 or kind not in ['group', 'line', 'opening', 'total', 'closing']:
            raise ValueError('Invalid row hierarchy')
        for field in ['label', 'subtitle']:
            value = row.get(field, '' if field == 'subtitle' else None)
            if not isinstance(value, str) or len(value) > 4000:
                raise ValueError('Invalid row label')
        values = row.get('values')
        if not isinstance(values, list) or len(values) != len(months) or any((type(n) not in (int, float) or not math.isfinite(n) or abs(n) > 1e12) and not (n is None and kind in ('opening', 'closing', 'total')) for n in values):
            raise ValueError('Invalid cash values')
        while ancestors and ancestors[-1]['depth'] >= depth:
            ancestors.pop()
        if depth:
            if not ancestors or ancestors[-1]['id'] != row.get('parent') or ancestors[-1]['kind'] != 'group' or ancestors[-1]['depth'] != depth - 1:
                raise ValueError('Rows must follow their parent')
        elif row.get('parent') is not None:
            raise ValueError('Root rows cannot have parents')
        if 'expanded' in row and type(row['expanded']) is not bool:
            raise ValueError('Invalid disclosure state')
        known.add(id)
        ancestors.append(row)
    if rows[0]['kind'] != 'opening' or rows[-1]['kind'] != 'closing':
        raise ValueError('Cash balances are required')
    return data


def periods(data):
    """Month detail groups have a separate summary column, so adjacent FY groups
    remain independently collapsible in Excel rather than merging into one."""
    groups = []
    for i, month in enumerate(data['months']):
        year = int(month[:4]) + (int(month[5:]) > data['year_end_month'])
        if not groups or groups[-1]['year'] != year:
            groups.append({'year': year, 'indices': []})
        groups[-1]['indices'].append(i)
    out = []
    for group in groups:
        out.extend({'month': data['months'][i], 'indices': [i], 'summary': False} for i in group['indices'])
        out.append({**group, 'summary': True})
    return out


class Styles:
    def __init__(self):
        self.items = []
        self.lookup = {}
        self.get()

    def get(self, font=0, fill=0, number=0, border=0, align='left', indent=0, wrap=False):
        key = (font, fill, number, border, align, indent, wrap)
        if key not in self.lookup:
            self.lookup[key] = len(self.items)
            self.items.append(key)
        return self.lookup[key]

    def xml(self):
        fonts = []
        for size, bold, italic, color in [(10, False, False, '0B3330'), (10, True, False, '0B3330'), (14, True, False, '0B3330'), (10, False, True, '506A60')]:
            fonts.append(f'<font><sz val="{size}"/><color rgb="FF{color}"/><name val="Helvetica Neue"/>' + ('<b/>' if bold else '') + ('<i/>' if italic else '') + '</font>')
        fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>']
        fills += [f'<fill><patternFill patternType="solid"><fgColor rgb="FF{color}"/><bgColor indexed="64"/></patternFill></fill>' for color in ['F2F2F2', 'E8EFE7', 'DEFF80', 'E1E9E0']]
        xfs = []
        for font, fill, number, border, align, indent, wrap in self.items:
            xfs.append(f'<xf numFmtId="{number}" fontId="{font}" fillId="{fill}" borderId="{border}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="{align}" vertical="center" indent="{indent}" wrapText="{int(wrap)}"/></xf>')
        return XML + f'<styleSheet xmlns="{NS}"><numFmts count="2"><numFmt numFmtId="164" formatCode="{text(CURRENCY_FORMAT)}"/><numFmt numFmtId="165" formatCode="mmm yyyy"/></numFmts><fonts count="4">' + ''.join(fonts) + '</fonts><fills count="6">' + ''.join(fills) + '</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFD1DED1"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="' + str(len(xfs)) + '">' + ''.join(xfs) + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'


def cell(ref, value, style=0, formula=None):
    if value is None:
        return f'<c r="{ref}" s="{style}"/>'
    if isinstance(value, str):
        # Inline strings deliberately cannot become formulas or external links.
        return f'<c r="{ref}" s="{style}" t="inlineStr"><is><t xml:space="preserve">{text(value)}</t></is></c>'
    amount = Decimal(str(value)).quantize(Decimal('.01'), rounding=ROUND_HALF_UP)
    calculation = '<f>' + text(formula) + '</f>' if formula else ''
    return f'<c r="{ref}" s="{style}">{calculation}<v>{amount}</v></c>'


def row_height(label, depth=0):
    width = max(16, 51 - min(depth, 7) * 2)
    return min(409, 14 * sum(max(1, math.ceil(len(line) / width)) for line in label.split('\n')))


# Serialize the forecast rows and month groups directly into the spreadsheet worksheet.
def write_sheet(stream, data, styles):
    cols = periods(data)
    last = column(2 + len(cols))
    depth = min(7, max(r['depth'] for r in data['rows']))
    write = lambda s: stream.write(s.encode('utf-8'))
    write(XML + f'<worksheet xmlns="{NS}"><sheetPr><outlinePr summaryBelow="0" summaryRight="1"/><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="B2:{last}{8+len(data["rows"])}"/><sheetViews><sheetView showGridLines="0" showOutlineSymbols="1" tabSelected="1" workbookViewId="0"><pane xSplit="2" ySplit="8" topLeftCell="C9" activePane="bottomRight" state="frozen"/><selection pane="bottomRight" activeCell="C9" sqref="C9"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="14" outlineLevelRow="{depth}" outlineLevelCol="1"/><cols><col min="1" max="1" width="2.83203125" customWidth="1"/><col min="2" max="2" width="50" customWidth="1"/>')
    for i, p in enumerate(cols, 3):
        write(f'<col min="{i}" max="{i}" width="{16 if p["summary"] else 14}" customWidth="1" outlineLevel="{0 if p["summary"] else 1}"/>')
    write('</cols><sheetData><row r="1"/><row r="2" ht="21" customHeight="1">')
    title = styles.get(font=2, border=1)
    write(cell('B2', 'Canonical cashflow forecast', title))
    for i in range(3, 3 + len(cols)):
        write(f'<c r="{column(i)}2" s="{title}"/>')
    write('</row><row r="3">' + cell('B3', 'Forecast') + cell('C3', data['months'][0] + ' – ' + data['months'][-1], styles.get(font=3)) + '</row><row r="4"/><row r="5">' + cell('B5', 'GBP including VAT', styles.get(font=3)) + cell('C5', 'Whole-month cashflow', styles.get(font=3)) + '</row>')
    models = 'Models: ' + (', '.join(data.get('funding_models', [])) or 'None')
    write(f'<row r="6" ht="{row_height(models)}" customHeight="1">' + cell('B6', models, styles.get(font=3, wrap=True)) + cell('C6', ('Monzo as at ' if data.get('bank_provider') == 'monzo' else 'Xero as at ') + data['as_of'], styles.get(font=3)) + '</row>')
    write('<row r="7">' + cell('B7', 'Cashflow item', styles.get(font=1, fill=2)))
    current = data['as_of'][:7]
    for i, p in enumerate(cols, 3):
        fill = 5 if p['summary'] else 4 if p['month'] == current else 2
        value = 'FY' + str(p['year']) if p['summary'] else (dt.date.fromisoformat(p['month'] + '-01') - dt.date(1899, 12, 30)).days
        write(cell(column(i)+'7', value, styles.get(font=1, fill=fill, number=0 if p['summary'] else 165, align='center')))
    write('</row><row r="8" ht="28" customHeight="1">')
    for i, p in enumerate(cols, 3):
        status = (str(len(p['indices'])) + ' months shown') if p['summary'] else ('Actual' if p['month'] < current else 'Actual + forecast' if p['month'] == current else 'Forecast')
        write(cell(column(i)+'8', status, styles.get(font=3, fill=5 if p['summary'] else 4 if p['month'] == current else 2, align='center', wrap=True)))
    write('</row>')
    ancestors = []
    for index, row in enumerate(data['rows']):
        number = index + 9
        while ancestors and ancestors[-1]['depth'] >= row['depth']:
            ancestors.pop()
        hidden = any(not r.get('expanded', False) for r in ancestors)
        children = index + 1 < len(data['rows']) and data['rows'][index+1]['depth'] > row['depth']
        collapsed = children and not row.get('expanded', False)
        level = min(7, row['depth'])
        label = row['label'] + ('\n' + row['subtitle'] if row.get('subtitle') else '')
        write(f'<row r="{number}" ht="{row_height(label,level)}" customHeight="1" outlineLevel="{level}" hidden="{int(hidden)}" collapsed="{int(collapsed)}">')
        bold = row['kind'] != 'line'
        fill = 4 if row['kind'] == 'closing' else 3 if bold else 0
        write(cell('B'+str(number), label, styles.get(font=int(bold), fill=fill, indent=level, wrap=True)))
        for i, p in enumerate(cols, 3):
            values = [row['values'][j] for j in p['indices']]
            value = values[0] if row['kind'] == 'opening' else values[-1] if row['kind'] == 'closing' else None if None in values else sum(Decimal(str(v)) for v in values)
            formula = None
            if p['summary']:
                first, end = column(i-len(p['indices']))+str(number), column(i-1)+str(number)
                formula = first if row['kind'] == 'opening' else end if row['kind'] == 'closing' else f'SUM({first}:{end})'
            write(cell(column(i)+str(number), value, styles.get(font=int(bold or p['summary']), fill=fill or (5 if p['summary'] else 0), number=164, align='right'), formula))
        write('</row>')
        if children:
            ancestors.append(row)
    write(f'</sheetData><printOptions gridLines="0"/><pageMargins left="0.25" right="0.25" top="0.25" bottom="0.25" header="0.1" footer="0.1"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>')


def write_xlsx(data, output):
    validate(data)
    styles = Styles()
    cols = periods(data)
    last = column(2 + len(cols))
    with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', XML + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>')
        z.writestr('_rels/.rels', XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="'+REL+'/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>')
        z.writestr('xl/workbook.xml', XML + f'<workbook xmlns="{NS}" xmlns:r="{REL}"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="Forecast" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">\'Forecast\'!$B$2:${last}${8+len(data["rows"])}</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">\'Forecast\'!$1:$8</definedName></definedNames><calcPr calcMode="autoNoTable" iterate="1" iterateCount="100" iterateDelta="0.001"/></workbook>')
        z.writestr('xl/_rels/workbook.xml.rels', XML + f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="{REL}/styles" Target="styles.xml"/></Relationships>')
        now = dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        description = ('Monzo updated: ' if data.get('bank_provider') == 'monzo' else 'Xero updated: ') + data.get('xero_updated', '') + '. Monthly values exported from the selected Canonical forecast. Financial-year totals cover selected months only.'
        z.writestr('docProps/core.xml', XML + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>Canonical cashflow forecast</dc:title><dc:creator>Canonical</dc:creator><dc:description>'+text(description)+'</dc:description><dcterms:created xsi:type="dcterms:W3CDTF">'+now+'</dcterms:created></cp:coreProperties>')
        with z.open('xl/worksheets/sheet1.xml', 'w') as sheet:
            write_sheet(sheet, data, styles)
        z.writestr('xl/styles.xml', styles.xml())


if __name__ == '__main__':
    try:
        raw = sys.stdin.buffer.read(8388609)
        if len(raw) > 8388608:
            raise ValueError('Export too large')
        data = json.loads(raw)
        # write_xlsx owns validation for both CLI and library callers. Validate
        # once, before any workbook bytes are written to the private output.
        write_xlsx(data, sys.stdout.buffer)
    except (ValueError, KeyError, TypeError, OverflowError):
        sys.exit(2)
