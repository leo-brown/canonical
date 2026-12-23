"""Consume Canonical bank refresh requests using the Monzo read-only importer."""
import datetime as dt
import fcntl
import hashlib
import json
import os
import sys
import time
from bisect import bisect_left, bisect_right
from concurrent.futures import ThreadPoolExecutor
from threading import Lock
from zoneinfo import ZoneInfo

from actuals import atomic_json
from ledger import publish_ledger
from runtime import APP, STATE, config

sys.path.insert(0, str(APP))
from integrations.monzo import api, actuals  # noqa: E402


def read(name, default=None):
    path = STATE / name
    return json.loads(path.read_text()) if path.exists() else default


def now():
    return dt.datetime.now(dt.timezone.utc)


def fingerprint(settings):
    return hashlib.sha256('\0'.join(settings.get(key, '') for key in ('client_id', 'client_secret', 'redirect_uri')).encode()).hexdigest()


def connected(tokens, settings):
    return tokens and tokens.get('refresh_token') and tokens.get('configuration') == fingerprint(settings)


# Restrict the import to the currently selected eligible accounts.
def select_accounts(available, selected):
    if selected:
        by_id = {account['id']: account for account in available}
        if any(account_id not in by_id for account_id in selected):
            raise ValueError('A selected Monzo account is no longer available. Update the account selection in Settings.')
        return [by_id[account_id] for account_id in selected]
    joints = [account for account in available if account['type'] == 'uk_retail_joint']
    return joints if len(joints) == 1 else available if len(available) == 1 else []


# Combine overlapping completed coverage ranges when resuming older transaction history.
def merge_ranges(ranges, lower, upper):
    result = []
    for start, end in sorted([*ranges, [api.utc_string(lower), api.utc_string(upper)]]):
        if result and api.timestamp(start) <= api.timestamp(result[-1][1]) + dt.timedelta(milliseconds=1):
            result[-1][1] = max(result[-1][1], end)
        else:
            result.append([start, end])
    return result


def account_cache_path(account_id):
    return 'monzo-account-' + hashlib.sha256(account_id.encode()).hexdigest()[:24] + '.json'


# Checkpoint each completed transaction window so an interrupted historical import can resume.
def sync_account(account, settings, token, authorised_at, status, progress_lock=None, reserved_pots=None):
    path = account_cache_path(account['id'])
    cache = read(path, {'transactions': {}, 'ranges': []})
    end = now()
    recent = end - dt.timedelta(days=89)
    requested = dt.datetime.combine(dt.date.fromisoformat(settings['report_start']), dt.time(), tzinfo=ZoneInfo('Europe/London')).astimezone(dt.timezone.utc)
    if account.get('created'):
        opened = api.timestamp(account['created']).astimezone(ZoneInfo('Europe/London')).date()
        opening = dt.datetime.combine(opened, dt.time(), tzinfo=ZoneInfo('Europe/London')).astimezone(dt.timezone.utc)
        requested = max(requested, opening)
    if requested >= end:
        raise ValueError('The Monzo history start must be before today.')
    fresh = time.time() - authorised_at < 300
    last_range = cache['ranges'][-1] if cache['ranges'] else None
    if last_range:
        # Refresh a recent overlap, then backfill older history after re-authorisation.
        start = max(requested, min(api.timestamp(last_range[1]), end - dt.timedelta(days=14)))
        if not fresh:
            start = max(start, recent)
    else:
        start = requested if fresh else max(requested, recent)
    windows = [(start, end)]
    if fresh and last_range and api.timestamp(last_range[0]) > requested:
        # Completed old intervals are durable checkpoints across rate-limit retries.
        windows.append((requested, api.timestamp(last_range[0]) + dt.timedelta(milliseconds=1)))
    progress_lock = progress_lock or Lock()
    old_index = sorted((api.timestamp(row['created']), entry_id) for entry_id, row in cache['transactions'].items())
    old_dates = [when for when, entry_id in old_index]
    last_checkpoint = 0
    dirty = False
    scanned = None

    def checkpoint():
        nonlocal dirty, last_checkpoint
        if not dirty:
            return
        covered = api.timestamp(cache['ranges'][-1][0])
        cache['coverage_since'] = api.utc_string(covered)
        cache['coverage_start'] = covered.astimezone(ZoneInfo('Europe/London')).date().isoformat()
        atomic_json(STATE / path, cache)
        with progress_lock:
            progress = status.setdefault('account_progress', {})
            progress[account['id']] = {'name': account['name'], 'records': len(cache['transactions']), 'scanned_through': scanned.date().isoformat()}
            message = ' · '.join(f'{item["name"]}: {item["records"]:,} cached, reached {item["scanned_through"]}' for item in progress.values())
            status.update(message=message, updated_at=api.utc_string(now()))
            atomic_json(STATE / 'sync-status.json', status)
        last_checkpoint = time.monotonic()
        dirty = False

    try:
        for lower_bound, upper_bound in windows:
            try:
                for lower, upper, records in api.transactions(token, account['id'], lower_bound, upper_bound):
                    # Only old rows in this fully covered interval can disappear or reverse.
                    existing = cache['transactions']
                    for _, entry_id in old_index[bisect_right(old_dates, lower):bisect_left(old_dates, upper)]:
                        if entry_id not in records:
                            existing.pop(entry_id, None)
                    existing.update(records)
                    cache['ranges'] = merge_ranges(cache['ranges'], lower, upper)
                    scanned = lower
                    dirty = True
                    if time.monotonic() - last_checkpoint >= 5:
                        checkpoint()
            finally:
                # Preserve completed pages promptly when Monzo stops granting old history.
                checkpoint()
    except api.MonzoError as error:
        # If the recent interval is complete, the older-history authorisation boundary is safe to publish.
        if error.status != 403 or not cache['ranges'] or api.timestamp(cache['ranges'][-1][1]) < end - dt.timedelta(seconds=1):
            raise
    if not cache['ranges'] or api.timestamp(cache['ranges'][-1][1]) < end - dt.timedelta(seconds=1):
        raise api.MonzoError(403)
    # Only publish the contiguous latest covered period; gaps are retained in the source cache for reconnect/backfill.
    covered = api.timestamp(cache['ranges'][-1][0])
    cache['coverage_since'] = api.utc_string(covered)
    cache['coverage_start'] = covered.astimezone(ZoneInfo('Europe/London')).date().isoformat()
    balance = api.request('/balance', token, {'account_id': account['id']})
    warnings = []
    if covered > requested + dt.timedelta(seconds=1):
        warnings.append(f'{account["name"]}: history starts {cache["coverage_start"]}. Reconnect Monzo to request older history.')
    updated = {**account, 'cache': cache, 'balance': balance}
    configured = {key: value for key, value in (reserved_pots or {}).items() if value.get('bank_id') == account['id']}
    try:
        pots = api.request('/pots', token, {'current_account_id': account['id']}).get('pots', [])
        updated['pot_catalog'] = [{key: pot[key] for key in ('id', 'name', 'balance', 'currency')}
                                  | {'deleted': bool(pot.get('deleted'))} for pot in pots
                                  if all(key in pot for key in ('id', 'name', 'balance', 'currency'))]
    except api.MonzoError:
        if configured:
            raise
    return updated, warnings


