/** Minimal equity editor; growth assumptions remain in the existing Models tab. */
(function (root) {
  'use strict';
  root.CanonicalEquityUI = {
    create({ $, esc, money, monthName, getState, save }) {
      const dialog = $('equity-dialog'),
        form = $('equity-form');
      let editing = null;
      // Populate the editor with the currently configured raise and leave the forecast engine to price its effect.
      function open(id) {
        const { plan, model } = getState(),
          c = plan.financing_models.find((c) => c.id === id);
        if (!c) return;
        editing = id;
        for (const key of ['name', 'amount', 'drawdown', 'growth_start', 'cash_buffer'])
          form.elements[key].value = c[key];
        form.elements.ownership_percent.value = c.ownership_percent ?? '';
        form.elements.enabled.checked = c.enabled;
        const rows = CanonicalEquity.eligible(model);
        $('equity-growth-rows').innerHTML =
          rows
            .map(
              (n) =>
                `<label class="model-switch"><input type="checkbox" data-equity-growth="${esc(n.id)}" ${c.growth_rows.includes(n.id) ? 'checked' : ''}>${esc(n.label)}</label>`,
            )
            .join('') ||
          '<p>No eligible forecast costs. Add connection or capital costs in Models first.</p>';
        const i = model.financingModels.find((i) => i.id === id),
          v = CanonicalEquity.valuation(c),
          equity = i?.effective ? i : null;
        $('equity-summary').innerHTML = [
          ['New shares', money(c.amount)],
          ['Post-money valuation', v.post_money === null ? 'Ownership unagreed' : money(v.post_money)],
          ['Pre-money valuation', v.pre_money === null ? '—' : money(v.pre_money)],
          [
            'Existing holders retain',
            v.existing_holders_percent === null
              ? '—'
              : v.existing_holders_percent.toLocaleString('en-GB', { maximumFractionDigits: 2 }) + '%',
          ],
        ]
          .map(([k, v]) => `<div><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`)
          .join('');
        const low = Math.min(...model.closing),
          at = model.months[model.closing.indexOf(low)];
        $('equity-outcome').textContent = equity
          ? `Across the 24-month growth programme: costs funded ${money(equity.total_growth_funded)}; unallocated budget ${money(equity.unspent)} (already included in cash). Lowest cash balance in this view ${money(low)} (${monthName(at)}). Cash-buffer shortfall ${money(Math.max(0, c.cash_buffer - low))}.`
          : 'Switch on and save to see the funding impact. Other growth, salary and borrowing assumptions remain in their existing editors.';
        $('equity-months').innerHTML = equity
          ? `<thead><tr><th>Month</th><th>Closing cash</th><th>Unallocated growth budget</th><th>Growth costs funded</th></tr></thead><tbody>${model.months.map((m, i) => `<tr><th>${monthName(m)}</th><td>${money(model.closing[i])}</td><td>${money(equity.unallocated_by_month[m] || 0)}</td><td>${money(equity.releases[m] || 0)}</td></tr>`).join('')}</tbody>`
          : '';
        $('equity-error').hidden = true;
        dialog.showModal();
      }
      form.onsubmit = (e) => {
        e.preventDefault();
        const { plan } = getState(),
          old = plan.financing_models.find((c) => c.id === editing),
          c = {
            ...old,
            name: form.elements.name.value.trim(),
            amount: Number(form.elements.amount.value),
            drawdown: form.elements.drawdown.value,
            growth_start: form.elements.growth_start.value,
            cash_buffer: Number(form.elements.cash_buffer.value),
            ownership_percent:
              form.elements.ownership_percent.value === ''
                ? null
                : Number(form.elements.ownership_percent.value),
            growth_rows: [...form.querySelectorAll('[data-equity-growth]:checked')].map(
              (el) => el.dataset.equityGrowth,
            ),
            enabled: form.elements.enabled.checked,
          };
        try {
          CanonicalEquity.validate(c);
          save(c);
          dialog.close();
        } catch (error) {
          $('equity-error').textContent = error.message;
          $('equity-error').hidden = false;
        }
      };
      $('close-equity').onclick = () => dialog.close();
      return { open };
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
