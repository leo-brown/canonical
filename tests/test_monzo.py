"""Monzo uses synthetic account/transaction data; no OAuth or real API calls."""
import datetime as dt
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT / 'lib'))
sys.path.insert(0, str(ROOT))
from integrations.monzo import api, actuals
from monzo_refresh import merge_ranges, select_accounts
from ledger import publish_ledger


# Create a synthetic provider-format transaction for deterministic normalization tests.
def tx(id, amount, category='general', name='Shop', transfer=None, decline=None):
    return {'id': id, 'created': '2025-01-10T11:30:00Z', 'amount': amount, 'currency': 'GBP',
            'category': category, 'merchant': {'name': name}, 'settled': '2025-01-11T00:00:00Z',
            'metadata': {'transfer_id': transfer} if transfer else {}, 'decline_reason': decline}


def account(id, name, balance, *rows):
    return {'id': id, 'name': name, 'type': 'uk_retail_joint', 'balance': {'balance': balance, 'currency': 'GBP'},
            'cache': {'coverage_start': '2025-01-01', 'transactions': {row['id']: row for row in rows}}}


# Exercise coverage, classification and balance reconciliation without calling a live provider.
class MonzoActuals(unittest.TestCase):
    def test_multiple_accounts_preserve_balances_and_transfer_legs(self):
        first = account('acc_a', 'Joint', 15000, tx('a', 10000, 'income', 'Salary'), tx('b', -2000, 'groceries'), tx('c', -5000, 'transfers', 'Saving', 'shared'), tx('d', -3000, decline='INSUFFICIENT_FUNDS'))
        other = account('acc_b', 'Personal', 25000, tx('e', 5000, 'transfers', 'Saving', 'shared'))
        snapshot, ledger = actuals.build([first, other], '2025-01-20', '2025-01-20T12:00:00Z')
        self.assertEqual(snapshot['cash'], 400)
        self.assertEqual(snapshot['cash_history']['2025-01'], {'opening': 320, 'closing': 400, 'adjustment': 0})
        self.assertEqual([a['balance'] for a in ledger['accounts']], [150, 250])
        rows = [row for a in ledger['accounts'] for row in a['rows']['2025-01']]
        self.assertEqual(len(rows), 4)
        self.assertEqual(sum(row['amount'] for row in rows if row['internal_transfer']), 0)
        self.assertEqual(sum(row['amount'] for row in rows if not row['internal_transfer']), 80)
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            published = publish_ledger(state, ledger)
            self.assertEqual(published['transactions'], 4)
            index = json.loads((state/'ledger-index.json').read_text())
            self.assertEqual(len(index['accounts']), 2)
            self.assertEqual(index['provider'], 'monzo')

    def test_combined_history_excludes_partial_first_day(self):
        before = {**tx('before', -1000, 'groceries'), 'created': '2025-01-10T09:30:00Z'}
        after = {**tx('after', -2000, 'groceries'), 'created': '2025-01-10T13:30:00Z'}
        following = {**tx('following', -500, 'groceries'), 'created': '2025-01-11T11:00:00Z'}
        joint = account('acc_joint', 'Joint', 8000, after)
        joint['cache'].update(coverage_start='2025-01-10', coverage_since='2025-01-10T12:00:00Z')
        personal = account('acc_personal', 'Personal', 9000, before, following)
        snapshot, ledger = actuals.build([joint, personal], '2025-01-20', '2025-01-20T12:00:00Z')
        self.assertEqual(snapshot['monzo_history_from'], '2025-01-11')
        self.assertEqual(snapshot['cash_history']['2025-01']['opening'], 175)
        self.assertEqual(len(ledger['accounts'][0]['rows']['2025-01']), 1)
        self.assertEqual(len(ledger['accounts'][1]['rows']['2025-01']), 2)

    def test_ledger_order_is_chronological_when_clocks_go_back(self):
        earlier = {**tx('earlier', -100), 'created': '2025-10-26T00:50:00Z'}
        later = {**tx('later', -200), 'created': '2025-10-26T01:10:00Z'}
        bank = account('acc_main', 'Main', 1000, later, earlier)
        _, ledger = actuals.build([bank], '2025-10-27', '2025-10-27T12:00:00Z')
        rows = ledger['accounts'][0]['rows']['2025-10']
        self.assertEqual([row['source_id'] for row in rows], ['earlier', 'later'])
        self.assertTrue(all(row['date'] == '2025-10-26' for row in rows))

    def test_lender_verified_term_and_external_repayment_keep_cash_separate(self):
        from integrations.monzo.mortgages import mortgage_record
        terms = {'name':'Example mortgage','lender':'Example bank','balance':100000,'principal':130000,
                 'balance_as_of':'2025-03-23','rate':4,'rate_until':'2025-03-31','follow_on_rate':5,
                 'payment':1200,'cash_payment':1220,'payment_day':1,'funding_account':True,
                 'lender_term':{'months':120,'as_of':'2025-03-23'},
                 'lender_history':[{'date':'2025-03-23','payment':1200,'source':'Reported external payment'}],
                 'lender_payment_after_balance':{'date':'2025-03-23','balance_as_of':'2025-03-23','observed_balance':100000,'amount':1200}}
        rows = [{'date':'2025-03-01','amount':-1220}, {'date':'2025-03-01','amount':1220,'mortgage_return':True}]
        loan, suggestion = mortgage_record('example',terms,rows,'2025-03-23')
        self.assertEqual(loan['balance'],98800)
        self.assertEqual(loan['mortgage']['statement_balance'],100000)
        self.assertTrue(loan['mortgage']['balance_estimated'])
        self.assertEqual(suggestion['anchor'],'2025-04-01')
        self.assertEqual(suggestion['loan']['term'],120)
        self.assertEqual(suggestion['loan']['follow_on_rate'],5)
        renewal = {'rate':4.5,'starts_on':'2025-04-01','ends_on':'2027-02-28'}
        renewed, forecast = mortgage_record('example', {**terms,'planned_renewal':renewal},rows,'2025-03-23')
        self.assertEqual(renewed['mortgage']['rate'],4)
        self.assertEqual(renewed['balance'],loan['balance'])
        self.assertEqual(forecast['loan']['planned_renewal'],renewal)
        self.assertEqual(forecast['loan']['follow_on_rate'],5)
        self.assertEqual(len(loan['mortgage']['lender_history']),1)
        # A newly observed balance supersedes the reported payment adjustment.
        updated = {**terms,'balance':98800,'balance_as_of':'2025-03-24'}
        loan, _ = mortgage_record('example',updated,rows,'2025-03-24')
        self.assertEqual(loan['balance'],98800)
        self.assertFalse(loan['mortgage']['balance_estimated'])

    def test_contractual_instalment_count_changes_only_when_payment_is_recorded(self):
        from integrations.monzo.mortgages import mortgage_record
        terms = {'name':'Example instalment plan','lender':'Example lender','kind':'personal_loan',
                 'balance':100.03,'principal':125.03,'settled':25,'balance_as_of':'2025-01-20',
                 'rate':0,'payment':25,'cash_payment':25,'payment_day':3,'funding_account':False,
                 'repayment_style':'contractual_balance', 'lender_term':{'months':4,'as_of':'2025-01-20'}}
        loan, suggestion = mortgage_record('example',terms,[],'2025-02-01')
        self.assertEqual(loan['balance'],100.03)
        self.assertEqual(suggestion['loan']['term'],4)
        loan, suggestion = mortgage_record('example',terms,[{'date':'2025-02-03','amount':-25}],'2025-02-04')
        self.assertEqual(loan['balance'],75.03)
        self.assertEqual(suggestion['loan']['term'],3)

    def test_open_ended_family_loan_keeps_principal_and_financing_history(self):
        bank = account('acc_joint','Joint',100000,tx('interest',-17867,'financing','Example Family Fund'))
        terms={'name':'Family Fund','kind':'family_loan','lender':'Family','balance':160000,'principal':160000,'settled':0,'balance_as_of':'2025-01-01','rate':1.34,'payment':178.67,'cash_payment':178.67,'payment_day':17,'match_payee':'Example Family Fund','funding_account':False,'repayment_style':'interest_only','open_ended':True}
        snapshot,ledger=actuals.build([bank],'2025-01-20','2025-01-20T12:00:00Z',reconciliation={'mortgages':{'family':terms}})
        loan=snapshot['loans'][0];self.assertEqual(loan['balance'],160000)
        line=next(n for n in snapshot['nodes'] if n['id']==loan['line_id'])
        self.assertEqual(line['parent'],'monzo:category:financing')
        self.assertTrue(line['suggestion']['loan']['open_ended'])
        self.assertEqual(line['cash_events'][0]['amount'],-178.67)

    def test_energy_reference_rules_and_arrears_split_leave_bank_cash_unchanged(self):
        from integrations.monzo.reconciliation import payee_keys
        first = {**tx('electric1', -18000, 'general', 'Example energy'), 'notes': 'electric-dd'}
        second = {**tx('electric2', -12000, 'general', 'Example energy'), 'notes': 'electric-dd'}
        gas = {**tx('gas', -8000, 'general', 'Example energy'), 'notes': 'gas-dd'}
        bank = account('acc_a', 'Personal', 50000, first, second, gas)
        payee, _ = payee_keys({'bank_id':'acc_a','amount':-180,'description':'Example energy'})
        state = {'categories': {'electricity':{'label':'Electricity','root':'operating'}, 'gas':{'label':'Gas','root':'operating'}},
                 'reference_rules': {payee+':electric-dd':'electricity',payee+':gas-dd':'gas'},
                 'mortgages': {'arrears': {'name':'Example arrears','kind':'utility_arrears','lender':'Example energy','balance':250,
                    'principal':250,'settled':0,'balance_as_of':'2025-01-01','rate':0,'payment':100,'cash_payment':100,'payment_day':15,
                    'bank_id':'acc_a','energy_category':'electricity','match_reference':'electric-dd','repayment_style':'contractual_balance'}}}
        before, _ = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z')
        snapshot, ledger = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z', reconciliation=state)
        self.assertEqual(snapshot['cash_history'], before['cash_history'])
        self.assertEqual(len(ledger['accounts'][0]['rows']['2025-01']), 3)
        self.assertEqual(sum(r.get('utility_arrears_allocation',0) for r in ledger['accounts'][0]['rows']['2025-01']), 100)
        self.assertEqual(snapshot['loans'][0]['balance'], 150)
        self.assertEqual(snapshot['loans'][0]['mortgage']['remaining_term'], 2)
        amounts = {n['category']: n['history']['2025-01'] for n in snapshot['nodes'] if n['kind']=='line'}
        self.assertEqual(amounts, {'electricity':-200,'gas':-80,'mortgage:arrears':-100})

    def test_retirement_asset_is_excluded_from_available_cash(self):
        bank = account('acc_a', 'Personal', 10000)
        state = {'retirement_assets': {'pension': {'name': 'Example pension', 'provider': 'Example investor', 'value': 100000, 'as_of': '2025-01-20', 'history': []}}}
        snapshot, ledger = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z', reconciliation=state)
        self.assertEqual(snapshot['cash'], 100)
        self.assertEqual(len(snapshot['cash_accounts']), 1)
        self.assertEqual(len(ledger['accounts']), 1)
        self.assertEqual(snapshot['retirement_assets'][0]['value'], 100000)

    def test_household_policy_suppresses_variable_merchants_and_keeps_fixed_payees(self):
        bank = account('acc_a', 'Personal', 50000, tx('a', -1000, 'shopping', 'Example shop'), tx('b', -2000, 'bills', 'Example bill'))
        snapshot, _ = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z', reconciliation={
            'household_forecast_policy': {'variable_roots': ['cogs', 'operating'], 'fixed_payees': ['Example bill']}})
        lines = {n['label']: n for n in snapshot['nodes'] if n['kind'] == 'line'}
        self.assertEqual(lines['Example shop']['suggestion']['frequency'], 'excluded')
        self.assertEqual(lines['Example shop']['history']['2025-01'], -10)
        self.assertNotEqual(lines['Example bill']['suggestion']['confidence'], 'Variable purchases are planned through the household category allowance')

    def test_nested_categories_preserve_cash_history_and_variable_policy(self):
        bank = account('acc_a', 'Personal', 50000, tx('clothes', -5000, 'shopping', 'Example clothing'),
                       tx('refund', 1000, 'shopping', 'Example clothing'), tx('other', -2000, 'shopping', 'Example shop'))
        state = {'transactions': {'Monzo:acc_a:clothes':'clothes', 'Monzo:acc_a:refund':'clothes'},
                 'household_forecast_policy': {'variable_roots':['cogs'], 'fixed_payees':[]}}
        before, _ = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z')
        snapshot, ledger = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z', reconciliation=state)
        nodes = {n['id']: n for n in snapshot['nodes']}
        self.assertEqual(nodes['monzo:category:shopping']['parent'], 'cogs')
        self.assertEqual(nodes['monzo:category:clothes']['parent'], 'monzo:category:shopping')
        line = next(n for n in snapshot['nodes'] if n.get('label') == 'Example clothing')
        self.assertEqual(line['parent'], 'monzo:category:clothes')
        self.assertEqual(line['history']['2025-01'], -40)
        self.assertEqual(line['suggestion']['frequency'], 'excluded')
        self.assertEqual(snapshot['cash_history'], before['cash_history'])
        self.assertEqual(len(ledger['accounts'][0]['rows']['2025-01']), 3)

    def test_statement_income_split_preserves_one_bank_receipt(self):
        bank = account('acc_a', 'Personal', 350000, tx('receipt', 350000, 'income', 'Example clearing account'))
        source_a, source_b = 'salary:company-a', 'salary:company-b'
        receipt_id = 'Monzo:acc_a:receipt'
        state = {'salary_sources': {'company-a': 'Example A', 'company-b': 'Example B'},
                 'income_attributions': {receipt_id: {'parts': {source_a: 150000, source_b: 200000}, 'method': 'Exact recent combined amounts'}}}
        before, _ = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z')
        snapshot, ledger = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z', reconciliation=state)
        self.assertEqual(snapshot['cash_history'], before['cash_history'])
        self.assertEqual(snapshot['metrics'], before['metrics'])
        rows = ledger['accounts'][0]['rows']['2025-01']
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['amount'], 3500)
        self.assertEqual(rows[0]['income_attribution']['parts'], state['income_attributions'][receipt_id]['parts'])
        amounts = {n['label']: n['history']['2025-01'] for n in snapshot['nodes'] if n.get('category') in (source_a, source_b)}
        self.assertEqual(amounts, {'Example A': 1500, 'Example B': 2000})
        state['transactions'] = {receipt_id: source_a}
        updated, _ = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z', reconciliation=state)
        self.assertEqual(next(n['history']['2025-01'] for n in updated['nodes'] if n.get('category') == source_a), 3500)

    def test_statement_account_pairs_transfers_and_preserves_each_bank_balance(self):
        bank = account('acc_a', 'Personal', 350000, tx('receipt', 350000, 'income', 'Example clearing account'))
        state = {'salary_sources': {'example': 'Example company'}, 'statement_accounts': {'statement:example': {
            'name': 'Example bank', 'coverage_start': '2025-01-01', 'as_of': '2025-01-20', 'balance_cents': 10000,
            'transactions': [{'date': '2025-01-10', 'description': 'Company dividend', 'cents': 350000, 'category': 'salary:example'},
                             {'date': '2025-01-10', 'description': 'Transfer', 'cents': -350000, 'linked_id': 'Monzo:acc_a:receipt', 'category': 'transfers'}]}}}
        snapshot, ledger = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z', reconciliation=state)
        self.assertEqual(snapshot['cash'], 3600)
        self.assertEqual([a['balance'] for a in snapshot['cash_accounts']], [3500, 100])
        self.assertEqual(snapshot['cash_history']['2025-01']['opening'], 100)
        recorded = [r for a in ledger['accounts'] for r in a['rows']['2025-01']]
        self.assertEqual(len(recorded), 3)
        self.assertEqual(sum(r['amount'] for r in recorded if r['internal_transfer']), 0)
        source = next(n for n in snapshot['nodes'] if n.get('category') == 'salary:example')
        self.assertEqual(source['history']['2025-01'], 3500)
        self.assertEqual(ledger['accounts'][1]['source'], 'statement')

    def test_contractual_loan_with_external_history(self):
        bank = account('acc_a', 'Personal', 50000)
        terms = {'name': 'Example loan', 'kind': 'personal_loan', 'lender': 'Example bank', 'balance': 5500,
                 'principal': 5000, 'settled': 100, 'balance_as_of': '2025-01-20', 'rate': 8.9,
                 'payment': 100, 'cash_payment': 100, 'payment_day': 15, 'bank_id': 'external',
                 'repayment_style': 'contractual_balance', 'external_payments': [{'date': '2025-01-15', 'amount': -100, 'source': 'Example bank'}]}
        snapshot, ledger = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z', reconciliation={'mortgages': {'personal': terms}})
        loan = snapshot['loans'][0]
        self.assertEqual(loan['balance'], 5500)
        self.assertEqual(loan['mortgage']['rate'], 8.9)
        self.assertEqual(loan['recorded_payments'][0]['amount'], -100)
        suggestion = next(n['suggestion'] for n in snapshot['nodes'] if n['id'] == loan['line_id'])
        self.assertEqual(suggestion['loan']['term'], 55)
        self.assertEqual(suggestion['loan']['rate'], 0)
        self.assertEqual(snapshot['cash'], 500)

    def test_linked_loan_reimbursement_is_financing_not_income(self):
        bank = account('acc_a','Personal',50000,tx('payment',-10000,'cash','Lender'),tx('receipt',10000,'income','Company'),tx('earnings',50000,'income','Company'))
        terms = {'name':'Example loan','kind':'personal_loan','lender':'Lender','balance':1500,'principal':1500,
                 'settled':100,'balance_as_of':'2025-01-20','rate':8.9,'payment':100,'cash_payment':100,'payment_day':15,
                 'match_payee':'Lender','bank_id':'acc_a','repayment_style':'contractual_balance',
                 'reimbursement':{'name':'Company','category':'example_reimbursement','match_payee':'Company','bank_id':'acc_a','from':'2025-01-01'}}
        state = {'mortgages':{'personal':terms},'categories':{'example_reimbursement':{'label':'Company loan repayment','root':'financing'}}}
        snapshot, ledger = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z', reconciliation=state)
        rows = {row['source_id']:row for row in ledger['accounts'][0]['rows']['2025-01']}
        self.assertEqual(rows['receipt']['category'],'example_reimbursement')
        self.assertEqual(rows['earnings']['category'],'income')
        mirror = next(node for node in snapshot['nodes'] if node.get('reimbursement_of'))
        self.assertEqual(mirror['parent'],'monzo:category:financing')
        self.assertEqual(mirror['history']['2025-01'],100)
        self.assertEqual(mirror['reimbursement_of'],snapshot['loans'][0]['line_id'])
        self.assertEqual(snapshot['loans'][0]['reimbursement']['balance'],1500)
        self.assertEqual(snapshot['cash'],500)

    def test_mortgages_match_payments_without_duplicate_cash_and_retain_terms(self):
        a = {**tx('mortgage',-140000,'cash','Example lender'),'notes':'MTG 12345678'}
        b = tx('funding',-205000,'transfers','Example funding account')
        account_data = account('acc_joint','Joint',100000,a,b)
        common = {'lender':'Example bank','account_number':'12345678','sort_code':'12-34-56','property_value':425000,'principal':283708,'balance':221733,'settled':61974,'balance_as_of':'2025-01-20','rate':4.62,'rate_until':'2027-03-31','follow_on_rate':None,'payment':1400,'cash_payment':1400,'estimated_payment':1400,'early_repayment_charge':1,'payment_day':6,'bank_id':'acc_joint'}
        state={'revision':1,'mortgages':{'ground':{**common,'name':'Ground'},'upper':{**common,'name':'Upper','account_number':'87654321','match_payee':'Example funding account','rate':5.5,'follow_on_rate':8.24,'payment':2028,'cash_payment':2050,'payment_day':1}}}
        before,_=actuals.build([account_data],'2025-01-20','2025-01-20T12:00:00Z')
        after,ledger=actuals.build([account_data],'2025-01-20','2025-01-20T12:00:00Z',reconciliation=state)
        self.assertEqual(before['cash_history'],after['cash_history'])
        self.assertEqual(len(after['loans']),2)
        names={x['name']:x for x in after['loans']}
        self.assertEqual(names['Ground']['balance'],221733)
        self.assertEqual(names['Ground']['mortgage']['account_last4'],'5678')
        nodes={n['id']:n for n in after['nodes']}
        self.assertEqual(nodes['monzo:mortgage:ground']['history']['2025-01'],-1400)
        self.assertEqual(nodes['monzo:mortgage:upper']['history']['2025-01'],-2050)
        self.assertEqual(nodes['monzo:mortgage:upper']['suggestion']['loan']['funding_extra'],22)
        self.assertEqual(nodes['monzo:mortgage:upper']['suggestion']['loan']['follow_on_rate'],8.24)
        self.assertTrue(all(r['reconciliation_rule_kind']=='mortgage' for r in ledger['accounts'][0]['rows']['2025-01']))

    def test_separate_tax_arrears_plans_match_reference_prefix_and_opening_payment(self):
        def payment(id, date, reference, amount=-10000):
            return {**tx(id, amount, 'tax', 'Example tax authority'), 'created':date+'T12:00:00Z', 'notes':reference}
        bank = account('acc_joint', 'Joint', 100000,
                       payment('opening-a','2025-01-10',''), payment('opening-b','2025-01-12',''),
                       payment('later-a','2025-02-10','111222333'), payment('later-b','2025-02-12','444555666'),
                       payment('unrelated-tax','2025-02-14','999000111',-60000))
        common = {'kind':'tax_arrears','lender':'Example tax authority','match_payee':'Example tax authority',
                  'rate':0,'payment':100,'cash_payment':100,'payment_day':10,'funding_account':False,
                  'repayment_style':'contractual_balance','balance_as_of':'2025-01-01'}
        state = {'mortgages':{
            'a':{**common,'name':'Plan A','balance':300,'principal':300,'match_reference_prefix':'111222','match_transaction_ids':['opening-a']},
            'b':{**common,'name':'Plan B','balance':400,'principal':400,'payment_day':12,'match_reference_prefix':'444555','match_transaction_ids':['opening-b']}}}
        before,_ = actuals.build([bank],'2025-02-20','2025-02-20T12:00:00Z')
        snapshot,ledger = actuals.build([bank],'2025-02-20','2025-02-20T12:00:00Z',reconciliation=state)
        self.assertEqual(snapshot['cash_history'],before['cash_history'])
        self.assertEqual({loan['name']:loan['balance'] for loan in snapshot['loans']},{'Plan A':100,'Plan B':200})
        lines = {n['id']:n for n in snapshot['nodes']}
        for key,term in [('a',1),('b',2)]:
            line=lines['monzo:mortgage:'+key]
            self.assertEqual(line['history'],{'2025-01':-100,'2025-02':-100})
            self.assertEqual(line['parent'],'monzo:category:financing')
            self.assertEqual(line['suggestion']['loan']['term'],term)
        feb=ledger['accounts'][0]['rows']['2025-02']
        self.assertEqual({row['source_id']:row['category'] for row in feb}, {'later-a':'mortgage:a','later-b':'mortgage:b','unrelated-tax':'tax'})

    def test_returned_mortgage_payment_remains_due_in_current_month(self):
        debit = tx('payment', -10000, 'transfers', 'Example funding account')
        returned = {**tx('return', 10000, 'transfers', 'Example funding account'), 'notes': 'Return of payment'}
        unrelated = tx('receipt', 5000, 'income', 'Example funding account')
        bank = account('acc_joint', 'Joint', 15000, debit, returned, unrelated)
        terms = {'name':'Example mortgage','lender':'Example bank','bank_id':'acc_joint', 'match_payee':'Example funding account',
                 'balance':1000,'balance_as_of':'2025-01-01','rate':0,'payment':100,'cash_payment':100,'payment_day':1}
        original, _ = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z')
        snapshot, ledger = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z', reconciliation={'mortgages':{'example':terms}})
        self.assertEqual(snapshot['cash_history'], original['cash_history'])
        self.assertEqual(snapshot['loans'][0]['balance'], 1000)
        line = next(n for n in snapshot['nodes'] if n['id']=='monzo:mortgage:example')
        self.assertEqual(line['history'], {})
        self.assertEqual(line['suggestion']['anchor'], '2025-01-01')
        self.assertTrue(next(event for event in line['cash_events'] if event['amount'] > 0)['returned_payment'])
        rows = {r['source_id']: r for r in ledger['accounts'][0]['rows']['2025-01']}
        self.assertEqual(rows['return']['category'], 'mortgage:example')
        self.assertEqual(rows['receipt']['category'], 'income')

    def test_exact_source_bank_rule_and_known_unpaired_transfer(self):
        from integrations.monzo.reconciliation import counterparty_account_key
        source = {'name':'Same Payer','account_number':'12345678','sort_code':'12-34-56'}
        other = {'name':'Same Payer','account_number':'87654321','sort_code':'12-34-56'}
        personal = account('acc_personal','Personal',10000,
                           {**tx('a',20000,'transfers','Same Payer'),'counterparty':source},
                           {**tx('b',10000,'general','Same Payer'),'counterparty':source},
                           {**tx('c',5000,'transfers','Same Payer'),'counterparty':other},
                           {**tx('d',-8000,'general','Joint'),'counterparty':{'account_id':'acc_joint'}})
        joint = account('acc_joint','Joint',20000)
        key = counterparty_account_key(personal['id'], 20000, source)
        state = {'revision':1,'counterparty_rules':{key:{'category':'income','label':'Example bank income'}}}
        original, _ = actuals.build([personal,joint], '2025-01-20','2025-01-20T12:00:00Z')
        snapshot, ledger = actuals.build([personal,joint], '2025-01-20','2025-01-20T12:00:00Z',reconciliation=state)
        rows = {r['source_id']:r for r in ledger['accounts'][0]['rows']['2025-01']}
        self.assertEqual(rows['a']['category'],'income')
        self.assertEqual(rows['b']['category'],'income')
        self.assertEqual(rows['c']['category'],'transfers')
        self.assertEqual(rows['d']['category'],'transfers')
        self.assertTrue(rows['d']['managed_transfer'])
        self.assertFalse(rows['d']['internal_transfer'])
        self.assertEqual(rows['d']['reconciliation_status'],'automatic')
        self.assertEqual(rows['a']['reconciliation_rule_kind'],'bank_account')
        self.assertNotIn('12345678',json.dumps(ledger))
        lines=[n for n in snapshot['nodes'] if n.get('label')=='Example bank income']
        self.assertEqual(len(lines),1)
        self.assertEqual(lines[0]['history']['2025-01'],300)
        self.assertEqual(snapshot['cash_history'],original['cash_history'])

    def test_cached_reconciliation_recovers_exact_counterparty_key(self):
        import monzo_refresh as worker
        from integrations.monzo.reconciliation import counterparty_account_key
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)
            counterparty={'name':'Same Payer','account_number':'12345678','sort_code':'123456'}
            raw={**tx('receipt',10000,'transfers','Same Payer'),'counterparty':counterparty}
            bank=account('acc_personal','Personal',10000,raw)
            snapshot, ledger=actuals.build([bank],'2025-01-20','2025-01-20T12:00:00Z')
            for row in ledger['accounts'][0]['rows']['2025-01']:row.pop('reconciliation_counterparty',None)
            publish_ledger(path,ledger)
            (path/'actuals.json').write_text(json.dumps(snapshot))
            (path/worker.account_cache_path(bank['id'])).write_text(json.dumps(bank['cache']))
            key=counterparty_account_key(bank['id'],raw['amount'],counterparty)
            (path/'monzo-reconciliation.json').write_text(json.dumps({'revision':1,'counterparty_rules':{key:{'category':'income'}}}))
            with patch.object(worker,'STATE',path), patch.object(api,'request',side_effect=AssertionError('No provider request')):
                worker.apply_saved_reconciliation()
            updated=json.loads((path/'actuals.json').read_text())
            self.assertEqual(updated['reconciliation_revision'],1)
            self.assertEqual(updated['cash_history'],snapshot['cash_history'])
            self.assertTrue(any(n.get('category')=='income' for n in updated['nodes']))

    def test_category_aliases_and_project_movements_preserve_cash(self):
        bank = account('acc_main','Main',10000,tx('a',-1000,'personal_care','Care'),tx('b',-2000,'self_care','Care'),
                       tx('c',-3000,'finances','Finance'),tx('d',-4000,'financing','Finance'),
                       tx('e',5000,'general','Contribution'),tx('f',-6000,'wedding','Venue'))
        before, ledger = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z')
        contribution = next(r for r in ledger['accounts'][0]['rows']['2025-01'] if r['source_id']=='e')
        snapshot, ledger = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z', reconciliation={'transactions':{contribution['id']:'wedding'}})
        self.assertEqual(snapshot['cash_history'],before['cash_history'])
        labels = [n['label'] for n in snapshot['nodes'] if n['kind']=='group']
        self.assertEqual(labels.count('Self care'),1)
        self.assertEqual(labels.count('Financing movements'),1)
        group = next(n for n in snapshot['nodes'] if n['id']=='monzo:category:wedding')
        self.assertEqual(group['parent'],'other')
        lines = [n for n in snapshot['nodes'] if n.get('parent')==group['id']]
        self.assertEqual(sum(n['history']['2025-01'] for n in lines),-10)
        self.assertTrue(all(n['suggestion']['frequency']=='excluded' for n in lines))

    def test_reconciliation_payee_rule_and_individual_salary_keep_cash_unchanged(self):
        from integrations.monzo.reconciliation import payee_keys
        bank = account('acc_personal', 'Personal', 10000,
                       tx('a', -2000, 'general', 'Example Market'), tx('b', -500, 'general', 'Example Market'),
                       tx('c', 5000, 'general', 'Example Company'), tx('d', -400, 'pots', 'Savings'))
        before, ledger = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z')
        rows = {row['source_id']: row for row in ledger['accounts'][0]['rows']['2025-01']}
        payee, _ = payee_keys(rows['a'])
        state = {'revision': 2, 'salary_sources': {'example':'Example Company'}, 'payees': {payee:'groceries'},
                 'transactions': {rows['b']['id']:'gifts', rows['c']['id']:'salary:example'}}
        after, ledger = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z', reconciliation=state)
        rows = {row['source_id']: row for row in ledger['accounts'][0]['rows']['2025-01']}
        self.assertEqual(after['cash_history'], before['cash_history'])
        self.assertEqual(after['account_cash_history'], before['account_cash_history'])
        self.assertEqual(after['reconciliation_revision'], 2)
        self.assertEqual(rows['a']['category'], 'groceries')
        self.assertEqual(rows['a']['reconciliation_status'], 'rule')
        self.assertEqual(rows['b']['category'], 'gifts')
        self.assertEqual(rows['c']['category_label'], 'Salary — Example Company')
        self.assertEqual(rows['d']['reconciliation_status'], 'automatic')
        salary = next(node for node in after['nodes'] if node.get('category') == 'salary:example')
        self.assertEqual(salary['parent'], 'monzo:category:salary')
        self.assertEqual(salary['label'], 'Example Company')
        self.assertEqual(next(node for node in after['nodes'] if node['id'] == salary['parent'])['parent'], 'sales')
        self.assertEqual(len([node for node in after['nodes'] if node.get('label') == 'Example Market']), 2)

    def test_saved_reconciliation_rebuilds_published_history_without_provider(self):
        import monzo_refresh as worker
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            bank = account('acc_personal', 'Personal', 10000, tx('a', -2000, 'general', 'Example Market'), tx('refund', 200, 'general', 'Example Market'))
            snapshot, ledger = actuals.build([bank], '2025-01-20', '2025-01-20T12:00:00Z')
            (state/'actuals.json').write_text(json.dumps(snapshot))
            publish_ledger(state,ledger)
            (state/'monzo-reconciliation.json').write_text(json.dumps({'revision':1,'merchant_patterns':{'example market':'groceries'}}))
            with patch.object(worker,'STATE',state), patch.object(api,'request',side_effect=AssertionError('Provider request during reconciliation')):
                worker.apply_saved_reconciliation()
            updated = json.loads((state/'actuals.json').read_text())
            self.assertEqual(updated['cash_history'],snapshot['cash_history'])
            self.assertEqual(updated['import_completed_at'],snapshot['import_completed_at'])
            self.assertEqual(updated['reconciliation_revision'],1)
            self.assertTrue(any(node.get('category')=='groceries' for node in updated['nodes']))
            index = json.loads((state/'ledger-index.json').read_text())
            account_meta = index['accounts'][0]
            ledger_rows = json.loads((state/'ledger-cache'/index['generation']/(account_meta['key']+'--2025-01.json')).read_text())
            self.assertTrue(all(row['category']=='groceries' and row['reconciliation_status']=='rule' for row in ledger_rows))
            self.assertEqual(json.loads((state/'monzo-reconciliation-status.json').read_text())['status'],'complete')

    def test_reclassification_keeps_legacy_combined_coverage_boundary(self):
        import monzo_refresh as worker
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            joint = account('acc_joint', 'Joint', 8000, {**tx('a', -1000), 'created':'2025-01-10T13:00:00Z'})
            joint['cache'].update(coverage_start='2025-01-10', coverage_since='2025-01-10T12:00:00Z')
            personal = account('acc_personal','Personal',9000, {**tx('b', -500), 'created':'2025-01-11T11:00:00Z'})
            snapshot, ledger = actuals.build([joint, personal], '2025-01-20', '2025-01-20T12:00:00Z')
            snapshot.pop('reconciliation_revision')
            ledger.pop('reconciliation_revision')
            for a in ledger['accounts']:
                a.pop('coverage_since')
            (state/'actuals.json').write_text(json.dumps(snapshot))
            publish_ledger(state,ledger)
            with patch.object(worker,'STATE',state):
                worker.apply_saved_reconciliation()
            updated = json.loads((state/'actuals.json').read_text())
            self.assertEqual(updated['monzo_history_from'],'2025-01-11')
            self.assertEqual(updated['cash_history'],snapshot['cash_history'])
            self.assertEqual(updated['reconciliation_revision'],0)

    def test_category_override_and_pot_are_distinct(self):
        first = account('acc_a', 'Joint', 10000, tx('a', -2500, 'general', 'Council'), tx('b', -2000, 'pots', 'Savings'))
        snapshot, ledger = actuals.build([first], '2025-01-20', '2025-01-20T12:00:00Z', {'Council': 'Council tax'})
        rows = ledger['accounts'][0]['rows']['2025-01']
        self.assertEqual([row['category'] for row in rows], ['council_tax', 'pots'])
        self.assertTrue(rows[1]['transfer'])
        pot_line = next(n for n in snapshot['nodes'] if n.get('category') == 'pots')
        self.assertEqual(pot_line['suggestion']['frequency'], 'excluded')
        self.assertEqual(snapshot['cash_history']['2025-01']['opening'], 145)

    def test_consolidated_pots_leave_only_external_account_movements(self):
        import monzo_refresh as worker
        deposit = {**tx('deposit', -2500, 'savings'), 'description': 'pot_example', 'metadata': {'pot_id': 'pot_example'}}
        withdrawal = {**tx('withdrawal', 500, 'transfers'), 'description': 'pot_example', 'metadata': {'pot_id': 'pot_example'}}
        purchase = {**tx('purchase', -800, 'groceries', 'Pot-funded groceries'), 'metadata': {'pot_id': 'pot_example'}}
        joint = account('acc_joint', 'Joint', 6200, tx('salary', 10000, 'income'), tx('shop', -1000, 'groceries'), deposit, withdrawal, purchase)
        joint['balance']['total_balance'] = 8200
        snapshot, ledger = actuals.build([joint], '2025-01-20', '2025-01-20T12:00:00Z')
        self.assertEqual(snapshot['cash'], 82)
        self.assertEqual(snapshot['cash_history']['2025-01'], {'opening': 0, 'closing': 82, 'adjustment': 0})
        self.assertTrue(snapshot['cash_accounts'][0]['balance_includes_pots'])
        self.assertEqual(snapshot['cash_accounts'][0]['available_balance'], 62)
        self.assertEqual(snapshot['cash_accounts'][0]['pots_balance'], 20)
        self.assertEqual({row['source_id'] for row in ledger['accounts'][0]['rows']['2025-01']}, {'salary', 'shop', 'purchase'})
        self.assertFalse(any(node.get('category') == 'pots' for node in snapshot['nodes']))
        self.assertEqual(sum(node['history']['2025-01'] for node in snapshot['nodes'] if node.get('category') == 'groceries'), -18)
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            (state/'actuals.json').write_text(json.dumps(snapshot))
            publish_ledger(state, ledger)
            (state/'monzo-reconciliation.json').write_text(json.dumps({'revision':1}))
            with patch.object(worker, 'STATE', state), patch.object(api, 'request', side_effect=AssertionError('Provider request during reconciliation')):
                worker.apply_saved_reconciliation()
            revised = json.loads((state/'actuals.json').read_text())
            self.assertEqual(revised['cash_accounts'], snapshot['cash_accounts'])
            self.assertEqual(revised['account_cash_history'], snapshot['account_cash_history'])
            self.assertEqual(revised['reconciliation_revision'], 1)

    def test_multiple_reserved_pots_keep_total_cash_and_rebuild_history(self):
        import monzo_refresh as worker
        deposit = {**tx('deposit', -5000, 'savings'), 'description': 'pot_first', 'metadata': {'pot_id': 'pot_first'}, 'created':'2025-01-10T11:30:00Z'}
        withdrawal = {**tx('withdrawal', 1000, 'transfers'), 'description': 'pot_first', 'metadata': {'pot_id': 'pot_first'}, 'created':'2025-02-10T11:30:00Z'}
        deposit2 = {**tx('deposit2', -1000, 'savings'), 'description': 'pot_second', 'metadata': {'pot_id': 'pot_second'}, 'created':'2025-02-10T11:30:00Z'}
        joint = account('acc_joint','Joint',5000,tx('income',10000,'income'),deposit,withdrawal,deposit2)
        joint['balance']['total_balance'] = 10000
        joint['pot_catalog'] = [{'id':'pot_first','name':'First','balance':4000,'currency':'GBP'}, {'id':'pot_second','name':'Second','balance':1000,'currency':'GBP'}]
        config = {'pot_first':{'bank_id':'acc_joint','label':'House reserve','since':'2025-01-10'},'pot_second':{'bank_id':'acc_joint','label':'Travel reserve','since':'2025-02-10'}}
        state = {'revision':1,'reserved_monzo_pots':config}
        snapshot, ledger = actuals.build([joint],'2025-02-20','2025-02-20T12:00:00Z',reconciliation=state)
        self.assertEqual(snapshot['cash'],100)
        self.assertEqual(snapshot['reserved_cash'][0]['history'],{'2025-02':40,'2025-01':50})
        self.assertEqual(snapshot['reserved_cash'][1]['history'],{'2025-02':10})
        self.assertEqual(sum(pot['balance'] for pot in snapshot['reserved_cash']),50)
        self.assertFalse(any(node.get('category')=='pots' for node in snapshot['nodes']))
        with tempfile.TemporaryDirectory() as tmp:
            directory=Path(tmp)
            (directory/'actuals.json').write_text(json.dumps(snapshot))
            publish_ledger(directory,ledger)
            (directory/worker.account_cache_path('acc_joint')).write_text(json.dumps(joint['cache']))
            state['revision']=2
            state['reserved_monzo_pots'].pop('pot_second')
            (directory/'monzo-reconciliation.json').write_text(json.dumps(state))
            with patch.object(worker,'STATE',directory),patch.object(api,'request',side_effect=AssertionError('Provider request during reserve change')):
                worker.apply_saved_reconciliation()
            changed=json.loads((directory/'actuals.json').read_text())
            self.assertEqual(changed['cash_history'],snapshot['cash_history'])
            self.assertEqual(changed['reserved_cash'],snapshot['reserved_cash'][:1])
            self.assertEqual(changed['reconciliation_revision'],2)

    def test_explicit_account_selection_and_default_joint(self):
        joint = {'id': 'acc_joint', 'type': 'uk_retail_joint'}
        personal = {'id': 'acc_personal', 'type': 'uk_retail'}
        self.assertEqual(select_accounts([joint, personal], []), [joint])
        self.assertEqual(select_accounts([joint, personal], ['acc_personal', 'acc_joint']), [personal, joint])
        with self.assertRaises(ValueError):
            select_accounts([joint], ['acc_missing'])

    def test_pagination_splits_saturated_time_windows(self):
        start = dt.datetime(2025, 1, 1, tzinfo=dt.timezone.utc)
        end = start + dt.timedelta(days=2)
        records = [{'id': f'tx_{i}', 'created': api.utc_string(start + dt.timedelta(minutes=i + 1))} for i in range(180)]
        def request(path, token, query):
            lower, upper = api.timestamp(query['since']), api.timestamp(query['before'])
            page = [row for row in records if lower <= api.timestamp(row['created']) <= upper]
            return {'transactions': list(reversed(page))[:100]}
        with patch.object(api, 'request', side_effect=request):
            windows = list(api.transactions('synthetic', 'acc_a', start, end))
        self.assertEqual({id for _, _, page in windows for id in page}, {row['id'] for row in records})
        coverage = []
        for lower, upper, _ in windows:
            coverage = merge_ranges(coverage, lower, upper)
        self.assertEqual(coverage, [[api.utc_string(start), api.utc_string(end)]])

    def test_pagination_yields_completed_split_before_authorisation_expires(self):
        start = dt.datetime(2025, 1, 1, tzinfo=dt.timezone.utc)
        end = start + dt.timedelta(days=2)
        records = [{'id': f'tx_{i}', 'created': api.utc_string(start + dt.timedelta(hours=25, minutes=i))} for i in range(99)]
        def request(path, token, query):
            lower, upper = api.timestamp(query['since']), api.timestamp(query['before'])
            if lower == start and upper == end:
                return {'transactions': records + [{'id': 'older', 'created': api.utc_string(start)}]}
            if lower < start + dt.timedelta(hours=12):
                raise api.MonzoError(403)
            return {'transactions': records}
        with patch.object(api, 'request', side_effect=request):
            windows = api.transactions('synthetic', 'acc_a', start, end)
            lower, upper, result = next(windows)
            self.assertEqual(upper, end)
            self.assertGreater(lower, start)
            self.assertEqual(len(result), 99)
            with self.assertRaises(api.MonzoError):
                next(windows)

    def test_coverage_ranges_merge_without_erasing_gaps(self):
        start = api.timestamp('2025-01-01T00:00:00Z')
        mid = api.timestamp('2025-01-31T00:00:00Z')
        last = api.timestamp('2025-02-15T00:00:00Z')
        merged = merge_ranges(merge_ranges([], start, mid), mid, last)
        self.assertEqual(merged, [[api.utc_string(start), api.utc_string(last)]])
        self.assertEqual(len(merge_ranges(merged, last + dt.timedelta(days=1), last + dt.timedelta(days=2))), 2)

    def test_worker_preserves_completed_older_pages_on_authorisation_boundary(self):
        import time
        import monzo_refresh as worker
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            end = worker.now()
            prior_start = end - dt.timedelta(days=89)
            extended_start = prior_start - dt.timedelta(days=10)
            settings = {'report_start': (end.date() - dt.timedelta(days=180)).isoformat()}
            bank = {'id': 'acc_main', 'name': 'Main'}
            file = state / worker.account_cache_path(bank['id'])
            file.write_text(json.dumps({'transactions': {}, 'ranges': [[api.utc_string(prior_start), api.utc_string(end - dt.timedelta(days=1))]]}))
            def windows(token, bank_id, lower, upper):
                if lower > prior_start:
                    yield lower, upper, {}
                else:
                    yield extended_start, upper, {}
                    raise api.MonzoError(403)
            with patch.object(worker, 'STATE', state), patch.object(api, 'transactions', side_effect=windows), patch.object(api, 'request', return_value={'balance': 0, 'currency': 'GBP'}):
                result, warnings = worker.sync_account(bank, settings, 'synthetic', time.time(), {})
            saved = json.loads(file.read_text())
            self.assertEqual(saved['ranges'][-1][0], api.utc_string(extended_start))
            self.assertEqual(saved['coverage_since'], api.utc_string(extended_start))
            self.assertEqual(result['cache']['coverage_since'], saved['coverage_since'])
            self.assertTrue(warnings)

    def test_worker_publishes_selected_accounts_and_deduplicates_rerun(self):
        import time
        import monzo_refresh as worker
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            today = worker.now()
            settings = {'client_id':'synthetic', 'client_secret':'secret', 'redirect_uri':'https://example.invalid/oauth/monzo_callback.php',
                        'report_start':(today.date()-dt.timedelta(days=2)).isoformat(), 'account_ids':['acc_joint']}
            tokens = {'access_token':'expired', 'refresh_token':'old-refresh', 'expires_at':0,
                      'authorised_at':int(time.time()), 'configuration':worker.fingerprint(settings)}
            new_tokens = {**tokens, 'access_token':'new-token', 'refresh_token':'new-refresh', 'expires_at':int(time.time())+3600}
            (state/'monzo-tokens.json').write_text(json.dumps(tokens))
            transaction = {**tx('a',-2000,'groceries'), 'created':api.utc_string(today-dt.timedelta(hours=1))}
            def windows(token, account_id, start, end, progress=None):
                self.assertEqual(account_id,'acc_joint')
                self.assertEqual(token,'new-token')
                records = {'a':transaction} if start <= api.timestamp(transaction['created']) <= end else {}
                yield start,end,records
            accounts = [{'id':'acc_joint','name':'Joint','type':'uk_retail_joint'}, {'id':'acc_personal','name':'Personal','type':'uk_retail'}]
            with patch.object(worker,'STATE',state), patch.object(worker,'config',return_value={'monzo':settings}), patch.object(api,'refresh',return_value=new_tokens) as refresh, patch.object(api,'accounts',return_value=accounts), patch.object(api,'transactions',side_effect=windows), patch.object(api,'request',return_value={'balance':8000,'currency':'GBP'}):
                for _ in range(2):
                    (state/'refresh-request.json').write_text(json.dumps({'requested_at':api.utc_string(today),'not_before':0}))
                    self.assertEqual(worker.run(),0)
                self.assertEqual(refresh.call_count,1)
            self.assertEqual(json.loads((state/'monzo-tokens.json').read_text())['refresh_token'],'new-refresh')
            snapshot = json.loads((state/'actuals.json').read_text())
            self.assertEqual(snapshot['cash'],80)
            self.assertEqual(len(snapshot['cash_accounts']),1)
            self.assertEqual(sum(n.get('transactions',0) for n in snapshot['nodes']),1)
            self.assertEqual(json.loads((state/'sync-status.json').read_text())['status'],'complete')

    def test_existing_snapshot_backfill_is_safe_and_idempotent(self):
        spec = importlib.util.spec_from_file_location('backfill_balances', ROOT/'tools/backfill-account-balances.py')
        migrate = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(migrate)
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            first = account('acc_a','Joint',15000,tx('a',-2000,'groceries'))
            snapshot, statement = actuals.build([first],'2025-01-20','2025-01-20T12:00:00Z')
            expected = snapshot.pop('account_cash_history')
            (state/'actuals.json').write_text(json.dumps(snapshot))
            publish_ledger(state,statement)
            self.assertIn('Added monthly balance history',migrate.backfill(state))
            result=json.loads((state/'actuals.json').read_text())
            self.assertEqual(result['account_cash_history'],expected)
            self.assertEqual(result['cash'],snapshot['cash'])
            before=(state/'actuals.json').read_bytes()
            self.assertIn('already current',migrate.backfill(state))
            self.assertEqual(before,(state/'actuals.json').read_bytes())


    def test_temporary_worker_uses_token_without_refresh_and_forgets_expired_access(self):
        import time
        import monzo_refresh as worker
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp); today=worker.now(); stamp=api.utc_string(today)
            settings={'client_id':'','client_secret':'','redirect_uri':'','report_start':(today.date()-dt.timedelta(days=2)).isoformat(),'account_ids':['acc_joint']}
            temporary={'access_token':'synthetic-temporary','received_at':int(time.time())}
            account={'id':'acc_joint','name':'Joint','type':'uk_retail_joint'}
            transaction={**tx('a',-300,'groceries'),'created':api.utc_string(today-dt.timedelta(hours=1))}
            def windows(token,account_id,start,end,progress=None):
                self.assertEqual(token,'synthetic-temporary')
                yield start,end,{'a':transaction}
            (state/'monzo-playground.json').write_text(json.dumps(temporary))
            def queue():
                (state/'refresh-request.json').write_text(json.dumps({'requested_at':stamp,'not_before':0,'auth_mode':'temporary'}))
            with patch.object(worker,'STATE',state),patch.object(worker,'config',return_value={'monzo':settings}),patch.object(api,'accounts',return_value=[account]) as list_accounts,patch.object(api,'request',return_value={'balance':1000,'currency':'GBP'}),patch.object(api,'transactions',side_effect=windows),patch.object(api,'refresh') as refresh:
                queue(); self.assertEqual(worker.run(),0)
                self.assertEqual(json.loads((state/'actuals.json').read_text())['cash'],10)
                refresh.assert_not_called()
                before=(state/'actuals.json').read_bytes()
                list_accounts.side_effect=api.MonzoError(401)
                queue(); self.assertEqual(worker.run(),0)
                self.assertFalse((state/'monzo-playground.json').exists())
                self.assertEqual((state/'actuals.json').read_bytes(),before)

    def test_complete_later_account_is_zero_before_it_opened(self):
        first = account('acc_personal','Personal',10000,{**tx('a',10000,'income','Salary'),'created':'2018-05-06T11:00:00Z'})
        other = account('acc_joint','Joint',20000,{**tx('b',20000,'income','Salary'),'created':'2018-10-16T11:00:00Z'})
        first['created']='2018-05-06T08:00:00Z'; first['cache'].update(coverage_start='2018-05-06',coverage_since='2018-05-05T23:00:00Z')
        other['created']='2018-10-16T08:00:00Z'; other['cache'].update(coverage_start='2018-10-16',coverage_since='2018-10-15T23:00:00Z')
        snapshot,ledger=actuals.build([first,other],'2018-11-01','2018-11-01T12:00:00Z')
        self.assertEqual(snapshot['monzo_history_from'],'2018-05-06')
        self.assertEqual(snapshot['cash_history']['2018-05']['closing'],100)
        self.assertEqual(snapshot['cash_history']['2018-10']['closing'],300)
        self.assertTrue(ledger['accounts'][1]['zero_before_opening'])
        self.assertTrue(snapshot['account_cash_history']['acc_joint']['zero_before_opening'])

    def test_reciprocal_transfers_must_be_unique_and_same_day(self):
        a={**tx('a',-5000,'transfers'), 'counterparty':{'account_id':'acc_b'}}
        b={**tx('b',5000,'transfers'), 'counterparty':{'account_id':'acc_a'}}
        first=account('acc_a','Joint',10000,a)
        other=account('acc_b','Personal',5000,b)
        _,ledger=actuals.build([first,other],'2025-01-20','2025-01-20T12:00:00Z')
        self.assertTrue(all(row['internal_transfer'] for acct in ledger['accounts'] for row in acct['rows']['2025-01']))
        # Two indistinguishable opposing legs are deliberately not guessed.
        other=account('acc_b','Personal',10000,b,{**b,'id':'b2'})
        _,ledger=actuals.build([first,other],'2025-01-20','2025-01-20T12:00:00Z')
        self.assertFalse(any(row['internal_transfer'] for acct in ledger['accounts'] for row in acct['rows']['2025-01']))
