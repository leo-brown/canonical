<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined("CASHFLOW_ROOT")) {
    http_response_code(404);
    exit();
} ?>
<dialog id="director-commitment-dialog" class="bill-dialog" aria-labelledby="director-commitment-title"
  ><form id="director-commitment-form"
    ><div class="dialog-heading"
      ><h2 id="director-commitment-title">Director commitment</h2
      ><button
        type="button"
        class="close"
        id="close-director-commitment"
        aria-label="Close director commitment"
        >×</button
      ></div
    ><label>Name<input name="name" maxlength="140" required /></label
    ><label
      >Director<input name="owner" maxlength="80" required /></label
    ><div class="financing-editor-fields"
      ><label
        >Monthly payment (£)<input
          name="monthly_payment"
          type="number"
          min="0"
          max="1000000000"
          step="0.01"
          required /></label
      ><label
        >Final payment (£)<input
          name="final_payment"
          type="number"
          min="0"
          max="1000000000"
          step="0.01"
          required /></label
      ><label
        >Payments from next date<input
          name="remaining_payments"
          type="number"
          min="1"
          max="600"
          step="1"
          required /></label
      ><label>Next payment date<input name="next_payment" type="date" required /></label
      ><label
        >Original amount (£) · reference<input
          name="original_amount"
          type="number"
          min="0"
          max="1000000000"
          step="0.01"
          required /></label
      ><label
        >Rate (%) · reference<input
          name="annual_rate"
          type="number"
          min="0"
          max="100"
          step="0.01"
          required /></label></div
    ><label
      >Company funding<select name="funding_mode"
        ><option value="inside_dividends">Within planned dividends / drawings</option
        ><option value="top_up">Additional dividend top-up</option></select
      ></label
    ><details
      ><summary>Model an early settlement</summary
      ><label>Settlement date<input name="settlement_date" type="date" /></label
      ><label
        >Quoted settlement amount (£)<input
          name="settlement_amount"
          type="number"
          min="0"
          max="1000000000"
          step="0.01" /></label
      ><p class="basis"
        >Use a lender quote. The reported future-payment total is not treated as a principal or
        early-settlement balance.</p
      ></details
    ><label>Source / planning note<textarea name="note" maxlength="2000" rows="4"></textarea></label
    ><label class="model-switch"
      ><input name="enabled" type="checkbox" />Include this director commitment</label
    ><p id="director-commitment-error" class="error" hidden></p
    ><button type="submit" class="button button-dark">Save commitment</button></form
  ></dialog
>
