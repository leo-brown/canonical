<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="stock-model-dialog" class="bill-dialog" aria-labelledby="stock-model-title"
  ><form id="stock-model-form"
    ><div class="dialog-heading"
      ><h2 id="stock-model-title">Stock replenishment</h2
      ><button type="button" class="close" id="close-stock-model" aria-label="Close stock model"
        >×</button
      ></div
    ><label>Name<input name="name" maxlength="140" required /></label
    ><div class="financing-editor-fields"
      ><label
        >Unit cost (£ including VAT)<input
          name="unit_cost"
          type="number"
          min="0"
          max="1000000"
          step="0.001"
          required /></label
      ><label
        >Units per installation<input
          name="units_per_connection"
          type="number"
          min="0"
          max="1000"
          step="0.01"
          required /></label
      ><label
        >Months after installation<input
          name="lag_months"
          type="number"
          min="0"
          max="12"
          step="1"
          required /></label
      ><label
        >First purchase / usual payment day<input name="first_payment" type="date" required /></label></div
    ><label class="model-switch"
      ><input name="included_in_connection_cost" type="checkbox" />Already included in the connection-cost
      budget</label
    ><p class="basis"
      >When included, the same hardware allowance is removed from the installation cost model and paid on its
      replenishment date.</p
    ><label>Planning note<textarea name="note" rows="4" maxlength="2000"></textarea></label
    ><label class="model-switch"><input name="enabled" type="checkbox" />Include this stock model</label
    ><p id="stock-model-error" class="error" hidden></p
    ><button type="submit" class="button button-dark">Save stock model</button></form
  ></dialog
>
