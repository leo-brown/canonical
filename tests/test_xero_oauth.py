"""Regression checks for rotating standard OAuth tokens and tenant-scoped Xero requests."""
import datetime as dt
import importlib.util
import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'lib'))
from xero_auth import access_token, fingerprint, oauth_record

spec = importlib.util.spec_from_file_location('test_xero_sync', ROOT / 'integrations/xero/sync.py')
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)


class XeroOAuth(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.state = Path(self.temp.name)
        self.settings = {'client_id': 'synthetic-id', 'client_secret': 'synthetic-secret',
                         'redirect_uri': 'https://example.invalid/oauth/xero_callback.php', 'auth_mode': 'oauth',
                         'pause_seconds': '2.5', 'max_calls': '10'}
        self.token = {'access_token': 'expired', 'refresh_token': 'old-refresh', 'expires_at': 0,
                      'scope': 'offline_access accounting.settings.read', 'configuration': fingerprint(self.settings),
                      'tenant_id': 'tenant-one', 'tenant_name': 'Example organisation', 'organisation_id': 'org-one'}
        (self.state / 'xero-oauth.json').write_text(json.dumps(self.token))

    def test_rotates_and_saves_both_tokens_before_reuse(self):
        requests = []
        def request(url, headers, data):
            requests.append(data)
            return {'access_token': 'new-access', 'refresh_token': 'new-refresh', 'expires_in': 1800}, {}
        token = access_token(self.settings, self.state, request, sync.TOKEN_URL)
        self.assertEqual(requests, [b'grant_type=refresh_token&refresh_token=old-refresh'])
        self.assertEqual(token['refresh_token'], 'new-refresh')
        self.assertEqual(oauth_record(self.settings, self.state), token)
        self.assertEqual(access_token(self.settings, self.state, request, sync.TOKEN_URL), token)
        self.assertEqual(len(requests), 1)
        self.assertIsNone(oauth_record({**self.settings, 'client_secret': 'different'}, self.state))

    def test_oauth_requests_use_the_connected_tenant_and_reject_other_caches(self):
        import configparser
        parser = configparser.ConfigParser(interpolation=None)
        parser['xero'] = self.settings
        with sqlite3.connect(':memory:') as db, patch.object(sync, 'STATE', self.state):
            db.executescript('CREATE TABLE meta(name TEXT PRIMARY KEY,value TEXT); CREATE TABLE records(feed TEXT,payload TEXT);')
            client = sync.Xero(parser['xero'], db)
            requests = []
            def request(url, headers, data=None):
                requests.append((url, headers, data))
                if url == sync.TOKEN_URL:
                    return {'access_token': 'new-access', 'refresh_token': 'new-refresh', 'expires_in': 1800}, {}
                return {'Organisations': []}, {}
            client.request = request
            client.get('Organisation', {})
            self.assertEqual(requests[-1][1]['Xero-tenant-id'], 'tenant-one')
            self.assertEqual(requests[-1][1]['Authorization'], 'Bearer new-access')
            self.assertEqual(db.execute("SELECT value FROM meta WHERE name='oauth_tenant_id'").fetchone()[0], 'tenant-one')
            with self.assertRaises(ValueError):
                client.bind_tenant({**self.token, 'tenant_id': 'tenant-two'})

    def test_full_history_summary_uses_current_organisation_financial_year(self):
        with sqlite3.connect(':memory:') as db:
            db.execute('CREATE TABLE records(feed TEXT,payload TEXT)')
            db.execute('INSERT INTO records VALUES (?,?)', ('Organisation', '{"FinancialYearEndMonth":1}'))
            specs = list(sync.feeds(dt.date(2016, 1, 1), db, dt.date(2026, 12, 23)))
            bank = [spec[-1] for spec in specs if spec[0] == 'Reports/BankSummary']
            self.assertEqual(bank, [
                {'fromDate': dt.date(2016, 1, 1), 'toDate': dt.date(2016, 12, 31)},
                {'fromDate': dt.date(2026, 2, 1), 'toDate': dt.date(2026, 12, 23)},
            ])
