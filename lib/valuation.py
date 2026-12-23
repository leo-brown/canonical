"""Accrual EBITDA from cached Xero P&L reports. No network or cashflow edits."""
import calendar
import datetime as dt
import json
from decimal import Decimal


def shift(month, count):
    y, m = map(int, month[:7].split('-')); n = y * 12 + m - 1 + count
    return f'{n // 12:04d}-{n % 12 + 1:02d}'


def end(month):
    y, m = map(int, month[:7].split('-'))
    return dt.date(y, m, calendar.monthrange(y, m)[1])


def report_specs(start, today):
    """12 monthly columns per call. A 31-day anchor prevents truncated comparisons.
    https://developer.xero.com/documentation/api/accounting/reports
    """
    latest = today.replace(day=1) - dt.timedelta(days=1)
    anchor = latest
    while anchor.day != 31:
        anchor = end(shift(anchor.isoformat(), -1))
    through = anchor
    while through >= start:
        params = {'fromDate': through.replace(day=1).isoformat(), 'toDate': through.isoformat(), 'periods': 11, 'timeframe': 'MONTH', 'standardLayout': 'true', 'paymentsOnly': 'false'}
        yield 'Reports/ProfitAndLossMonthly/' + through.isoformat(), ('Reports/ProfitAndLoss', 'Reports', None, 'report', ('reports.profitandloss', 'reports'), params)
        through = end(shift(through.isoformat(), -12))
    if latest > anchor:
        params = {'fromDate': latest.replace(day=1).isoformat(), 'toDate': latest.isoformat(), 'standardLayout': 'true', 'paymentsOnly': 'false'}
        yield 'Reports/ProfitAndLossMonthly/' + latest.isoformat(), ('Reports/ProfitAndLoss', 'Reports', None, 'report', ('reports.profitandloss', 'reports'), params)


def rows(report):
    for row in report.get('Rows', []):
        if row.get('Cells'): yield row
        yield from rows(row)


def number(value):
    text = str(value or '0').replace(',', '').replace('£', '').strip()
    if text.startswith('(') and text.endswith(')'): text = '-' + text[1:-1]
    return Decimal(text or '0')


def classify(name, account_type=''):
    name = name.casefold()
    if account_type and account_type not in ('EXPENSE', 'OVERHEADS', 'DIRECTCOSTS', 'DEPRECIATN', 'REVENUE', 'OTHERINCOME', 'SALES'): return None
    if 'dividend' in name: return 'dividends'
    if any(word in name for word in ('corporation tax', 'income tax', 'taxation', 'deferred tax')): return 'tax'
    if 'depreciation' in name or 'amortisation' in name or 'amortization' in name: return 'depreciation'
    if 'interest' in name: return 'interest_income' if ('income' in name or 'received' in name) else 'interest'
    return None


def component(report, column, accounts):
    values = {key: Decimal(0) for key in ['net_profit', 'tax', 'interest', 'interest_income', 'depreciation', 'dividends']}
    found = False; items = []; seen = set()
    for row in rows(report):
        cells = row['Cells']
        if len(cells) <= column or row.get('RowType') == 'Header': continue
        name = cells[0].get('Value', '').strip()
        attributes = cells[0].get('Attributes', [])
        account_id = next((a.get('Value') for a in attributes if a.get('Id') == 'account'), None)
        if name.casefold() in ('net profit', 'net profit/(loss)', 'profit after taxation') and not account_id:
            values['net_profit'] = number(cells[column].get('Value')); found = True; continue
        # Classify only account rows, never their section totals or balance-sheet accumulations.
        if row.get('RowType') != 'Row' or not account_id or account_id in seen: continue
        seen.add(account_id); account = accounts.get(account_id, {})
        kind = classify(account.get('Name', name), account.get('Type', ''))
        if kind:
            amount = number(cells[column].get('Value')); values[kind] += amount
            if amount: items.append({'account': account_id, 'name': name, 'kind': kind, 'amount': float(amount)})
    if not found: return None
    values['ebitda'] = values['net_profit'] + values['tax'] + values['interest'] - values['interest_income'] + values['depreciation'] + values['dividends']
    return {**{k: float(v.quantize(Decimal('0.01'))) for k,v in values.items()}, 'items': items}


def header_date(text):
    for fmt in ('%d %b %y', '%d %b %Y', '%d %B %Y', '%d %B %y'):
        try: return dt.datetime.strptime(text.strip(), fmt).date()
        except ValueError: pass
    return None


