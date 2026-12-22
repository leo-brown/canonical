<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="row-notes-dialog" class="row-notes-dialog" aria-labelledby="row-notes-title"
  ><div class="dialog-heading"
    ><p class="eyebrow">Forecast note</p
    ><button type="button" class="close" id="close-row-notes" aria-label="Close forecast notes"
      >×</button
    ></div
  ><h2 id="row-notes-title"></h2><div id="row-notes-content"></div
></dialog>
