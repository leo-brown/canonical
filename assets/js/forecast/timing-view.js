/** Display the dated cashflow timing analysis for the current forecast. */
(function (root) {
  'use strict';
  function create({ getState, $, esc, money, dateName, monthName, changed, renderWorkspace, alertError }) {
    // Display timing comparisons from the latest calculated forecast.
    function render() {
      const s = getState(),
        t = s.plan.cash_timing || {
          collection_day: 10,
          notice_days: 5,
          weekend_roll: true,
          installation_lag: 0,
        },
        form = $('cash-timing-form');
      for (const name of ['collection_day', 'notice_days', 'installation_lag'])
        form.elements[name].value = t[name];
      form.elements.weekend_roll.checked = t.weekend_roll;
      const suppliers = s.actuals.bills?.supplier_terms || {},
        policies = s.plan.payables?.suppliers || {},
        ids = [...new Set([...Object.keys(suppliers), ...Object.keys(policies)])].filter(
          (id) => id && id !== 'null',
        );
      $('supplier-timing').innerHTML = ids
        .sort((a, b) => (suppliers[a]?.name || a).localeCompare(suppliers[b]?.name || b))
        .map((id) => {
          const p = policies[id] || {},
            cached = suppliers[id]?.terms,
            terms = p.terms || cached;
          return `<tr data-supplier="${esc(id)}"><th scope="row">${esc(suppliers[id]?.name || id)}<small>${p.terms ? 'Planning terms override' : cached ? 'Xero terms imported' : 'Uses the issued bill due date'}</small></th><td><input data-term-days type="number" min="0" max="365" value="${terms?.days ?? ''}" aria-label="Payment term days"><select data-term-type aria-label="Payment term basis"><option value="DAYSAFTERBILLDATE" ${terms?.type !== 'DAYSAFTERBILLMONTH' ? 'selected' : ''}>Days after invoice</option><option value="DAYSAFTERBILLMONTH" ${terms?.type === 'DAYSAFTERBILLMONTH' ? 'selected' : ''}>Days after month end</option></select></td><td><input data-delay type="number" min="0" max="365" value="${p.delay_days || 0}" aria-label="Usual payment delay in days"><small>days after due</small><label class="model-switch"><input type="checkbox" data-weekend ${p.weekend_roll ? 'checked' : ''}>Next weekday</label></td></tr>`;
        })
        .join('');
      const months = s.model.months.filter((month) => month >= s.actuals.as_of.slice(0, 7));
      $('collection-pipeline').innerHTML =
        `<thead><tr><th>Invoice month</th><th>Expected collection</th><th>Monthly invoice cash</th></tr></thead><tbody>${months
          .map((month) => {
            const invoice = month + '-01',
              cash = CanonicalCashTiming.collection(invoice, t),
              i = s.model.months.indexOf(month);
            return `<tr><th>${monthName(month)}</th><td>${dateName(cash)}${cash <= s.actuals.as_of ? ' · past cached position' : ''}</td><td>${money((s.model.forecastValues.get('sales:recurring')?.[i] || 0) + (s.model.forecastValues.get('sales:non_recurring')?.[i] || 0))}</td></tr>`;
          })
          .join('')}</tbody>`;
    }
    $('cash-timing-form').onsubmit = (event) => {
      event.preventDefault();
      const s = getState(),
        f = event.currentTarget,
        old = s.plan.cash_timing,
        previous = s.plan.payables,
        suppliers = { ...previous?.suppliers };
      for (const row of document.querySelectorAll('[data-supplier]')) {
        const days = row.querySelector('[data-term-days]').value,
          p = {
            ...suppliers[row.dataset.supplier],
            delay_days: Number(row.querySelector('[data-delay]').value),
            weekend_roll: row.querySelector('[data-weekend]').checked,
          };
        if (days !== '') p.terms = { days: Number(days), type: row.querySelector('[data-term-type]').value };
        else delete p.terms;
        suppliers[row.dataset.supplier] = p;
      }
      try {
        s.plan.cash_timing = {
          collection_day: Number(f.elements.collection_day.value),
          notice_days: Number(f.elements.notice_days.value),
          weekend_roll: f.elements.weekend_roll.checked,
          installation_lag: Number(f.elements.installation_lag.value),
        };
        s.plan.payables = { ...previous, overrides: previous?.overrides || {}, suppliers };
        renderWorkspace();
        changed();
      } catch (error) {
        s.plan.cash_timing = old;
        s.plan.payables = previous;
        alertError(error);
      }
    };
    return { render };
  }
  root.CanonicalTimingView = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
