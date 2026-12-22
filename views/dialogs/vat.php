<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="vat-dialog" class="sales-model-dialog" aria-labelledby="vat-title"
  ><form id="vat-form"
    ><div class="dialog-heading"
      ><div><p class="eyebrow">VAT assumptions</p><h2 id="vat-title">Sales VAT. Less cost VAT.</h2></div
      ><button type="button" id="close-vat" class="close" aria-label="Close VAT editor">×</button></div
    ><p class="muted"
      >Forecast VAT follows gross income and eligible costs. Xero invoice and credit-note tax amounts set the
      historical periods. Future cash budgets approximate future invoicing; this is a forecast, rather than a
      submitted VAT return.</p
    ><div class="financing-editor-fields"
      ><label
        >Sales VAT (%)<input name="sales_rate" type="number" min="0" max="100" step="0.01" required /></label
      ><label
        >Default UK supplier VAT (%)<input
          name="supplier_rate"
          type="number"
          min="0"
          max="100"
          step="0.01"
          required /></label
      ><label
        >Payment frequency<select name="frequency"
          ><option value="monthly">Monthly</option
          ><option value="quarterly">Quarterly</option></select
        ></label
      ><label
        >Months after invoice period<input
          name="lag"
          type="number"
          min="1"
          max="6"
          step="1"
          required /></label
      ><label>Payment day<input name="payment_day" type="number" min="1" max="28" step="1" required /></label
      ><label
        >Quarter end month<select name="quarter_end"
          ><option value="1">January</option
          ><option value="2">February</option
          ><option value="3">March</option
          ><option value="4">April</option
          ><option value="5">May</option
          ><option value="6">June</option
          ><option value="7">July</option
          ><option value="8">August</option
          ><option value="9">September</option
          ><option value="10">October</option
          ><option value="11">November</option
          ><option value="12">December</option></select
        ></label
      ></div
    ><p id="vat-profile-note" class="sales-model-note"></p
    ><label class="model-switch"
      ><input name="enabled" type="checkbox" />Calculate VAT from the forecast</label
    ><details
      ><summary>VAT treatment by cost row</summary
      ><p class="sales-model-note"
        >Recorded Xero tax treatment takes priority over the UK supplier default. Payroll, taxes, loan
        principal and interest have no recoverable VAT unless explicitly overridden here. Equipment leases can
        have VAT; hire purchase instalments do not automatically reclaim the original purchase VAT again.</p
      ><div id="vat-overrides"></div></details
    ><details open><summary>VAT calculation in this view</summary><div id="vat-calculation"></div></details
    ><p id="vat-error" class="error" hidden></p
    ><div class="editor-actions"
      ><button type="submit" class="button button-dark">Save VAT assumptions</button
      ><button type="button" id="cancel-vat">Cancel</button></div
    ></form
  ></dialog
>
