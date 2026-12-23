"""Private standard OAuth tokens for the Xero importer; client credentials remain supported."""
import base64
import fcntl
import hashlib
import json
import os
import tempfile
import time
import urllib.parse
from pathlib import Path


def fingerprint(settings):
    return hashlib.sha256('\0'.join(settings.get(key, '') for key in
                                    ('client_id', 'client_secret', 'redirect_uri')).encode()).hexdigest()


def oauth_record(settings, directory):
    if not directory or not Path(directory).is_absolute():
        return None
    path = Path(directory) / 'xero-oauth.json'
    if not path.is_file():
        return None
    try:
        record = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    if (isinstance(record, dict) and record.get('refresh_token') and record.get('tenant_id')
            and record.get('organisation_id') and record.get('configuration') == fingerprint(settings)):
        return record
    return None


def access_token(settings, directory, request, token_url):
    """Serialize rotation and durably replace both tokens before using the new access token."""
    directory = Path(directory)
    lock_path = directory / 'xero-oauth.lock'
    with lock_path.open('r' if lock_path.exists() else 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        record = oauth_record(settings, directory)
        if not record:
            raise ValueError('Reconnect Xero in Settings.')
        if record.get('expires_at', 0) > time.time() + 120 and record.get('access_token'):
            return record

        credentials = base64.b64encode(f"{settings['client_id']}:{settings['client_secret']}".encode()).decode()
        token, _ = request(token_url, {
            'Authorization': 'Basic ' + credentials,
            'Content-Type': 'application/x-www-form-urlencoded',
        }, urllib.parse.urlencode({'grant_type': 'refresh_token', 'refresh_token': record['refresh_token']}).encode())
        if (not isinstance(token.get('access_token'), str) or not token['access_token']
                or not isinstance(token.get('refresh_token'), str) or not token['refresh_token']
                or int(token.get('expires_in', 0)) <= 0):
            raise ValueError('Xero did not return rotated access tokens.')
        record.update(access_token=token['access_token'], refresh_token=token['refresh_token'],
                      expires_at=time.time() + int(token['expires_in']), scope=token.get('scope', record.get('scope', '')))
        fd, temporary = tempfile.mkstemp(prefix='.xero-oauth-', dir=directory)
        try:
            with os.fdopen(fd, 'w') as stream:
                json.dump(record, stream, allow_nan=False)
                stream.flush()
                os.fsync(stream.fileno())
            os.chmod(temporary, 0o660)
            os.replace(temporary, directory / 'xero-oauth.json')
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)
        return record
