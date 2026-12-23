# Canonical installation and post-pull upgrade

## Existing business installation

Keep the deployed private configuration, bank caches and forecast data. Take the usual private backup before updating source. Work from the existing checkout or a staging checkout of this branch.

### One-time source history update

The public repository history was corrected to remove an installation-specific reference. Checkouts from before this correction can receive a non-fast-forward error on the first pull. Fetch the updated `main` and compare the local source and commits against it. If the checkout has no unpublished source commits or tracked edits to retain, save a private Git bundle of its current `HEAD` and run `git reset --keep origin/main` to align it with the corrected history. For installations with unpublished source changes, integrate those changes in a separate staging checkout of the updated `main` before deployment. Keep private financial data outside the source checkout throughout.

### Normal update

```sh
git switch main
git pull --ff-only origin main
python3 tools/check.py
python3 tools/upgrade.py --config /path/to/private/config.json --preset work --check
python3 tools/upgrade.py --config /path/to/private/config.json --preset work
```

Use the same private configuration as the web server and worker (`CANONICAL_CONFIG_FILE`). If the existing state is outside the configured path, pass `--data-dir` and `--xero-dir` with its existing absolute locations. The upgrader checks the dataset and writes only compatible configuration defaults, with a private configuration backup when a change is needed. Existing provider choices, credentials, access settings, account IDs, Xero classifications and agreement allocations, rules and bank history are preserved. Re-running the upgrade is safe. For an older standalone checkout with an incompatible configuration or snapshot schema, keep the data backup and review [deployment and migration details](docs/UPGRADE-MONZO-ACCOUNTS.md).

Frontend source is organised in `assets/js/` and `assets/css/`. Update the PHP page entry points, `lib/frontend-assets.php`, and the asset directories together. A normal Git update moves the tracked files from the root to their new locations. No private data migration is needed for this source layout change.

Continue the existing Xero worker and authentication configuration. Reload the web or worker service if required by your deployment. Verify existing actuals, forecast rules, main bank account, ledger and export before switching a staged checkout into production. Personal household spending summaries, statement imports, reconciliation priority flags and optional forecast policies only apply when that workspace uses the corresponding Monzo features. No personal data, balances, payees, or loan terms are installed from Git.

## New installation

Use `python3 tools/init.py --help` and follow [deployment instructions](docs/DEPLOYMENT.md). A new business installation uses `--preset work`. Existing installations use the upgrader above.
