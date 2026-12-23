#!/usr/bin/env python3
"""Post-pull migration for an existing Canonical installation; retain private data."""
import argparse
import copy
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import stat
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def read_json(path):
    with path.open() as stream:
        data = json.load(stream)
    if not isinstance(data, dict):
        raise ValueError(f'{path.name} must contain a JSON object.')
    return data


# Resolve an existing private deployment location before checking or applying defaults.
def private_path(value, label):
    path = Path(value).expanduser()
    if not path.is_absolute():
        raise ValueError(f'{label} must be an absolute path outside the checkout.')
    path = path.resolve()
    if path == ROOT or ROOT in path.parents:
        raise ValueError(f'{label} belongs outside the source checkout.')
    return path


# Review the current configuration and dataset before making the compatible private configuration changes.
def upgrade(config_file, preset=None, data_dir=None, xero_dir=None, check=False):
    path = private_path(config_file, 'Configuration')
    if not path.is_file():
        raise ValueError('Existing configuration was not found. Supply --config with the deployed private config.json.')
    with (path.parent / (path.name + '.lock')).open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        original = read_json(path)
        if original.get('schema_version') != 1:
            raise ValueError('Unsupported private configuration schema. Review the existing deployment before upgrading.')
        config = copy.deepcopy(original)
        storage = config.setdefault('storage', {})
        state = private_path(data_dir or storage.get('data_dir', ROOT.parent / '.cashflow-state/v2'), 'Data directory')
        cache = private_path(xero_dir or storage.get('xero_dir', ROOT.parent / '.xero'), 'Xero cache')
        actuals, rules = read_json(state / 'actuals.json'), read_json(state / 'rules.json')
        if actuals.get('schema_version') != 2 or not isinstance(rules.get('revision'), int):
            raise ValueError('Existing actuals/rules are not a supported Canonical dataset. Keep the original files and review their schema.')
        storage.update(data_dir=str(state), xero_dir=str(cache))
        modules = config.setdefault('modules', {})
        xero_configured = bool(config.get('xero', {}).get('client_id') and config.get('xero', {}).get('client_secret'))
        monzo_active = actuals.get('provider') == 'monzo' or bool(modules.get('monzo', {}).get('enabled'))
        modules.setdefault('monzo', {}).setdefault('enabled', monzo_active)
        modules.setdefault('xero', {}).setdefault('enabled', not monzo_active and xero_configured)
        if preset:
            config['workspace_preset'] = preset
        else:
            config.setdefault('workspace_preset', 'personal' if monzo_active else 'work')
        changed = config != original
        if changed and not check:
            config['revision'] = int(original.get('revision', 0)) + 1
            mode = stat.S_IMODE(path.stat().st_mode)
            suffix = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
            backup = path.with_name(path.name + '.before-upgrade-' + suffix)
            with backup.open('x') as stream:
                os.fchmod(stream.fileno(), mode); json.dump(original, stream, indent=2); stream.write('\n')
            fd, temporary = tempfile.mkstemp(dir=path.parent, prefix='.' + path.name + '.')
            try:
                with os.fdopen(fd, 'w') as stream:
                    os.fchmod(stream.fileno(), mode)
                    if os.geteuid() == 0:
                        original_stat = path.stat(); os.fchown(stream.fileno(), original_stat.st_uid, original_stat.st_gid)
                    json.dump(config, stream, indent=2); stream.write('\n'); stream.flush(); os.fsync(stream.fileno())
                os.replace(temporary, path)
            finally:
                if os.path.exists(temporary): os.unlink(temporary)
        return {'configuration': str(path), 'data_dir': str(state), 'xero_dir': str(cache),
                'preset': config['workspace_preset'], 'provider': 'monzo' if monzo_active else 'xero',
                'configuration_changed': changed and not check, 'changes_needed': changed,
                'private_financial_files_preserved': True, 'check_only': check}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, default=Path(os.environ.get('CANONICAL_CONFIG_FILE', ROOT.parent / '.canonical/config.json')))
    parser.add_argument('--preset', choices=['personal','work'])
    parser.add_argument('--data-dir', type=Path, help='Existing private state location; does not move or create financial files')
    parser.add_argument('--xero-dir', type=Path, help='Existing Xero cache location')
    parser.add_argument('--check', action='store_true', help='Inspect only; leave the deployment unchanged')
    args = parser.parse_args()
    try:
        print(json.dumps(upgrade(args.config,args.preset,args.data_dir,args.xero_dir,args.check),indent=2))
    except (OSError, ValueError, TypeError) as error:
        parser.error(str(error))
