"""An import can revise evidence without silently changing expense assumptions."""
import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).parents[1] / 'lib'))
from actuals import infer, retain_forecast_baselines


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


if __name__ == '__main__':
    unittest.main()
