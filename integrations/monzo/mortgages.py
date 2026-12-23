"""Private user-entered mortgage terms and estimated balances from recorded payments."""
import calendar
import datetime as dt
import math
import re
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP


def cents(value):
    return int((Decimal(str(value)) * 100).quantize(Decimal('1'), rounding=ROUND_HALF_UP))


# Match a repayment to an entered mortgage using the available counterparty identification rules.
def match_mortgage(entry, label, bank_id, mortgages):
    amount = entry.get('amount', 0)
    metadata = entry.get('metadata') or {}
    # An explicitly returned repayment is a credit against the same loan.
    reference = ' '.join(str(value or '') for value in (entry.get('notes'), entry.get('description'), metadata.get('notes')))
    returned = amount > 0 and re.search(r'\b(?:return of payment|returned payment|payment returned)\b', reference, re.I)
    if amount == 0 or (amount > 0 and not returned):
        return None
    counterparty = entry.get('counterparty') or {}
    references = [entry.get('description'), entry.get('notes'), counterparty.get('account_number'), metadata.get('notes')]
    digits = [re.sub(r'[^0-9]', '', str(value or '')) for value in references]
    matches = []
    for key, mortgage in mortgages.items():
        if mortgage.get('bank_id') and mortgage['bank_id'] != bank_id:
            continue
        payee = mortgage.get('match_payee')
        if payee:
            if ' '.join(label.casefold().split()) != ' '.join(payee.casefold().split()):
                continue
            # Multiple obligations may share the same payee. Match a stable
            # payment reference prefix or a specifically identified opening payment.
            prefix = mortgage.get('match_reference_prefix')
            initial_ids = mortgage.get('match_transaction_ids') or []
            if prefix or initial_ids:
                if entry.get('id') not in initial_ids and not (prefix and any(str(ref or '').strip().startswith(prefix) for ref in references)):
                    continue
            matches.append(key)
        else:
            number = re.sub(r'[^0-9]', '', mortgage.get('account_number', ''))
            if len(number) == 8 and any(number in ref for ref in digits):
                matches.append(key)
    return matches[0] if len(matches) == 1 else None


# Choose the rate applicable to the requested date, including scheduled follow-on terms.
def annual_rate_on(mortgage, date):
    if mortgage.get('repayment_style') == 'contractual_balance':
        return 0
    if mortgage.get('follow_on_rate') is not None and mortgage.get('rate_until') and date > mortgage['rate_until']:
        return mortgage['follow_on_rate']
    return mortgage['rate']


def remaining_term(balance, rate, payment):
    if balance <= 0:
        return 1
    monthly_rate = rate / 1200
    if payment <= balance * monthly_rate or payment <= 0:
        return 600
    months = math.ceil(math.log(payment / (payment - balance * monthly_rate)) / math.log1p(monthly_rate)) if monthly_rate else math.ceil(balance / payment)
    return max(1, min(months, 600))


def lender_term_at(mortgage, date):
    """Adjust a lender-confirmed term for elapsed calendar months."""
    term = mortgage.get('lender_term') or {}
    months = term.get('months')
    if not isinstance(months, int) or not 1 <= months <= 600 or not term.get('as_of'):
        return None
    verified = dt.date.fromisoformat(term['as_of'])
    current = dt.date.fromisoformat(date)
    elapsed = (current.year - verified.year) * 12 + current.month - verified.month
    return max(1, min(600, months - elapsed))


def amortising_payment(balance, rate, term):
    monthly = rate / 1200
    return cents(balance * monthly / (1 - (1 + monthly) ** -term) if monthly else balance / term) / 100


