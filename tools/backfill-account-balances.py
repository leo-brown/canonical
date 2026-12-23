#!/usr/bin/env python3
"""Add optional monthly bank-balance history to an existing Monzo snapshot."""
import argparse
import fcntl
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'lib'))
from actuals import atomic_json
from ledger import account_cash_history


# Regenerate optional monthly balance fields from the existing normalized ledger rather than refetching transactions.
def backfill(state):
    state = Path(state)
    with (state / 'worker.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        snapshot_path = state / 'actuals.json'
        snapshot = json.loads(snapshot_path.read_text())
        if snapshot.get('provider') != 'monzo':
            return 'No Monzo snapshot; no data changes required.'
        index = json.loads((state / 'ledger-index.json').read_text())
        if index.get('provider') != 'monzo' or index['as_of'] != snapshot['as_of'] or index.get('xero_updated') != snapshot.get('import_completed_at'):
            raise ValueError('Ledger and actuals are not the same import. Finish the current bank sync, then retry.')
        history = account_cash_history(index, snapshot.get('monzo_history_from'))
        if snapshot.get('account_cash_history') == history:
            return 'Account balance history is already current.'
        snapshot['account_cash_history'] = history
        atomic_json(snapshot_path, snapshot)
        return f'Added monthly balance history for {len(history)} Monzo account(s).'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-dir', required=True, type=Path)
    args = parser.parse_args()
    try:
        print(backfill(args.data_dir))
    except BlockingIOError:
        parser.error('Bank sync is running. Retry after it completes.')
