<?php
declare(strict_types=1);

/** Ordered browser dependencies: pure calculations first, UI factories next, app bootstrap last. */
function cf_frontend_scripts(): array
{
    return [
        'assets/js/financing/loan-math.js',
        'assets/js/financing/borrowing-rates.js',
        'assets/js/sales/sales-model.js',
        'assets/js/forecast/cash-timing.js',
        'assets/js/financing/revolving-advances.js',
        'assets/js/financing/revolving-credit.js',
        'assets/js/financing/pipe-advance.js',
        'assets/js/financing/financing-models.js',
        'assets/js/forecast/vat.js',
        'assets/js/forecast/payables.js',
        'assets/js/business/director-commitments.js',
        'assets/js/business/director-pay.js',
        'assets/js/financing/equity.js',
        'assets/js/financing/borrowing-adjustments.js',
        'assets/js/sales/stock-model.js',
        'assets/js/financing/overdraft.js',
        'assets/js/forecast/forecast-utils.js',
        'assets/js/forecast/forecast-schedules.js',
        'assets/js/forecast/actual-cash-allocation.js',
        'assets/js/forecast/forecast-hierarchy.js',
        'assets/js/sales/sales-receipts.js',
        'assets/js/forecast/rules.js',
        'assets/js/financing/loan-details.js',
        'assets/js/analysis/analysis.js',
        'assets/js/household/household.js',
        'assets/js/household/household-spending.js',
        'assets/js/financing/projection-exceptions.js',
        'assets/js/financing/debt.js',
        'assets/js/business/valuation.js',
        'assets/js/analysis/analysis-events.js',
        'assets/js/financing/model-colours.js',
        'assets/js/financing/derived-projections.js',
        'assets/js/workspace/view-rendering.js',
        'assets/js/accounts/ledger.js',
        'assets/js/accounts/account-balances.js',
        'assets/js/analysis/analysis-series.js',
        'assets/js/analysis/analysis-line-picker.js',
        'assets/js/accounts/ledger-ui.js',
        'assets/js/accounts/reconcile.js',
        'assets/js/analysis/analysis-view.js',
        'assets/js/forecast/forecast-history.js',
        'assets/js/workspace/checks.js',
        'assets/js/workspace/checks-ui.js',
        'assets/js/forecast/payables-ui.js',
        'assets/js/business/cost-review.js',
        'assets/js/sales/sales-analysis.js',
        'assets/js/sales/models-view.js',
        'assets/js/forecast/timing-view.js',
        'assets/js/business/director-commitments-ui.js',
        'assets/js/workspace/planning-models-ui.js',
        'assets/js/financing/projection-exceptions-ui.js',
        'assets/js/forecast/forecast-history-ui.js',
        'assets/js/financing/revolving-credit-ui.js',
        'assets/js/financing/overdraft-ui.js',
        'assets/js/financing/borrowing-editor-tabs.js',
        'assets/js/forecast/forecast-table-view.js',
        'assets/js/business/director-pay-ui.js',
        'assets/js/financing/equity-ui.js',
        'assets/js/forecast/rule-editor-ui.js',
        'assets/js/sales/sales-workspace-ui.js',
        'assets/js/financing/loan-workspace-ui.js',
        'assets/js/financing/mortgage-ui.js',
        'assets/js/financing/pipe-advance-ui.js',
        'assets/js/financing/financing-workspace-ui.js',
        'assets/js/business/valuation-view.js',
        'assets/js/business/strategy-view.js',
        'assets/js/workspace/dashboard.js',
    ];
}

/** Styles are loaded in cascading order, shared by source and release builds. */
function cf_frontend_styles(): array
{
    return [
        'assets/css/dashboard.css',
        'assets/css/model-colours.css',
        'assets/css/revolving-credit.css',
        'assets/css/director-pay.css',
        'assets/css/valuation.css',
        'assets/css/strategy.css',
        'assets/css/reconcile.css',
        'assets/css/household-spending.css',
    ];
}

function cf_settings_scripts(): array
{
    return ['assets/js/workspace/settings.js'];
}

function cf_settings_styles(): array
{
    return ['assets/css/dashboard.css', 'assets/css/settings.css'];
}

/** Serve the same ordered source files together, avoiding HTTP/1 request queues. */
function cf_bundle_files(string $bundle): array
{
    return ['app-js' => cf_frontend_scripts(), 'app-css' => cf_frontend_styles()][$bundle] ?? [];
}

function cf_bundle_version(string $bundle): string
{
    $hash = hash_init('sha256');
    foreach (cf_bundle_files($bundle) as $file) {
        hash_update($hash, $file . "\0" . hash_file('sha256', dirname(__DIR__) . '/' . $file));
    }
    return substr(hash_final($hash), 0, 20);
}

function cf_bundle_url(string $bundle): string
{
    return htmlspecialchars(cf_base_path() . '/assets.php?bundle=' . $bundle . '&v=' . cf_bundle_version($bundle), ENT_QUOTES, 'UTF-8');
}

function cf_bundle_body(string $bundle): string
{
    $parts = [];
    foreach (cf_bundle_files($bundle) as $file) {
        $parts[] = '/* ' . $file . " */\n" . file_get_contents(dirname(__DIR__) . '/' . $file);
    }
    return implode($bundle === 'app-js' ? "\n;\n" : "\n", $parts);
}

/** Version each asset against its actual source file and respect subdirectory installs. */
function cf_asset(string $file): string
{
    $url = cf_base_path() . '/' . $file . '?v=' . filemtime(dirname(__DIR__) . '/' . $file);
    return htmlspecialchars($url, ENT_QUOTES, 'UTF-8');
}
