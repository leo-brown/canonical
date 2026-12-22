<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
}

require __DIR__ . '/dialogs/projection-exceptions.php';
require __DIR__ . '/dialogs/stock-model.php';
require __DIR__ . '/dialogs/director-commitment.php';
require __DIR__ . '/dialogs/bill.php';
require __DIR__ . '/dialogs/checks.php';
require __DIR__ . '/dialogs/loan-detail.php';
require __DIR__ . '/dialogs/mortgage.php';
require __DIR__ . '/dialogs/equity.php';
require __DIR__ . '/dialogs/financing-model.php';
require __DIR__ . '/dialogs/pipe-advance.php';
require __DIR__ . '/dialogs/vat.php';
require __DIR__ . '/dialogs/row-notes.php';
require __DIR__ . '/dialogs/rule.php';
require __DIR__ . '/dialogs/sales-model.php';
require __DIR__ . '/dialogs/add.php';
require __DIR__ . '/dialogs/forecast-history.php';
require __DIR__ . '/dialogs/cost-review.php';

require __DIR__ . '/dialogs/strategy.php';
