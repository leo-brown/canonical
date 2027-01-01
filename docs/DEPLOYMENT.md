# Deployment

## Initialize private storage

Run `tools/init.py` as described in the README. Configuration and data paths must be outside the checkout and webroot. Supply `--base-path /canonical` if the app is served from a subdirectory; the default is a dedicated hostname/root path.

The initializer creates a zero-balance workspace with no transactions or scenarios and provider modules disabled. It never imports data or contacts a provider. Keep the application files read-only to the web process. Give the web process and worker shared access to private settings/data through a dedicated group: directories `2770`, configuration/data files `0640`. Keep the raw Xero cache worker-owned where possible.

Set `CANONICAL_CONFIG_FILE` in both the web-server and worker environments. The example is `config/canonical.example.json`; secrets and real mappings belong only in the private copy.

## Web server

Use HTTPS and web-server-verified HTTP Basic authentication. Configure `AuthUserFile` outside the webroot. PHP accepts Apache's verified `REMOTE_USER`/`AUTH_TYPE` over HTTPS, or explicitly configured trusted IPv4 networks. The default trusted-network list is empty.

The included `.htaccess` prevents direct downloads of helper source, private file types and dotfiles. It does not create an authentication account. For another server, reproduce those restrictions and verified authentication.

`CASHFLOW_LOCAL_PREVIEW=1` is a development exception for PHP's CLI server on `127.0.0.1` only. Use `tools/dev-router.php` to preserve private-path restrictions in the CLI preview. Bind local previews to loopback; do not use that flag as a production authentication policy.

## Modules and workers

Enable and configure optional providers in Settings. For Monzo, create a confidential client in [Monzo Developer Tools](https://developers.monzo.com/) and register the exact HTTPS callback URL displayed in Settings (`/oauth/monzo_callback.php` under the configured base path). Save credentials, click Connect Monzo, and approve the access request inside the Monzo app. Select the accounts to import and the main forecast account. For a manual import, Settings also accepts an approved API Playground access token; it has its own private state and does not enable scheduled refreshes. Monzo requires PHP cURL. The server stores refresh tokens and transaction caches in private data storage. For Xero, existing client-credentials connections continue to work. To use standard OAuth, register a single-organisation web app and its exact HTTPS callback (`/oauth/xero_callback.php` under the configured base path). Select Standard OAuth in Settings, enter the client ID and secret, and click Connect Xero. Authorise the read-only scopes, confirm the displayed organisation, and request the first dashboard import. The worker stores and rotates offline-access tokens in private data storage. Plexus requires an HTTPS base URL, key and account scope. No provider settings are included in a new installation.

Run the dispatcher once per minute with the same private configuration:

```cron
* * * * * CANONICAL_CONFIG_FILE=/private/canonical/config.json /usr/bin/python3 /opt/canonical/lib/refresh.py
```

Inactive or incomplete modules exit without provider requests. Active Monzo and Xero refreshes use 08:00 and 18:00 Europe/London slots, locking, call budgets and resumable cooldowns. Plexus is an explicit manual refresh. An initial Monzo import is queued after successful OAuth, while an initial Xero import is requested from the dashboard; settings saves never fetch data.

The Python standard library supplies runtime dependencies. Install timezone data where the operating system does not provide it.

Xero refreshes retain inferred expense baselines in private actuals storage. A newly
completed month can suggest a different amount or frequency; Expense Rules offers
that pattern for review, and saving a rule applies it. Existing explicit rules win.
Bank cash, transactions, receivables, tax and borrowing data continue to update.

## Updating and backups

Update source from Git and run `python3 tools/check.py` before deployment. Never copy private data into the repository to move an installation. Back up the private configuration, state, cache and evidence separately, with suitable access controls.

Build distributable code with `python3 tools/build-release.py /private/builds/canonical.zip`. The manifest contains source checksums; no deployment settings, imported financial records or proprietary font files are packaged. The UI uses system fonts.