def next_payment(as_of, day):
    date = dt.date.fromisoformat(as_of)
    due = date.replace(day=min(day, calendar.monthrange(date.year, date.month)[1]))
    if due <= date:
        start = (date.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
        due = start.replace(day=min(day, calendar.monthrange(start.year, start.month)[1]))
    return due.isoformat()


# Derive the forecast loan record using the supplied statement balance and repayment evidence.
def mortgage_record(key, mortgage, rows, as_of):
    # The entered balance is the authoritative starting point. Later recorded
    # instalments estimate equity growth; update the statement balance when verified.
    balance = cents(mortgage['balance'])
    interest_only = mortgage.get('repayment_style') == 'interest_only'
    open_ended = bool(mortgage.get('open_ended'))
    funding_account = mortgage.get('funding_account', bool(mortgage.get('match_payee')))
    external = mortgage.get('external_payments') or []
    lender_history = mortgage.get('lender_history') or []
    lender_months = {row['date'][:7]: row for row in lender_history if row['date'] <= as_of}
    # A payment made directly to the lender after a live balance was viewed is
    # separate from any transfer funding an external account. Apply it once to
    # that specific observation until a replacement balance is entered.
    pending = mortgage.get('lender_payment_after_balance') or {}
    pending_applied = (pending.get('date', '') <= as_of and
                       pending.get('balance_as_of') == mortgage['balance_as_of'] and
                       pending.get('observed_balance') == mortgage['balance'] and
                       pending.get('amount', 0) > 0)
    if pending_applied:
        balance = max(0, balance - cents(pending['amount']))
    after = defaultdict(list)
    starting_rate = annual_rate_on(mortgage, mortgage['balance_as_of'])
    for row in [*rows, *external]:
        if mortgage['balance_as_of'] < row['date'] <= as_of and (row['amount'] < 0 or row.get('mortgage_return')):
            after[row['date'][:7]].append(row)
    # Only net paid months settle instalments; returned cash must not reduce principal.
    after = {month: items for month, items in after.items()
             if sum(cents(-r['amount']) for r in items) > 0
             and not (pending_applied and month == pending['date'][:7])}
    initial_term = 600 if open_ended else (lender_term_at(mortgage, mortgage['balance_as_of']) or
                                           remaining_term(mortgage['balance'], starting_rate, mortgage['payment']))
    for elapsed, month in enumerate(sorted(after)):
        items = after[month]
        paid = sum(cents(-r['amount']) for r in items)
        rate = annual_rate_on(mortgage, max(r['date'] for r in items))
        if funding_account:
            target = mortgage['payment'] if rate == starting_rate else amortising_payment(balance / 100, rate, max(1, initial_term - elapsed))
            paid = min(paid, cents(target))
        interest = cents(balance / 100 * rate / 1200)
        if not interest_only:
            balance = max(0, balance - paid + interest)
    current = balance / 100
    rate = annual_rate_on(mortgage, as_of)
    term = 600 if open_ended else remaining_term(current, rate, mortgage['payment']) if mortgage.get('kind') in ('utility_arrears', 'tax_arrears') else max(1, initial_term - len(after))
    # A contractual instalment count falls as payments are recorded, even if
    # the stated balance contains a small final-instalment rounding remainder.
    if not open_ended and mortgage.get('repayment_style') != 'contractual_balance':
        term = lender_term_at(mortgage, as_of) or term
    planned_payment = mortgage['payment'] if rate == starting_rate else amortising_payment(current, rate, term)
    funding_extra = mortgage['cash_payment'] - mortgage['payment']
    # Renewal offers are forecasts; a statement or later confirmed terms still
    # determine the historic and current balance/rate.
    renewal = mortgage.get('planned_renewal')
    if renewal and mortgage.get('rate_until'):
        expected_start = (dt.date.fromisoformat(mortgage['rate_until']) + dt.timedelta(days=1)).isoformat()
        if renewal.get('starts_on') != expected_start:
            renewal = None
    else:
        renewal = None
    safe = {field: mortgage.get(field) for field in ('name','lender','property_value','principal','settled','balance_as_of','rate','rate_until','follow_on_rate','payment','cash_payment','estimated_payment','early_repayment_charge','payment_day','kind','open_ended','repayment_style','provisional','provisional_reason','lender_term','annual_statement','early_repayment_quote','payment_plan_start','payment_plan_end')}
    safe.update(id=key, statement_balance=mortgage['balance'], account_last4=mortgage.get('account_number','')[-4:], sort_code=mortgage.get('sort_code',''), funding_account=funding_account, balance_estimated=(bool(after) or pending_applied) and not interest_only, remaining_term=None if open_ended else term, lender_history=[row for row in lender_history if row['date'] <= as_of], lender_payment_after_balance=pending if pending_applied else None, planned_renewal=renewal)
    quote = mortgage.get('early_repayment_quote') or {}
    if quote.get('ends_on') and quote['ends_on'] == mortgage.get('rate_until') and as_of >= quote['ends_on']:
        safe['early_repayment_charge'] = 0
    loan = {'name': mortgage['name'], 'line_id': 'monzo:mortgage:' + key, 'balance': current, 'mortgage': safe}
    if external:
        loan['recorded_payments'] = [{'date': row['date'], 'amount': row['amount'], 'source': row.get('source', mortgage['lender'])} for row in external if row['date'] <= as_of]
    terms = {'balance': current, 'rate': rate, 'term': term, 'payment': planned_payment, 'funding_extra': funding_extra}
    if interest_only:
        terms.update(repayment_style='interest_only', open_ended=open_ended)
    if mortgage.get('rate_until') and mortgage.get('follow_on_rate') is not None and as_of <= mortgage['rate_until']:
        terms.update(rate_until=mortgage['rate_until'], follow_on_rate=mortgage['follow_on_rate'])
    if renewal:
        terms['planned_renewal'] = {key: renewal[key] for key in ('rate','starts_on','ends_on')}
    anchor = next_payment(as_of, mortgage['payment_day'])
    current_month = as_of[:7]
    current_rows = [row for row in rows if row['date'][:7] == current_month and row['date'] <= as_of]
    lender_paid = lender_months.get(current_month, {}).get('payment', 0) >= planned_payment - 0.005
    if not lender_paid and any(row.get('mortgage_return') for row in current_rows):
        current_paid = sum(cents(-row['amount']) for row in current_rows)
        if current_paid < cents(planned_payment + funding_extra):
            # Keep the current instalment in the schedule until its replacement payment clears.
            day = min(mortgage['payment_day'], calendar.monthrange(int(current_month[:4]), int(current_month[5:]))[1])
            anchor = f'{current_month}-{day:02d}'
    suggestion = {'frequency':'loan', 'base':planned_payment + funding_extra, 'sign':-1, 'growth':0, 'anchor':anchor, 'loan':terms, 'confidence':'Contractual instalment balance including interest' if mortgage.get('repayment_style') == 'contractual_balance' else 'Entered loan terms; estimated repayment and remaining term'}
    return loan, suggestion
