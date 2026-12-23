"""Apply private transaction decisions and learned payee rules to normalized Monzo rows."""
import hashlib
import json
import re
from pathlib import Path

CATALOG = json.loads(Path(__file__).with_name('category_catalog.json').read_text())
RECONCILIATION_VERSION = 19


# Map legacy category identifiers to the current catalogue before comparing or storing a decision.
def canonical_category(category):
    return CATALOG.get(category, {}).get('alias_of', category)


def categories(state):
    result = {key: value for key, value in CATALOG.items() if 'alias_of' not in value}
    result.update((state.get('categories') or {}))
    for key, mortgage in (state.get('mortgages') or {}).items():
        loan = mortgage.get('kind') in ('family_loan', 'personal_loan', 'utility_arrears', 'tax_arrears')
        result[f'mortgage:{key}'] = {'label': f'{"Loan" if loan else "Mortgage"} — {mortgage["name"]}', 'root': 'financing',
                                    'spending_group': 'financing' if loan else 'mortgages'}
    result.update({f'salary:{key}': {'label': f'Salary — {name}', 'root': 'sales'}
                   for key, name in (state.get('salary_sources') or {}).items()})
    return result


def category_info(category, catalog):
    return catalog.get(canonical_category(category), {'label': category.replace('_', ' ').capitalize(), 'root': 'operating'})


def category_path(category, catalog):
    """Return the root-most category through its child, with a safe flat fallback."""
    root = category_info(category, catalog)['root']
    path = [category]
    while True:
        parent = category_info(path[-1], catalog).get('parent_category')
        if not parent:
            return list(reversed(path))
        if not isinstance(parent, str) or parent not in catalog or catalog[parent]['root'] != root or parent in path:
            return [category]
        path.append(parent)


def payee_keys(row):
    name = ' '.join(row['description'].casefold().split())
    direction = 'in' if row['amount'] > 0 else 'out'
    key = hashlib.sha256(f'{direction}\0{name}'.encode()).hexdigest()
    account_key = hashlib.sha256(f'{row["bank_id"]}\0{key}'.encode()).hexdigest()
    return key, account_key



def counterparty_account_key(bank_id, amount, counterparty):
    """Match exact bank details, direction and destination without publishing the details."""
    number = re.sub(r'[^0-9]', '', str(counterparty.get('account_number') or ''))
    sort_code = re.sub(r'[^0-9]', '', str(counterparty.get('sort_code') or ''))
    if len(number) != 8 or len(sort_code) != 6:
        return None
    direction = 'in' if amount > 0 else 'out'
    return hashlib.sha256(f'{bank_id}\0{direction}\0{sort_code}\0{number}'.encode()).hexdigest()


def loan_reimbursement_category(row, state):
    """Match a confirmed monthly reimbursement to the associated loan terms."""
    if row['amount'] <= 0:
        return None
    description = ' '.join(row['description'].casefold().split())
    for mortgage in (state.get('mortgages') or {}).values():
        match = mortgage.get('reimbursement') or {}
        payer = ' '.join(match.get('match_payee', '').casefold().split())
        if (payer and payer == description and row['bank_id'] == match.get('bank_id') and
                row['date'] >= match.get('from', '') and round(row['amount'] * 100) == round(mortgage['cash_payment'] * 100)):
            return match.get('category')
    return None


# Apply explicit transaction decisions and the applicable matching rules in their defined precedence.
def classify(row, state, catalog):
    base = canonical_category(row.get('base_category', row['category']))
    row['base_category'] = base
    payee, account_payee = payee_keys(row)
    row['reconciliation_payee'] = payee
    row['reconciliation_account_payee'] = account_payee
    row.pop('reconciliation_source_label', None)
    row.pop('reconciliation_rule_kind', None)
    row.pop('income_attribution', None)
    row.pop('mortgage_return', None)
    if row['internal_transfer'] or row.get('managed_transfer') or base == 'pots':
        category = 'transfers' if row['internal_transfer'] or row.get('managed_transfer') else 'pots'
        row.update(category=category, category_label=category_info(category, catalog)['label'], _rule_category=category, _root='other', transfer=True, reconciliation_status='automatic')
        return
    decisions = state.get('transactions') or {}
    mortgage = row.get('mortgage_match')
    if mortgage and mortgage in (state.get('mortgages') or {}):
        category = 'mortgage:' + mortgage
        row.update(category=category, category_label=category_info(category, catalog)['label'], _rule_category=category, _root='financing', transfer=False, reconciliation_status='automatic', reconciliation_rule_kind='mortgage')
        if row['amount'] > 0:
            row['mortgage_return'] = True
        return
    bank_rule = (state.get('counterparty_rules') or {}).get(row.get('reconciliation_counterparty'), {})
    reference = ' '.join((row.get('reference') or '').casefold().split())
    reference_rule = (state.get('reference_rules') or {}).get(payee + ':' + reference) if reference else None
    rule = reference_rule or bank_rule.get('category') or (state.get('account_payees') or {}).get(account_payee) or (state.get('payees') or {}).get(payee)
    if not rule:
        rule = next((category for pattern, category in (state.get('merchant_patterns') or {}).items() if pattern.casefold() in row['description'].casefold()), None)
    decision = decisions.get(row['id'])
    reimbursement = None if decision else loan_reimbursement_category(row, state)
    if reimbursement:
        rule = reimbursement
    if rule:
        rule = canonical_category(rule)
    if decision:
        decision = canonical_category(decision)
    category = decision or rule or base
    if category.startswith('salary:') and row['amount'] <= 0:
        category = base
        decision = rule = None
    if reimbursement:
        row['reconciliation_rule_kind'] = 'loan_reimbursement'
    elif reference_rule and not decision:
        row['reconciliation_rule_kind'] = 'reference'
    elif bank_rule.get('category') and category == canonical_category(bank_rule['category']):
        if bank_rule.get('label'):
            row['reconciliation_source_label'] = bank_rule['label']
        if not decision:
            row['reconciliation_rule_kind'] = 'bank_account'
    attribution = (state.get('income_attributions') or {}).get(row['id'])
    if not decision and category == 'income' and row['amount'] > 0 and attribution:
        parts = attribution.get('parts') or {}
        if (parts and sum(parts.values()) == round(row['amount'] * 100) and
                all(type(cents) is int and cents > 0 and (key == 'income' or key.startswith('salary:') and key in catalog)
                    for key, cents in parts.items())):
            category = next(iter(parts)) if len(parts) == 1 else 'salary'
            row['income_attribution'] = attribution
            row.update(category=category, category_label=category_info(category, catalog)['label'],
                       _rule_category=rule or base, _root='sales', transfer=False,
                       reconciliation_status='confirmed', reconciliation_rule_kind='income_attribution')
            return
    statement_source = row.get('source') != 'Monzo' and category == base and category.startswith('salary:') and category in catalog
    root = category_info(category, catalog)['root']
    row.update(category=category, category_label=category_info(category, catalog)['label'], _rule_category=rule or base, _root=root, transfer=root == 'other',
               reconciliation_status='confirmed' if decision or statement_source else 'rule' if rule else 'pending')
