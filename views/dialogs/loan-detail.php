<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="loan-detail-dialog" class="loan-detail-dialog" aria-labelledby="loan-detail-title"
  ><div class="dialog-heading"
    ><div><p id="loan-detail-kind" class="eyebrow">Loan details</p><h2 id="loan-detail-title">Loan</h2></div
    ><div class="loan-heading-actions"><div id="loan-heading-payoff" class="loan-heading-payoff" hidden><span id="loan-heading-payoff-label">Projected payoff</span><strong id="loan-heading-payoff-value"></strong></div><button type="button" class="close" id="close-loan-detail" aria-label="Close loan details">×</button></div></div
  ><div id="loan-detail-content"></div
  ><div class="loan-detail-actions"
    ><button type="button" id="edit-loan-detail" class="button button-dark">Edit repayment terms</button></div
  ></dialog
>
