<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="forecast-history-dialog" class="forecast-history-dialog" aria-labelledby="forecast-history-title"
  ><div class="dialog-heading"
    ><h2 id="forecast-history-title">Forecast history</h2
    ><button type="button" class="close" id="close-forecast-history" aria-label="Close forecast history"
      >×</button
    ></div
  ><p class="basis"
    >Calculated views save automatically after data or rules change. Each snapshot keeps its inputs,
    loan-model selections and calculation code privately on disk.</p
  ><div class="history-save"
    ><label
      >Snapshot name (optional)<input
        id="forecast-snapshot-name"
        maxlength="140"
        placeholder="Before changing assumptions" /></label
    ><button type="button" id="save-forecast-snapshot">Save this view</button></div
  ><p id="forecast-history-status" role="status"></p><p id="forecast-history-count" class="basis"></p
  ><div class="history-selectors"
    ><label>Before<select id="forecast-history-before"></select></label
    ><label>After<select id="forecast-history-after"></select></label
    ><button type="button" id="compare-forecast-snapshots">Compare</button
    ><button
      type="button"
      id="compare-xero-change"
      title="Latest Xero comparison with the same saved rules and visible period"
      disabled
      >Compare Xero change</button
    ></div
  ><div id="forecast-history-diff"></div
></dialog>
