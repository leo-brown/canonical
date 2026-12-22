<?php
declare(strict_types=1);

// Dashboard, APIs and evidence share Apache authentication plus this PHP check.
require_once __DIR__ . '/runtime.php';
require_once __DIR__ . '/presets.php';
require_once __DIR__ . '/modules.php';
require_once __DIR__ . '/access.php';
$localPreview = cf_cashflow_local_preview($_SERVER, PHP_SAPI);
if (!cf_cashflow_access_allowed($_SERVER, PHP_SAPI)) {
    http_response_code(403);
    exit('Forbidden');
}

header('Cache-Control: private, no-store, max-age=0');
header('Pragma: no-cache');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');
header('X-Robots-Tag: noindex, nofollow, noarchive');
header(
    "Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
);
ini_set('display_errors', '0');

if (session_status() !== PHP_SESSION_ACTIVE) {
    session_set_cookie_params([
        'path' => cf_base_path() ?: '/',
        'secure' => !$localPreview,
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    session_start();
}
if (empty($_SESSION['cashflow_v2_csrf'])) {
    $_SESSION['cashflow_v2_csrf'] = bin2hex(random_bytes(32));
}
$csrf = $_SESSION['cashflow_v2_csrf'];
session_write_close();

define('CASHFLOW_ROOT', dirname(__DIR__));
define(
    'CASHFLOW_STATE',
    $localPreview && getenv('CASHFLOW_STATE_DIR')
        ? getenv('CASHFLOW_STATE_DIR')
        : cf_runtime_path('data_dir', dirname(CASHFLOW_ROOT) . '/.cashflow-state/v2'),
);

require_once __DIR__ . '/sales-model.php';
require_once __DIR__ . '/financing-models.php';
require_once __DIR__ . '/vat.php';
require_once __DIR__ . '/loan-evidence.php';
require_once __DIR__ . '/planning-models.php';
require_once __DIR__ . '/director-pay.php';
require_once __DIR__ . '/projection-exceptions.php';
require_once __DIR__ . '/forecast-history.php';
require_once __DIR__ . '/ledger.php';
require_once __DIR__ . '/http.php';
require_once __DIR__ . '/state.php';
require_once __DIR__ . '/plan-validation.php';
require_once __DIR__ . '/sync.php';
require_once __DIR__ . '/settings.php';
require_once __DIR__ . '/monzo.php';
require_once __DIR__ . '/monzo-reconciliation.php';
require_once __DIR__ . '/strategy.php';
require_once __DIR__ . '/api.php';

if (isset($_GET['api'])) {
    cf_dispatch_api($csrf);
}
