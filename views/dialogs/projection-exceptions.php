<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="projection-exceptions-dialog" class="bill-dialog" aria-labelledby="projection-exceptions-title"
  ><div class="dialog-heading"
    ><h2 id="projection-exceptions-title">Projection exceptions</h2
    ><button type="button" class="close" id="close-projection-exceptions" aria-label="Close exceptions"
      >×</button
    ></div
  ><p class="basis"
    >Choose which small balances to ignore in projected borrowing. Xero book balances and cash remain
    unchanged. An exception stops applying if its balance grows beyond the approved limit or repayments are
    scheduled.</p
  ><div id="projection-exception-list"></div><p id="projection-exceptions-error" class="error" hidden></p
></dialog>
