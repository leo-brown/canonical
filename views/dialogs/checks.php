<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="checks-dialog" class="checks-dialog" aria-labelledby="checks-title"
  ><div class="dialog-heading"
    ><div><p class="eyebrow">Workspace checks</p><h2 id="checks-title">Check the whole forecast.</h2></div
    ><button type="button" class="close" id="close-checks" aria-label="Close checks">×</button></div
  ><p class="muted"
    >Saved data, calculations, tables, documents and regression scenarios. No rules are changed and no Xero or
    Plexus sync is requested.</p
  ><p id="checks-summary" class="checks-summary" role="status" aria-live="polite"></p
  ><p id="checks-meta" class="checks-meta"></p
  ><ol id="checks-results" class="checks-results" aria-label="Check results"></ol
  ><div class="editor-actions"
    ><button type="button" id="rerun-checks" class="button button-dark">Run again</button></div
  ></dialog
>
