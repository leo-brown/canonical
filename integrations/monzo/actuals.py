"""Normalize Monzo transactions into Canonical's shared cash and ledger formats."""
import datetime as dt
import hashlib
import re
from collections import defaultdict
from zoneinfo import ZoneInfo

from actuals import ROOTS, infer, month_add, ident
from ledger import account_cash_history
from .api import timestamp

LONDON = ZoneInfo('Europe/London')
from .mortgages import match_mortgage, mortgage_record
from .statements import include_statements
from .reconciliation import CATALOG, RECONCILIATION_VERSION, canonical_category, categories, category_info, category_path, classify, counterparty_account_key

CATEGORY_ROOT = {key: value['root'] for key, value in CATALOG.items()}


def normalise_category(value):
    return re.sub(r'[^a-z0-9]+', '_', str(value or 'general').lower()).strip('_') or 'general'


# Extract the provider fields shared by classification and the normalized transaction ledger.
def transaction_fields(entry, overrides):
    merchant = entry.get('merchant')
    merchant = merchant if isinstance(merchant, dict) else {}
    counterparty = entry.get('counterparty') or {}
    label = str(merchant.get('name') or counterparty.get('name') or entry.get('description') or 'Bank movement').strip()
    raw = normalise_category(entry.get('category') or merchant.get('category'))
    metadata = entry.get('metadata') or {}
    pot = raw == 'pots' or str(entry.get('description', '')).startswith('pot_') or (bool(metadata.get('pot_id')) and not merchant and not counterparty)
    category = 'pots' if pot else raw
    if not pot:
        for pattern, replacement in overrides.items():
            if pattern.casefold() in label.casefold():
                category = normalise_category(replacement)
                break
        if entry['amount'] > 0 and not merchant and category == 'general':
            category = 'income'
    category = canonical_category(category)
    root = CATEGORY_ROOT.get(category, 'operating')
    return label[:250], raw, category, root


def months_between(start, end):
    month = start[:7]
    while month <= end[:7]:
        yield month
        month = month_add(month, 1)


# Normalize amounts in pennies and retain provider metadata before attempting transfer matching.
def normalise_entries(account, cache, overrides, as_of, mortgages=None):
    rows = []
    for entry in cache['transactions'].values():
        if entry.get('decline_reason') or entry.get('amount') == 0:
            continue
        if type(entry.get('amount')) is not int or entry.get('currency', 'GBP') != 'GBP':
            raise ValueError('Monzo transaction has an unsupported currency or amount.')
        created = dt.datetime.fromisoformat(entry['created'].replace('Z', '+00:00')).astimezone(LONDON)
        date = created.date().isoformat()
        if not cache['coverage_start'] <= date <= as_of or (cache.get('coverage_since') and created < timestamp(cache['coverage_since'])):
            continue
        label, raw, category, root = transaction_fields(entry, overrides)
        metadata = entry.get('metadata') or {}
        transfer_id = metadata.get('p2p_transfer_id') or metadata.get('transfer_id')
        counterparty = entry.get('counterparty') or {}
        rows.append({
            'id': 'Monzo:' + account['id'] + ':' + entry['id'], 'source_id': entry['id'],
            'bank_id': account['id'], 'date': date, 'created': created.astimezone(dt.timezone.utc).isoformat(timespec='microseconds'),
            'amount': entry['amount'] / 100, '_cents': entry['amount'], '_root': root,
            'description': label, 'reference': str(entry.get('notes') or '')[:200],
            'source': 'Monzo', 'category': category, 'monzo_category': raw,
            'invoice_id': None, 'invoice_type': None, 'planned_date': None,
            'transfer': root == 'other', 'internal_transfer': False, 'transfer_id': transfer_id,
            '_counterparty_id': counterparty.get('account_id'),
            'reconciliation_counterparty': counterparty_account_key(account['id'], entry['amount'], counterparty),
            'mortgage_match': match_mortgage(entry, label, account['id'], mortgages or {}),
            'reconciled': bool(entry.get('settled')) if entry.get('settled') is not None else None,
        })
    return rows


