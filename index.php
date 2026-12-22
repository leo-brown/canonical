<?php
declare(strict_types=1);
require __DIR__ . '/lib/bootstrap.php';
require __DIR__ . '/lib/frontend-assets.php';
function cf_asset(string $file): string
{
    return cf_base_path() . '/' . $file . '?v=' . filemtime(__DIR__ . '/' . $file);
}
?>
<!doctype html><html lang="en-GB"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="csrf-token" content="<?php echo htmlspecialchars(
    $csrf,
    ENT_QUOTES,
    'UTF-8',
); ?>">
<meta name="forecast-engine" content="<?php echo cf_history_engine(); ?>">
<meta name="canonical-base" content="<?php echo htmlspecialchars(
    cf_base_path(),
    ENT_QUOTES,
    'UTF-8',
); ?>"><title>Canonical · Cashflow</title>
<link rel="stylesheet" href="<?php echo cf_asset('v2.css'); ?>">
<link rel="stylesheet" href="<?php echo cf_asset('model-colours.css'); ?>">
<link rel="stylesheet" href="<?php echo cf_asset('revolving-credit.css'); ?>">
<link rel="stylesheet" href="<?php echo cf_asset('director-pay.css'); ?>">
<link rel="stylesheet" href="<?php echo cf_asset('valuation.css'); ?>">
<link rel="stylesheet" href="<?php echo cf_asset('strategy.css'); ?>">
<link rel="stylesheet" href="<?php echo cf_asset('reconcile.css'); ?>">
<link rel="stylesheet" href="<?php echo cf_asset('household-spending.css'); ?>">
<?php foreach (cf_frontend_scripts() as $script): ?>
<script src="<?php echo cf_asset($script); ?>" defer></script>
<?php endforeach; ?>
</head><body>
<?php require __DIR__ . '/views/header.php'; ?>
<main><h1 class="visually-hidden">Canonical cashflow forecast</h1><span id="data-date" hidden></span>
<div id="plexus-status" class="sync-status" role="status" hidden></div>
<div id="sync-status" class="sync-status" role="status" hidden></div>
<div id="data-warning" class="data-warning" role="status" hidden></div>
<div id="error" class="error" role="alert" hidden></div>

<?php require __DIR__ . '/views/navigation.php'; ?>
<?php require __DIR__ . '/views/panels.php'; ?>
</main>
<?php require __DIR__ . '/views/dialogs.php'; ?>
</body></html>
