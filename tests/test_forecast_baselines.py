"""An import can revise evidence without silently changing expense assumptions."""
import copy
from contextlib import closing
import json
import sqlite3
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parents[1] / 'lib'))
from actuals import infer, retain_forecast_baselines, supplier_bills


class ExpenseBaselines(unittest.TestCase):
    def test_month_rollover_retains_forecast_but_updates_suggestion(self):
        history = {'2026-10': -10000, '2026-11': -10000, '2026-12': -10000}
        dates = ['2026-10-14', '2026-11-14', '2026-12-14']
        def snapshot(date):
            return {'as_of': date, 'cash': 500, 'nodes': [
                {'id': 'operating', 'kind': 'group', 'parent': None},
                {'id': 'supplier', 'kind': 'line', 'parent': 'operating',
                 'history': history.copy(), 'suggestion': infer(history, dates, date)},
            ]}
        before, current = snapshot('2026-12-31'), snapshot('2027-01-01')
        self.assertEqual(before['nodes'][1]['suggestion']['frequency'], 'review')
        self.assertEqual(current['nodes'][1]['suggestion']['frequency'], 'monthly')
        untouched = json.dumps([before, current], sort_keys=True)
        retained = retain_forecast_baselines(current, before)
        node = retained['nodes'][1]
        self.assertEqual(node['forecast_baseline']['frequency'], 'review')
        self.assertEqual(node['suggestion']['frequency'], 'monthly')
        self.assertEqual(retained['cash'], current['cash'])
        self.assertEqual(node['history'], current['nodes'][1]['history'])
        self.assertEqual(json.dumps([before, current], sort_keys=True), untouched)
        later = copy.deepcopy(current)
        later['nodes'][1]['suggestion']['base'] = 250
        self.assertEqual(retain_forecast_baselines(later, retained)['nodes'][1]['forecast_baseline'],
                         node['forecast_baseline'])

    def test_only_normal_expenses_are_retained_and_new_rows_are_initialized(self):
        current = {'nodes': []}
        previous = {'nodes': []}
        for root in ['cogs', 'operating', 'capex', 'sales', 'people_tax', 'financing']:
            current['nodes'].append({'id': root, 'parent': None, 'kind': 'group'})
            current['nodes'].append({'id': root + ':item', 'parent': root, 'kind': 'line',
                                     'suggestion': {'frequency': 'monthly', 'base': 100}})
        current['nodes'].append({'id': 'loan', 'parent': 'operating', 'kind': 'line',
                                 'loan_family': 'Lender', 'suggestion': {'frequency': 'loan'}})
        result = retain_forecast_baselines(current, previous)
        retained = {node['id'] for node in result['nodes'] if 'forecast_baseline' in node}
        self.assertEqual(retained, {'cogs:item', 'operating:item', 'capex:item'})

    def test_only_explicitly_confirmed_draft_bills_enter_the_forecast(self):
        with closing(sqlite3.connect(':memory:')) as db:
            db.execute('CREATE TABLE records(feed TEXT,payload TEXT)')
            draft = {'InvoiceID':'draft', 'Type':'ACCPAY', 'Status':'DRAFT', 'CurrencyCode':'GBP',
                     'DateString':'2026-12-01', 'DueDateString':'2026-12-25',
                     'AmountDue':600, 'Total':600, 'TotalTax':100, 'AmountPaid':0,
                     'Contact':{'ContactID':'supplier', 'Name':'Supplier'},
                     'LineItems':[{'Description':'Quarterly rent', 'LineAmount':500, 'TaxAmount':100, 'AccountCode':'rent'}]}
            db.execute('INSERT INTO records VALUES (?,?)',('Accounts',json.dumps({'Code':'rent','Type':'OVERHEADS'})))
            for row in [draft, {**draft,'InvoiceID':'unconfirmed'}]:
                db.execute('INSERT INTO records VALUES (?,?)',('Invoices',json.dumps(row)))
            with patch('runtime.config',return_value={}):
                self.assertEqual(supplier_bills(db,'2027-01-01')['bills'],[])
            config = {'xero':{'confirmed_draft_bill_ids':['draft']}}
            with patch('runtime.config',return_value=config):
                result=supplier_bills(db,'2027-01-01')
                self.assertEqual(result['outstanding'],600)
                self.assertEqual([(b['id'],b['status'],b['confirmed_draft']) for b in result['bills']],
                                 [('draft','DRAFT',True)])
                # Authorising the same invoice replaces the draft; it cannot add a duplicate.
                db.execute('UPDATE records SET payload=? WHERE feed=? AND payload=?',
                           (json.dumps({**draft,'Status':'AUTHORISED','AmountDue':300}), 'Invoices',json.dumps(draft)))
                result=supplier_bills(db,'2027-01-01')
                self.assertEqual(result['outstanding'],300)
                self.assertEqual(len(result['bills']),1)
                self.assertFalse(result['bills'][0]['confirmed_draft'])


if __name__ == '__main__':
    unittest.main()