def identify_transfers(rows):
    """Pair same-day opposite legs with a shared reference or unique reciprocal account IDs."""
    candidates = defaultdict(list)
    for row in rows:
        if row['transfer_id']:
            candidates[row['transfer_id']].append(row)
    for pair in candidates.values():
        if len(pair) == 2 and pair[0]['bank_id'] != pair[1]['bank_id'] and pair[0]['date'] == pair[1]['date'] and sum(row['_cents'] for row in pair) == 0:
            for row in pair:
                row.update(transfer=True, internal_transfer=True, category='transfers', _root='other')
    reciprocal = defaultdict(list)
    for row in rows:
        if not row['internal_transfer'] and row['_counterparty_id']:
            key = (row['bank_id'], row['_counterparty_id'], row['date'], row['_cents'])
            reciprocal[key].append(row)
    for key, matches in reciprocal.items():
        if len(matches) != 1 or matches[0]['internal_transfer']:
            continue
        bank, other, date, amount = key
        opposite = reciprocal.get((other, bank, date, -amount), [])
        if bank != other and len(opposite) == 1 and not opposite[0]['internal_transfer']:
            for leg in (matches[0], opposite[0]):
                leg.update(transfer=True, internal_transfer=True, category='transfers', _root='other')


# Prefer the precise contiguous coverage timestamp when available on an imported account.
def coverage_time(account):
    cache = account['cache']
    if cache.get('coverage_since'):
        return timestamp(cache['coverage_since'])
    return dt.datetime.combine(dt.date.fromisoformat(cache['coverage_start']), dt.time(), tzinfo=LONDON)


def account_balance(account):
    """Use the provider's pot-inclusive total where supplied, in integer pennies."""
    balance = account['balance']
    available = balance.get('balance')
    if balance.get('currency', 'GBP') != 'GBP' or type(available) is not int:
        raise ValueError('Monzo did not return a GBP account balance.')
    total = balance.get('total_balance')
    if total is not None and (type(total) is not int or total < available):
        raise ValueError('Monzo did not return a valid account balance including pots.')
    return available if total is None else total


def includes_pots(account):
    return account.get('source') != 'statement' and account['balance'].get('total_balance') is not None


def reserved_pot_balances(account, configured, pots, as_of, imported_at):
    """Anchor a named cash reserve to the live pot and reverse its internal movements."""
    if not configured:
        return []
    if not includes_pots(account):
        raise ValueError('The Monzo total balance is needed to track reserved pots.')
    by_id = {pot['id']: pot for pot in pots}
    observations = []
    cache = account['cache']
    for pot_id, reservation in configured.items():
        pot = by_id.get(pot_id)
        if not pot or type(pot.get('balance')) is not int or pot['balance'] < 0 or pot.get('currency') != 'GBP':
            raise ValueError(f"Could not verify the reserved pot for {reservation['label']}.")
        since = reservation['since']
        start = max(since, cache['coverage_start'])
        movements = defaultdict(int)
        uncertain_month = None
        for entry in cache['transactions'].values():
            if entry.get('decline_reason') or not entry.get('amount'):
                continue
            meta = entry.get('metadata') or {}
            if meta.get('pot_id') != pot_id and entry.get('description') != pot_id:
                continue
            created = timestamp(entry['created'])
            day = created.astimezone(LONDON).date().isoformat()
            if day < start or day > as_of or created > timestamp(imported_at) or (cache.get('coverage_since') and created < timestamp(cache['coverage_since'])):
                continue
            if transaction_fields(entry, {})[2] != 'pots':
                uncertain_month = max(uncertain_month or '', day[:7])
                continue
            # The provider transaction is on the current account, so its sign
            # is the opposite of the pot movement.
            movements[day[:7]] += entry['amount']
        history = {}
        position = pot['balance']
        for month in reversed(list(months_between(start, as_of))):
            history[month] = position / 100 if position >= 0 and (not uncertain_month or month >= uncertain_month) else None
            position += movements[month]
        observations.append({'id': pot_id, 'bank_id': account['id'], 'label': reservation['label'],
                             'pot_name': pot['name'], 'balance': pot['balance'] / 100,
                             'since': since, 'as_of': as_of, 'history': history})
    if sum(round(item['balance'] * 100) for item in observations) > account_balance(account) - account['balance']['balance']:
        raise ValueError('The reserved pot balance exceeds the reported Monzo pots total; retry the sync.')
    return observations


