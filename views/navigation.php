<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<div class="workspace-nav">
 <nav class="workspace-tabs workspace-primary-tabs" aria-label="Cashflow views">
<button data-tab="analysis"
        ><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M3 16V4m0 12h14M6 12l4-5 3 3 4-7" /></svg
        ><span>Analysis</span></button
      >
<button data-tab="strategy" data-module="strategy" hidden><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 17V3h11l-3 4 3 4H4" /></svg><span>Strategy</span></button
      >
<button data-tab="valuation" data-module="valuation" hidden
        ><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 16V4m0 12h14M6 13V9m4 4V6m4 7V3" /></svg
        ><span>Valuation</span></button
      >
<button data-tab="forecast" aria-current="page"
        ><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M3 4h14v12H3zM3 8h14M8 8v8M12 8v8" /></svg
        ><span>Cashflow</span></button
      >
<button data-tab="ledger"
        ><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M5 3h11v14H5zM3 6h4M3 10h4M3 14h4M10 7h3M10 11h3" /></svg
        ><span>Ledger</span></button
      >
<?php if ((cf_modules()['monzo']['enabled'] ?? false) && (cf_modules()['household']['enabled'] ?? false)): ?>
<button type="button" data-tab="spending" data-module="household"><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 16h14M5 16V9m5 7V4m5 12v-6" /></svg><span>Spending</span></button>
<?php endif; ?>
<?php if (cf_modules()['monzo']['enabled'] ?? false): ?>
<button type="button" data-tab="reconcile"><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h10M3 10h7m-7 5h5m4-3 2 2 4-5" /></svg><span>Reconciliation</span></button>
<?php endif; ?>
<button data-tab="loans"
        ><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M2 7l8-4 8 4M3 8h14M4 10v5M8 10v5M12 10v5M16 10v5M2 17h16" /></svg
        ><span>Loans</span></button
      >
  <button id="modelling-toggle" type="button" aria-expanded="false" aria-controls="modelling-navigation"><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h14M7 3v4M13 8v4M8 13v4" /></svg><span>Modelling</span><svg class="nav-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="m3 4 3 3 3-3" /></svg></button>
 </nav>
<details id="forecast-tools" class="forecast-tools"
    ><summary>More</summary
    ><div
      ><button id="add-group">Add group</button><button id="add-item">Add forecast item</button
      ><button id="export-csv">Export CSV</button></div
    ></details
  >
 <nav id="modelling-navigation" class="workspace-tabs workspace-subnav" aria-label="Modelling" hidden>
<button data-tab="bills"
        ><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M5 3h8l3 3v11H5zM12 3v4h4M8 10h5M8 13h5" /></svg
        ><span>Bills</span></button
      >
<button data-tab="recurring" data-module="pipeline" hidden
        ><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M4 4h5v4H4zM11 12h5v4h-5zM6 8v6h5" /></svg
        ><span>Pipeline</span></button
      >
<button data-tab="models" data-module="sales_models" hidden
        ><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M3 5h14M3 10h14M3 15h14M7 3v4M13 8v4M8 13v4" /></svg
        ><span>Sales assumptions</span></button
      >
<button data-tab="director" data-module="director_pay" hidden
        ><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path
            d="M7 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6M2 17v-2a5 5 0 0 1 10 0v2M13 4a3 3 0 0 1 0 6M15 12a4 4 0 0 1 3 4v1"
          /></svg
        ><span>Director Pay</span></button
      >
<button data-tab="costs" data-module="cost_review" hidden
        ><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path
            d="M7 7l10 10M7 13L17 3M5 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6M5 11a3 3 0 1 0 0 6 3 3 0 0 0 0-6"
          /></svg
        ><span>Cost Review</span></button
      >
<button data-tab="review"
        ><svg class="nav-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M4 4h12v13H4zM7 8h6M7 11h6M7 14h4" /></svg
        ><span>Expense Rules</span> <span id="review-count"></span></button>
 </nav>
</div>
<div id="cashflow-view-controls"
  ><div class="forecast-controls"
    ><div class="forecast-filters" role="group" aria-label="Forecast period and navigation"
      ><label class="period-control"
        >Period<select id="horizon"
          ><option value="1">1 month</option
          ><option value="6">6 months</option
          ><option value="12">12 months</option
          ><option value="24">24 months</option
          ><option value="36">36 months</option
          ><option value="48">48 months</option
          ><option value="60">60 months</option></select
        ></label
      ><div class="start-control"
        ><span>From</span
        ><div class="month-controls"
          ><select id="view-month" aria-label="Starting month"
            ><option value="01">Jan</option
            ><option value="02">Feb</option
            ><option value="03">Mar</option
            ><option value="04">Apr</option
            ><option value="05">May</option
            ><option value="06">Jun</option
            ><option value="07">Jul</option
            ><option value="08">Aug</option
            ><option value="09">Sep</option
            ><option value="10">Oct</option
            ><option value="11">Nov</option
            ><option value="12">Dec</option></select
          ><input
            id="view-year"
            type="number"
            step="1"
            aria-label="Starting year"
            inputmode="numeric" /><input id="view-start" type="hidden" /></div></div
      ><div class="period-navigation" role="group" aria-label="Move between periods"
        ><button id="earlier" class="period-arrow" aria-label="Earlier period" title="Earlier period"
          ><svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <path d="m12 5-5 5 5 5" /></svg></button
        ><button id="later" class="period-arrow" aria-label="Later period" title="Later period"
          ><svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <path d="m8 5 5 5-5 5" /></svg></button></div
      ><div class="period-shortcuts" role="group" aria-label="Quick date ranges"
        ><button id="view-today">Current month</button><button id="view-history">Last 12 months</button></div
      ></div
    ><div id="financing-model-toggles" class="financing-model-toggles"></div
    ><span id="view-range" hidden aria-live="polite"></span
  ></div>
</div>
