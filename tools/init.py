#!/usr/bin/env python3
"""Create a blank deployment in private storage; never overwrite an existing one."""
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


# Resolve the private paths and create a complete, empty set of runtime files for a new workspace.
def initialize(configuration, data_dir, xero_dir=None, base_path='', preset='personal'):
    configuration, data_dir = Path(configuration).resolve(), Path(data_dir).resolve()
    xero_dir = Path(xero_dir or data_dir.parent / 'xero').resolve()
    for path in [configuration, data_dir, xero_dir]:
        if path == ROOT or ROOT in path.parents:
            raise ValueError('Configuration and data must be outside the source checkout.')
    if configuration.exists() or (data_dir.exists() and any(data_dir.iterdir())):
        raise ValueError('An installation already exists; no files were changed.')
    if base_path and (not base_path.startswith('/') or base_path.endswith('/')):
        raise ValueError('Use an empty base path or a path such as /canonical without a trailing slash.')
    for directory in [configuration.parent, data_dir, xero_dir]:
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    if preset not in ('personal', 'work'):
        raise ValueError('Choose personal or work.')
    definition = json.loads((ROOT / f'config/presets/{preset}.json').read_text())
    today = dt.datetime.now(dt.timezone.utc).date()
    month, day = today.isoformat()[:7], today.isoformat()
    previous = (today.replace(day=1) - dt.timedelta(days=1)).isoformat()[:7]
    cfg = json.loads((ROOT / 'config/canonical.example.json').read_text())
    cfg['storage'] = {'data_dir': str(data_dir), 'xero_dir': str(xero_dir)}
    cfg['base_path'] = base_path
    cfg['workspace_preset'] = preset
    cfg['household_buffer'] = 0
    cfg['xero']['report_start'] = today.replace(month=1, day=1).isoformat()
    cfg['monzo']['report_start'] = today.replace(month=1, day=1).isoformat()
    sales = json.loads((ROOT / 'config/sales-model.example.json').read_text())
    sales['start'] = month + '-01'
    sales['assumptions_from'] = month + '-01'
    account = {'id': 'cash', 'name': 'Cash', 'balance': 0, 'current': True}
    roots = [('sales', 'Income'), ('cogs', 'Direct costs'), ('operating', 'Expenses'),
             ('people_tax', 'People and tax'), ('capex', 'Capital expenditure'),
             ('financing', 'Financing'), ('other', 'Other cash movements')]
    actuals = {
        'schema_version': 2, 'currency': 'GBP', 'as_of': day,
        'generated_at': dt.datetime.now(dt.timezone.utc).isoformat(),
        'import_completed_at': None, 'data_updated_at': None,
        'cash': 0, 'cash_accounts': [account], 'months': [month],
        'latest_full_month': previous, 'cash_history': {month: {'opening': 0, 'closing': 0}},
        'nodes': [{'id': id, 'label': label, 'parent': None, 'kind': 'group'} for id, label in definition['roots'].items()],
        'loans': [], 'warnings': [], 'feeds': [], 'metrics': {'receipts': 0, 'payments': 0, 'net': 0},
        'recurring_sales': {'complete': True, 'templates': [], 'invoices': []},
        'bills': {'bills': [], 'supplier_terms': {}, 'outstanding': 0},
        'basis': 'Blank workspace. No financial data has been imported.',
        'history_basis': 'No imported history.', 'reconciliation': {'accounts': []},
    }
    plan = {'schema_version': 2, 'revision': 0, 'horizon': 12, 'opening': None,
            'rules': {}, 'groups': definition['groups'], 'manuals': [], 'financing_models': [],
            'sales_model': sales, 'updated_at': None}
    ledger_account = {**account, 'key': hashlib.sha256(b'cash').hexdigest()[:24],
                      'opening': 0, 'months': {}}
    files = {
        'actuals.json': actuals, 'rules.json': plan,
        'ledger-index.json': {'generation': 'ledger-empty', 'as_of': day,
                              'xero_updated': None, 'accounts': [ledger_account]},
        'plexus.json': {'synced_at': None, 'months': [], 'services': [], 'history': []},
        'loan-evidence.json': {'agreements': []}, 'plexus-watch.json': {'service_ids': []},
        'strategy.json': {'revision': 0, 'categories': []},
        'valuation.json': {'months': {}, 'annual': {}, 'year_end_month': 12, 'year_end_day': 31},
    }
    # Exclusive creation protects existing installations from an accidental second run.
    with configuration.open('x') as stream:
        os.chmod(configuration, 0o600)
        json.dump(cfg, stream, indent=2)
    for name, value in files.items():
        path = data_dir / name
        with path.open('x') as stream:
            os.chmod(path, 0o600)
            json.dump(value, stream, indent=2)
    return {'configuration': str(configuration), 'data_dir': str(data_dir),
            'modules_enabled': [], 'financial_records': 0}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True, type=Path)
    parser.add_argument('--data-dir', required=True, type=Path)
    parser.add_argument('--xero-dir', type=Path)
    parser.add_argument('--base-path', default='')
    parser.add_argument('--preset', choices=['personal', 'work'], default='personal')
    args = parser.parse_args()
    try:
        print(json.dumps(initialize(args.config, args.data_dir, args.xero_dir, args.base_path, args.preset)))
    except ValueError as error:
        parser.error(str(error))
