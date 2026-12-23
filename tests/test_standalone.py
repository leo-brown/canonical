"""Blank initialization and module policies, with synthetic configuration only."""
from contextlib import closing
import importlib.util
import json
import os
import sqlite3
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch

ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT / 'lib'))
import modules
import actuals

spec = importlib.util.spec_from_file_location('initializer', ROOT / 'tools/init.py')
initializer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(initializer)


# Verify the initialized installation with temporary, empty local storage.
class BlankInstall(unittest.TestCase):
    def test_blank_and_repeat_safe(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            result = initializer.initialize(root / 'config.json', root / 'data')
            self.assertEqual(result['financial_records'], 0)
            plan = json.loads((root / 'data/rules.json').read_text())
            self.assertEqual(plan['rules'], {})
            self.assertEqual(plan['financing_models'], [])
            self.assertEqual(plan['sales_model']['products'], [])
            self.assertEqual(json.loads((root / 'data/actuals.json').read_text())['cash'], 0)
            before = (root / 'config.json').read_bytes()
            with self.assertRaises(ValueError):
                initializer.initialize(root / 'config.json', root / 'data')
            self.assertEqual((root / 'config.json').read_bytes(), before)

    def test_presets_keep_all_financial_values_blank(self):
        for preset in ('personal', 'work'):
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                initializer.initialize(root/'config.json', root/'data', preset=preset)
                config = json.loads((root/'config.json').read_text())
                actual = json.loads((root/'data/actuals.json').read_text())
                self.assertEqual(config['workspace_preset'], preset)
                self.assertEqual(config['household_buffer'], 0)
                self.assertEqual(actual['cash'], 0)
                self.assertEqual(actual['loans'], [])
                self.assertEqual(next(n['label'] for n in actual['nodes'] if n['id']=='cogs'), 'Everyday spending' if preset=='personal' else 'Cost of sales')

    def test_private_paths_cannot_be_inside_source(self):
        with self.assertRaises(ValueError):
            initializer.initialize(ROOT / 'config/private.json', ROOT / 'data')

    def test_existing_data_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / 'data'
            data.mkdir()
            (data / 'existing.json').write_text('{}')
            with self.assertRaises(ValueError):
                initializer.initialize(root / 'config.json', data)
            self.assertFalse((root / 'config.json').exists())

    def test_private_account_selection_and_categories(self):
        settings = {'xero': {'cash_account_ids': ['a','b'], 'historical_cash_account_ids': ['b'], 'account_categories': {'42':'people_tax'}, 'loan_accounts': {'77':'Example lender', '':'Unidentified account'}}}
        accounts = [{'AccountID':id,'Name':name,'Type':'BANK'} for id,name in [('a','Checking'),('b','Legacy'),('c','Unmanaged')]]
        with patch('runtime.config', return_value=settings):
            actuals.configure_accounts(accounts)
            self.assertEqual(actuals.CASH_NAMES, {'Checking'})
            self.assertEqual(actuals.HISTORICAL_CASH_NAMES, {'Legacy'})
            self.assertEqual(actuals.category({'Code':'42','Type':'EXPENSE'}, -1), 'people_tax')
            self.assertEqual(actuals.LOAN_CODES, {'77':'Example lender'})

    def test_direct_debit_holding_account_uses_configured_id(self):
        accounts = [{'AccountID':'dd','Name':'Collections','Type':'BANK'},
                    {'AccountID':'old','Name':'Direct Debit - GBP','Type':'BANK'}]
        payment = {'PaymentID':'p','Status':'AUTHORISED','PaymentType':'ACCRECPAYMENT',
                   'Account':{'AccountID':'dd'}, 'DateString':'2026-12-22', 'Amount':25}
        balances = [{'id':'dd','name':'Collections','balance':25},
                    {'id':'old','name':'Direct Debit - GBP','balance':0}]
        settings = {'xero':{'direct_debit_account_id':'dd'}}
        with patch('runtime.config', return_value=settings), patch.object(
            actuals, 'records', side_effect=lambda db, feed: iter(accounts if feed=='Accounts' else [payment])
        ):
            pack = actuals.direct_debit_settlements(None, '2026-12-23', balances)
        self.assertEqual(pack['bank_id'], 'dd')
        self.assertEqual(pack['balance'], 25)
        self.assertEqual(pack['charges'], [{'date':'2026-12-22','amount':25,'source_ids':['p']}])

    def test_external_recurring_billing_uses_current_payers(self):
        def invoice(id, contact, **fields):
            return {"InvoiceID":id,"Type":"ACCREC","Status":"AUTHORISED","DateString":"2026-11-30",
                    "Contact":{"ContactID":contact,"Name":contact},"Total":100,"AmountDue":100,**fields}
        # Explicitly cancelled, unpaid and stale customers must not inflate the baseline.
        invoices = [invoice("active","Active",AmountDue=0,Status="PAID",Total=120),
                    invoice("cancel","Cancelled"),invoice("unpaid","Unpaid"),
                    invoice("old","Old",Date="2026-09-30",DateString="2026-09-30"),
                    invoice("template","Scheduled",RepeatingInvoiceID="schedule")]
        payments = [{"Invoice":{"InvoiceID":id},"Status":"AUTHORISED","PaymentType":"ACCRECPAYMENT",
                     "Amount":100,"DateString":"2026-12-05"} for id in ("active","cancel","old","template")]
        feeds = {"RepeatingInvoices":[],"Invoices":invoices,"Payments":payments}
        with closing(sqlite3.connect(":memory:")) as db, patch.object(
            actuals, "records", side_effect=lambda db, feed: iter(feeds[feed])
        ):
            db.execute("CREATE TABLE feeds(name,status,complete,started)")
            db.execute("INSERT INTO feeds VALUES ('RepeatingInvoices','Complete','2026-12-23',NULL)")
            pack = actuals.recurring_sales(db,"2026-12-23",True,{"Cancelled"})
        self.assertEqual(pack["external_billing"]["run_rate"],120)
        self.assertEqual([c["customer"] for c in pack["external_billing"]["customers"]],["Active"])
        self.assertEqual(pack["external_billing"]["cancelled"],["Cancelled"])
        self.assertTrue(next(i for i in pack["all_open_invoices"] if i["id"]=="cancel")["forecast_excluded"])
        self.assertTrue(all(i["recurring"] for i in pack["all_open_invoices"]))

    def test_six_month_billing_average_and_real_payment_terms(self):
        contact = {"ContactID":"customer","Name":"Customer"}
        invoices = [
            {"InvoiceID":"june","Type":"ACCREC","Status":"PAID","DateString":"2026-06-30",
             "Contact":contact,"Total":120,"SubTotal":100,"AmountDue":0},
            {"InvoiceID":"nov","Type":"ACCREC","Status":"AUTHORISED","DateString":"2026-11-30",
             "DueDateString":"2026-12-05","Contact":contact,"Total":180,"SubTotal":150,"AmountDue":180},
        ]
        feeds = {"RepeatingInvoices":[],"Invoices":invoices,"Payments":[
            {"Invoice":{"InvoiceID":"june"},"Status":"AUTHORISED","PaymentType":"ACCRECPAYMENT",
             "Amount":120,"DateString":"2026-12-05","Account":{"AccountID":"main"}}
        ]}
        with closing(sqlite3.connect(":memory:")) as db, patch.object(
            actuals, "records", side_effect=lambda db, feed: iter(feeds[feed])
        ):
            db.execute("CREATE TABLE feeds(name,status,complete,started)")
            db.execute("INSERT INTO feeds VALUES ('RepeatingInvoices','Complete','2026-12-23',NULL)")
            pack = actuals.recurring_sales(db,"2026-12-23",True,(),{"customer":45},6)
        self.assertEqual(pack["external_billing"]["run_rate"],50)
        self.assertEqual(pack["external_billing"]["net_run_rate"],41.67)
        self.assertEqual(pack["external_billing"]["customers"][0]["payment_bank_id"],"main")
        self.assertEqual(pack["external_billing"]["customers"][0]["payment_day"],5)
        self.assertEqual(pack["external_billing"]["customers"][0]["billing_day"],31)
        self.assertEqual(pack["external_billing"]["billing_periods"],["2026-06","2026-07","2026-08","2026-09","2026-10","2026-11"])
        self.assertEqual(pack["open_invoices"][0]["due"],"2027-01-14")
        self.assertEqual(pack["open_invoices"][0]["xero_due"],"2026-12-05")
        self.assertEqual(pack["overdue_invoices"]["amount"],180)

    def test_unallocated_customer_refunds_reduce_sales(self):
        with patch('runtime.config', return_value={}):
            self.assertEqual(actuals.category(actuals.unallocated_payment_account('ARCREDITPAYMENT'),-100),'sales')
            self.assertEqual(actuals.category(actuals.unallocated_payment_account('AROVERPAYMENTPAYMENT'),-100),'sales')
            self.assertEqual(actuals.category(actuals.unallocated_payment_account('APCREDITPAYMENT'),100),'other')

    def test_bank_names_are_discovered_not_seeded(self):
        accounts = [
            {'AccountID':'a','Name':'Checking','Type':'BANK','CurrencyCode':'GBP'},
            {'AccountID':'b','Name':'Savings','Type':'BANK','CurrencyCode':'GBP'},
            {'AccountID':'c','Name':'Old account','Type':'BANK','Status':'ARCHIVED','CurrencyCode':'GBP'},
            {'AccountID':'d','Name':'Card','Type':'BANK','BankAccountType':'CREDITCARD'},
            {'AccountID':'e','Name':'Foreign','Type':'BANK','CurrencyCode':'USD'},
        ]
        with patch('runtime.config', return_value={}):
            actuals.configure_accounts(accounts)
        self.assertEqual(actuals.CASH_NAMES, {'Checking','Savings'})
        self.assertEqual(actuals.HISTORICAL_CASH_NAMES, {'Old account'})
        self.assertEqual(actuals.LOAN_CODES, {})


# Exercise the provider enablement policy without a network request.
class ModulePolicy(unittest.TestCase):
    def test_php_python_policies_agree(self):
        cases = [
            {},
            {'modules':{'xero':{'enabled':True},'plexus':{'enabled':True}}},
            {'xero':{'client_id':'test','client_secret':'synthetic'},'plexus':{'base_url':'https://services.example.invalid','api_key':'synthetic','account_id':'42'}},
            {'modules':{'xero':{'enabled':True},'plexus':{'enabled':True}},'xero':{'client_id':'test','client_secret':'synthetic'},'plexus':{'base_url':'https://services.example.invalid','api_key':'synthetic','account_id':'42'}},
        ]
        for config in cases:
            php = subprocess.run(['php','-r', "require $argv[1]; echo json_encode(cf_modules(json_decode(stream_get_contents(STDIN),true)));",str(ROOT/'lib/modules.php')],input=json.dumps(config),capture_output=True,text=True,check=True)
            public = json.loads(php.stdout)
            with patch.object(modules,'config',return_value=config):
                for name in ['xero','plexus']:
                    self.assertEqual(public[name]['active'], modules.active(name))
            self.assertNotIn('synthetic', php.stdout)

    def test_disabled_workers_do_not_touch_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            initializer.initialize(root/'config.json',root/'data')
            environment = {**os.environ,'CANONICAL_CONFIG_FILE':str(root/'config.json'),'PYTHONDONTWRITEBYTECODE':'1'}
            before = {p.name:p.read_bytes() for p in (root/'data').iterdir()}
            subprocess.run([sys.executable,str(ROOT/'lib/refresh.py')],env=environment,check=True,capture_output=True)
            after = {p.name:p.read_bytes() for p in (root/'data').iterdir()}
            self.assertEqual(before,after)


class FrontendAssets(unittest.TestCase):
    def test_frontend_manifest_history_and_release_include_moved_assets(self):
        with tempfile.TemporaryDirectory() as directory:
            php = subprocess.run(
                ['php', '-r', "define('CASHFLOW_ROOT', $argv[1]); require $argv[1] . '/lib/forecast-history.php'; echo json_encode([array_merge(cf_frontend_scripts(), cf_settings_scripts()), array_merge(cf_frontend_styles(), cf_settings_styles()), array_keys(cf_history_sources())]);", str(ROOT)],
                capture_output=True, text=True, check=True,
            )
            scripts, styles, history = json.loads(php.stdout)
            self.assertEqual(set(scripts), {p.relative_to(ROOT).as_posix() for p in (ROOT / 'assets/js').rglob('*.js')})
            self.assertEqual(set(styles), {p.relative_to(ROOT).as_posix() for p in (ROOT / 'assets/css').rglob('*.css')})
            self.assertEqual(set(scripts), {file for file in history if file.endswith('.js')})
            self.assertEqual(len(scripts), len(set(scripts)))

            archive = Path(directory) / 'canonical.zip'
            subprocess.run([sys.executable, str(ROOT / 'tools/build-release.py'), str(archive)], capture_output=True, check=True)
            with zipfile.ZipFile(archive) as package:
                for asset in set(scripts + styles):
                    self.assertEqual(package.read(asset), (ROOT / asset).read_bytes())


if __name__ == '__main__':
    unittest.main()
