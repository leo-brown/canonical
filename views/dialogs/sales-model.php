<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="sales-model-dialog" class="sales-model-dialog"
  ><form id="sales-model-form"
    ><div class="dialog-heading"
      ><div><p class="eyebrow">Sales assumptions</p><h2>Sales model builder.</h2></div
      ><button type="button" id="close-sales-model" class="close" aria-label="Close sales editor"
        >×</button
      ></div
    ><p class="muted"
      >One set of volumes drives recurring income, business installation fees and connection costs. These are
      planning assumptions; Xero records stay unchanged.</p
    ><div id="sales-model-fields"></div><p id="sales-model-error" class="error" hidden></p
    ><div class="editor-actions"
      ><button type="submit" class="button button-dark">Save sales assumptions</button
      ><button type="button" id="cancel-sales-model">Cancel</button></div
    ></form
  ></dialog
>
