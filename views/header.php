<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<header class="workspace-header"
  ><a href="<?php echo htmlspecialchars(cf_base_path() . '/', ENT_QUOTES, 'UTF-8'); ?>" class="brand"
    ><svg class="brand-mark" viewBox="0 0 48 48" aria-hidden="true">
      <rect width="48" height="48" rx="13" fill="#dfff80" />
      <path
        d="M31 13a13 13 0 1 0 0 22M20 28l6-7 5 3 5-9"
        fill="none"
        stroke="#0a302b"
        stroke-width="3"
        stroke-linecap="round"
        stroke-linejoin="round"
      /></svg
    ><span class="brand-wordmark">Canonical<span class="brand-dot">.</span></span></a
  ><div class="header-actions"
    ><span id="save-status" class="header-save-error" role="status" hidden></span
    ><button id="retry-save" hidden>Retry save</button
    ><details id="history-notice" class="header-data header-history" hidden>
      <summary aria-label="History coverage notification"><span class="history-notice-dot" aria-hidden="true"></span>History</summary>
      <div class="header-data-panel"><strong>Imported history</strong><p id="history-notice-details"></p></div>
    </details
    ><details id="reconciliation" class="reconciliation header-data" hidden></details
    ><button id="plexus-refresh" hidden>Fetch Plexus latest</button
    ><a id="monzo-setup" class="button button-lime" href="<?php echo htmlspecialchars(cf_base_path() . '/settings.php#monzo-settings', ENT_QUOTES, 'UTF-8'); ?>" hidden>Connect Monzo</a>
    <button id="refresh" hidden class="button button-lime">Fetch Xero latest</button
    ><details class="workspace-options"
      ><summary>More</summary
      ><div class="workspace-options-menu"
        ><button type="button" id="run-checks" aria-haspopup="dialog">Run checks</button
        ><button type="button" id="open-forecast-history" aria-haspopup="dialog">Changes &amp; history</button
        ><button type="button" id="open-projection-exceptions" aria-haspopup="dialog"
          >Exceptions <span id="projection-exception-count"></span></button
        ><?php if (cf_modules()['monzo']['enabled'] ?? false): ?><button type="button" id="open-reconciliation">Reconciliation</button><?php endif; ?><a class="button" href="<?php echo htmlspecialchars(cf_base_path() . '/settings.php', ENT_QUOTES, 'UTF-8'); ?>">Settings</a><button id="export-rules">Export rules</button></div
      ></details
    ></div
  ></header
>
