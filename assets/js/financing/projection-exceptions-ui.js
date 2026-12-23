/** User-controlled projection exclusions; raw ledger balances remain recorded. */
(function (root) {
  'use strict';
  function create({ getState, $, esc, precise, changed, renderWorkspace }) {
    function info() {
      const s = getState();
      return (
        (s.debt || CanonicalProjections.debt(s.actuals, s.plan, s.model, s.loanEvidence)).exceptionInfo || {
          statuses: [],
          active: [],
        }
      );
    }
    function render() {
      const state = info();
      $('projection-exception-count').textContent = state.statuses.length
        ? state.active.length + ' active'
        : '';
      $('projection-exception-list').innerHTML =
        state.statuses
          .map(
            (row) =>
              `<article class="projection-exception"><h3>${esc(row.config.name)}</h3><label class="model-switch"><input type="checkbox" data-projection-exception="${esc(row.config.id)}" ${row.config.enabled ? 'checked' : ''}>Ignore this residual in projected borrowing</label><p class="projection-exception-state ${row.active ? 'is-active' : ''}">${row.active ? 'Ignored in projection' : row.config.enabled ? 'Exception not applied' : 'Included in projection'}</p><p>Recorded balance: <strong>${Number.isFinite(row.balance) ? precise.format(row.balance) : 'Unavailable'}</strong> · maximum ignored balance ${precise.format(row.config.max_amount)}</p><p class="basis">${esc(row.reason || '')}</p><details><summary>Reason</summary><p>${esc(row.config.note || '')}</p></details></article>`,
          )
          .join('') || '<p>No projection exceptions are configured.</p>';
    }
    // Refresh the displayed exception review after a change to the underlying plan.
    function refresh() {
      if ($('projection-exceptions-dialog').open) {
        render();
        return;
      }
      const rows = getState().plan.projection_exceptions || [];
      $('projection-exception-count').textContent = rows.length
        ? rows.filter((r) => r.enabled).length + ' enabled'
        : '';
    }
    function open() {
      if (!getState().model) return;
      render();
      $('projection-exceptions-error').hidden = true;
      $('open-projection-exceptions').closest('details').open = false;
      $('projection-exceptions-dialog').showModal();
    }
    $('open-projection-exceptions').onclick = open;
    $('close-projection-exceptions').onclick = () => $('projection-exceptions-dialog').close();
    document.addEventListener('click', (event) => {
      if (event.target.closest('[data-open-projection-exceptions]')) open();
    });
    $('projection-exception-list').addEventListener('change', (event) => {
      const input = event.target.closest('[data-projection-exception]');
      if (!input) return;
      const s = getState(),
        previous = s.plan.projection_exceptions,
        id = input.dataset.projectionException;
      try {
        s.plan.projection_exceptions = previous.map((row) =>
          row.id === id ? { ...row, enabled: input.checked } : row,
        );
        renderWorkspace();
        changed();
        $('projection-exceptions-error').hidden = true;
        $('projection-exception-list')
          .querySelector('[data-projection-exception="' + id + '"]')
          ?.focus({ preventScroll: true });
      } catch (error) {
        s.plan.projection_exceptions = previous;
        render();
        $('projection-exceptions-error').textContent = error.message;
        $('projection-exceptions-error').hidden = false;
      }
    });
    return { render, refresh, open };
  }
  root.CanonicalProjectionExceptionsUI = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
