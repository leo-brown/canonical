<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<dialog id="add-dialog" class="add-dialog"
  ><form id="add-form"
    ><div class="dialog-heading"
      ><p class="eyebrow" id="add-kind">Add forecast item</p
      ><button type="button" id="close-add" class="close" aria-label="Close">×</button></div
    ><h2 id="add-title">Something to plan for.</h2
    ><label>Name<input name="label" maxlength="140" required /></label
    ><label>Group<select name="parent" id="add-parent"></select></label
    ><div id="add-line-fields"
      ><label
        >Cash direction<select name="sign"
          ><option value="-1">Money out</option
          ><option value="1">Money in</option></select
        ></label
      ><label
        >Amount (£)<input type="number" name="base" min="0" max="1000000000" step="0.01" value="0" /></label
      ><label
        >Frequency<select name="frequency"
          ><option value="one_off">One off</option
          ><option value="monthly">Monthly</option
          ><option value="quarterly">Quarterly</option
          ><option value="annual">Yearly</option></select
        ></label
      ><label>First date<input type="date" name="anchor" /></label></div
    ><p id="add-error" class="error" hidden></p
    ><button class="button button-dark">Add to forecast</button></form
  ></dialog
>