def queue_scheduled(tokens, settings):
    if not connected(tokens, settings) or read('refresh-request.json'):
        return
    snapshot = read('actuals.json', {})
    if snapshot.get('provider') != 'monzo' or not snapshot.get('import_completed_at'):
        return
    from refresh import sync_window
    slot = sync_window()
    if api.timestamp(snapshot['import_completed_at']) >= slot:
        return
    if read('monzo-scheduled.json', {}).get('slot') == slot.isoformat():
        return
    request = {'requested_at': api.utc_string(now()), 'not_before': int(time.time()), 'provider': 'monzo', 'auth_mode': 'oauth'}
    with (STATE / 'request.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if read('refresh-request.json'):
            return
        atomic_json(STATE / 'monzo-scheduled.json', {'slot': slot.isoformat()})
        atomic_json(STATE / 'refresh-request.json', request)
        atomic_json(STATE / 'sync-status.json', {'status': 'queued', 'message': 'Scheduled Monzo update queued.', 'requested_at': request['requested_at']})


def choose_auth(settings, request=None):
    oauth = read('monzo-tokens.json', {})
    temporary = read('monzo-playground.json', {})
    mode = (request or {}).get('auth_mode')
    if mode != 'temporary' and connected(oauth, settings):
        return 'oauth', oauth
    if mode != 'oauth' and temporary.get('access_token'):
        return 'temporary', temporary
    return None, {}



def reconciliation_state():
    return read('monzo-reconciliation.json', {'revision': 0})


def apply_saved_reconciliation():
    """Reclassify the published statement, using its exact rows and bank balances."""
    snapshot = read('actuals.json', {})
    state = reconciliation_state()
    if snapshot.get('provider') != 'monzo' or (snapshot.get('reconciliation_revision') == state.get('revision', 0) and snapshot.get('reconciliation_version') == actuals.RECONCILIATION_VERSION):
        return
    with (STATE / 'worker.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        snapshot = read('actuals.json', {})
        state = reconciliation_state()
        revision = state.get('revision', 0)
        if snapshot.get('provider') != 'monzo' or (snapshot.get('reconciliation_revision') == revision and snapshot.get('reconciliation_version') == actuals.RECONCILIATION_VERSION):
            return
        try:
            index = read('ledger-index.json', {})
            if index.get('provider') != 'monzo' or index.get('xero_updated') != snapshot.get('import_completed_at'):
                raise ValueError('The bank statement is not ready.')
            discovered = {account['id']: account for account in read('monzo-accounts.json', [])}
            generation = STATE / 'ledger-cache' / index['generation']
            accounts = []
            rows = []
            selected_ids = {account['id'] for account in index['accounts']}
            for account in index['accounts']:
                raw_cache = read(account_cache_path(account['id']), {})
                raw_transactions = raw_cache.get('transactions', {})
                meta = discovered.get(account['id'], {})
                coverage = account.get('coverage_since')
                if not coverage:
                    candidate = raw_cache.get('coverage_since') or (raw_cache['ranges'][-1][0] if raw_cache.get('ranges') else None)
                    if candidate and api.timestamp(candidate).astimezone(ZoneInfo('Europe/London')).date().isoformat() == account['coverage_start']:
                        coverage = candidate
                balance = {'balance': round(account.get('available_balance', account['balance']) * 100), 'currency': 'GBP'}
                if account.get('balance_includes_pots'):
                    balance['total_balance'] = round(account['balance'] * 100)
                accounts.append({**meta, 'id': account['id'], 'name': account['name'],
                                 'balance': balance,
                                 'cache': {'coverage_start': account['coverage_start'], 'coverage_since': coverage,
                                           **({'transactions': raw_transactions} if 'transactions' in raw_cache else {})},
                                 **({'pot_catalog': account['pot_catalog']} if 'pot_catalog' in account else {}),
                                 **({'source': 'statement'} if account.get('source') == 'statement' else {}),
                                 **({'reserved_cash': account['reserved_cash']} if account.get('reserved_cash') else {})})
                for month in account['months']:
                    path = generation / (account['key'] + '--' + month + '.json')
                    if not path.exists():
                        continue
                    for row in json.loads(path.read_text()):
                        row['_cents'] = round(row['amount'] * 100)
                        raw = raw_transactions.get(row['source_id'])
                        if raw and raw.get('amount') == row['_cents'] and api.timestamp(raw['created']) == api.timestamp(row['created']):
                            counterparty = raw.get('counterparty') or {}
                            row['reconciliation_counterparty'] = actuals.counterparty_account_key(account['id'], raw['amount'], counterparty)
                            row['managed_transfer'] = counterparty.get('account_id') in selected_ids and counterparty.get('account_id') != account['id']
                            row['mortgage_match'] = actuals.match_mortgage(raw, row['description'], account['id'], state.get('mortgages') or {})
                        rows.append(row)
            previous_statements = {a['id']: a.get('statement_revision') for a in index['accounts'] if a.get('source') == 'statement'}
            registered_statements = {key: value.get('revision', 1) for key, value in (state.get('statement_accounts') or {}).items()}
            combined_from = snapshot.get('monzo_history_from') if previous_statements == registered_statements else None
            updated, statement = actuals.assemble(accounts, rows, snapshot['as_of'], snapshot['import_completed_at'], snapshot.get('warnings'), state, combined_from=combined_from)
            prior_accounts = {account['id']: account for account in index['accounts']}
            new_statements = {a['id']: a.get('statement_revision') for a in statement['accounts'] if a.get('source') == 'statement'}
            if previous_statements == new_statements and (updated['cash_history'] != snapshot['cash_history'] or updated['cash'] != snapshot['cash']):
                raise ValueError('Reclassification would change recorded balances.')
            for account in statement['accounts']:
                if account.get('source') == 'statement' and previous_statements.get(account['id']) != new_statements.get(account['id']):
                    continue
                prior = prior_accounts.get(account['id'])
                if not prior or account['months'] != prior['months'] or account['balance'] != prior['balance']:
                    raise ValueError('Reclassification would change individual bank balances.')
            publish_ledger(STATE, statement)
            atomic_json(STATE / 'actuals.json', updated)
            atomic_json(STATE / 'monzo-reconciliation-status.json', {'revision': revision, 'status': 'complete'})
        except Exception:
            atomic_json(STATE / 'monzo-reconciliation-status.json', {'revision': revision, 'status': 'error', 'message': 'The prior forecast is retained. Reclassification will retry.'})


# Coordinate the pending import and publish the matching ledger and actuals after processing.
def run():
    os.umask(0o007)
    apply_saved_reconciliation()
    settings = config().get('monzo', {})
    tokens = read('monzo-tokens.json', {})
    request = read('refresh-request.json')
    mode, _ = choose_auth(settings, request)
    if not mode:
        return 0
    if connected(tokens, settings):
        queue_scheduled(tokens, settings)
        request = read('refresh-request.json')
    if not request:
        old = read('sync-status.json', {})
        if old.get('status') != 'running':
            return 0
        try:
            pid = int(old.get('pid', 0))
            if pid <= 0:
                raise ProcessLookupError()
            os.kill(pid, 0)
            return 0
        except (ProcessLookupError, ValueError):
            request = {'requested_at': old.get('requested_at', api.utc_string(now())), 'not_before': int(time.time()),
                       'provider': 'monzo', 'auth_mode': old.get('auth_mode', mode)}
            atomic_json(STATE / 'refresh-request.json', request)
    if request.get('not_before', 0) > time.time():
        return 0
    with (STATE / 'worker.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 0
        # Read credentials once the shared lock is held, including one-use OAuth refresh tokens.
        settings = config().get('monzo', {})
        request = read('refresh-request.json')
        mode, tokens = choose_auth(settings, request)
        if not mode or not request or request.get('not_before', 0) > time.time():
            return 0
        (STATE / 'refresh-request.json').unlink()
        authorised_at = tokens.get('authorised_at' if mode == 'oauth' else 'received_at', 0)
        status = {'status': 'running', 'message': 'Connecting to Monzo…', 'requested_at': request['requested_at'],
                  'started_at': api.utc_string(now()), 'pid': os.getpid(), 'auth_mode': mode}
        atomic_json(STATE / 'sync-status.json', status)
        try:
            if mode == 'oauth' and tokens.get('expires_at', 0) < time.time() + 60:
                tokens = api.refresh(settings, tokens)
                atomic_json(STATE / 'monzo-tokens.json', tokens)
            token = tokens['access_token']
            try:
                available = api.accounts(token)
            except api.MonzoError as error:
                if mode != 'oauth' or error.status != 401:
                    raise
                tokens = api.refresh(settings, tokens)
                atomic_json(STATE / 'monzo-tokens.json', tokens)
                token = tokens['access_token']
                available = api.accounts(token)
            atomic_json(STATE / 'monzo-accounts.json', available)
            selected = select_accounts(available, settings.get('account_ids', []))
            if not selected:
                raise ValueError('Monzo accounts are available. Choose the accounts to import in Settings and sync again.')
            accounts = []
            warnings = []
            # Two concurrent account imports use the short Monzo history-access window efficiently.
            # Their private caches are independent; serialize shared progress publications.
            progress_lock = Lock()
            reserved_pots = reconciliation_state().get('reserved_monzo_pots') or {}
            with ThreadPoolExecutor(max_workers=min(2, len(selected))) as pool:
                futures = [pool.submit(sync_account, account, settings, token, authorised_at, status, progress_lock, reserved_pots) for account in selected]
                for future in futures:
                    result, messages = future.result()
                    accounts.append(result)
                    warnings.extend(messages)
            previously_consolidated = {account['id'] for account in read('actuals.json', {}).get('cash_accounts', []) if account.get('balance_includes_pots')}
            if any(account['id'] in previously_consolidated and not actuals.includes_pots(account) for account in accounts):
                raise ValueError('Monzo did not return the pot-inclusive balance. The previous cash snapshot has been retained; retry the sync.')
            stamp = api.utc_string(now())
            as_of = now().astimezone(ZoneInfo('Europe/London')).date().isoformat()
            snapshot, statement = actuals.build(accounts, as_of, stamp, settings.get('category_overrides'), warnings, reconciliation_state())
            publish_ledger(STATE, statement)
            atomic_json(STATE / 'actuals.json', snapshot)
            status.update(status='complete', message='Monzo data updated.' + (' ' + ' '.join(warnings) if warnings else ''), completed_at=stamp, as_of=as_of, next_allowed=0)
        except api.MonzoError as error:
            if mode == 'temporary' and error.status == 401:
                (STATE / 'monzo-playground.json').unlink(missing_ok=True)
                status.update(status='error', message='The temporary Monzo access token has expired. Enter a fresh token in Settings or connect OAuth.', next_allowed=0)
            elif error.status == 429 or (error.status == 403 and time.time() - authorised_at < 300):
                delay = max(30, error.retry_after) if error.status == 429 else 30
                retry_at = int(time.time()) + delay
                status.update(status='paused', message=str(error), retry_after=retry_at, next_allowed=retry_at)
                atomic_json(STATE / 'refresh-request.json', {**request, 'auth_mode': mode, 'not_before': retry_at})
            else:
                status.update(status='error', message=str(error), next_allowed=0)
        except ValueError as error:
            status.update(status='error', message=str(error), next_allowed=0)
        except Exception:
            status.update(status='error', message='Monzo could not finish updating. The previous snapshot and saved rules have been retained.', next_allowed=0)
        atomic_json(STATE / 'sync-status.json', status)
    return 0
