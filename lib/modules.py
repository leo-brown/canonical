"""Shared worker gate for optional providers; never performs provider requests."""
from runtime import config


# Require the configured provider flag before invoking any worker integration.
def active(name):
    c = config()
    if c.get('modules', {}).get(name, {}).get('enabled') is not True:
        return False
    settings = c.get(name, {})
    if name == 'xero':
        return bool(settings.get('client_id', '').strip() and settings.get('client_secret'))
    if name == 'monzo':
        return bool(settings.get('client_id', '').strip() and settings.get('client_secret') and settings.get('redirect_uri'))
    if name == 'plexus':
        scope = str(settings.get('account_id', ''))
        return bool(settings.get('base_url', '').startswith('https://') and
                    settings.get('api_key') and scope.isascii() and scope.isdigit())
    return False