# Extract the dated card liability history from the retained balance sheet evidence.
def credit_card_history(db, accounts, as_of):
    from actuals import balance_sheet_columns
    cards = {key for key,a in accounts.items() if a.get('Type') == 'BANK' and (a.get('BankAccountType') == 'CREDITCARD' or 'credit card' in a.get('Name','').lower())}
    result = {}
    def walk(report, path=()):
        for row in report.get('Rows', []):
            branch = path + (row.get('Title','').lower(),)
            if row.get('Cells'): yield row, branch
            yield from walk(row, branch)
    query = "SELECT r.feed,r.payload FROM records r LEFT JOIN feeds f ON f.name=r.feed WHERE r.feed LIKE 'Reports/BalanceSheet/%' OR r.feed LIKE 'Reports/BalanceSheetMonthly/%' ORDER BY COALESCE(f.complete,''),r.feed"
    for feed,raw in db.execute(query):
        report = json.loads(raw); columns = balance_sheet_columns(report,feed.rsplit('/',1)[-1])
        for col,date in columns.items():
            if date > as_of: continue
            values = {}; unknown = False
            for row,path in walk(report):
                cells = row['Cells']
                if len(cells) <= col or row.get('RowType') != 'Row': continue
                id = next((a.get('Value') for a in cells[0].get('Attributes',[]) if a.get('Id')=='account'),None)
                if id not in cards: continue
                sign = 1 if any('liabilit' in title for title in path) else -1 if any('asset' in title or title == 'bank' for title in path) else None
                if sign is None: unknown = True; continue
                values[id] = max(Decimal(0),number(cells[col].get('Value')) * sign)
            if not unknown: result[date[:7]] = float(sum(values.values(),Decimal(0)))
    return result


# Construct the historical earnings and balance evidence used for projections.
def build(db, as_of):
    accounts = {json.loads(p)['AccountID']: json.loads(p) for (p,) in db.execute("SELECT payload FROM records WHERE feed='Accounts'")}
    org = next((json.loads(p) for (p,) in db.execute("SELECT payload FROM records WHERE feed='Organisation'")), {})
    cutoff = dt.date.fromisoformat(as_of); latest = cutoff.replace(day=1)-dt.timedelta(days=1)
    monthly = {}; annual = {}; updates = []
    query = "SELECT r.feed,r.payload,f.complete FROM records r LEFT JOIN feeds f ON f.name=r.feed WHERE r.feed LIKE 'Reports/ProfitAndLoss/%' OR r.feed LIKE 'Reports/ProfitAndLossMonthly/%' ORDER BY COALESCE(f.complete,''),r.feed"
    for feed, payload, complete in db.execute(query):
        report = json.loads(payload)
        if complete: updates.append(complete)
        if 'ProfitAndLossMonthly/' in feed:
            header = next((r for r in rows(report) if r.get('RowType') == 'Header'), {})
            for i, cell in enumerate(header.get('Cells', [])[1:], 1):
                date = header_date(cell.get('Value', ''))
                if not date or date > latest or date != end(date.isoformat()): continue
                value = component(report, i, accounts)
                if value is not None: monthly[date.isoformat()[:7]] = {**value, 'feed': feed, 'updated_at': complete}
        else:
            title = next((t for t in report.get('ReportTitles', []) if ' to ' in t), '')
            try:
                first, last = [dt.datetime.strptime(t, '%d %B %Y').date() for t in title.split(' to ')]
            except ValueError: continue
            if last > latest or first.day != 1 or last != end(last.isoformat()) or shift(first.isoformat(), 11) != last.isoformat()[:7]: continue
            value = component(report, 1, accounts)
            if value is not None: annual[last.isoformat()[:7]] = {**value, 'start': first.isoformat(), 'end': last.isoformat(), 'feed': feed, 'updated_at': complete}
    return {'schema_version': 1, 'as_of': as_of, 'updated_at': max(updates) if updates else None, 'year_end_month': int(org.get('FinancialYearEndMonth', 12)), 'year_end_day': int(org.get('FinancialYearEndDay', 31)), 'latest_actual_month': latest.isoformat()[:7], 'months': monthly, 'annual': annual, 'credit_card_history': credit_card_history(db, accounts, as_of), 'basis': 'Xero accrual profit and loss, excluding VAT. Net profit plus income taxes, net interest, depreciation/amortisation and distributions expensed in the P&L. Signed reversals are retained; no discretionary normalisations.'}


def publish(db, state, as_of):
    from actuals import atomic_json
    atomic_json(state / 'valuation.json', build(db, as_of))
