/** Display and manage the shared financial, source and interface checks in the dashboard. */
(function (root) {
  'use strict';
  function create({ getWorkspace, money, prepareViews }) {
    const $ = (id) => document.getElementById(id),
      dialog = $('checks-dialog'),
      base = document.querySelector('meta[name=canonical-base]')?.content ?? '/cashflow';
    let running = false,
      controller,
      lastReport = null;
    const require = (condition, message) => {
      if (!condition) throw Error(message);
    };
    async function get(path) {
      const response = await fetch(path, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
        redirect: 'error',
      });
      if (!response.ok) throw Error('Cached data request failed (HTTP ' + response.status + ').');
      return response;
    }
    async function read(name) {
      require(['actuals', 'rules', 'plexus', 'loan-evidence'].includes(
        name,
      ), 'Unsupported check data source.');
      const response = await get(base + '/?api=' + name);
      require(response.headers
        .get('content-type')
        ?.includes('application/json'), 'A data endpoint did not return JSON.');
      require(response.headers
        .get('cache-control')
        ?.includes('no-store'), 'Financial data is missing its no-store protection.');
      return response.json();
    }
    async function documentCheck(evidence) {
      const documents = evidence.agreements.flatMap((agreement) => agreement.documents || []);
      if (!documents.length)
        return { status: 'review', detail: 'No lender documents have been attached yet.' };
      for (const document of documents) {
        const url = new URL(document.url, location.origin);
        require(url.origin === location.origin &&
          url.pathname === base + '/' &&
          url.searchParams.get('api') === 'loan-document' &&
          /^[a-f0-9]{64}$/.test(document.sha256), 'A document link or checksum is invalid.');
      }
      const document = documents[0],
        response = await get(document.url);
      require(response.headers
        .get('content-type')
        ?.includes('application/pdf'), 'The document endpoint did not return a PDF.');
      const bytes = await response.arrayBuffer(),
        hash = await crypto.subtle.digest('SHA-256', bytes),
        hex = [...new Uint8Array(hash)].map((value) => value.toString(16).padStart(2, '0')).join('');
      require(hex === document.sha256, 'The original document failed its checksum.');
      return (
        documents.length + ' document links validated; one original PDF opened and verified byte for byte.'
      );
    }
    async function protectionCheck() {
      for (const path of [
        base + '/plexus-api-key',
        base + '/actuals.json',
        base + '/lib/bootstrap.php',
      ]) {
        const response = await fetch(path, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
          redirect: 'error',
        });
        await response.body?.cancel();
        require([403, 404].includes(
          response.status,
        ), 'A private key, cache or helper path is directly accessible.');
      }
      return 'Direct key, cache and PHP-helper downloads are denied even to a logged-in user.';
    }
    function viewCheck({ source, plan }) {
      const workspace = getWorkspace();
      if (
        workspace.revision !== plan.revision ||
        source.as_of !== workspace.actuals.as_of ||
        (source.import_completed_at || source.data_updated_at) !==
          (workspace.actuals.import_completed_at || workspace.actuals.data_updated_at)
      )
        return {
          status: 'review',
          detail:
            'The page and saved snapshot have different revisions. Reload before checking the displayed view.',
        };
      const shown = workspace.model,
        expected = CashflowRules.forecast(source, plan, {
          start: shown.months[0],
          horizon: shown.months.length,
        });
      require(JSON.stringify(shown.closing) ===
        JSON.stringify(expected.closing), 'The displayed forecast differs from the saved plan.');
      const cells = [...document.querySelectorAll('#forecast-table .closing-row td')];
      require(cells.length === expected.months.length, 'The cashflow table has missing month columns.');
      require(cells.every(
        (cell, i) => cell.textContent === money(expected.closing[i]),
      ), 'A closing-cash table figure differs from the calculation.');
      for (const row of document.querySelectorAll('#forecast-table tr[data-row-id]')) {
        const values = expected.values.get(row.dataset.rowId),
          cells = [...row.querySelectorAll('td')];
        require(values &&
          cells.length === values.length &&
          cells.every(
            (cell, i) => cell.textContent === (Math.abs(values[i]) < 0.005 ? '—' : money(values[i])),
          ), 'A displayed cashflow row differs from its saved calculation.');
      }
      require(document.querySelectorAll('.analysis-metric').length === 4 &&
        document.querySelector('#analysis-chart svg'), 'The analysis cards or graph did not render.');
      const cards = [...document.querySelectorAll('.analysis-metric')],
        minimum = Math.min(...expected.closing),
        lowIndex = expected.closing.indexOf(minimum);
      require(cards[0].querySelector('time')?.dateTime === expected.months[lowIndex] &&
        cards[0].querySelector('.analysis-metric-amount')?.textContent ===
          money(minimum), 'The lowest-cash card differs from the selected forecast.');
      require(cards[3].querySelector('strong')?.textContent ===
        money(expected.closing.at(-1)), 'The final-cash card differs from the selected forecast.');
      const disclosure = document.querySelector('#forecast-table [data-expand]');
      if (disclosure) {
        const original = CashflowRules.forecast,
          body = document.querySelector('#forecast-table tbody'),
          open = disclosure.getAttribute('aria-expanded');
        let calls = 0;
        CashflowRules.forecast = (...args) => {
          calls++;
          return original(...args);
        };
        try {
          disclosure.click();
          disclosure.click();
          require(calls === 0, 'Expanding a row recalculates the financial forecast.');
          require(body === document.querySelector('#forecast-table tbody') &&
            disclosure.getAttribute('aria-expanded') ===
              open, 'Row disclosure lost table or expansion state.');
        } finally {
          CashflowRules.forecast = original;
        }
      }
      for (const tab of [
        'analysis',
        'forecast',
        'bills',
        'recurring',
        'models',
        'director',
        'review',
        'loans',
      ])
        require(document.querySelector('[data-tab="' + tab + '"]') &&
          $(tab + '-panel'), 'A workspace view is missing.');
      return (
        'The current ' +
        expected.months.length +
        '-month table, four analysis cards, graph and all workspace views agree with saved closing cash. Row disclosure preserves state without recalculating money.'
      );
    }
    function append(result) {
      const row = document.createElement('li');
      row.className = 'check-result check-' + result.status;
      row.dataset.check = result.id;
      row.dataset.status = result.status;
      const status = document.createElement('span');
      status.className = 'check-result-status';
      status.textContent = { pass: 'Passed', fail: 'Failed', review: 'Review', skipped: 'Skipped' }[
        result.status
      ];
      const body = document.createElement('div'),
        title = document.createElement('strong'),
        detail = document.createElement('p');
      title.textContent = result.title;
      detail.textContent = result.detail;
      body.append(title, detail);
      row.append(status, body);
      $('checks-results').append(row);
      $('checks-summary').textContent =
        'Running checks · ' + $('checks-results').children.length + ' complete';
    }
    // Coordinate the report UI with the shared checks, so each result can be displayed as it finishes.
    async function run() {
      if (running) return;
      document.querySelector('.workspace-options').open = false;
      if (!dialog.open) dialog.showModal();
      const workspace = getWorkspace();
      $('checks-results').replaceChildren();
      dialog.dataset.state = 'running';
      $('checks-meta').textContent = '';
      lastReport = null;
      if (
        !workspace.actuals ||
        !workspace.plan ||
        !workspace.model ||
        workspace.pending ||
        workspace.saving ||
        workspace.saveBlocked
      ) {
        dialog.dataset.state = 'blocked';
        $('checks-summary').textContent =
          'Wait for the workspace to load and finish saving any edits, then run checks again.';
        return;
      }
      running = true;
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 60000);
      $('rerun-checks').disabled = true;
      $('run-checks').disabled = true;
      $('checks-summary').textContent = 'Checking the saved forecast…';
      dialog.setAttribute('aria-busy', 'true');
      try {
        // Hidden views render lazily during normal use. Materialise them only when
        // the user explicitly asks to verify every displayed figure.
        prepareViews?.();
        lastReport = await CanonicalChecks.run({
          read,
          documentCheck,
          protectionCheck,
          viewCheck,
          onResult: append,
          signal: controller.signal,
        });
        const counts = lastReport.counts;
        dialog.dataset.state = lastReport.ok ? 'passed' : 'failed';
        $('checks-summary').textContent =
          counts.pass +
          ' passed · ' +
          counts.fail +
          ' failed' +
          (counts.review ? ' · ' + counts.review + ' to review' : '') +
          (counts.skipped ? ' · ' + counts.skipped + ' skipped' : '');
        $('checks-meta').textContent =
          'Checked ' +
          new Date(lastReport.finished_at).toLocaleString('en-GB', {
            timeZone: 'Europe/London',
            dateStyle: 'medium',
            timeStyle: 'short',
          }) +
          ' · saved plan ' +
          lastReport.revision;
      } catch (error) {
        dialog.dataset.state = 'failed';
        $('checks-summary').textContent = controller.signal.aborted
          ? 'Checks stopped before completion. Run again when ready.'
          : 'Checks could not complete: ' + error.message;
      } finally {
        clearTimeout(timeout);
        running = false;
        $('rerun-checks').disabled = false;
        $('run-checks').disabled = false;
        dialog.removeAttribute('aria-busy');
      }
    }
    $('run-checks').addEventListener('click', run);
    $('rerun-checks').addEventListener('click', run);
    $('close-checks').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      if (running) controller.abort();
    });
    return { run, getReport: () => lastReport };
  }
  root.CanonicalChecksUI = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
