"""Supplement a personal Monzo workspace with privately imported bank statements."""
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
import hashlib
from zoneinfo import ZoneInfo

LONDON = ZoneInfo('Europe/London')


# Supplement the imported Monzo statement with each enabled private statement account.
def include_statements(accounts, rows, state, as_of):
    registered = state.get('statement_accounts') or {}
    old_statement_ids = {a['id'] for a in accounts if a.get('source') == 'statement'}
    accounts = [a for a in accounts if a['id'] not in old_statement_ids]
    rows = [r for r in rows if r['bank_id'] not in old_statement_ids]
    monzo = {r['id']: r for r in rows}
    for row in rows:
        if row.pop('statement_transfer', False):
            row.update(internal_transfer=False, managed_transfer=False)
            row.pop('statement_transfer_date', None)
    for key, statement in registered.items():
        start, end = statement['coverage_start'], statement['as_of']
        if end > as_of:
            # The snapshot can only include a statement whose closing date has arrived.
            continue
        accounts.append({'id': key, 'name': statement['name'], 'source': 'statement',
                         'statement_as_of': end, 'statement_revision': statement.get('revision', 1),
                         'balance': {'balance': statement['balance_cents'], 'currency': 'GBP'},
                         'cache': {'coverage_start': start}})
        duplicate_counts = defaultdict(int)
        for position, entry in enumerate(statement['transactions']):
            day, amount, description = entry['date'], entry['cents'], entry['description']
            if amount == 0 or not start <= day <= end:
                continue
            digest = hashlib.sha256(f'{key}\0{day}\0{amount}\0{description}'.encode()).hexdigest()[:24]
            duplicate_counts[digest] += 1
            source_id = f'{digest}-{duplicate_counts[digest]}'
            created = datetime.combine(date.fromisoformat(day), time(12), tzinfo=LONDON) + timedelta(microseconds=position)
            category = entry.get('category', 'income' if amount > 0 else 'general')
            linked = monzo.get(entry.get('linked_id'))
            paired = bool(linked and linked['_cents'] == -amount and abs((date.fromisoformat(linked['date'])-date.fromisoformat(day)).days) <= 2 and not linked['internal_transfer'])
            if paired:
                linked.update(internal_transfer=True, managed_transfer=True, statement_transfer=True, statement_transfer_date=day)
            rows.append({'id': f'Statement:{key}:{source_id}', 'source_id': source_id, 'bank_id': key,
                         'date': day, 'created': created.astimezone(timezone.utc).isoformat(timespec='microseconds'),
                         'amount': amount / 100, '_cents': amount, 'description': description[:250],
                         'reference': entry.get('reference','')[:200], 'source': statement.get('source_name', 'Bank statement'),
                         'category': category, 'base_category': category, 'monzo_category': category,
                         'invoice_id': None, 'invoice_type': None, 'planned_date': None,
                         'transfer': paired, 'internal_transfer': paired, 'managed_transfer': paired,
                         'transfer_id': linked['id'] if paired else None, 'statement_transfer': paired,
                         'statement_transfer_date': linked['date'] if paired else None,
                         'reconciled': True, 'mortgage_match': entry.get('loan_id')})
    return accounts, rows
