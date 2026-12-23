"""Blank initialization and module policies, with synthetic configuration only."""
import importlib.util
import json
import os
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
        settings = {'xero': {'cash_account_ids': ['a','b'], 'historical_cash_account_ids': ['b'], 'account_categories': {'42':'people_tax'}, 'loan_accounts': {'77':'Example lender'}}}
        accounts = [{'AccountID':id,'Name':name,'Type':'BANK'} for id,name in [('a','Checking'),('b','Legacy'),('c','Unmanaged')]]
        with patch('runtime.config', return_value=settings):
            actuals.configure_accounts(accounts)
            self.assertEqual(actuals.CASH_NAMES, {'Checking'})
            self.assertEqual(actuals.HISTORICAL_CASH_NAMES, {'Legacy'})
            self.assertEqual(actuals.category({'Code':'42','Type':'EXPENSE'}, -1), 'people_tax')
            self.assertEqual(actuals.LOAN_CODES, {'77':'Example lender'})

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
