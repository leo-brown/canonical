<?php
declare(strict_types=1);
require __DIR__ . '/lib/bootstrap.php';
$base = htmlspecialchars(cf_base_path(), ENT_QUOTES, 'UTF-8');
?>
<!doctype html>
<html lang="en-GB"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="csrf-token" content="<?php echo htmlspecialchars($csrf, ENT_QUOTES, 'UTF-8'); ?>">
<meta name="canonical-base" content="<?php echo $base; ?>">
<title>Canonical · Reconciliation</title>
<link rel="stylesheet" href="<?php echo $base; ?>/v2.css?v=<?php echo filemtime(__DIR__ . '/v2.css'); ?>">
<link rel="stylesheet" href="<?php echo $base; ?>/reconcile.css?v=<?php echo filemtime(__DIR__ . '/reconcile.css'); ?>">
<script src="<?php echo $base; ?>/reconcile.js?v=<?php echo filemtime(__DIR__ . '/reconcile.js'); ?>" defer></script>
</head><body>
<header class="workspace-header"><a class="brand" href="<?php echo $base; ?>/"><span class="brand-wordmark">Canonical<span class="brand-dot">.</span></span></a><a class="button" href="<?php echo $base; ?>/">Back to dashboard</a></header>
<main class="reconcile-page">
  <div class="reconcile-heading"><div><h1>Reconciliation</h1><p>Confirm what each bank transaction represents. Remember a payee to categorise matching transactions automatically.</p></div><a class="button" href="<?php echo $base; ?>/settings.php#monzo-settings">Monzo settings</a></div>
  <p id="reconcile-message" role="status" class="reconcile-message" hidden></p>
  <form id="reconcile-filters" class="reconcile-filters">
    <label>Account<select id="reconcile-bank"><option value="all">All accounts</option></select></label>
    <label>Status<select id="reconcile-status"><option value="pending">To review</option><option value="reviewed">Reconciled</option><option value="automatic">Automatic transfers</option><option value="all">All transactions</option></select></label>
    <label>Type<select id="reconcile-direction"><option value="all">All transactions</option><option value="in">Money in</option><option value="out">Money out</option></select></label>
    <label class="reconcile-search">Search<input id="reconcile-search" type="search" placeholder="Payee, reference or category" maxlength="100"></label><button type="submit" class="button button-dark">Search</button>
  </form>
  <div class="reconcile-summary" id="reconcile-summary" aria-live="polite"></div>
  <div class="reconcile-actions"><div><strong id="reconcile-count">Loading transactions…</strong><small id="reconcile-save-status"></small></div><button id="reconcile-confirm-page" type="button" class="button button-dark" disabled>Confirm shown suggestions</button></div>
  <div class="table-scroll reconcile-scroll" tabindex="0" aria-label="Monzo transactions for reconciliation"><table class="reconcile-table"><thead><tr><th>Date / Account</th><th>Transaction</th><th>Amount</th><th>Reconcile as</th><th>Action</th></tr></thead><tbody id="reconcile-rows"></tbody></table></div>
  <div class="reconcile-pagination"><button type="button" id="reconcile-prev" disabled>Previous</button><span id="reconcile-page"></span><button type="button" id="reconcile-next" disabled>Next</button></div>
  <details class="reconcile-category"><summary>Add a category or salary source</summary><form id="reconcile-category-form"><label>Name<input id="reconcile-category-name" required maxlength="100" placeholder="e.g. Salary payer or expense category"></label><label>Type<select id="reconcile-category-type"><option value="salary">Salary source</option><option value="sales">Other income</option><option value="cogs">Household spending</option><option value="operating">Operating expense</option><option value="people_tax">Tax</option><option value="capex">Capital spending</option><option value="financing">Financing</option><option value="other">Transfer / other movement</option></select></label><button class="button button-dark" type="submit">Add</button></form><p id="reconcile-sources"></p></details>
</main></body></html>
