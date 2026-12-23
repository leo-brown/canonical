/** Forecast capture is private and uses cached inputs only. A stale page cannot be saved as current. */
(function (root) {
  'use strict';
  function create({ getState, api, $, esc, money, monthName, dateTimeName }) {
    const dialog = $('forecast-history-dialog');
    let timer,
      busy = false,
      lastKey = '',
      records = [],
      dataPair = null;
    function message(text, error = false) {
      $('forecast-history-status').textContent = text;
      $('forecast-history-status').classList.toggle('error', error);
    }
    // Capture the calculated forecast and the essential input identity used for later comparisons.
    function payload(label, manual) {
      const s = getState();
      if (
        !s.model ||
        s.pending ||
        s.saving ||
        s.saveBlocked ||
        !s.savedPlanMatches ||
        s.plan.revision !== s.revision
      )
        throw Error('Wait until the rule changes are saved before capturing this view.');
      if (Object.keys(s.hashes).length !== 4) throw Error('Reload to load the forecast history checks.');
      // Autosave must not start another borrowing simulation while the user edits.
      // Analysis/Loans populate this cache; explicit manual captures calculate it.
      const debt = manual
        ? CanonicalProjections.debt(s.actuals, s.plan, s.model, s.loanEvidence)
        : CanonicalProjections.peekDebt(s.actuals, s.plan, s.model, s.loanEvidence);
      return {
        label,
        context: s.hashes,
        engine: document.querySelector('meta[name="forecast-engine"]').content,
        forecast: CanonicalForecastHistory.report(s.model, debt, s.plan),
      };
    }
    async function capture(manual = false) {
      if (busy) return;
      let data;
      try {
        data = payload(
          manual ? $('forecast-snapshot-name').value.trim() || 'Saved view' : 'Automatic forecast',
          manual,
        );
      } catch (e) {
        if (manual) message(e.message, true);
        return;
      }
      const key = JSON.stringify(data);
      if (!manual && key === lastKey) return;
      busy = true;
      $('save-forecast-snapshot').disabled = true;
      try {
        const saved = await api('forecast-history', data);
        lastKey = key;
        message(
          'Saved ' + dateTimeName(saved.created_at) + ' · ' + money(saved.summary.minimum) + ' lowest cash.',
        );
        if (dialog.open) await load(saved.id);
      } catch (e) {
        message('Snapshot not saved: ' + e.message, true);
      } finally {
        busy = false;
        $('save-forecast-snapshot').disabled = false;
      }
    }
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(() => capture(), 1200);
    }
    function option(r) {
      const s = r.summary;
      return `<option value="${esc(r.id)}">${esc(dateTimeName(r.created_at) + ' · ' + r.label + ' · ' + money(s.minimum) + ' · ' + (s.models.join(' + ') || 'No loan models'))}</option>`;
    }
    async function load(preferred) {
      const data = await api('forecast-history');
      records = data.snapshots.filter((r) => r.has_forecast);
      dataPair = CanonicalForecastHistory.latestDataChange(data.snapshots);
      $('compare-xero-change').disabled = !dataPair;
      const before = $('forecast-history-before').value,
        after = $('forecast-history-after').value,
        options = records.map(option).join('');
      $('forecast-history-before').innerHTML = options;
      $('forecast-history-after').innerHTML = options;
      $('forecast-history-before').value = records.some((r) => r.id === before)
        ? before
        : records[Math.min(1, records.length - 1)]?.id || '';
      $('forecast-history-after').value =
        preferred || (records.some((r) => r.id === after) ? after : records[0]?.id || '');
      if (records.length > 1 && $('forecast-history-before').value === $('forecast-history-after').value)
        $('forecast-history-before').value = records.find(
          (r) => r.id !== $('forecast-history-after').value,
        ).id;
      $('compare-forecast-snapshots').disabled = records.length < 2;
      $('forecast-history-count').textContent =
        records.length +
        ' calculated views · ' +
        data.snapshots.filter((r) => !r.has_forecast).length +
        ' additional input backups. Inputs and calculation code stay protected on the server.';
    }
    function value(v) {
      return v === undefined ? 'Not set' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    }
    async function compare() {
      const before = $('forecast-history-before').value,
        after = $('forecast-history-after').value;
      if (before === after) {
        message('Choose two different snapshots.', true);
        return;
      }
      try {
        const [a, b] = await Promise.all([
            api('forecast-history&snapshot=' + before),
            api('forecast-history&snapshot=' + after),
          ]),
          d = CanonicalForecastHistory.diff(a, b),
          point = d.point;
        const names = {
            'actuals.json': 'Xero transactions and balances',
            'rules.json': 'saved assumptions',
            'plexus.json': 'Plexus services',
            'loan-evidence.json': 'loan evidence',
            'loan-dates.json': 'agreement dates',
            'churn-review.json': 'service-stop review',
          },
          inputNames = d.inputChanges.map((name) => names[name] || name),
          notes = [
            ...new Map([...(a.review_notes || []), ...(b.review_notes || [])].map((n) => [n.id, n])).values(),
          ];
        const review = notes.length
          ? '<aside class="history-review-note"><strong>Review notes</strong>' +
            notes.map((n) => '<p>' + esc(n.text) + '</p>').join('') +
            '</aside>'
          : '';
        const bridge = d.bridge.complete
          ? '<p class="history-change-summary">' +
            (d.changes.length ? d.changes.length + ' assumption changes.' : 'Saved assumptions unchanged.') +
            ' Cash already in Xero changed by <strong>' +
            money(d.cashChange) +
            '</strong>; remaining forecast cashflows changed by <strong>' +
            money(d.bridge.forecastChange) +
            '</strong>.' +
            (Math.abs(d.bridge.residual) > 0.01
              ? ' Other differences: ' + money(d.bridge.residual) + '.'
              : '') +
            '</p>'
          : '';
        $('forecast-history-diff').innerHTML =
          `<p><strong>${point ? monthName(point.month) + ': ' + money(point.before) + ' → ' + money(point.after) + ' (' + money(point.change) + ')' : 'No shared low-point month in these views.'}</strong></p>${bridge}<p class="basis">Changed: ${esc(inputNames.join(', ') || 'none')}. ${d.sourceChanged ? 'Workspace code changed. ' : ''}${d.inputChanges.includes('actuals.json') ? 'Xero import: ' + esc(dateTimeName(a.summary.xero_updated)) + ' → ' + esc(dateTimeName(b.summary.xero_updated)) + '. ' : ''}${d.bridge.complete ? 'Figures below reconcile the change.' : 'Row changes cover the shared visible months; earlier cash movements may also affect the balance.'}</p>${review}<details open><summary>Cashflow changes through ${monthName(d.target)}</summary><div class="table-scroll"><table class="bills-table"><thead><tr><th>Row</th><th>Cash change</th></tr></thead><tbody>${d.bridge.complete ? `<tr><th>Cash already in Xero</th><td>${money(d.cashChange)}</td></tr>` : ''}${d.contributions.map((r) => `<tr><th>${esc(r.label)}</th><td>${money(r.change)}</td></tr>`).join('') || '<tr><td colspan="2">No row changes in the shared period.</td></tr>'}</tbody>${d.bridge.complete ? `<tfoot><tr><th>Total change in closing cash</th><td>${money(d.point.change)}</td></tr></tfoot>` : ''}</table></div></details><details><summary>Changed assumptions · ${d.changes.length}</summary><div class="table-scroll"><table class="bills-table"><thead><tr><th>Rule / field</th><th>Before</th><th>After</th></tr></thead><tbody>${d.changes.map((r) => `<tr><th>${esc(r.label)}<small>${esc(r.field)}</small></th><td>${esc(value(r.before))}</td><td>${esc(value(r.after))}</td></tr>`).join('')}</tbody></table></div></details><details><summary>Closing cash, month by month</summary><div class="table-scroll"><table class="bills-table"><thead><tr><th>Month</th><th>Before</th><th>After</th><th>Change</th></tr></thead><tbody>${d.rows.map((r) => `<tr><th>${monthName(r.month)}</th><td>${money(r.before)}</td><td>${money(r.after)}</td><td>${money(r.change)}</td></tr>`).join('')}</tbody></table></div></details>`;
        message(
          'Comparing saved outputs. Neither forecast has been recalculated or applied to the live plan.',
        );
      } catch (e) {
        message(e.message, true);
      }
    }
    $('open-forecast-history').onclick = async () => {
      dialog.showModal();
      document.querySelector('.workspace-options').open = false;
      try {
        await load();
      } catch (e) {
        message(e.message, true);
      }
    };
    $('compare-xero-change').onclick = async () => {
      if (!dataPair) return;
      $('forecast-history-before').value = dataPair.before;
      $('forecast-history-after').value = dataPair.after;
      await compare();
    };
    $('close-forecast-history').onclick = () => dialog.close();
    $('save-forecast-snapshot').onclick = () => capture(true);
    $('compare-forecast-snapshots').onclick = compare;
    return { schedule, capture };
  }
  root.CanonicalForecastHistoryUI = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
