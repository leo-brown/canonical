<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="financing-model-dialog" class="financing-model-dialog" aria-labelledby="financing-model-title"
  ><form id="financing-model-form"
    ><div class="dialog-heading"
      ><div><p class="eyebrow">Borrowing model</p><h2 id="financing-model-title">Borrowing</h2></div
      ><button
        type="button"
        class="close"
        id="close-financing-model"
        aria-label="Close borrowing model editor"
        >×</button
      ></div
    >
    <div class="financing-editor-fields"
      ><label>Model name<input name="name" maxlength="120" required /></label
      ><label>Borrowing type<select name="borrowing_type"><option value="amortising">Term loan · monthly capital and interest</option><option value="interest_only">Interest only · principal at the end</option><option value="interest_then_amortising">Interest only, then capital and interest</option><option value="revolving" disabled>Revolving facility · explicit drawdowns</option><option value="overdraft" disabled>Business overdraft · as-used bank balance</option></select></label
      ><label
        ><span id="borrowing-amount-label">Total funding (£)</span
        ><input name="amount" type="number" min="0.01" max="1000000000" step="0.01" required /></label
      ><label
        ><span id="borrowing-term-label">Repayment term (months)</span
        ><input name="term" type="number" min="1" max="600" step="1" required /></label
      ><label
        >Interest rate (%)<input name="rate" type="number" min="0" max="100" step="any" required /></label
      ><label
        >Rate period<select name="rate_period"
          ><option value="annual">Annual (nominal)</option
          ><option value="monthly">Monthly</option
          ><option value="effective_annual">Annual (effective / EAR)</option></select
        ></label
      ><label
        >Upfront fees (£)<input
          name="fees"
          type="number"
          min="0"
          max="1000000000"
          step="0.01"
          required /></label
      ><label>Funding / facility start<input name="drawdown" type="date" required /></label
    ></div>
    <p id="borrowing-rate-hint" class="sales-model-note" aria-live="polite"></p>
    <section id="financing-term-fields"
      ><div class="financing-editor-fields"
        ><label
          >Grant element (%)<input
            name="grant_percent"
            type="number"
            min="0"
            max="99.99"
            step="0.01"
            value="0"
            required /></label
        ><label><span id="financing-first-payment-label">First payment date</span><input name="first_payment" type="date" required /></label
        ><label id="financing-capital-start" hidden>Capital repayments from<input name="capital_start" type="date" required disabled /></label></div
      ><p id="financing-timing-hint" class="sales-model-note" aria-live="polite"></p
      ><p id="financing-term-explanation" class="sales-model-note"
        >The repayment term is the number of monthly payments, counted from the first payment date. Moving
        that date moves the final payment. Principal stays unchanged until then; no interest is added before
        repayments start. The grant is included in total funding and arrives once with the loan. Fees are paid
        once on funding.</p
      ><fieldset class="financing-targets"
        ><legend>Loan repayments on drawdown</legend><div id="financing-targets"></div></fieldset
      ><p class="sales-model-note"
        >Settlement estimates use the latest Xero principal, less scheduled capital repayments before funding.
        Add any known settlement charges to fees. Enabled models settle in drawdown date order; later models
        only repay the balance still outstanding. Models on the same date use the order shown.</p
      ></section
    >
    <section id="financing-facility-fields" hidden></section
    ><section id="financing-overdraft-fields" hidden></section>
    <label class="model-switch"
      ><input name="enabled" type="checkbox" role="switch" />Include this model in the cashflow
      forecast</label
    ><p id="financing-model-error" class="error" hidden></p
    ><div class="editor-actions"
      ><button type="submit" class="button button-dark">Save model</button
      ><button type="button" id="cancel-financing-model">Cancel</button></div
    ></form
  ></dialog
>