# Establish when an account has sufficiently complete evidence to use a zero opening balance.
def zero_before_opening(account, rows):
    # A fully covered account that reconstructs to zero did not exist before its opening date.
    if not account.get('created'):
        return False
    opened = timestamp(account['created']).astimezone(LONDON).date()
    opening_day = dt.datetime.combine(opened, dt.time(), tzinfo=LONDON)
    if coverage_time(account) > opening_day + dt.timedelta(seconds=1):
        return False
    return account_balance(account) - sum(row['_cents'] for row in rows) == 0


def build(accounts, as_of, imported_at, overrides=None, warnings=None, reconciliation=None):
    rows = [row for account in accounts for row in normalise_entries(account, account['cache'], overrides or {}, str(as_of), (reconciliation or {}).get('mortgages') or {})]
    identify_transfers(rows)
    selected = {account['id'] for account in accounts}
    for row in rows:
        row['managed_transfer'] = row['_counterparty_id'] in selected and row['_counterparty_id'] != row['bank_id']
    return assemble(accounts, rows, as_of, imported_at, warnings, reconciliation)


def assemble(accounts, all_rows, as_of, imported_at, warnings=None, reconciliation=None, combined_from=None):
    """Each selected account keeps its statement; combined cash uses overlapping coverage."""
    if not accounts:
        raise ValueError('Choose at least one Monzo account.')
    reconciliation = reconciliation or {}
    accounts, all_rows = include_statements(accounts, all_rows, reconciliation, str(as_of))
    # A move between a current account and its own pot is internal to its
    # consolidated cash balance. Retain the raw provider transactions in the
    # import cache, and publish the consolidated statement without these legs.
    consolidated = {account['id'] for account in accounts if includes_pots(account)}
    registered_reserves = reconciliation.get('reserved_monzo_pots') or {}
    reserved_by_account = defaultdict(list)
    for account in accounts:
        configured = {key: value for key, value in registered_reserves.items() if value.get('bank_id') == account['id']}
        if configured and 'pot_catalog' in account and 'transactions' in account['cache']:
            reserved_by_account[account['id']] = reserved_pot_balances(account, configured, account['pot_catalog'], str(as_of), imported_at)
        else:
            for item in account.get('reserved_cash', []):
                reservation = configured.get(item['id'])
                if reservation:
                    reserved_by_account[account['id']].append({**item, 'label': reservation['label'], 'since': reservation['since']})

    all_rows = [row for row in all_rows if not (row['bank_id'] in consolidated and
        (row.get('base_category', row['category']) == 'pots' or row['description'].startswith('pot_')))]

    catalog = categories(reconciliation)
    mortgages = reconciliation.get('mortgages') or {}
    reimbursements = {mortgage['reimbursement']['category']: key for key, mortgage in mortgages.items() if (mortgage.get('reimbursement') or {}).get('category')}
    as_of = str(as_of)
    warnings = list(warnings or [])
    observed_reserves = {item['id'] for items in reserved_by_account.values() for item in items}
    if any(key not in observed_reserves and value.get('bank_id') in consolidated for key, value in registered_reserves.items()):
        warnings.append('A reserved Monzo pot awaits a bank refresh for its balance.')

    nodes = {key: {'id': key, 'parent': None, 'label': label, 'kind': 'group'} for key, label in ROOTS}
    lines = {}
    histories = defaultdict(lambda: defaultdict(int))
    dates = defaultdict(list)
    flows = defaultdict(int)
    inflows = defaultdict(int)
    outflows = defaultdict(int)
    account_rows = defaultdict(list)
    for row in all_rows:
        row.pop('utility_arrears_allocation', None)
        classify(row, reconciliation, catalog)
        account_rows[row['bank_id']].append(row)
    bank_accounts = []
    ledger_accounts = []
    effective_starts = []
    zero_before = {}
    earliest = min(coverage_time(account) for account in accounts)
    for account in accounts:
        balance = account_balance(account)
        bank = {'id': account['id'], 'name': account['name'], 'balance': balance / 100, 'current': True,
                **({k: account[k] for k in ('source', 'statement_as_of', 'statement_revision')} if account.get('source') == 'statement' else {})}
        if account['id'] in consolidated:
            available = account['balance']['balance']
            bank.update(balance_includes_pots=True, available_balance=available / 100, pots_balance=(balance - available) / 100)
        elif account.get('source') != 'statement' and any(row['category'] == 'pots' for row in account_rows[account['id']]):
            warnings.append(f"{account['name']}: pot balances were unavailable; the account uses its available balance.")
        bank_accounts.append(bank)
        if account.get('statement_as_of') and account['statement_as_of'] < as_of:
            warnings.append(f"{account['name']} was last imported through {account['statement_as_of']}. Combined cash uses its last reported balance.")
        zero_before[account['id']] = zero_before_opening(account, account_rows[account['id']])
        effective_starts.append(earliest if zero_before[account['id']] else coverage_time(account))
    common_since = max(effective_starts)
    local_start = common_since.astimezone(LONDON)
    common_day = local_start.date()
    # Date-based combined statements begin with a complete local day. Keep the
    # incomplete first day in the individual account statements.
    if local_start.time() != dt.time() and common_day.isoformat() < as_of:
        common_day += dt.timedelta(days=1)
    common_start = common_day.isoformat()
    if combined_from and combined_from != common_start:
        # Older published ledgers lack exact coverage timestamps. Reclassification
        # retains the combined statement's existing date boundary.
        common_start = combined_from
        common_since = dt.datetime.combine(dt.date.fromisoformat(common_start), dt.time(), tzinfo=LONDON)
    if common_since > earliest:
        warnings.append('Combined history starts when all selected accounts have imported coverage; individual statements retain their earlier history.')
    if common_day != local_start.date():
        warnings.append('Combined history begins on the first fully covered day; individual statements include the earlier partial day.')
    all_months = list(months_between(common_start, as_of))
    eligible = [row for row in all_rows if row['date'] >= common_start and timestamp(row['created']) >= common_since]
    legacy_categories = defaultdict(set)
    for row in eligible:
        legacy_categories[(row['bank_id'], row['monzo_category'], row['description'].casefold())].add(row['_rule_category'])
    # A utility repayment arrangement uses a single bank debit for current energy
    # and arrears. Allocate at most the agreed repayment per month and cap it at
    # the recorded outstanding balance. The bank statement still carries one row.
    arrears_parts = {}
    arrears_rows = defaultdict(list)
    for key, obligation in mortgages.items():
        if obligation.get('kind') != 'utility_arrears':
            continue
        outstanding = round(obligation['balance'] * 100)
        monthly = round(obligation['payment'] * 100)
        by_month = defaultdict(int)
        for row in sorted(all_rows, key=lambda item: (item['created'], item['id'])):
            if (row['date'] <= obligation['balance_as_of'] or row['_cents'] >= 0 or row['category'] != obligation.get('energy_category') or
                    row.get('bank_id') != obligation.get('bank_id') or row.get('reference','').casefold().strip() != obligation.get('match_reference','').casefold().strip()):
                continue
            month = row['date'][:7]
            allocated = min(outstanding, monthly - by_month[month], -row['_cents'])
            if allocated <= 0:
                continue
            outstanding -= allocated
            by_month[month] += allocated
            part = {**row, 'category': 'mortgage:' + key, '_root': 'financing', '_rule_category': 'mortgage:' + key, '_cents': -allocated, 'amount': -allocated / 100}
            arrears_parts[row['id']] = part
            arrears_rows[key].append(part)
            row['utility_arrears_allocation'] = allocated / 100
    def allocated_rows():
        for row in eligible:
            if row['id'] in arrears_parts:
                part = arrears_parts[row['id']]
                yield part
                remaining = row['_cents'] - part['_cents']
                if remaining:
                    yield {**row, '_cents': remaining, 'amount': remaining / 100}
                continue
            attribution = row.get('income_attribution')
            if attribution:
                for category, amount in attribution['parts'].items():
                    yield {**row, 'category': category, '_cents': amount, 'amount': amount / 100}
            else:
                yield row
    for row in allocated_rows():
        amount = row['_cents']
        month = row['date'][:7]
        flows[month] += amount
        # Keep the combined cash model balanced when the two legs are posted on different dates.
        category = row['category']
        if row['internal_transfer']:
            category = 'internal_transfers'
        root = row['_root']
        salary_source = category.startswith('salary:')
        mortgage_id = category.split(':', 1)[1] if category.startswith('mortgage:') else None
        mortgage = mortgages.get(mortgage_id)
        reimbursement_id = reimbursements.get(category)
        group_category = ('financing' if mortgage.get('kind') in ('family_loan', 'personal_loan', 'utility_arrears', 'tax_arrears') else 'mortgages') if mortgage else 'financing' if reimbursement_id else 'salary' if salary_source else category
        # Create missing ancestors before the leaf category, preserving the existing leaf and payee IDs.
        parent_id = root
        for group in category_path(group_category, catalog):
            group_id = 'monzo:category:' + group
            nodes.setdefault(group_id, {'id': group_id, 'parent': parent_id, 'label': category_info(group, catalog)['label'], 'kind': 'group'})
            parent_id = group_id
        legacy = (row['bank_id'], row['monzo_category'], row['description'].casefold())
        primary = min(legacy_categories[legacy])
        line_id = 'monzo:item:' + (ident(*legacy) if category == primary else ident(*legacy, category))
        label = row['description']
        if mortgage:
            line_id = 'monzo:mortgage:' + mortgage_id
            label = mortgage['name']
        elif reimbursement_id:
            line_id = 'monzo:loan-reimbursement:' + reimbursement_id
            label = mortgages[reimbursement_id]['reimbursement']['name'] + ' — loan repayment'
        elif salary_source:
            line_id = 'monzo:salary:' + ident(row['bank_id'], category)
            label = category_info(category, catalog)['label'].replace('Salary — ', '', 1)
        elif row.get('reconciliation_source_label'):
            line_id = 'monzo:source:' + ident(row['bank_id'], row['reconciliation_counterparty'], category)
            label = row['reconciliation_source_label']
        lines.setdefault(line_id, {
            'id': line_id, 'parent': group_id, 'label': label, 'kind': 'line',
            'monzo_category': row['monzo_category'], 'category': category, 'bank_id': row['bank_id'],
        })
        histories[line_id][month] += amount
        dates[line_id].append(row['date'])
        if root == 'financing':
            event = {'date':row['date'],'amount':row['amount'],'source':row['source'],'source_id':row['source_id'],'internal_transfer':row['internal_transfer']}
            if row.get('mortgage_return'):
                event['returned_payment'] = True
            lines[line_id].setdefault('cash_events', []).append(event)
        if root != 'other':
            inflows[month] += max(0, amount)
            outflows[month] += max(0, -amount)
    policy = reconciliation.get('household_forecast_policy') or {}
    variable_roots = set(policy.get('variable_roots') or [])
    fixed_payees = {' '.join(name.casefold().split()) for name in policy.get('fixed_payees') or []}
    for key, line in lines.items():
        history = histories[key]
        line['history'] = {month: amount / 100 for month, amount in sorted(history.items()) if amount}
        line['transactions'] = len(dates[key])
        line['last_seen'] = max(dates[key])
        line['suggestion'] = infer(history, dates[key], as_of)
        root = line['parent']
        while nodes[root].get('parent'):
            root = nodes[root]['parent']
        if root == 'other':
            line['suggestion'].update(frequency='excluded', base=0, confidence='Transfer: no automatic spending forecast')
        elif root in variable_roots and ' '.join(line['label'].casefold().split()) not in fixed_payees:
            line['suggestion'].update(frequency='excluded', base=0, confidence='Variable purchases are planned through the household category allowance')
    loans = []
    if mortgages:
        nodes.setdefault('monzo:category:mortgages', {'id':'monzo:category:mortgages','parent':'financing','label':'Mortgages','kind':'group'})
        for key, mortgage in mortgages.items():
            matched = [row for row in all_rows if row['category'] == 'mortgage:' + key] + arrears_rows[key]
            loan, suggestion = mortgage_record(key, mortgage, matched, as_of)
            loans.append(loan)
            parent = 'monzo:category:financing' if mortgage.get('kind') in ('family_loan', 'personal_loan', 'utility_arrears', 'tax_arrears') else 'monzo:category:mortgages'
            nodes.setdefault(parent, {'id':parent,'parent':'financing','label':'Financing movements' if mortgage.get('kind') in ('family_loan', 'personal_loan', 'utility_arrears', 'tax_arrears') else 'Mortgages','kind':'group'})
            line = lines.setdefault(loan['line_id'], {'id':loan['line_id'],'parent':parent,'label':mortgage['name'],'kind':'line','category':'mortgage:'+key,'history':{},'transactions':0})
            line.update(loan_family=mortgage['name'], mortgage_id=key, suggestion=suggestion)
            repayment = mortgage.get('reimbursement') or {}
            if repayment.get('category') and repayment.get('name'):
                receipt_id = 'monzo:loan-reimbursement:' + key
                nodes.setdefault('monzo:category:financing', {'id':'monzo:category:financing','parent':'financing','label':'Financing movements','kind':'group'})
                mirror = lines.setdefault(receipt_id, {'id':receipt_id, 'parent':'monzo:category:financing', 'label':repayment['name'] + ' — loan repayment', 'kind':'line', 'category':repayment['category'], 'history':{}, 'transactions':0})
                mirror.update(reimbursement_of=loan['line_id'], suggestion={
                    'frequency':'monthly', 'base':suggestion['base'], 'sign':1, 'growth':0, 'anchor':suggestion['anchor'],
                    'confidence':'Mirrors the lender instalment', 'note':'Reimbursement follows the linked loan payment schedule.'})
                loan['reimbursement'] = {'name':repayment['name'], 'line_id':receipt_id, 'balance':loan['balance'], 'monthly_payment':suggestion['base'], 'remaining_term':loan['mortgage']['remaining_term']}

    for account, bank in zip(accounts, bank_accounts):
        entries = defaultdict(list)
        amounts = defaultdict(int)
        for row in account_rows[account['id']]:
            month = row['date'][:7]
            amounts[month] += row['_cents']
            entries[month].append({key: value for key, value in row.items() if not key.startswith('_')})
        position = account_balance(account)
        bank_months = {}
        for month in reversed(list(months_between(account['cache']['coverage_start'], account.get('statement_as_of', as_of)))):
            end = position
            position -= amounts[month]
            bank_months[month] = {'count': len(entries[month]), 'amount': amounts[month] / 100, 'opening': position / 100, 'closing': end / 100}
            entries[month].sort(key=lambda row: (row['created'], row['id']))
        ledger_accounts.append({**bank, 'key': hashlib.sha256(account['id'].encode()).hexdigest()[:24],
                                'opening': position / 100, 'months': bank_months, 'rows': dict(entries),
                                'coverage_start': account['cache']['coverage_start'],
                                'coverage_since': coverage_time(account).astimezone(dt.timezone.utc).isoformat(),
                                'zero_before_opening': zero_before[account['id']],
                                **({'pot_catalog': account['pot_catalog']} if 'pot_catalog' in account else {}),
                                **({'reserved_cash': reserved_by_account[account['id']]} if reserved_by_account[account['id']] else {})})
    closing_cash = sum(account_balance(account) for account in accounts)
    cash_history = {}
    position = closing_cash
    for month in reversed(all_months):
        end = position
        position -= flows[month]
        cash_history[month] = {'opening': position / 100, 'closing': end / 100, 'adjustment': 0}
    latest = month_add(as_of, -1)
    snapshot = {
        'schema_version': 2, 'provider': 'monzo', 'currency': 'GBP', 'as_of': as_of,
        'generated_at': imported_at, 'data_updated_at': imported_at, 'import_completed_at': imported_at,
        'months': all_months, 'cash': closing_cash / 100, 'cash_accounts': bank_accounts,
        'history_accounts': [account['name'] for account in accounts], 'cash_history': cash_history,
        'latest_full_month': latest, 'metrics': {'receipts': inflows[latest] / 100, 'payments': outflows[latest] / 100, 'net': (inflows[latest] - outflows[latest]) / 100},
        'nodes': list(nodes.values()) + list(lines.values()),
        'loans': loans, 'feeds': [{'name': 'Monzo transactions', 'status': 'Complete', 'complete': imported_at}],
        'warnings': list(dict.fromkeys(warnings)), 'control_difference': 0,
        'reconciliation_revision': reconciliation.get('revision', 0), 'reconciliation_version': RECONCILIATION_VERSION,
        'basis': 'GBP movements in selected Monzo and imported statement accounts. Identified paired bank transfers cancel in combined cash.' if reconciliation.get('statement_accounts') else 'GBP movements in selected Monzo accounts. Identified paired bank transfers cancel in combined cash.',
        'history_basis': 'Reconstructed from the latest available bank account balances and imported transactions.' + (' Monzo totals include the account’s own pots.' if consolidated else ''),
        'recurring_sales': {'complete': True, 'templates': [], 'invoices': []},
        'bills': {'bills': [], 'supplier_terms': {}, 'outstanding': 0}, 'vat': {}, 'debt_history': {},
        'reconciliation': {'accounts': []}, 'monzo_history_from': common_start,
    }
    ledger = {'as_of': as_of, 'xero_updated': imported_at, 'provider': 'monzo', 'accounts': ledger_accounts, 'reconciliation_revision': reconciliation.get('revision', 0), 'reconciliation_version': RECONCILIATION_VERSION}
    snapshot['account_cash_history'] = account_cash_history(ledger, common_start)
    reserves = [item for items in reserved_by_account.values() for item in items]
    if reserves:
        snapshot['reserved_cash'] = reserves

    # Restricted assets are statement evidence only. They never enter the cash accounts,
    # transaction ledger, combined balances or household cash forecast.
    assets = []
    for key, asset in (reconciliation.get('retirement_assets') or {}).items():
        entry = {field: asset[field] for field in ('name', 'provider', 'value', 'as_of', 'contributions', 'returns', 'fees', 'opened', 'monthly_contribution', 'access_age', 'history') if field in asset}
        entry['id'] = key
        assets.append(entry)
    if assets:
        snapshot['retirement_assets'] = assets
    return snapshot, ledger
