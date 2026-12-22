<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="bill-dialog" class="bill-dialog" aria-labelledby="bill-title"
  ><form id="bill-form"
    ><div class="dialog-heading"
      ><div><p class="eyebrow">Bill reconciliation</p><h2 id="bill-title"></h2></div
      ><button type="button" class="close" id="close-bill" aria-label="Close bill">×</button></div
    ><p id="bill-facts" class="muted"></p
    ><label
      >How this bill enters the forecast<select name="mode"
        ><option value="auto">Match automatically</option
        ><option value="match">Replace a predicted charge</option
        ><option value="instalments">Use existing instalment dates</option
        ><option value="additional">Additional bill, no prediction replaced</option
        ><option value="exclude">Excluded / covered elsewhere</option></select
      ></label
    ><label>Override payment date<input name="payment_date" type="date" /></label
    ><p class="basis"
      >Leave the date blank to use the due date, or the next day after the cached cash position for overdue
      bills. Instalments follow their existing charge dates.</p
    ><label>Predicted charge<select name="target_id"></select></label
    ><label>Forecast charge month<input name="forecast_month" type="month" /></label
    ><label
      >Matching treatment<select name="treatment"
        ><option value="replace">Replace the whole charge</option
        ><option value="budget">Use part of its budget</option></select
      ></label
    ><label>Planning note<textarea name="note" maxlength="2000" rows="3"></textarea></label
    ><p id="bill-error" class="error" hidden></p
    ><div class="editor-actions"
      ><button class="button button-dark" type="submit">Save bill plan</button
      ><button id="reset-bill" type="button">Use automatic matching</button></div
    ></form
  ></dialog
>
