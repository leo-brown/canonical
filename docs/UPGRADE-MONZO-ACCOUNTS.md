# Upgrade notes — Monzo and personal account balances

These changes build on canonical commit `0bdcaf1`. The Monzo provider is optional. Business workspaces can keep their existing Xero and Plexus settings and retain the same combined cash forecast.

## Private data contract

- `config.json` accepts a `monzo` settings object and `modules.monzo.enabled`. Installations can enable Monzo or Xero as their bank provider. Existing credentials, dataset directories, primary bank ID and saved rules stay in private storage.
- `actuals.json` retains `schema_version: 2`. Monzo adds `provider: "monzo"`, `monzo_history_from` and optional `account_cash_history`. The latter maps bank ID to the coverage start and monthly opening/closing balances. Its values are GBP numbers. Missing months have no value. A `zero_before_opening` flag identifies accounts fully covered to opening with a zero reconstructed starting balance; these accounts can contribute to combined coverage from the earliest selected account. Combined history begins on the first fully covered local day when an account only has partial coverage of its earliest date. Individual statements retain the earlier transactions.
- `ledger-index.json` retains its existing generation, accounts, month buckets and date fields. Monzo accounts may additionally carry `coverage_start` and `coverage_since` (the exact beginning of contiguous imported history). Ledger API responses add the requested `from` date. Monzo row timestamps use UTC for chronological order, while the transaction date remains Europe/London.
- The Monzo OAuth token, optional temporary Playground token (`monzo-playground.json`), discovered accounts and per-account transaction caches remain private files in `storage.data_dir`. Transaction IDs deduplicate repeated imports. Each account has its own history and statement. Completed time windows are checkpointed during backfill, including before a later page fails, so reauthorising can resume older history.
- Personal Monzo API snapshots include `workspace_preset: "personal"`. Their cashflow shows account-named closing balances and the graph offers individual balance controls. All projected cash changes go to the selected main account when it is present in the latest imported snapshot, matching the existing individual Ledger forecast. Pending account changes take effect after the selected accounts are successfully imported. Unknown older account balances are shown as blank.
- Ledger search uses a read-only, CSRF-protected POST to the existing `ledger` API. It returns matching recorded rows with their full-statement running balances. Date-range totals and existing GET responses retain the same contract. Monzo Ledger also offers an all-imported-history range independent of the forecast period.
- Monzo reconciliation adds optional `monzo-reconciliation.json` in the private data directory (schema version 1). It stores revisioned transaction decisions, direction-specific payee rules, workspace salary sources and custom categories. Optional `reconciliation_revision` identifies the applied decisions in `actuals.json` and `ledger-index.json`. Derived ledger rows also carry the original category, effective category, category label and reconciliation status. The worker reclassifies the published statement from its local cache, preserving bank balances, history dates and the last bank import timestamp. Existing workspaces initialise automatically on the next normal worker run; no fresh Monzo token is required.
- The Reconciliation page is available only in Monzo workspaces. Confirmed salary receipts are grouped under Salary by named payer, while payee rules preserve the existing forecast line IDs where possible. Individual exceptions that split a payee's category and new payer-specific salary lines receive separate forecast IDs. Review any forecast assumptions previously attached to reclassified payees; stored rules retain their original IDs. Xero reconciliation and existing business forecast data use their existing contracts.
- XLSX exports support multiple closing balance rows and missing balance cells. The export protocol remains version 1. Business/Xero exports continue to contain their usual opening and combined closing cash rows.

## Deploy to an existing business installation

1. Back up the private configuration and data directory using the normal private backup process. Keep the Xero cache and saved forecast rules with their existing deployment.
2. Review the Monzo integration branch against the existing business source in a separate checkout. Apply the source changes together (including `account-balances.js`, its frontend manifest entry and the XLSX writer). Existing business installations may have different source versions, so resolve any source conflicts in staging.
3. For the standalone release, preserve the existing `storage` and `xero` settings and select the work preset. Ensure the private configuration has `workspace_preset: "work"` and `modules.xero.enabled: true` for the active Xero provider. Keep `modules.monzo.enabled: false` unless intentionally switching that workspace to Monzo. Enable Plexus only with its existing valid connection and account scope. Retain the current access policy and base path.
4. Run `python3 tools/check.py` in the upgraded checkout. Include the new `reconcile.php` page, assets and `integrations/monzo/category_catalog.json` in source releases. Verify the business dashboard, existing Xero actuals, main account, forecast, Ledger, and export against the retained private data before switching production source.
5. Restart or reload the existing web/worker deployment if required by the server. No Xero snapshot transformation or database migration is required for these changes. Continue the existing Xero worker schedule.

Do not initialise a new dataset over an existing business installation. The account-balance backfill helper below exits without changing Xero snapshots if invoked for a business installation.

## Upgrade an existing Monzo workspace

The next Monzo sync writes the optional `account_cash_history` field automatically. To populate it immediately from an existing completed Monzo ledger without calling Monzo, run the following as the user that owns private state (for the family installation, `www-data`):

```sh
python3 tools/backfill-account-balances.py --data-dir /private/path/to/data
```

This checks that the current ledger and snapshot belong to the same import and holds the normal bank worker lock while replacing the existing snapshot atomically. It is safe to run again. If a sync is running, repeat after it finishes. For older forecast-history snapshots saved before this update, individual balance curves appear only when the optional account history is present.

The upgrade does not recreate bank credentials or change the selected history period. A user can complete Monzo OAuth authorisation or import using a freshly approved temporary token from the API Playground to retrieve missing history. Settings separates these credential types and shows individual account coverage. Temporary credentials are write-only, may expire and require replacement. Automatic scheduled imports use OAuth only. A frequent worker poll (for example every 15 seconds using a systemd timer) helps make use of Monzo’s short full-history access window.
