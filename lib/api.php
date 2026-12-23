<?php
declare(strict_types=1);

/** Dispatch the query-string API after bootstrap has authenticated the request. */
function cf_dispatch_api($csrf): void
{
    $api = $_GET['api'];
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    $routes = [
        'settings',
        'modules',
        'monzo-connect',
        'xero-connect',
        'monzo-disconnect',
        'monzo-playground',
        'monzo-playground-forget',
        'monzo-reconciliation',
        'valuation',
        'strategy',
        'actuals',
        'rules',
        'sync',
        'refresh',
        'plexus',
        'plexus-sync',
        'plexus-refresh',
        'plexus-watch',
        'loan-evidence',
        'loan-document',
        'forecast-history',
        'ledger',
        'forecast-export',
    ];
    if (!in_array($api, $routes, true)) {
        cf_json(['error' => 'Not found.'], 404);
    }
    if ($method !== 'GET' && $method !== 'POST') {
        cf_json(['error' => 'Method not allowed.'], 405);
    }
    if (
        $method === 'POST' &&
        (!is_string($_SERVER['HTTP_X_CSRF_TOKEN'] ?? null) ||
            !hash_equals($csrf, $_SERVER['HTTP_X_CSRF_TOKEN']) ||
            stripos($_SERVER['CONTENT_TYPE'] ?? '', 'application/json') !== 0)
    ) {
        cf_json(['error' => 'Your editing session expired. Reload the dashboard.'], 403);
    }

    try {
        if ($method === 'GET') {
            cf_api_get($api);
        } else {
            cf_api_post($api);
        }
        cf_json(['error' => 'Method not allowed.'], 405);
    } catch (Throwable $e) {
        error_log('Cashflow V2: ' . get_class($e) . ': ' . $e->getMessage());
        cf_json(
            [
                'error' =>
                    'The cashflow data is temporarily unavailable. Your saved rules have been retained.',
            ],
            503,
        );
    }
}

function cf_api_get(string $api): void
{
    switch ($api) {
        case 'strategy':
            cf_json(cf_strategy());
            break;
        case 'valuation':
            cf_json(cf_read('valuation.json', ['schema_version' => 1, 'months' => [], 'annual' => []]));
            break;
        case 'modules':
            $modules = cf_modules();
            $modules['monzo']['connected'] = cf_monzo_connected(cf_runtime_config());
            $modules['monzo']['temporary_ready'] = cf_monzo_temporary_ready();
            cf_json($modules);
            break;
        case 'settings':
            cf_json(cf_public_settings());
            break;
        case 'forecast-history':
            try {
                cf_json(
                    isset($_GET['snapshot'])
                        ? cf_history_get((string) $_GET['snapshot'])
                        : ['snapshots' => cf_history_list()],
                );
            } catch (InvalidArgumentException $e) {
                cf_json(['error' => $e->getMessage()], 404);
            }
            break;
        case 'ledger':
            try {
                cf_json(cf_ledger_response($_GET));
            } catch (InvalidArgumentException $e) {
                cf_json(['error' => $e->getMessage()], 422);
            }
            break;
        case 'actuals':
            $data = cf_read('actuals.json');
            if (!$data) {
                cf_json(
                    [
                        'error' =>
                            'The bank snapshot is being prepared. Connect a provider in Settings.',
                    ],
                    503,
                );
            }
            $data = cf_runtime_actuals($data);
            cf_history_header($api, $data);
            cf_json($data);
            break;
        case 'loan-evidence':
            $data = cf_loan_evidence();
            cf_history_header($api, $data);
            cf_json($data);
            break;
        case 'loan-document':
            cf_loan_document($_GET['agreement'] ?? null, $_GET['document'] ?? null);
            break;
        case 'plexus-watch':
            cf_json(cf_read('plexus-watch.json', ['service_ids' => []]));
            break;
        case 'plexus':
            $data = cf_read('plexus.json', [
                'synced_at' => null,
                'months' => [],
                'services' => [],
                'history' => [],
            ]);
            $data['churn_review'] = cf_read('churn-review.json', null);
            cf_history_header($api, $data);
            cf_json($data);
            break;
        case 'plexus-sync':
            cf_json(cf_daily_sync_status('plexus'));
            break;
        case 'sync':
            cf_json(cf_daily_sync_status(cf_bank_provider()));
            break;
        case 'rules':
            $plan = cf_preset_plan(cf_read('rules.json', cf_default_plan()));
            $plan['opening'] = null;
            if (!isset($plan['sales_model'])) {
                $model = cf_sales_model_defaults(cf_read('actuals.json', [])['as_of'] ?? gmdate('Y-m-d'));
                $model['enabled'] = false;
                $plan['sales_model'] = $model;
            }
            cf_history_header($api, $plan);
            cf_json($plan);
            break;
    }
}

