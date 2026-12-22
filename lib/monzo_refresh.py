"""Consume Canonical bank refresh requests using the Monzo read-only importer."""
import datetime as dt
import fcntl
import hashlib
import json
import os
import sys
import time
from pathlib import Path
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


def select_accounts(available, selected):
    if selected:
        by_id = {account['id']: account for account in available}
        if any(account_id not in by_id for account_id in selected):
            raise ValueError('A selected Monzo account is no longer available. Update the account selection in Settings.')
        return [by_id[account_id] for account_id in selected]
    joints = [account for account in available if account['type'] == 'uk_retail_joint']
    return joints if len(joints) == 1 else available if len(available) == 1 else []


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


def sync_account(account, settings, token, authorised_at, status):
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
    def progress(count):
        status.update(message=f'Importing {account["name"]} · {count:,} transactions fetched', updated_at=api.utc_string(now()))
        atomic_json(STATE / 'sync-status.json', status)
    try:
        for lower_bound, upper_bound in windows:
            for lower, upper, records in api.transactions(token, account['id'], lower_bound, upper_bound, progress):
                # Replace the interior of completed time windows so disappeared/reversed pending entries do not persist.
                existing = cache['transactions']
                for entry_id, entry in list(existing.items()):
                    if lower < api.timestamp(entry['created']) < upper and entry_id not in records:
                        del existing[entry_id]
                existing.update(records)
                cache['ranges'] = merge_ranges(cache['ranges'], lower, upper)
                atomic_json(STATE / path, cache)
    except api.MonzoError as error:
        # Monzo restricts older ranges after the short authentication window. Preserve complete recent pages.
        if error.status != 403 or time.time() - authorised_at < 300 or not cache['ranges']:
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
    return {**account, 'cache': cache, 'balance': balance}, warnings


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
    request = {'requested_at': api.utc_string(now()), 'not_before': int(time.time()), 'provider': 'monzo'}
    with (STATE / 'request.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if read('refresh-request.json'):
            return
        atomic_json(STATE / 'monzo-scheduled.json', {'slot': slot.isoformat()})
        atomic_json(STATE / 'refresh-request.json', request)
        atomic_json(STATE / 'sync-status.json', {'status': 'queued', 'message': 'Scheduled Monzo update queued.', 'requested_at': request['requested_at']})


def run():
    os.umask(0o007)
    settings = config().get('monzo', {})
    tokens = read('monzo-tokens.json', {})
    if not connected(tokens, settings):
        return 0
    queue_scheduled(tokens, settings)
    request = read('refresh-request.json')
    if not request:
        old = read('sync-status.json', {})
        if old.get('status') == 'running':
            try:
                pid = int(old.get('pid', 0))
                if pid <= 0:
                    raise ProcessLookupError()
                os.kill(pid, 0)
                return 0
            except (ProcessLookupError, ValueError):
                request = {'requested_at': old.get('requested_at', api.utc_string(now())), 'not_before': int(time.time()), 'provider': 'monzo'}
                atomic_json(STATE / 'refresh-request.json', request)
        else:
            return 0
    if request.get('not_before', 0) > time.time():
        return 0
    with (STATE / 'worker.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 0
        # Re-read sensitive, one-use refresh tokens only once the shared worker lock is held.
        settings = config().get('monzo', {})
        tokens = read('monzo-tokens.json', {})
        request = read('refresh-request.json')
        if not connected(tokens, settings) or not request or request.get('not_before', 0) > time.time():
            return 0
        (STATE / 'refresh-request.json').unlink()
        status = {'status': 'running', 'message': 'Connecting to Monzo…', 'requested_at': request['requested_at'], 'started_at': api.utc_string(now()), 'pid': os.getpid()}
        atomic_json(STATE / 'sync-status.json', status)
        try:
            if tokens.get('expires_at', 0) < time.time() + 60:
                tokens = api.refresh(settings, tokens)
                atomic_json(STATE / 'monzo-tokens.json', tokens)
            token = tokens['access_token']
            try:
                available = api.accounts(token)
            except api.MonzoError as error:
                if error.status != 401:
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
            for account in selected:
                result, messages = sync_account(account, settings, token, tokens['authorised_at'], status)
                accounts.append(result)
                warnings.extend(messages)
            stamp = api.utc_string(now())
            as_of = now().astimezone(ZoneInfo('Europe/London')).date().isoformat()
            snapshot, statement = actuals.build(accounts, as_of, stamp, settings.get('category_overrides'), warnings)
            publish_ledger(STATE, statement)
            atomic_json(STATE / 'actuals.json', snapshot)
            status.update(status='complete', message='Monzo data updated.' + (' ' + ' '.join(warnings) if warnings else ''), completed_at=stamp, as_of=as_of, next_allowed=0)
        except api.MonzoError as error:
            if error.status == 429 or (error.status == 403 and time.time() - tokens.get('authorised_at', 0) < 300):
                delay = max(30, error.retry_after) if error.status == 429 else 30
                retry_at = int(time.time()) + delay
                status.update(status='paused', message=str(error), retry_after=retry_at, next_allowed=retry_at)
                atomic_json(STATE / 'refresh-request.json', {**request, 'not_before': retry_at})
            else:
                status.update(status='error', message=str(error), next_allowed=0)
        except ValueError as error:
            status.update(status='error', message=str(error), next_allowed=0)
        except Exception:
            status.update(status='error', message='Monzo could not finish updating. The previous snapshot and saved rules have been retained.', next_allowed=0)
        atomic_json(STATE / 'sync-status.json', status)
    return 0
