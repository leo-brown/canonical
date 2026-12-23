"""Read-only Monzo API access for the Canonical bank importer."""

import datetime as dt
import json
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, HTTPRedirectHandler, build_opener

API = 'https://api.monzo.com'
UTC = dt.timezone.utc


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = build_opener(NoRedirect())


class MonzoError(RuntimeError):
    def __init__(self, status, code='', retry_after=0):
        self.status = status
        self.code = code
        self.retry_after = retry_after
        if status == 403:
            message = 'Monzo needs approval in the Monzo app. Approve access, then retry the import.'
        elif status == 401 or code == 'invalid_grant':
            message = 'Monzo authorisation expired. Reconnect the account in Settings.'
        elif status == 429:
            message = 'Monzo has rate-limited this import. It will retry after the pause.'
        elif status == 0:
            message = 'Monzo could not be reached. Please retry.'
        else:
            message = f'Monzo returned HTTP {status}. The prior import has been retained.'
        super().__init__(message)


# Keep provider errors bounded to the response handling layer; callers receive the normalized error.
def request(path, token=None, query=None, form=None):
    url = API + path
    if query:
        url += '?' + urlencode(query, doseq=True)
    headers = {'Accept': 'application/json'}
    body = None
    if token:
        headers['Authorization'] = 'Bearer ' + token
    if form is not None:
        body = urlencode(form).encode('ascii')
        headers['Content-Type'] = 'application/x-www-form-urlencoded'
    try:
        with OPENER.open(Request(url, data=body, headers=headers), timeout=30) as response:
            value = json.load(response)
    except HTTPError as error:
        try:
            details = json.load(error)
            code = details.get('error') or details.get('code') or ''
        except (ValueError, OSError, AttributeError):
            code = ''
        retry = error.headers.get('Retry-After', '')
        raise MonzoError(error.code, code, int(retry) if retry.isdigit() else 60) from None
    except (URLError, TimeoutError, OSError):
        raise MonzoError(0) from None
    if not isinstance(value, dict):
        raise ValueError('Unexpected Monzo response.')
    return value


def timestamp(value):
    return dt.datetime.fromisoformat(value.replace('Z', '+00:00')).astimezone(UTC)


def utc_string(value):
    return value.astimezone(UTC).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def refresh(settings, tokens):
    if not tokens.get('refresh_token'):
        raise MonzoError(401)
    response = request('/oauth2/token', form={
        'grant_type': 'refresh_token',
        'client_id': settings['client_id'],
        'client_secret': settings['client_secret'],
        'refresh_token': tokens['refresh_token'],
    })
    updated = token_record(response, tokens.get('authorised_at'))
    updated['configuration'] = tokens.get('configuration', '')
    return updated


# Store timing and refresh information beside the access token for later authenticated requests.
def token_record(response, authorised_at=None):
    if not response.get('access_token') or not response.get('refresh_token'):
        raise ValueError('Monzo requires a confidential OAuth client with refresh tokens.')
    expires = int(response['expires_in'])
    if expires <= 0:
        raise ValueError('Monzo returned an invalid token expiry.')
    return {
        'access_token': response['access_token'],
        'refresh_token': response['refresh_token'],
        'expires_at': int(time.time()) + expires,
        'authorised_at': authorised_at or int(time.time()),
        'client_id': response.get('client_id', ''),
        'user_id': response.get('user_id', ''),
    }


# Discover eligible account records for the settings and import workflows.
def accounts(token):
    records = request('/accounts', token).get('accounts')
    if not isinstance(records, list):
        raise ValueError('Monzo did not return the account list.')
    result = []
    for account in records:
        if account.get('type') not in ('uk_retail', 'uk_retail_joint'):
            continue
        if account.get('closed') or account.get('currency', 'GBP') != 'GBP':
            continue
        name = 'Monzo joint account' if account['type'] == 'uk_retail_joint' else 'Monzo personal account'
        result.append({'id': account['id'], 'name': name, 'type': account['type'], 'created': account.get('created')})
    names = [account['name'] for account in result]
    for account in result:
        if names.count(account['name']) > 1:
            account['name'] += ' (…' + account['id'][-6:] + ')'
    return result


def transactions(token, account_id, start, end, progress=None):
    """Yield complete time windows, most recent first, regardless of API page order."""
    def interval(lower, upper):
        page = request('/transactions', token, {
            'account_id': account_id,
            'limit': 100,
            'since': utc_string(lower),
            'before': utc_string(upper),
            'expand[]': 'merchant',
        }).get('transactions')
        if not isinstance(page, list) or len(page) > 100:
            raise ValueError('Monzo returned an invalid transaction page.')
        if len(page) == 100:
            if upper - lower <= dt.timedelta(milliseconds=2):
                raise ValueError('Too many Monzo transactions share one timestamp; import cannot safely continue.')
            middle = lower + (upper - lower) / 2
            # Overlap at the split so either inclusive or exclusive timestamp boundaries work.
            yield from interval(middle - dt.timedelta(milliseconds=1), upper)
            yield from interval(lower, middle + dt.timedelta(milliseconds=1))
            return
        result = {}
        for entry in page:
            if not isinstance(entry.get('id'), str) or not entry.get('created'):
                raise ValueError('Monzo returned a transaction without an ID or date.')
            result[entry['id']] = entry
        yield lower, upper, result

    count = 0
    current = end
    max_width = dt.timedelta(days=30)
    min_width = dt.timedelta(seconds=1)
    width = max_width
    while current > start:
        lower = max(start, current - width)
        for first, last, result in interval(lower, current):
            count += len(result)
            if progress:
                progress(count)
            yield first, last, result
            # Target comfortably below the page cap using the density just observed.
            # Each complete leaf can be checkpointed even if authorisation expires
            # in the next leaf of a split window.
            scale = max(0.5, min(2, 75 / max(1, len(result))))
            width = max(min_width, min(max_width, (last - first) * scale))
        if lower == start:
            break
        current = lower + dt.timedelta(milliseconds=1)