function cf_api_post(string $api): void
{
    switch ($api) {
        case 'ledger':
            cf_ledger_search();
            break;
        case 'forecast-export':
            require_once __DIR__ . '/forecast-export.php';
            cf_export_forecast();
            break;
        case 'strategy':
            cf_save_strategy();
            break;
        case 'monzo-reconciliation':
            cf_reconciliation_api();
            break;
        case 'monzo-connect':
            cf_monzo_start();
            break;
        case 'xero-connect':
            cf_xero_start();
            break;
        case 'monzo-playground':
            cf_monzo_playground_import();
            break;
        case 'monzo-playground-forget':
            cf_monzo_playground_forget();
            break;
        case 'monzo-disconnect':
            cf_monzo_disconnect();
            break;
        case 'settings':
            cf_save_settings();
            break;
        case 'forecast-history':
            cf_api_save_forecast();
            break;
        case 'plexus-watch':
            cf_api_save_plexus_watch();
            break;
        case 'rules':
            cf_api_save_rules();
            break;
        case 'refresh':
            cf_request_sync(cf_bank_provider());
            break;
        case 'plexus-refresh':
            cf_request_sync('plexus');
            break;
    }
}

function cf_api_save_forecast(): void
{
    $raw = file_get_contents('php://input', false, null, 0, 8388609);
    $snapshot = json_decode($raw, true);
    if (
        strlen($raw) > 8388608 ||
        !is_array($snapshot) ||
        array_diff(array_keys($snapshot), ['label', 'context', 'engine', 'forecast']) ||
        !is_string($snapshot['label'] ?? null) ||
        strlen($snapshot['label']) > 140 ||
        !preg_match('/^[a-f0-9]{64}$/D', $snapshot['engine'] ?? '') ||
        !is_array($snapshot['context'] ?? null) ||
        count($snapshot['context']) !== 4 ||
        array_diff(array_keys($snapshot['context']), ['actuals', 'rules', 'plexus', 'loan-evidence']) ||
        array_filter(
            $snapshot['context'],
            fn($hash) => !is_string($hash) || !preg_match('/^[a-f0-9]{64}$/D', $hash),
        ) ||
        !cf_history_valid_forecast($snapshot['forecast'] ?? null)
    ) {
        cf_json(['error' => 'Invalid forecast snapshot.'], 422);
    }
    // Capture shares the rule lock so it cannot observe half a rule-save transaction.
    $lock = fopen(CASHFLOW_STATE . '/rules.lock', 'c');
    if (!$lock || !flock($lock, LOCK_SH)) {
        throw new RuntimeException('Storage unavailable.');
    }
    try {
        $saved = cf_history_capture(
            $snapshot['label'],
            $snapshot['forecast'],
            $snapshot['context'],
            $snapshot['engine'],
        );
    } catch (DomainException $e) {
        cf_json(['error' => $e->getMessage()], 409);
    } finally {
        fclose($lock);
    }
    cf_json([
        'id' => $saved['id'],
        'created_at' => $saved['created_at'],
        'summary' => $saved['summary'],
    ]);
}

function cf_api_save_plexus_watch(): void
{
    $raw = file_get_contents('php://input', false, null, 0, 4097);
    $data = json_decode($raw, true);
    if (
        strlen($raw) > 4096 ||
        !is_array($data) ||
        array_diff(array_keys($data), ['service_ids']) ||
        !isset($data['service_ids']) ||
        !is_array($data['service_ids']) ||
        count($data['service_ids']) > 10
    ) {
        cf_json(['error' => 'Enter up to 10 service IDs.'], 422);
    }
    $ids = [];
    foreach ($data['service_ids'] as $id) {
        if (!is_string($id) || preg_match('/^[1-9][0-9]{0,9}$/D', $id) !== 1) {
            cf_json(['error' => 'Enter valid service IDs.'], 422);
        }
        $ids[$id] = true;
    }
    $ids = array_map('strval', array_keys($ids));
    sort($ids, SORT_NUMERIC);
    $data = ['service_ids' => $ids, 'updated_at' => gmdate('c')];

    // Tracking edits and refresh requests share a lock so a worker cannot miss an edit.
    $lock = fopen(CASHFLOW_STATE . '/plexus-request.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX)) {
        throw new RuntimeException('Storage unavailable.');
    }
    try {
        $job = cf_daily_sync_status('plexus');
        if (
            cf_read('plexus-request.json') ||
            in_array($job['status'] ?? '', ['queued', 'running', 'paused'], true)
        ) {
            cf_json(
                [
                    'error' => 'Wait for the current Plexus sync before editing tracked services.',
                ],
                409,
            );
        }
        cf_write('plexus-watch.json', $data);
    } finally {
        fclose($lock);
    }
    cf_json($data);
}

function cf_api_save_rules(): void
{
    $raw = file_get_contents('php://input', false, null, 0, 2097153);
    if (strlen($raw) > 2097152) {
        cf_json(['error' => 'The rule set is too large.'], 413);
    }
    $next = json_decode($raw, true);
    if (!cf_valid_plan($next)) {
        cf_json(['error' => 'Check the amounts, dates and rule settings.'], 422);
    }
    $lock = fopen(CASHFLOW_STATE . '/rules.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX)) {
        throw new RuntimeException('Storage unavailable.');
    }
    try {
        $current = cf_read('rules.json', cf_default_plan());
        if ($current['revision'] !== $next['revision']) {
            cf_json(
                [
                    'error' => 'These rules changed in another tab. Export your unsaved rules, then reload.',
                ],
                409,
            );
        }
        cf_history_capture('Before rule edit');
        $next['schema_version'] = 2;
        $next['revision']++;
        $next['updated_at'] = gmdate('c');
        cf_write('rules.json', $next);
    } finally {
        fclose($lock);
    }
    cf_history_header('rules', $next);
    cf_json($next);
}
