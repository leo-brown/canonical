<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="equity-dialog" class="financing-model-dialog" aria-labelledby="equity-title"
  ><form id="equity-form"
    ><div class="dialog-heading"
      ><div><p class="eyebrow">Funding model · equity</p><h2 id="equity-title">Growth equity.</h2></div
      ><button type="button" class="close" id="close-equity" aria-label="Close equity editor">×</button></div
    ><div class="financing-editor-fields"
      ><label>Name<input name="name" maxlength="120" required /></label
      ><label
        >Equity raised (£)<input
          name="amount"
          type="number"
          min="0.01"
          max="1000000000"
          step="0.01"
          required /></label
      ><label>Completion date<input name="drawdown" type="date" required /></label
      ><label
        >Investor ownership (%) · leave blank if unagreed<input
          name="ownership_percent"
          type="number"
          min="0.01"
          max="99.99"
          step="0.01" /></label
      ><label>Growth spending from<input name="growth_start" type="month" required /></label
      ><label
        >Cash buffer target (£)<input
          name="cash_buffer"
          type="number"
          min="0"
          max="1000000000"
          step="1"
          required /></label></div
    ><p class="basis"
      >New, non-redeemable ordinary shares with no dividend entitlement, interest, repayment, guaranteed
      return or buyback date. Investors participate proportionately in a future company sale; voting rights
      remain unagreed. Amount and dates are editable scenario assumptions.</p
    ><div id="equity-summary" class="sales-editor-preview"></div
    ><details
      ><summary>Growth costs to fund · existing forecast rows</summary
      ><p class="basis"
        >24 months from the selected growth start. These costs already exist in your forecast; allocating
        equity does not create them again. Only future Cost of sales and Capital expenditure rows are
        eligible. Select costs specific to the growth programme, excluding equipment already financed. Loans,
        interest, dividends and historical costs cannot be selected.</p
      ><div id="equity-growth-rows"></div></details
    ><p id="equity-outcome" class="basis"></p
    ><details
      ><summary>Monthly funding balances</summary
      ><div class="table-scroll"><table id="equity-months" class="bills-table"></table></div></details
    ><p class="basis"
      >The full equity receipt enters bank cash on completion. Growth allocations track the budget against
      existing forecast costs; they do not move cash to another account or create a second expense.
      Unallocated growth budget is included in closing cash. Overdraft and automatic borrowing use that same
      cash balance. Founder salaries and dividends remain cash outflows. Use Models for connection rates,
      churn and costs; use borrowing models for separate refinancing. This V1 does not optimise a raise size
      or calculate investor exit returns.</p
    ><p class="basis"
      >EIS eligibility and this share class remain subject to specialist review and
      <a
        href="https://www.gov.uk/guidance/venture-capital-schemes-apply-for-advance-assurance"
        target="_blank"
        rel="noopener"
        >HMRC advance assurance</a
      >. First customer invoice: 1 October 2021. No EIS tax relief is assumed in company cash or investor
      returns.</p
    ><label class="model-switch"
      ><input name="enabled" type="checkbox" role="switch" />Include this equity scenario</label
    ><p id="equity-error" class="error" hidden></p
    ><div class="editor-actions"
      ><button type="submit" class="button button-dark">Save equity model</button></div
    ></form
  ></dialog
>
