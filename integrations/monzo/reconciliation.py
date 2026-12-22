"""Apply private transaction decisions and learned payee rules to normalized Monzo rows."""
import hashlib
import json
from pathlib import Path

CATALOG = json.loads(Path(__file__).with_name('category_catalog.json').read_text())
RECONCILIATION_VERSION = 2


def canonical_category(category):
    return CATALOG.get(category, {}).get('alias_of', category)


def categories(state):
    result = {key: value for key, value in CATALOG.items() if 'alias_of' not in value}
    result.update((state.get('categories') or {}))
    result.update({f'salary:{key}': {'label': f'Salary — {name}', 'root': 'sales'}
                   for key, name in (state.get('salary_sources') or {}).items()})
    return result


def category_info(category, catalog):
    return catalog.get(canonical_category(category), {'label': category.replace('_', ' ').capitalize(), 'root': 'operating'})


def payee_keys(row):
    name = ' '.join(row['description'].casefold().split())
    direction = 'in' if row['amount'] > 0 else 'out'
    key = hashlib.sha256(f'{direction}\0{name}'.encode()).hexdigest()
    account_key = hashlib.sha256(f'{row["bank_id"]}\0{key}'.encode()).hexdigest()
    return key, account_key


def classify(row, state, catalog):
    base = canonical_category(row.get('base_category', row['category']))
    row['base_category'] = base
    payee, account_payee = payee_keys(row)
    row['reconciliation_payee'] = payee
    row['reconciliation_account_payee'] = account_payee
    if row['internal_transfer'] or base == 'pots':
        category = 'transfers' if row['internal_transfer'] else 'pots'
        row.update(category=category, category_label=category_info(category, catalog)['label'], _rule_category=category, _root='other', transfer=True, reconciliation_status='automatic')
        return
    decisions = state.get('transactions') or {}
    rule = (state.get('account_payees') or {}).get(account_payee) or (state.get('payees') or {}).get(payee)
    if not rule:
        rule = next((category for pattern, category in (state.get('merchant_patterns') or {}).items() if pattern.casefold() in row['description'].casefold()), None)
    decision = decisions.get(row['id'])
    if rule:
        rule = canonical_category(rule)
    if decision:
        decision = canonical_category(decision)
    category = decision or rule or base
    if category.startswith('salary:') and row['amount'] <= 0:
        category = base
        decision = rule = None
    root = category_info(category, catalog)['root']
    row.update(category=category, category_label=category_info(category, catalog)['label'], _rule_category=rule or base, _root=root, transfer=root == 'other',
               reconciliation_status='confirmed' if decision else 'rule' if rule else 'pending')
