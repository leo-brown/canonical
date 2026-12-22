<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="rule-dialog" class="rule-dialog"
  ><form id="rule-form"
    ><div class="dialog-heading"
      ><p class="eyebrow" id="editor-kind">Forecast rule</p
      ><button type="button" class="close" id="close-editor" aria-label="Close rule editor">×</button></div
    ><h2 id="editor-title">Edit rule</h2><p id="editor-path" class="muted"></p><div id="editor-history"></div
    ><div id="editor-fields"></div><p id="editor-error" class="error" hidden></p
    ><div class="editor-actions"
      ><button type="submit" class="button button-dark">Apply rule</button
      ><button type="button" id="reset-rule">Use inherited rule</button></div
    ></form
  ></dialog
>
