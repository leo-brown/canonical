#!/usr/bin/env python3
"""Read Xero accounting data into a private SQLite cache."""
import argparse
import base64
import calendar
import configparser
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from email.utils import parsedate_to_datetime

import importlib.util
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'lib'))
from runtime import XERO, STATE, config as deployment_config, xero_settings
from valuation import report_specs as valuation_report_specs, publish as publish_valuation
from xero_auth import access_token

# Publish a derived snapshot after the retained provider cache is ready.
def publish(db):
    # Optional legacy evidence adapter; never shipped inside a clean release.
    path = deployment_config().get('legacy_publish_adapter')
    if path:
        spec = importlib.util.spec_from_file_location('canonical_legacy_publish', path)
        adapter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(adapter)
        adapter.publish(db)

ROOT = XERO
API = 'https://api.xero.com/api.xro/2.0/'
TOKEN_URL = 'https://identity.xero.com/connect/token'
PAGE_SIZE = 500
MIN_REFRESH = 3600


class Paused(Exception):
    pass


class HttpFailure(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(f'HTTP {code}')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def utc_now():
    return dt.datetime.now(dt.timezone.utc)


def stamp():
    return utc_now().isoformat(timespec='seconds')


def set_meta(db, name, value):
    db.execute('INSERT OR REPLACE INTO meta VALUES (?,?)', (name, str(value)))


class Xero:
    def __init__(self, settings, db):
        self.settings = settings
        self.db = db
        self.pause = max(2.5, settings.getfloat('pause_seconds', 2.5))
        self.limit = min(300, max(1, settings.getint('max_calls', 150)))
        self.last = 0
        self.calls = 0
        self.token = {}
        self.http = urllib.request.build_opener(NoRedirect())

    def request(self, url, headers, data=None):
        request = urllib.request.Request(url, data=data, headers=headers)
        try:
            with self.http.open(request, timeout=60) as response:
                return json.load(response), response.headers
        except urllib.error.HTTPError as error:
            if error.code == 429:
                retry = error.headers.get('Retry-After', '60')
                try:
                    delay = int(retry) if retry.isdigit() else parsedate_to_datetime(retry).timestamp() - time.time()
                except (ValueError, TypeError, OverflowError):
                    delay = 60
                with self.db:
                    set_meta(self.db, 'retry_after', time.time() + max(60, delay))
                raise Paused('Xero rate limit. Resume after the saved retry time.') from None
            raise HttpFailure(error.code) from None

    def authenticate(self):
        if self.token.get('expires_at', 0) > time.time() + 120:
            return
        if self.settings.get('auth_mode', 'client_credentials') == 'oauth':
            token = access_token(self.settings, STATE, self.request, TOKEN_URL)
            self.bind_tenant(token)
            self.token = token
            return
        raw = f"{self.settings['client_id']}:{self.settings['client_secret']}".encode()
        auth = base64.b64encode(raw).decode()
        token, _ = self.request(TOKEN_URL, {'Authorization': 'Basic ' + auth,
                                'Content-Type': 'application/x-www-form-urlencoded'}, b'grant_type=client_credentials')
        token['expires_at'] = time.time() + token['expires_in']
        bound = self.db.execute("SELECT value FROM meta WHERE name='oauth_organisation_id'").fetchone()
        if bound:
            organisation, _ = self.request(API + 'Organisation', {'Accept': 'application/json', 'Authorization': 'Bearer ' + token['access_token']})
            self.calls += 1
            if not any(org.get('OrganisationID') == bound[0] for org in organisation.get('Organisations', [])):
                raise ValueError('Xero organisation differs from the retained cache.')
        self.token = token

    def bind_tenant(self, token):
        # Prevent a reconnect or a switch from legacy credentials mixing different organisations' caches.
        existing = self.db.execute("SELECT value FROM meta WHERE name='oauth_tenant_id'").fetchone()
        if existing and existing[0] != token['tenant_id']:
            raise ValueError('Xero tenant differs from the retained cache.')
        if not existing:
            organisation = self.db.execute("SELECT payload FROM records WHERE feed='Organisation' LIMIT 1").fetchone()
            if organisation and json.loads(organisation[0]).get('OrganisationID') != token['organisation_id']:
                raise ValueError('Xero organisation differs from the retained cache.')
            if not organisation and self.db.execute('SELECT 1 FROM records LIMIT 1').fetchone():
                raise ValueError('Cannot verify the organisation of the retained cache.')
            with self.db:
                set_meta(self.db, 'oauth_tenant_id', token['tenant_id'])
                set_meta(self.db, 'oauth_organisation_id', token['organisation_id'])

    def get(self, endpoint, params, since=None):
        if self.calls >= self.limit:
            raise Paused('Request budget reached. Run again to resume.')
        cooldown = self.db.execute("SELECT value FROM meta WHERE name='retry_after'").fetchone()
        if cooldown and float(cooldown[0]) > time.time():
            raise Paused('Xero cooldown until ' + dt.datetime.fromtimestamp(float(cooldown[0]), dt.timezone.utc).isoformat())
        self.authenticate()
        headers = {'Accept': 'application/json', 'Authorization': 'Bearer ' + self.token['access_token']}
        if self.settings.get('auth_mode', 'client_credentials') == 'oauth':
            headers['Xero-tenant-id'] = self.token['tenant_id']
        if since:
            headers['If-Modified-Since'] = since
        time.sleep(max(0, self.pause - (time.monotonic() - self.last)))
        self.last = time.monotonic()
        self.calls += 1
        payload, limits = self.request(API + endpoint + '?' + urllib.parse.urlencode(params), headers)
        if int(limits.get('X-DayLimit-Remaining', '999')) <= 10:
            with self.db:
                set_meta(self.db, 'retry_after', time.time() + 3600)
        elif int(limits.get('X-MinLimit-Remaining', '999')) <= 2:
            with self.db:
                set_meta(self.db, 'retry_after', time.time() + 65)
        return payload


# Construct the report and transaction feed list for the requested history.
def feeds(start, db=None, today=None):
    invoices = ('invoices', 'transactions')
    payments = ('payments', 'transactions')
    banking = ('banktransactions', 'transactions')
    yield 'Invoices', 'Invoices', 'InvoiceID', 'page', invoices, {}
    yield 'RepeatingInvoices', 'RepeatingInvoices', 'RepeatingInvoiceID', 'full', invoices, {}
    yield 'CreditNotes', 'CreditNotes', 'CreditNoteID', 'page', invoices, {}
    yield 'Payments', 'Payments', 'PaymentID', 'page', payments, {}
    yield 'Prepayments', 'Prepayments', 'PrepaymentID', 'page', payments, {}
    yield 'Overpayments', 'Overpayments', 'OverpaymentID', 'page', payments, {}
    yield 'Contacts', 'Contacts', 'ContactID', 'page', ('contacts',), {'includeArchived': 'true'}
    yield 'BankTransactions', 'BankTransactions', 'BankTransactionID', 'page', banking, {}
    yield 'BankTransfers', 'BankTransfers', 'BankTransferID', 'full', banking, {'includeDeleted': 'true'}
    yield 'ManualJournals', 'ManualJournals', 'ManualJournalID', 'page', ('manualjournals', 'transactions'), {}
    for endpoint, key, ident in [('Organisation', 'Organisations', 'OrganisationID'),
                                 ('Accounts', 'Accounts', 'AccountID'), ('TaxRates', 'TaxRates', 'TaxType'),
                                 ('TrackingCategories', 'TrackingCategories', 'TrackingCategoryID')]:
        yield endpoint, key, ident, 'full', ('settings',), {}
    yield 'Journals', 'Journals', 'JournalID', 'offset', ('journals',), {}
    # All transaction feeds retain full history. Summary reports use bounded periods,
    # and the latest Bank Summary must begin at the organisation's current financial
    # year, because actuals.py reconciles its cash opening against that same year.
    today = today or dt.datetime.now(dt.timezone.utc).date()
    year_end = 12
    if db is not None:
        organisation = db.execute("SELECT payload FROM records WHERE feed='Organisation' LIMIT 1").fetchone()
        if organisation:
            year_end = int(json.loads(organisation[0]).get('FinancialYearEndMonth') or 12)
    first_month = year_end % 12 + 1
    current_start = dt.date(today.year if today.month >= first_month else today.year - 1, first_month, 1)
    periods = []
    if start < current_start:
        next_year = start.replace(year=start.year + 1, day=min(start.day, calendar.monthrange(start.year + 1, start.month)[1]))
        periods.append((start, min(next_year - dt.timedelta(days=1), current_start - dt.timedelta(days=1))))
    periods.append((current_start, today))
    for from_date, end in periods:
        for endpoint, scope, params in [
            ('BalanceSheet', 'balancesheet', {'date': end}),
            ('TrialBalance', 'trialbalance', {'date': end}),
            ('ProfitAndLoss', 'profitandloss', {'fromDate': from_date, 'toDate': end}),
            ('BankSummary', 'banksummary', {'fromDate': from_date, 'toDate': end}),
        ]:
            yield f'Reports/{endpoint}', 'Reports', None, 'report', ('reports.' + scope, 'reports'), params


def scope_allowed(token, scopes):
    # Custom Connections usually return the granted scopes in the token response.
    if 'scope' not in token:
        return True
    granted = set(token['scope'].split())
    return any(f'accounting.{scope}.read' in granted or f'accounting.{scope}' in granted for scope in scopes)


# Resume an individual feed at its recorded checkpoint within the current request budget.
def sync_feed(db, xero, spec, force, cache_name=None):
    endpoint, key, ident, mode, scopes, params = spec
    report_name = cache_name or (endpoint + '/' + str(params.get('date', params.get('toDate'))) if mode == 'report' else endpoint)
    old = db.execute('SELECT complete, started, cursor, watermark FROM feeds WHERE name=?', (report_name,)).fetchone()
    if old and not force and not old[1] and old[0] and time.time() - dt.datetime.fromisoformat(old[0]).timestamp() < MIN_REFRESH:
        return
    # Respect a saved cooldown even if the first feed requires a new token.
    cooldown = db.execute("SELECT value FROM meta WHERE name='retry_after'").fetchone()
    if cooldown and float(cooldown[0]) > time.time():
        raise Paused('Xero cooldown is still active.')
    xero.authenticate()
    if not scope_allowed(xero.token, scopes):
        required = 'accounting.' + scopes[0] + '.read'
        with db:
            db.execute('INSERT INTO feeds(name,status) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET status=excluded.status',
                       (report_name, 'Missing scope: ' + required))
        return
    previous = old[0] if old else None
    started = old[1] if old else None
    cursor = old[2] if started else None
    watermark = old[3] if started else None
    if not started:
        started = stamp()
        cursor = 0 if mode == 'offset' else 1
        if previous and mode == 'page' and not force:
            overlap = dt.datetime.fromisoformat(previous) - dt.timedelta(minutes=5)
            watermark = overlap.strftime('%Y-%m-%dT%H:%M:%S')
        if mode == 'offset' and previous and not force:
            cursor = old[2]
            watermark = 'append-offset'
        with db:
            db.execute('DELETE FROM staging WHERE feed=?', (report_name,))
            db.execute('INSERT INTO feeds(name,status,started,cursor,watermark) VALUES (?,?,?,?,?) '
                       'ON CONFLICT(name) DO UPDATE SET status=excluded.status,started=excluded.started,'
                       'cursor=excluded.cursor,watermark=excluded.watermark',
                       (report_name, 'In progress', started, cursor, watermark))
    while True:
        query = dict(params)
        if mode == 'page':
            query.update(page=cursor, pageSize=PAGE_SIZE)
        elif mode == 'offset':
            query['offset'] = cursor
        payload = xero.get(endpoint, query, watermark if mode == 'page' else None)
        items = payload.get(key)
        if not isinstance(items, list):
            raise ValueError('Response did not contain ' + key)
        if mode == 'report' and not items:
            raise ValueError('Report response was empty')
        if mode == 'page':
            paging = payload.get('Pagination') or {}
            page_count = paging.get('PageCount')
            done = not items or (page_count is not None and cursor >= page_count)
            next_cursor = cursor + 1
        elif mode == 'offset':
            done = not items
            next_cursor = max((item['JournalNumber'] for item in items), default=cursor)
            if not done and next_cursor <= cursor:
                raise ValueError('Journal offset did not advance')
        else:
            done = True
            next_cursor = cursor
        with db:
            for index, item in enumerate(items):
                row_id = str(item[ident]) if ident else str(index)
                db.execute('INSERT OR REPLACE INTO staging VALUES (?,?,?)', (report_name, row_id, dump(item)))
            if done:
                if not watermark:
                    db.execute('DELETE FROM records WHERE feed=?', (report_name,))
                db.execute('INSERT OR REPLACE INTO records SELECT * FROM staging WHERE feed=?', (report_name,))
                db.execute('DELETE FROM staging WHERE feed=?', (report_name,))
                db.execute("UPDATE feeds SET complete=?,status='Complete',started=NULL,cursor=?,watermark=NULL WHERE name=?",
                           (started, next_cursor, report_name))
            else:
                db.execute('UPDATE feeds SET cursor=? WHERE name=?', (next_cursor, report_name))
        if done:
            print(f'{report_name}: complete', flush=True)
            return
        if mode == 'page' and cursor % 10 == 0:
            print(f'{report_name}: checkpoint after page {cursor}', flush=True)
        cursor = next_cursor


# Coordinate the private cache updates and publish only from the retained source data.
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--status', action='store_true', help='Read local cache status only')
    parser.add_argument('--full', action='store_true', help='Refresh full history for feeds without a pending scan')
    args = parser.parse_args()
    os.umask(0o077)
    with (ROOT / 'sync.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('A Xero sync is already running.', file=sys.stderr)
            return 1
        with sqlite3.connect(ROOT / 'accounting.sqlite3') as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS meta(name TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS feeds(name TEXT PRIMARY KEY, status TEXT NOT NULL,
                    complete TEXT, started TEXT, cursor INTEGER, watermark TEXT);
                CREATE TABLE IF NOT EXISTS records(feed TEXT, id TEXT, payload TEXT NOT NULL, PRIMARY KEY(feed,id));
                CREATE TABLE IF NOT EXISTS staging(feed TEXT, id TEXT, payload TEXT NOT NULL, PRIMARY KEY(feed,id));
            """)
            if args.status:
                for row in db.execute('SELECT name,status,COALESCE(complete,\'-\'),'
                                      '(SELECT COUNT(*) FROM records r WHERE r.feed=f.name) FROM feeds f ORDER BY name'):
                    print(*row, sep=' | ')
                return 0
            config = xero_settings(ROOT)
            xero = Xero(config['xero'], db)
            paused = False
            try:
                for spec in feeds(dt.date.fromisoformat(config['xero']['report_start']), db):
                    try:
                        sync_feed(db, xero, spec, args.full)
                    except HttpFailure as error:
                        if error.code not in (403, 404) or not xero.calls:
                            raise
                        name = spec[0]
                        if spec[3] == 'report':
                            name += '/' + str(spec[5].get('date', spec[5].get('toDate')))
                        with db:
                            db.execute('UPDATE feeds SET status=? WHERE name=?', (str(error), name))
                        print(f'{name}: {error}', flush=True)
                # Compact accrual reports also power valuations; reuse the same budget/cooldown.
                start = dt.date.fromisoformat(config['xero']['report_start'])
                cached = STATE / 'actuals.json'
                if cached.is_file():
                    months = json.loads(cached.read_text()).get('months', [])
                    if months: start = min(start, dt.date.fromisoformat(months[0] + '-01'))
                for cache_name, spec in valuation_report_specs(start, utc_now().date()):
                    try:
                        sync_feed(db, xero, spec, args.full, cache_name=cache_name)
                    except HttpFailure as error:
                        if error.code not in (403, 404): raise
                        with db:
                            db.execute('UPDATE feeds SET status=? WHERE name=?', (str(error), cache_name))
                        print(f'{cache_name}: {error}', flush=True)
                publish_valuation(db, STATE, utc_now().date().isoformat())
            except Paused as error:
                paused = True
                print(error, flush=True)
            try:
                publish(db)
            except (KeyError, ValueError, OSError, sqlite3.Error) as error:
                print(f'Could not refresh the cashflow evidence: {type(error).__name__}', file=sys.stderr)
                return 1
            print(f'Accounting API requests: {xero.calls}', flush=True)
            incomplete = db.execute("SELECT COUNT(*) FROM feeds WHERE status <> 'Complete'").fetchone()[0]
            return 2 if paused or incomplete else 0


if __name__ == '__main__':
    from modules import active
    if not active('xero'):
        raise SystemExit('Enable and configure the Xero module in Settings first.')
    try:
        sys.exit(main())
    except (HttpFailure, ValueError, KeyError, OSError, sqlite3.Error) as error:
        # Credentials and remote response bodies must never appear in logs.
        print(f'Sync failed: {error if isinstance(error, HttpFailure) else type(error).__name__}', file=sys.stderr)
        sys.exit(1)
