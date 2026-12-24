<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="cost-review-dialog" class="rule-dialog cost-review-dialog" aria-labelledby="cost-review-title"
  ><form id="cost-review-form"
    ><div class="dialog-heading"
      ><h2 id="cost-review-title">Review a cost</h2
      ><button type="button" class="close" id="close-cost-review" aria-label="Close cost review"
        >×</button
      ></div
    ><p class="basis">Use this shortlist to compare savings and extra income before changing the forecast.</p
    ><div class="cost-review-fields"
      ><label class="cost-review-wide">Opportunity<select name="kind">
          <option value="cost">Cost saving</option>
          <option value="income">Income increase</option>
        </select></label
      ><label class="cost-review-wide">Candidate<input name="name" maxlength="140" required /></label
      ><label
        >Current amount (£)<input
          name="amount"
          type="number"
          min="0"
          max="1000000000"
          step="0.01"
          required /></label
      ><label
        >Billing frequency<select name="interval_months"
          ><option value="1">Monthly</option
          ><option value="3">Quarterly</option
          ><option value="12">Annually</option></select
        ></label
      ><label class="cost-review-wide"
        >Target amount (£)<input
          name="target"
          type="number"
          min="0"
          max="1000000000"
          step="0.01"
          required
        /><small>Use the same billing period. Lower a cost or raise income to see the difference.</small></label
      ><label class="cost-review-wide"
        >Next step / notes<textarea name="note" rows="3" maxlength="2000"></textarea></label></div
    ><p id="cost-review-error" class="error" role="alert" hidden></p
    ><div class="dialog-actions"
      ><button type="button" id="remove-cost-review">Remove candidate</button
      ><button type="submit" class="button-dark">Save candidate</button></div
    ></form
  ></dialog
>
