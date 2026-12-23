/** Compact editor for one shared director-pay plan. */
(function (root) {
  'use strict';
  root.CanonicalDirectorPayUI = {
    create({
      $,
      esc,
      money,
      monthName,
      dateName,
      getState,
      save,
      renderCommitments,
      renderLegacy,
    }) {
      const form = $('director-pay-form'),
        fields = [
          'dividend_percent',
          'lock_start_year',
          'tax_rate',
          'tax_losses',
          'annual_depreciation',
          'annual_other_interest',
          'employer_ni_rate',
          'employer_ni_threshold',
          'payment_day',
          'ni_lag',
        ];
      function render() {
        const { actuals, plan, model } = getState(),
          c = plan.director_pay;
        if (!c) {
          $('director-pay-empty').hidden = false;
          form.hidden = true;
          return;
        }
        $('director-pay-empty').hidden = true;
        form.hidden = false;
        const last = [...c.stages].sort((a, b) => a.month.localeCompare(b.month)).at(-1),
          info = model.directorPayInfo,
          lockOn = CanonicalDirectorPay.lockEnabled(plan),
          lockSource = c.lock_model_id
            ? plan.financing_models?.find((m) => m.id === c.lock_model_id)?.name ||
              'Linked funding model'
            : null;
        form.elements.enabled.checked = c.enabled;
        form.elements.lock_enabled.checked = lockOn;
        form.elements.lock_enabled.disabled = !!c.lock_model_id;
        $('director-pay-lock-label').textContent = lockSource
          ? 'Dividend lock · linked to ' + lockSource
          : 'Apply dividend lock';
        form.elements.target.value = last.target;
        form.elements.salary.value = last.salary;
        form.elements.month.value = last.month;
        for (const key of fields) form.elements[key].value = c[key];
        form.elements.start.value = c.start;
        form.elements.opening_reserves.value = c.opening_reserves ?? '';
        $('director-pay-year-end').textContent =
          'Year end ' +
          dateName(CanonicalDirectorPay.yearEnd(2027, c)).replace('2027', '') +
          ' · FY' +
          c.lock_start_year +
          ' begins ' +
          dateName(CanonicalDirectorPay.yearStart(c.lock_start_year, c));
        $('director-pay-earlier-stages').innerHTML = c.stages
          .filter((s) => s !== last)
          .map(
            (s) =>
              `<div class="director-stage" data-pay-stage><label>From<input type="month" data-stage-field="month" value="${esc(s.month)}" required></label><label>Annual gross target each (£)<input type="number" data-stage-field="target" value="${s.target}" min="0" max="10000000" step="1" required></label><label>Annual PAYE each (£)<input type="number" data-stage-field="salary" value="${s.salary}" min="0" max="10000000" step="1" required></label></div>`,
          )
          .join('');
        const basis = actuals.director_pay_basis || {},
          reserves = basis.reserves;
        $('director-pay-source').textContent = reserves
          ? 'Opening reserves proxy ' +
            money(reserves.available) +
            ' · Xero Balance Sheet ' +
            dateName(reserves.date) +
            '. ' +
            (basis.last_closed
              ? 'Last closed-year depreciation and amortisation ' +
                money(basis.last_closed.depreciation) +
                '.'
              : '')
          : 'Xero reserves are unavailable. Enter a confirmed reserves assumption below; otherwise the dividend model starts at £0.';
        const targetDividend = Math.max(0, last.target - last.salary),
          profitNeeded =
            c.dividend_percent > 0 ? (targetDividend * 2) / (c.dividend_percent / 100) : null;
        $('director-pay-target-note').textContent =
          `From ${monthName(last.month)}: ${money(last.salary)} PAYE + up to ${money(targetDividend)} dividends = ${money(last.target)} gross annual pay each. ` +
          (!lockOn
            ? 'Percentage lock off; dividends remain limited by available reserves.'
            : profitNeeded === null
              ? 'The dividend cap is zero.'
              : `A full year at this dividend target needs at least ${money(profitNeeded)} of post-tax profit at a ${c.dividend_percent}% combined cap, plus sufficient reserves.`);
        $('director-pay-mode').textContent = !c.enabled
          ? 'Director plan off: the original saved PAYE, interim and dividend rules are used.'
          : lockOn
            ? 'Director plan on · equal gross pay · dividend lock on' +
              (lockSource ? ' · ' + lockSource + ' selected' : '')
            : 'Director plan on · equal gross pay · dividend lock off' +
              (lockSource ? ' · ' + lockSource + ' not selected' : '') +
              ' · available-reserves gate retained';
        if (info?.cash_feedback)
          $('director-pay-target-note').textContent += ' ' + info.cash_feedback.note;
        const visibleYears = [
          ...new Set(model.months.map((m) => CanonicalDirectorPay.fiscalYear(m, c.year_end_month))),
        ];
        const years = info?.years.filter((y) => visibleYears.includes(y.year)) || [];
        $('director-pay-annual').innerHTML =
          `<thead><tr><th>Financial year</th><th>Pre-tax profit</th><th>Tax provision</th><th>Post-tax profit</th><th>${c.dividend_percent}% pool</th><th>Modelled dividends</th><th>Target shortfall</th></tr></thead><tbody>${years.map((y) => `<tr><th>FY${y.year}<small>${dateName(y.start)} – ${dateName(y.end)}</small></th><td>${money(y.profit_before_tax)}</td><td>${money(y.tax)}</td><td>${money(y.profit_after_tax)}</td><td>${lockOn && y.year >= c.lock_start_year ? money(y.cap) : 'Lock off'}</td><td>${money(y.paid)}<small>${money(y.historical_dividends)} recorded</small></td><td class="${y.shortfall > 0 ? 'negative' : ''}">${money(y.shortfall)}</td></tr>`).join('')}</tbody>`;
        $('director-pay-profit-overrides').innerHTML = (
          years.length ? years : visibleYears.map((year) => ({ year }))
        )
          .map(
            (y) =>
              `<label>FY${y.year} · profit before this director plan (£)<input type="number" data-pay-profit="${y.year}" value="${esc(c.profit_overrides[y.year] ?? '')}" min="-1000000000" max="1000000000" step="1" placeholder="Automatic estimate"></label>`,
          )
          .join('');
        const rows = info?.rows.filter((r) => model.months.includes(r.month)) || [];
        $('director-pay-monthly').innerHTML =
          `<thead><tr><th>Month</th><th>PAYE each</th><th>Dividends each</th><th>Gross pay each</th><th>Shortfall each</th><th>Employer NI · both</th><th>Closing reserves proxy</th></tr></thead><tbody>${rows.map((r) => `<tr><th>${monthName(r.month)}</th><td>${money(r.salary_each)}</td><td>${money(r.dividend_each)}${info.cash_feedback?.payment_caps[r.month] !== undefined ? '<small>Borrowing feedback ceiling</small>' : ''}</td><td><strong>${money(r.gross_each)}</strong></td><td class="${r.shortfall_each > 0 ? 'negative' : ''}">${money(r.shortfall_each)}</td><td>${money(r.ni_each * 2)}</td><td>${money(r.closing_reserves)}</td></tr>`).join('')}</tbody>`;
        $('director-pay-output').hidden = !info;
        renderLegacy();
        renderCommitments();
      }
      // Read the editable form into a draft plan before validation and saving.
      function draft() {
        const { plan } = getState(),
          old = plan.director_pay,
          c = structuredClone(old);
        c.profit_overrides = { ...old.profit_overrides };
        for (const key of fields) c[key] = Number(form.elements[key].value);
        c.enabled = form.elements.enabled.checked;
        if (!c.lock_model_id) c.lock_enabled = form.elements.lock_enabled.checked;
        c.start = form.elements.start.value;
        c.opening_reserves =
          form.elements.opening_reserves.value === ''
            ? null
            : Number(form.elements.opening_reserves.value);
        c.stages = [...$('director-pay-earlier-stages').querySelectorAll('[data-pay-stage]')]
          .map((row) =>
            Object.fromEntries(
              [...row.querySelectorAll('[data-stage-field]')].map((input) => [
                input.dataset.stageField,
                input.type === 'month' ? input.value : Number(input.value),
              ]),
            ),
          )
          .concat({
            month: form.elements.month.value,
            target: Number(form.elements.target.value),
            salary: Number(form.elements.salary.value),
          })
          .sort((a, b) => a.month.localeCompare(b.month));
        for (const input of $('director-pay-profit-overrides').querySelectorAll('input'))
          if (input.value === '') delete c.profit_overrides[input.dataset.payProfit];
          else c.profit_overrides[input.dataset.payProfit] = Number(input.value);
        CanonicalDirectorPay.validate(c);
        return c;
      }
      function commit() {
        try {
          save(draft());
          $('director-pay-error').hidden = true;
        } catch (e) {
          $('director-pay-error').textContent = e.message;
          $('director-pay-error').hidden = false;
        }
      }
      form.onsubmit = (e) => {
        e.preventDefault();
        commit();
      };
      for (const key of ['enabled', 'lock_enabled']) form.elements[key].onchange = commit;
      return { render };
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
