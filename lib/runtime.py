"""One deployment contract for web and workers; no credentials belong in source."""
import configparser
import json
import os
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
ROOT = APP.parent

# Resolve and load the private installation configuration used by the worker.
def config():
    path = Path(os.environ.get('CANONICAL_CONFIG_FILE', ROOT / '.canonical/config.json'))
    if not path.exists():
        return {}
    if path.stat().st_size > 65536:
        raise ValueError('Configuration is too large')
    value = json.loads(path.read_text())
    if not isinstance(value, dict) or value.get('schema_version') != 1:
        raise ValueError('Invalid deployment configuration')
    return value

# Locate private state using the configured paths independently of the source checkout.
def storage(name, default):
    value = Path(config().get('storage', {}).get(name, default))
    if not value.is_absolute():
        raise ValueError('Use an absolute private storage path')
    return value

STATE = storage('data_dir', ROOT / '.cashflow-state/v2')
XERO = storage('xero_dir', ROOT / '.xero')
ENGINE = APP / 'integrations/xero'

def xero_settings(directory=None):
    """Keep temporary/legacy engine fixtures compatible without copying live secrets."""
    parser = configparser.ConfigParser(interpolation=None)
    settings = config().get('xero')
    if settings is not None and (directory is None or Path(directory) == XERO):
        parser['xero'] = {k: str(v) for k,v in settings.items() if k in ['client_id','client_secret','report_start','pause_seconds','max_calls','auth_mode','redirect_uri']}
    else:
        with (Path(directory or XERO) / 'settings.ini').open() as stream:
            parser.read_file(stream)
    return parser
