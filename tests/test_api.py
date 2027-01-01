"""Real local HTTP module/settings transactions; no provider clients are invoked."""
import http.cookiejar
import importlib.util
import json
import os
from pathlib import Path
import re
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT / 'lib'))
spec = importlib.util.spec_from_file_location('blank_initializer', ROOT/'tools/init.py')
init = importlib.util.module_from_spec(spec)
spec.loader.exec_module(init)


# Run a local HTTP application against an isolated private fixture for each integration test.
class ModuleApi(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='canonical-http-test-')
        self.addCleanup(self.tmp.cleanup)
        self.work = Path(self.tmp.name)
        init.initialize(self.work/'config.json', self.work/'data')
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        self.base = f'http://127.0.0.1:{port}'
        env = {**os.environ,'CANONICAL_CONFIG_FILE':str(self.work/'config.json'), 'CASHFLOW_LOCAL_PREVIEW':'1'}
        self.server = subprocess.Popen(['php','-S',f'127.0.0.1:{port}','-t',str(ROOT),str(ROOT/'tools/dev-router.php')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        self.addCleanup(self.stop)
        self.client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        for _ in range(100):
            try:
                with self.client.open(self.base+'/',timeout=1) as response:
                    html=response.read().decode()
                break
            except urllib.error.URLError:
                time.sleep(.02)
        else:
            self.fail('Local preview did not start')
        self.csrf = re.search(r'name="csrf-token" content="([^"]+)"',html)[1]

    def stop(self):
        self.server.terminate()
        self.server.wait(timeout=5)

    def request(self, name, value=None):
        req=urllib.request.Request(self.base+'/?api='+name, data=None if value is None else json.dumps(value).encode(), headers={} if value is None else {'Content-Type':'application/json','X-CSRF-Token':self.csrf})
        try:
            response=self.client.open(req,timeout=5)
        except urllib.error.HTTPError as error:
            response=error
        with response:
            return response.status,json.load(response)

    def test_cost_review_income_and_legacy_costs(self):
        _, plan = self.request('rules')
        cost = {'id': 'cost:one', 'name': 'Service', 'amount': 120, 'target': 0,
                'interval_months': 12, 'note': ''}
        income = {**cost, 'id': 'income:one', 'kind': 'income', 'target': 240}
        plan['cost_review'] = [cost, income]
        status, saved = self.request('rules', plan)
        self.assertEqual(status, 200)
        self.assertEqual(saved['cost_review'], [cost, income])
        saved['cost_review'][1]['target'] = 100
        self.assertEqual(self.request('rules', saved)[0], 422)
        saved['cost_review'][1]['kind'] = 'unknown'
        self.assertEqual(self.request('rules', saved)[0], 422)

    def test_blank_category_rules_can_be_saved(self):
        status, plan = self.request('rules')
        self.assertEqual(status, 200)
        self.assertTrue(any(g['label']=='Groceries' for g in plan['groups']))
        status, saved = self.request('rules',plan)
        self.assertEqual(status, 200, saved)

    def test_dashboard_bundles_are_fixed_source_manifests(self):
        with self.client.open(self.base+'/') as response:
            html=response.read().decode()
        self.assertEqual(len(re.findall(r'<script\s', html)), 1)
        for bundle, mime in [('app-js','application/javascript'), ('app-css','text/css')]:
            with self.client.open(self.base+'/assets.php?bundle='+bundle) as response:
                body=response.read().decode()
                self.assertTrue(response.headers['Content-Type'].startswith(mime))
                self.assertNotIn('immutable', response.headers['Cache-Control'])
            if bundle=='app-js':
                self.assertLess(body.index('assets/js/financing/loan-math.js'), body.index('assets/js/workspace/dashboard.js'))
                result=subprocess.run(['node','--check'],input=body,text=True,capture_output=True)
                self.assertEqual(result.returncode,0,result.stderr)
            version=re.search(r'assets.php\?bundle='+bundle+r'&amp;v=([a-f0-9]+)',html)[1]
            with self.client.open(self.base+'/assets.php?bundle='+bundle+'&v='+version) as response:
                self.assertIn('private',response.headers['Cache-Control'])
                self.assertIn('immutable',response.headers['Cache-Control'])
        for bundle in ['../../config/canonical.example.json','unknown']:
            with self.assertRaises(urllib.error.HTTPError) as error:
                self.client.open(self.base+'/assets.php?bundle='+bundle)
            self.assertEqual(error.exception.code,404)
            error.exception.close()

    def test_disabled_modules_cannot_queue_work(self):
        status, modules=self.request('modules')
        self.assertEqual(status,200)
        self.assertFalse(modules['xero']['active'])
        self.assertFalse(modules['plexus']['active'])
        for provider in ['refresh','plexus-refresh']:
            self.assertEqual(self.request(provider,{})[0],409)
        self.assertFalse((self.work/'data/refresh-request.json').exists())
        self.assertFalse((self.work/'data/plexus-request.json').exists())
        for path in ['/lib/bootstrap.php','/.git/config','/config/canonical.example.json']:
            with self.assertRaises(urllib.error.HTTPError) as error:
                self.client.open(self.base+path)
            self.assertEqual(error.exception.code,403)
            error.exception.close()

    def test_managed_account_transfers_are_paired_and_net_to_zero(self):
        import ledger
        database = self.work/'transactions.sqlite3'
        db = sqlite3.connect(database)
        db.execute('CREATE TABLE records(feed TEXT,payload TEXT)')
        db.execute('CREATE TABLE feeds(name TEXT,status TEXT,complete TEXT)')
        for id, name in [('checking','Checking'),('savings','Savings')]:
            db.execute('INSERT INTO records VALUES(?,?)',('Accounts',json.dumps({'AccountID':id,'Name':name,'Type':'BANK','CurrencyCode':'GBP'})))
        report={'Rows':[{'Cells':[{'Value':name},{'Value':'0'},{'Value':'0'},{'Value':'0'},{'Value':str(balance)}]} for name,balance in [('Checking',150),('Savings',250)]]}
        feed='Reports/BankSummary/2025-01-20'
        db.execute('INSERT INTO records VALUES(?,?)',(feed,json.dumps(report)))
        db.execute('INSERT INTO feeds VALUES(?,?,?)',(feed,'Complete','2025-01-20T12:00:00Z'))
        transfer={'BankTransferID':'transfer-one','Status':'AUTHORISED','DateString':'2025-01-10','Amount':50,'FromBankAccount':{'AccountID':'checking'},'ToBankAccount':{'AccountID':'savings'}}
        db.execute('INSERT INTO records VALUES(?,?)',('BankTransfers',json.dumps(transfer)))
        db.commit()
        db.close()
        ledger.build_ledger(database,self.work/'data',{'as_of':'2025-01-20','import_completed_at':'2025-01-20T12:00:00Z'})
        _, combined=self.request('ledger&bank=all&from=2025-01-01&to=2025-01-31')
        self.assertEqual(combined['balance'],400)
        self.assertEqual(combined['count'],0)
        self.assertEqual(combined['range_income'],0)
        self.assertEqual(combined['range_paid'],0)
        _, checking=self.request('ledger&bank=checking&from=2025-01-01&to=2025-01-31')
        _, savings=self.request('ledger&bank=savings&from=2025-01-01&to=2025-01-31')
        self.assertEqual(checking['opening'],200)
        self.assertEqual(savings['opening'],200)
        self.assertEqual(checking['transactions'][0]['amount'],-50)
        self.assertEqual(savings['transactions'][0]['amount'],50)
        self.assertEqual(checking['transactions'][0]['source_id'],savings['transactions'][0]['source_id'])

    def test_ledger_search_preserves_full_period_totals_and_running_balance(self):
        import hashlib
        import ledger
        rows = [
            {'id': 'one', 'date': '2025-01-01', 'amount': 100, 'description': 'Salary'},
            {'id': 'two', 'date': '2025-01-02', 'amount': -20, 'description': 'Café'},
            {'id': 'three', 'date': '2025-01-03', 'amount': -30, 'description': 'Groceries'},
            {'id': 'four', 'date': '2025-01-04', 'amount': -10, 'description': 'Café'},
        ]
        ledger.publish_ledger(self.work/'data', {
            'as_of': '2025-01-20', 'xero_updated': '2025-01-20T12:00:00Z',
            'accounts': [{'id': 'checking', 'name': 'Checking', 'current': True, 'balance': 240,
                          'key': hashlib.sha256(b'checking').hexdigest()[:24], 'opening': 200,
                          'months': {'2025-01': {'count': 4, 'opening': 200, 'closing': 240, 'amount': 40}},
                          'rows': {'2025-01': rows}}],
        })
        query = {'bank': 'all', 'from': '2025-01-01', 'to': '2025-01-20', 'search': 'Café', 'limit': 1}
        status, first = self.request('ledger', query)
        self.assertEqual(status, 200, first)
        self.assertEqual(first['count'], 4)
        self.assertEqual(first['match_count'], 2)
        self.assertEqual(first['range_income'], 100)
        self.assertEqual(first['range_paid'], 60)
        self.assertEqual(first['transactions'][0]['id'], 'two')
        self.assertEqual(first['transactions'][0]['running_balance'], 280)
        self.assertTrue(first['has_more'])
        _, second = self.request('ledger', {**query, 'offset': 1})
        self.assertEqual(second['transactions'][0]['id'], 'four')
        self.assertEqual(second['transactions'][0]['running_balance'], 240)
        self.assertFalse(second['has_more'])
        _, none = self.request('ledger', {**query, 'search': 'missing'})
        self.assertEqual(none['match_count'], 0)
        self.assertEqual(none['range_total'], 40)
        self.assertEqual(self.request('ledger', {**query, 'search': 'x' * 101})[0], 422)

    def test_reconciliation_suggests_salary_and_remembers_payee(self):
        import hashlib
        import ledger
        config_file = self.work/'config.json'
        config = json.loads(config_file.read_text())
        config['modules']['monzo']['enabled'] = True
        config_file.write_text(json.dumps(config))
        rows = [
            {'id':'receipt','date':'2025-01-02','created':'2025-01-02T08:00:00Z','amount':100,'description':'Example Company','category':'income','base_category':'income','reconciliation_payee':'pay','reconciliation_account_payee':'personal-pay'},
            {'id':'market','date':'2025-01-03','created':'2025-01-03T08:00:00Z','amount':-20,'description':'Example Market','category':'general','base_category':'general','reconciliation_payee':'market','reconciliation_account_payee':'personal-market'},
            {'id':'market2','date':'2025-01-04','created':'2025-01-04T08:00:00Z','amount':-30,'description':'Example Market','category':'general','base_category':'general','reconciliation_payee':'market','reconciliation_account_payee':'personal-market'},
        ]
        ledger.publish_ledger(self.work/'data', {'as_of':'2025-01-20','xero_updated':'2025-01-20T12:00:00Z','provider':'monzo','reconciliation_revision':0,
              'accounts':[{'id':'acc_personal','name':'Monzo personal account','current':True,'balance':150,'opening':100,'key':hashlib.sha256(b'personal').hexdigest()[:24],
                           'months':{'2025-01':{'count':3,'opening':100,'closing':150,'amount':50}},'rows':{'2025-01':rows}}]})
        status, result=self.request('monzo-reconciliation',{'action':'add_salary','name':'Example Company','revision':0})
        self.assertEqual(status,200,result)
        status, page=self.request('monzo-reconciliation',{'action':'list','direction':'in'})
        self.assertEqual(status,200,page)
        salary=page['rows'][0]['category']
        self.assertTrue(salary.startswith('salary:'))
        self.assertEqual(page['rows'][0]['status'],'pending')
        status, result=self.request('monzo-reconciliation',{'action':'save','revision':1,'changes':[{'id':'receipt','category':salary,'remember':True},{'id':'market','category':'groceries','remember':True}]})
        self.assertEqual(status,200,result)
        _, page=self.request('monzo-reconciliation',{'action':'list','status':'reviewed'})
        self.assertEqual(page['count'],3)
        self.assertEqual({row['id']:row['category'] for row in page['rows']},{'receipt':salary,'market':'groceries','market2':'groceries'})
        self.assertEqual(self.request('monzo-reconciliation',{'action':'save','revision':2,'changes':[{'id':'market','category':salary}]})[0],422)
        status, result=self.request('monzo-reconciliation',{'action':'save','revision':2,'changes':[{'id':'market','category':'gifts'}]})
        self.assertEqual(status,200,result)
        _, page=self.request('monzo-reconciliation',{'action':'list','status':'all'})
        self.assertEqual({row['id']:row['category'] for row in page['rows']},{'receipt':salary,'market':'gifts','market2':'groceries'})
        self.assertEqual(self.request('monzo-reconciliation',{'action':'save','revision':2,'changes':[{'id':'market','category':'general'}]})[0],409)
        _, page=self.request('monzo-reconciliation',{'action':'list','status':'all','month':'2025-01','direction':'in','category':salary})
        self.assertEqual(page['count'],1)
        self.assertEqual(page['amount_in'],100)
        self.assertNotIn('personal_care',page['categories'])
        self.assertNotIn('finances',page['categories'])
        self.assertEqual(self.request('monzo-reconciliation',{'action':'add_category','revision':3,'name':'Self care','root':'cogs'})[0],422)
        _, page=self.request('monzo-reconciliation',{'action':'list','month':'2026-01','status':'all'})
        self.assertEqual(page['count'],0)

        # A precise bank-account rule takes precedence over a broader payer-name rule.
        # Exercise it through the same API using a synthetic account identity.
        index=json.loads((self.work/'data/ledger-index.json').read_text())
        account=index['accounts'][0]
        month_path=self.work/'data/ledger-cache'/index['generation']/(account['key']+'--2025-01.json')
        current_rows=json.loads(month_path.read_text())
        for row in current_rows:
            if row['id']=='market':row['reconciliation_counterparty']='exact-bank-key'
        month_path.write_text(json.dumps(current_rows))
        status,result=self.request('monzo-reconciliation',{'action':'save','revision':3,'changes':[{'id':'market','category':'shopping','remember':True,'remember_scope':'counterparty'}]})
        self.assertEqual(status,200,result)
        _,page=self.request('monzo-reconciliation',{'action':'list','status':'all'})
        self.assertEqual({row['id']:row['category'] for row in page['rows']},{'receipt':salary,'market':'shopping','market2':'groceries'})
        self.assertEqual(next(row for row in page['rows'] if row['id']=='market')['rule_kind'],'bank_account')
        state_file=self.work/'data/monzo-reconciliation.json';state=json.loads(state_file.read_text());state['mortgages']={'example':{'name':'Example mortgage','account_number':'12345678','lender':'Example lender'}};state_file.write_text(json.dumps(state))
        snapshot_file=self.work/'data/actuals.json';snapshot=json.loads(snapshot_file.read_text());snapshot['as_of']='2025-01-20';snapshot_file.write_text(json.dumps(snapshot))
        terms={'balance':190000,'balance_as_of':'2025-01-20','rate':4.5,'rate_until':'2027-03-31','follow_on_rate':6.0,'payment':1200,'cash_payment':1220,'payment_day':1,'property_value':300000,'principal':220000,'settled':30000,'early_repayment_charge':1}
        status,result=self.request('monzo-reconciliation',{'action':'mortgage_update','id':'example','revision':4,'terms':terms})
        self.assertEqual(status,200,result)
        saved=json.loads(state_file.read_text())['mortgages']['example']
        self.assertEqual(saved['balance'],190000)
        self.assertEqual(saved['follow_on_rate'],6.0)
        self.assertEqual(saved['account_number'],'12345678')
        renewal_terms={**terms,'renewal_rate':5.2,'renewal_until':'2029-02-28'}
        status,result=self.request('monzo-reconciliation',{'action':'mortgage_update','id':'example','revision':5,'terms':renewal_terms})
        self.assertEqual(status,200,result)
        saved=json.loads(state_file.read_text())['mortgages']['example']
        self.assertEqual(saved['planned_renewal'],{'rate':5.2,'starts_on':'2027-04-01','ends_on':'2029-02-28'})
        self.assertEqual(saved['rate'],4.5)
        self.assertEqual(saved['follow_on_rate'],6.0)
        status,result=self.request('monzo-reconciliation',{'action':'mortgage_update','id':'example','revision':6,'terms':{**renewal_terms,'renewal_until':'2027-03-31'}})
        self.assertEqual(status,422,result)
        status,result=self.request('monzo-reconciliation',{'action':'mortgage_update','id':'example','revision':6,'terms':{**terms,'renewal_rate':None,'renewal_until':''}})
        self.assertEqual(status,200,result)
        self.assertIsNone(json.loads(state_file.read_text())['mortgages']['example']['planned_renewal'])

    def test_create_subcategory_and_filter_parent_transactions(self):
        import hashlib
        import ledger
        config_file = self.work/'config.json'
        config = json.loads(config_file.read_text())
        config['modules']['monzo']['enabled'] = True
        config_file.write_text(json.dumps(config))
        rows = [
            {'id':'coat','date':'2025-01-02','created':'2025-01-02T08:00:00Z','amount':-50,'description':'Example Clothing','category':'clothes','base_category':'clothes','reconciliation_payee':'coat','reconciliation_account_payee':'personal-coat'},
            {'id':'misc','date':'2025-01-03','created':'2025-01-03T08:00:00Z','amount':-25,'description':'Example Market','category':'shopping','base_category':'shopping','reconciliation_payee':'misc','reconciliation_account_payee':'personal-misc'},
        ]
        ledger.publish_ledger(self.work/'data', {'as_of':'2025-01-20','xero_updated':'2025-01-20T12:00:00Z','provider':'monzo','reconciliation_revision':0,
              'accounts':[{'id':'acc_personal','name':'Personal','current':True,'balance':25,'opening':100,'key':hashlib.sha256(b'personal').hexdigest()[:24],
                           'months':{'2025-01':{'count':2,'opening':100,'closing':25,'amount':-75}},'rows':{'2025-01':rows}}]})
        payload = {'action':'add_category','revision':0,'name':'Shoes','root':'cogs','parent_category':'clothes'}
        self.assertEqual(self.request('monzo-reconciliation',{**payload,'root':'operating'})[0],422)
        status, result = self.request('monzo-reconciliation',payload)
        self.assertEqual(status,200,result)
        _, page = self.request('monzo-reconciliation',{'action':'list','status':'all'})
        shoes = next(key for key, value in page['categories'].items() if value['label']=='Shoes')
        self.assertEqual(page['categories'][shoes]['parent_category'],'clothes')
        status, result = self.request('monzo-reconciliation',{'action':'save','revision':1,'changes':[{'id':'coat','category':shoes}]})
        self.assertEqual(status,200,result)
        _, parent = self.request('monzo-reconciliation',{'action':'list','status':'all','category':'shopping'})
        self.assertEqual(parent['count'],2)
        self.assertEqual(parent['amount_out'],75)
        _, child = self.request('monzo-reconciliation',{'action':'list','status':'all','category':'clothes'})
        self.assertEqual(child['count'],1)
        self.assertEqual(child['rows'][0]['category'],shoes)
        _, search = self.request('monzo-reconciliation',{'action':'list','status':'all','search':'Shopping / Clothes / Shoes'})
        self.assertEqual(search['count'],1)

    def test_monzo_settings_reports_opening_date_and_precise_coverage(self):
        state = self.work/'data'
        accounts = [{'id': 'acc_complete', 'name': 'Complete', 'created': '2018-05-05T23:30:00Z'},
                    {'id': 'acc_partial', 'name': 'Partial', 'created': '2018-05-05T23:30:00Z'}]
        (state/'monzo-accounts.json').write_text(json.dumps(accounts))
        ledger_accounts = [{'id': 'acc_complete', 'coverage_start': '2018-05-06', 'coverage_since': '2018-05-05T23:00:00Z', 'months': {'2018-05': {'count': 2}}},
                           {'id': 'acc_partial', 'coverage_start': '2018-05-06', 'coverage_since': '2018-05-06T12:00:00Z', 'months': {'2018-05': {'count': 1}}}]
        (state/'ledger-index.json').write_text(json.dumps({'provider': 'monzo', 'accounts': ledger_accounts}))
        status, settings = self.request('settings')
        self.assertEqual(status, 200, settings)
        complete, partial = settings['monzo']['accounts']
        self.assertEqual(complete['opened_on'], '2018-05-06')
        self.assertTrue(complete['history_complete'])
        self.assertEqual(complete['transactions'], 2)
        self.assertEqual(partial['opened_on'], '2018-05-06')
        self.assertFalse(partial['history_complete'])
        self.assertEqual(partial['transactions'], 1)

    def test_monzo_reserved_pots_saved_independently_of_bank_balance(self):
        import hashlib
        import ledger
        config_file=self.work/'config.json';config=json.loads(config_file.read_text());config['modules']['monzo']['enabled']=True;config_file.write_text(json.dumps(config))
        state=self.work/'data'
        ledger.publish_ledger(state, {'as_of':'2025-01-20','xero_updated':'2025-01-20T12:00:00Z','provider':'monzo','reconciliation_revision':0,
            'accounts':[{'id':'acc_personal','name':'Personal','current':True,'balance':500,'opening':500,'key':hashlib.sha256(b'personal').hexdigest()[:24],
                         'months':{},'rows':{},'pot_catalog':[{'id':'pot_a','name':'Reserve','balance':10000,'currency':'GBP','deleted':False}]}]})
        status, settings=self.request('settings');self.assertEqual(status,200)
        self.assertEqual(settings['monzo']['pots'][0]['balance'],100)
        payload={'action':'reserve_pots','revision':0,'reserves':[{'id':'pot_a','label':'Protected savings','since':'2025-01-01'}]}
        status,result=self.request('monzo-reconciliation',payload);self.assertEqual(status,200,result)
        self.assertEqual(result['revision'],1)
        _, settings=self.request('settings')
        self.assertEqual(settings['monzo']['reserved_pots']['pot_a']['bank_id'],'acc_personal')
        self.assertEqual(self.request('monzo-reconciliation',payload)[0],409)
        self.assertEqual(self.request('monzo-reconciliation',{**payload,'revision':1,'reserves':[{'id':'unknown','label':'Other','since':'2025-01-01'}]})[0],422)
        self.assertEqual(self.request('monzo-reconciliation',{**payload,'revision':1,'reserves':[]})[0],200)
        _, settings=self.request('settings');self.assertEqual(settings['monzo']['reserved_pots'],{})
        self.assertEqual(json.loads((state/'ledger-index.json').read_text())['accounts'][0]['balance'],500)

    def test_monzo_main_account_change_during_pending_import_uses_valid_snapshot(self):
        config_file = self.work/'config.json'
        config = json.loads(config_file.read_text())
        config['modules']['monzo']['enabled'] = True
        config['monzo'].update(account_ids=['acc_new'], primary_bank_id='acc_new')
        config_file.write_text(json.dumps(config))
        snapshot_file = self.work/'data/actuals.json'
        snapshot = json.loads(snapshot_file.read_text())
        snapshot.update(provider='monzo', cash_accounts=[{'id': 'acc_old', 'name': 'Old', 'current': True, 'balance': 100}])
        snapshot_file.write_text(json.dumps(snapshot))
        status, actuals = self.request('actuals')
        self.assertEqual(status, 200, actuals)
        self.assertNotIn('primary_bank_id', actuals)
        snapshot['cash_accounts'].append({'id': 'acc_new', 'name': 'New', 'current': True, 'balance': 100})
        snapshot_file.write_text(json.dumps(snapshot))
        status, actuals = self.request('actuals')
        self.assertEqual(status, 200, actuals)
        self.assertEqual(actuals['primary_bank_id'], 'acc_new')

    def test_temporary_monzo_token_is_write_only_and_queues_import(self):
        _, public = self.request('settings')
        payload={'revision':public['revision'],'company_name':'Example workspace', 'modules':{'monzo':{'enabled':True}},
                 'xero':{'client_id':'','client_secret':'','report_start':'2025-01-01','pause_seconds':2.5,'max_calls':150,'primary_bank_id':''},
                 'plexus':{'base_url':'','api_key':'','account_id':''},
                 'monzo':{'client_id':'','client_secret':'','redirect_uri':'https://example.invalid/oauth/monzo_callback.php','report_start':'2017-01-01','account_ids':['acc_joint','acc_personal'],'primary_bank_id':'acc_joint','category_overrides':{}}}
        status,result=self.request('settings',payload)
        self.assertEqual(status,200,result)
        token='eyJsynthetic.test.signature'
        status,job=self.request('monzo-playground',{'access_token':token})
        self.assertEqual(status,202,job)
        self.assertEqual(job['status'],'queued')
        queued=json.loads((self.work/'data/refresh-request.json').read_text())
        self.assertEqual(queued['auth_mode'],'temporary')
        self.assertEqual(json.loads((self.work/'data/monzo-playground.json').read_text())['access_token'],token)
        _,updated=self.request('settings')
        self.assertTrue(updated['monzo']['temporary_ready'])
        self.assertNotIn(token,json.dumps(updated))
        _,modules=self.request('modules')
        self.assertTrue(modules['monzo']['temporary_ready'])
        self.assertEqual(self.request('refresh',{})[0],202)
        self.assertEqual(self.request('monzo-playground-forget',{})[0],200)
        self.assertFalse((self.work/'data/monzo-playground.json').exists())
        self.assertFalse((self.work/'data/refresh-request.json').exists())

    def test_monzo_settings_and_oauth_start(self):
        payload={'revision':0,'company_name':'Example workspace',
                 'modules':{'monzo':{'enabled':True}},
                 'xero':{'client_id':'','client_secret':'','report_start':'2025-01-01','pause_seconds':2.5,'max_calls':150,'primary_bank_id':''},
                 'plexus':{'base_url':'','api_key':'','account_id':''},
                 'monzo':{'client_id':'test','client_secret':'synthetic-monzo-secret','redirect_uri':'https://example.invalid/oauth/monzo_callback.php','report_start':'2025-01-01','account_ids':['acc_test'],'primary_bank_id':'acc_test','category_overrides':{'Shop':'Groceries'}}}
        status, result=self.request('settings',payload)
        self.assertEqual(status,200,result)
        self.assertTrue(result['modules']['monzo']['active'])
        self.assertFalse(result['monzo']['connected'])
        self.assertNotIn('synthetic-monzo-secret',json.dumps(result))
        self.assertEqual(self.request('refresh', {})[0],409)
        status, connect=self.request('monzo-connect',{})
        self.assertEqual(status,200,connect)
        self.assertTrue(connect['url'].startswith('https://auth.monzo.com/?'))
        self.assertIn('state=',connect['url'])
        self.assertNotIn('synthetic-monzo-secret',connect['url'])
        self.assertFalse((self.work/'data/refresh-request.json').exists())
        payload['revision']=result['revision']
        valid_id=payload['monzo']['client_id']
        payload['monzo']['client_id']='user_test'
        self.assertEqual(self.request('settings',payload)[0],422)
        payload['monzo']['client_id']=valid_id
        payload['monzo']['client_secret']='eyJtest.access.token'
        self.assertEqual(self.request('settings',payload)[0],422)
        payload['monzo']['client_secret']='synthetic-monzo-secret'
        payload['modules']['xero']={'enabled':True}
        self.assertEqual(self.request('settings',payload)[0],422)

    def test_xero_standard_oauth_requires_consent_and_requests_read_only_scopes(self):
        payload = {'revision': 0, 'company_name': 'Example workspace', 'modules': {'xero': {'enabled': True}},
                   'xero': {'client_id': 'test', 'client_secret': 'synthetic-xero-secret', 'auth_mode': 'oauth',
                            'redirect_uri': 'https://example.invalid/oauth/xero_callback.php', 'report_start': '2025-01-01',
                            'pause_seconds': 2.5, 'max_calls': 150, 'primary_bank_id': ''},
                   'plexus': {'base_url': '', 'api_key': '', 'account_id': ''}}
        status, result = self.request('settings', payload)
        self.assertEqual(status, 200, result)
        self.assertFalse(result['modules']['xero']['active'])
        self.assertFalse(result['xero']['connected'])
        self.assertNotIn('synthetic-xero-secret', json.dumps(result))
        self.assertEqual(self.request('refresh', {})[0], 409)
        status, result = self.request('xero-connect', {})
        self.assertEqual(status, 200, result)
        from urllib.parse import parse_qs, urlparse
        query = parse_qs(urlparse(result['url']).query)
        self.assertEqual(urlparse(result['url']).netloc, 'login.xero.com')
        self.assertEqual(query['redirect_uri'], [payload['xero']['redirect_uri']])
        self.assertTrue(query['state'][0])
        scopes = query['scope'][0].split()
        self.assertIn('offline_access', scopes)
        self.assertTrue(all(scope.endswith('.read') for scope in scopes if scope.startswith('accounting.')))
        self.assertNotIn('accounting.journals.read', scopes)
        self.assertNotIn('synthetic-xero-secret', result['url'])
        self.assertFalse((self.work/'data/refresh-request.json').exists())

    def test_settings_control_readiness_and_preserve_secrets(self):
        payload={'revision':0,'company_name':'Example workspace',
                 'modules':{'xero':{'enabled':True},'plexus':{'enabled':True}},
                 'xero':{'client_id':'test','client_secret':'synthetic-xero-token','report_start':'2025-01-01','pause_seconds':2.5,'max_calls':150,'primary_bank_id':''},
                 'plexus':{'base_url':'https://services.example.invalid','api_key':'synthetic-service-token','account_id':'42'}}
        status, result=self.request('settings',payload)
        self.assertEqual(status,200,result)
        self.assertTrue(result['modules']['xero']['active'])
        self.assertTrue(result['modules']['plexus']['active'])
        self.assertNotIn('synthetic-xero-token',json.dumps(result))
        payload['revision']=result['revision']
        payload['xero']['client_secret']=''
        payload['plexus']['api_key']=''
        payload['modules']['xero']['enabled']=False
        payload['modules']['plexus']['enabled']=False
        status,result=self.request('settings',payload)
        self.assertEqual(status,200,result)
        self.assertFalse(result['modules']['xero']['active'])
        private=json.loads((self.work/'config.json').read_text())
        self.assertEqual(private['xero']['client_secret'],'synthetic-xero-token')
        self.assertEqual(private['plexus']['api_key'],'synthetic-service-token')
        self.assertFalse((self.work/'data/refresh-request.json').exists())
        self.assertFalse((self.work/'data/plexus-request.json').exists())


if __name__=='__main__':
    unittest.main()
