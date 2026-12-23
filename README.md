# Canonical

A self-hosted cashflow forecasting workspace. Explore future balances, inspect a dated ledger, and compare income, expense and funding assumptions.

Canonical ships as a **blank installation**. It contains no imported accounts, transactions, balances, loans, documents, contacts, payroll records or saved scenarios. The forecasting engine remains available; your data and settings live outside the source checkout.

## Requirements

- PHP 7.4 or newer
- Python 3.9 or newer with system timezone data
- A modern browser
- Node.js 18 or newer for development checks

No Composer packages, npm packages or frontend build step are required.

## Quick start

```sh
git clone git@github.com:leo-brown/canonical.git
cd canonical
python3 tools/init.py \
  --config "$HOME/.config/canonical/config.json" \
  --data-dir "$HOME/.local/share/canonical/data" \
  --xero-dir "$HOME/.local/share/canonical/xero"
```

For a local preview:

```sh
export CANONICAL_CONFIG_FILE="$HOME/.config/canonical/config.json"
export CASHFLOW_LOCAL_PREVIEW=1
php -S 127.0.0.1:8080 -t . tools/dev-router.php
```

Open [127.0.0.1:8080](http://127.0.0.1:8080). The initial cash account is an empty, zero-balance placeholder. Add your own assumptions or configure an integration. The initializer refuses to overwrite an existing installation.

For a subdirectory installation, pass `--base-path /canonical` when initializing. See [deployment instructions](docs/DEPLOYMENT.md) for HTTPS, authentication, permissions and scheduled workers.

## Optional modules

Provider modules are disabled initially. Enable them in **Settings** and provide their configuration. A sync button appears only when a module is both enabled and configured. Disabled modules cannot queue refreshes or run background imports.

| Module | Configuration | Behaviour |
| --- | --- | --- |
| Monzo | Confidential OAuth client or approved temporary API Playground token | Read-only transaction and available balance import for selected personal and joint GBP accounts. |
| Xero | Client credentials, or a web OAuth app with offline access | Imports accounting data using request budgets, retained checkpoints and rate-limit pauses. Scheduled refreshes run only while the module is active. |
| Plexus | HTTPS API URL, API key and account scope ID | Optional service/pipeline adapter. Fetches a compact pack only when explicitly requested. |

Provider credentials are write-only in Settings: leaving a secret field blank preserves the saved value. Saving settings does not contact providers. A workspace uses one bank source (Monzo or Xero). Disabling a module retains its private configuration and cached data.

The application currently uses GBP and UK-oriented tax/calendar models. Business-specific tools such as director remuneration and valuation are optional calculations, not personal tax-return software. No product mix, lender or organisation-specific account mapping is preconfigured.

## Bank accounts and transfers

A workspace has one normalized transaction ledger with a stable bank-account ID on every entry. Each managed bank account has its own statement and running balance; the bank selector also offers a combined view. Search recorded transactions by payee, category or reference. Monzo Ledger can show all imported history independently of the forecast period.

A bank transfer has paired outgoing/incoming entries linked to the same source transfer ID. Individual statements show their respective legs. The combined view excludes internal transfers from its transaction list, income and spending totals, so moving money between managed accounts does not change combined cash. Archived accounts retain their historical statements.

Both bank adapters support multiple GBP bank accounts. Forecast spending is allocated to the selected main account, with separate handling for Direct Debit holdings. Manual bank imports, per-rule bank routing and foreign-exchange transfers are future extensions; a separate workspace can isolate an unrelated set of finances.

## Data and source separation

`CANONICAL_CONFIG_FILE` points to a private JSON file. Its `storage` section locates saved rules, provider caches, evidence and forecast history. Keep these locations outside both the webroot and Git checkout. Example configuration files contain no credentials.

The Monzo adapter discovers personal and joint GBP accounts after OAuth authorisation. Select one or more in Settings, choose the main cash account and optionally override Monzo categories by payee. Monzo permits full historical access shortly after authorisation and limits later requests to recent transactions. The importer retains previously fetched history by transaction ID. Settings also supports an approved temporary API Playground token for immediate imports. The dashboard anchors cash to the available balance of each account.

Monzo workspaces can track manually entered mortgages with recorded repayments, estimated loan balances and editable fixed-rate terms. Monzo workspaces can reconcile transactions from the **Reconciliation** tab or More menu. Project categories keep one-off receipts and spending separate from ordinary cashflow categories. Confirm a suggested category, choose a different category, or remember a payee or an exact counterparty bank account for matching future transactions. Salary sources are private workspace settings; confirmed receipts contribute to employer-specific salary lines in Cashflow. Reconciliation uses the published local ledger and can update Cashflow without a bank connection.

The Xero adapter discovers GBP bank accounts from the connected organisation. Optional `xero.cash_account_ids` and `xero.loan_accounts` in private configuration can restrict accounts or group liability account codes. Set `xero.direct_debit_account_id` to identify a holding account by its Xero account ID when its name differs from the legacy default. For organisations that invoice recurring services outside Xero repeating schedules, set `xero.recurring_sales_all_invoices` and optionally `xero.recurring_sales_cancelled_contact_ids` to derive a monthly baseline from current paying customers. Set `xero.recurring_billing_average_months` to average up to twelve completed billing months, and `xero.customer_receipt_days` to forecast payment dates from invoice dates for specific contact IDs. `xero.director_drawings_loan_families` lists director loan families whose cash movements should appear separately under director drawings. The optional `xero.cost_supplier_rollups` maps Xero account codes and contact IDs to a shared expense label for recurring payments that have varying descriptions. Account names and balances are imported data, never source defaults.

## Development

```sh
python3 tools/check.py
```

This runs PHP/JavaScript syntax checks, generic financial checks, and isolated initialization/module tests. It uses synthetic data and does not call providers. The dashboard's **Run checks** action also verifies the loaded forecast.

The root contains the PHP entry points and installation guides. Browser code is plain JavaScript in `assets/js/`, organised by feature, with the dashboard and Settings entry points in `workspace/`. Forecast, financing, accounts, analysis, household, sales and business modules each have their own directory. Within a feature, the calculation modules are separate from its UI modules. Stylesheets are in `assets/css/`. `lib/frontend-assets.php` defines the ordered browser dependencies for the dashboard and Settings. PHP serves authenticated APIs, while Python workers and bank adapters are in `lib/` and `integrations/`. `views/` contains the PHP templates, and `tests/` contains synthetic fixtures.

```sh
python3 tools/build-release.py /tmp/canonical.zip
```

The release builder validates required files and produces a source-only archive with checksums. It excludes tests, private state, credentials and runtime evidence.

## Scope

This is a single-workspace forecasting tool. Personal-finance workflows can be built on the same engine. Forecast assumptions are estimates; imported accounting data is kept separate from modelled movements.

No open-source license has been selected for this repository.

## Personal and work workspaces

The blank installer defaults to `--preset personal`; use `--preset work` for business categories. Settings lets you change the preset, customise the workspace name, and independently enable valuation, strategy, pipeline, sales assumptions, director pay and cost review. Changing a preset adds empty categories and preserves existing financial rules and groups. Hiding a view does not disable its saved financial assumptions.

Personal categories include income from companies, groceries, transport, housing, utilities and family costs. Add forecast items under these categories using the same rules, projections, ledger and graphs. Savings transfers between managed accounts are not spending.

The family workspace includes an optional protected household cash buffer. Set the target in Settings: Analysis reports the first month below it and the lowest remaining safety margin. This is a threshold, never an expense or a change to bank cash. Only one household workspace is modelled; member permissions and foreign-currency consolidation are not included.

For an existing installation, use the [post-pull upgrade instructions and tool](INSTALL.md). See [data compatibility details](docs/UPGRADE-MONZO-ACCOUNTS.md) for optional Monzo features.
