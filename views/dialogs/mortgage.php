<?php if (!defined('CASHFLOW_ROOT')) { http_response_code(404); exit(); } ?>
<dialog id="mortgage-terms-dialog" class="loan-detail-dialog" aria-labelledby="mortgage-terms-title">
 <div class="dialog-heading"><div><p class="eyebrow">Mortgage terms</p><h2 id="mortgage-terms-title">Mortgage</h2></div><button type="button" class="close" id="mortgage-terms-close" aria-label="Close">×</button></div>
 <form id="mortgage-terms-form"><div class="mortgage-terms-grid">
  <label>Statement balance (£)<input name="balance" type="number" min="0" step="0.01" required></label><label>Statement date<input name="balance_as_of" type="date" required></label>
  <label>Original principal (£)<input name="principal" type="number" min="0" step="0.01" required></label><label>Principal repaid (£)<input name="settled" type="number" min="0" step="0.01" required></label>
  <label>Property value (£)<input name="property_value" type="number" min="0" step="0.01"></label><label>Monthly lender payment (£)<input name="payment" type="number" min="0" step="0.01" required></label>
  <label>Monthly bank payment / funding (£)<input name="cash_payment" type="number" min="0" step="0.01" required></label><label>Payment day<input name="payment_day" type="number" min="1" max="31" step="1" required></label>
  <label>Current annual rate (%)<input name="rate" type="number" min="0" max="100" step="0.01" required></label><label>Current rate until<input name="rate_until" type="date"></label>
  <label>Known follow-on rate (%)<input name="follow_on_rate" type="number" min="0" max="100" step="0.01"></label><label>Early repayment charge (%)<input name="early_repayment_charge" type="number" min="0" max="100" step="0.01" required></label>
 </div><p class="muted">Use the latest lender statement to reset the balance and date. The forecast estimates the remaining term and reducing-balance interest from your entered terms.</p><p id="mortgage-terms-status" role="status"></p><div class="loan-detail-actions"><button type="submit" class="button button-dark">Save mortgage terms</button></div></form>
</dialog>
