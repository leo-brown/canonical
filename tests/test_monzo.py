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


def tx(id, amount, category='general', name='Shop', transfer=None, decline=None):
    return {'id': id, 'created': '2025-01-10T11:30:00Z', 'amount': amount, 'currency': 'GBP',
            'category': category, 'merchant': {'name': name}, 'settled': '2025-01-11T00:00:00Z',
            'metadata': {'transfer_id': transfer} if transfer else {}, 'decline_reason': decline}


def account(id, name, balance, *rows):
    return {'id': id, 'name': name, 'type': 'uk_retail_joint', 'balance': {'balance': balance, 'currency': 'GBP'},
            'cache': {'coverage_start': '2025-01-01', 'transactions': {row['id']: row for row in rows}}}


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

    def test_category_override_and_pot_are_distinct(self):
        first = account('acc_a', 'Joint', 10000, tx('a', -2500, 'general', 'Council'), tx('b', -2000, 'pots', 'Savings'))
        snapshot, ledger = actuals.build([first], '2025-01-20', '2025-01-20T12:00:00Z', {'Council': 'Council tax'})
        rows = ledger['accounts'][0]['rows']['2025-01']
        self.assertEqual([row['category'] for row in rows], ['council_tax', 'pots'])
        self.assertTrue(rows[1]['transfer'])
        pot_line = next(n for n in snapshot['nodes'] if n.get('category') == 'pots')
        self.assertEqual(pot_line['suggestion']['frequency'], 'excluded')
        self.assertEqual(snapshot['cash_history']['2025-01']['opening'], 145)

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
        self.assertEqual(set(windows[0][2]), {row['id'] for row in records})

    def test_coverage_ranges_merge_without_erasing_gaps(self):
        start = api.timestamp('2025-01-01T00:00:00Z')
        mid = api.timestamp('2025-01-31T00:00:00Z')
        last = api.timestamp('2025-02-15T00:00:00Z')
        merged = merge_ranges(merge_ranges([], start, mid), mid, last)
        self.assertEqual(merged, [[api.utc_string(start), api.utc_string(last)]])
        self.assertEqual(len(merge_ranges(merged, last + dt.timedelta(days=1), last + dt.timedelta(days=2))), 2)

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
