/** Cashflow rule and VAT dialogs. These edit assumptions; the shared forecast validates every save. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalRuleEditorUI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function create({
    state,
    $,
    R,
    esc,
    money,
    precise,
    monthName,
    dateName,
    input,
    select,
    pathOf,
    render,
    changed,
    switchTab,
    openStock,
    openSalesEditor,
    ruleSaved,
  }) {
    // Dialog state is local; financial assumptions are read from the live workspace.
    let editing = null,
      addKind = 'line';
    function nextDate(anchor, asOf) {
      let m = asOf.slice(0, 7);
      const day = Number(anchor.slice(8, 10));
      while (R.dayInMonth(m, day) <= asOf) m = R.monthAdd(m, 1);
      return R.dayInMonth(m, day);
    }
    function openEditor(id, importTerms = false) {
      if (state.plan.director_pay?.enabled && state.model.map.get(id)?.director_pay) {
        switchTab('director', true);
        return;
      }
      const stock = state.plan.stock_models?.find((config) => config.row_id === id);
      if (stock) {
        openStock(stock.id);
        return;
      }
      if (id === state.plan.vat_model?.line_id) {
        openVatEditor();
        return;
      }
      const node = state.model.map.get(id);
      if (!node) return;
      editing = id;
      const group = node.kind === 'group',
        income = ['sales:recurring', 'sales:non_recurring'].includes(id),
        modelledSettlement = (state.model.financingModels || []).some(
          (m) => m.effective && m.settlements.some((s) => s.loan_id === id),
        ),
        r = group
          ? { growth: 0, growth_period: 'annual', ...state.plan.rules[id] }
          : modelledSettlement ||
              state.plan.borrowing_adjustments?.some((config) => config.target_loan_id === id)
            ? R.ruleFor(node, state.model.map, state.plan, state.actuals.as_of)
            : state.model.resolved.get(id),
        own = state.plan.rules[id] || {};
      $('editor-title').textContent = R.presentation(node, state.plan).name;
      $('editor-kind').textContent = group
        ? 'Group rule · inherited by its items'
        : 'Individual cashflow rule';
      $('editor-path').textContent = pathOf(node);
      $('editor-error').hidden = true;
      const history = Object.entries(node.history || {})
        .filter(([m]) => m < state.actuals.as_of.slice(0, 7))
        .slice(-6);
      $('editor-history').innerHTML = history.length
        ? `<div class="history-strip">${history.map(([m, v]) => `<div><span>${monthName(m)}</span><strong>${money(v)}</strong></div>`).join('')}</div>`
        : '';
      const frequencies = [
        ['inherit', group ? 'Keep each item’s frequency' : node.forecast_baseline ? 'Use saved / inherited assumption' : 'Use suggested / inherited rule'],
        ['monthly', 'Monthly'],
        ['quarterly', 'Quarterly'],
        ['annual', 'Yearly'],
        ...(!group
          ? [
              ['one_off', 'One off'],
              ['loan', 'Fixed loan repayment schedule'],
              ['sales_share', 'Loan · percentage of sales'],
            ]
          : []),
        ['excluded', 'Do not include'],
      ];
      const sourceAgreement = state.loanEvidence.agreements.find((a) => !a.evidence_only && a.loan_id === id);
      let html =
        input(
          'rule_name',
          'Display name (optional)',
          own.name || '',
          'text',
          'maxlength="140" placeholder="' + esc(node.label) + '"',
        ) +
        `<p class="rule-source-label">Source: ${esc(node.label)}. Leave the name blank to use this label.</p>` +
        select(
          'frequency',
          'Frequency',
          income
            ? [
                ['inherit', 'Use monthly income assumption'],
                ['excluded', 'Exclude this income'],
              ]
            : sourceAgreement
              ? [
                  [
                    sourceAgreement.frequency === 'quarterly' ? 'quarterly' : 'monthly',
                    sourceAgreement.frequency === 'quarterly'
                      ? 'Quarterly agreement payments'
                      : 'Monthly agreement payments',
                  ],
                  ['excluded', 'Exclude this agreement'],
                ]
              : frequencies,
          own.frequency || 'inherit',
        );
      const productControlled = income && state.plan.sales_model?.enabled;
      if (!group && r.suggestion_changed)
        html += `<p class="income-help">The forecast keeps its saved assumption. The latest imported pattern suggests <strong>${esc(node.suggestion.frequency)} · ${money(node.suggestion.base)}</strong> per occurrence. Review it below; it only changes the forecast when saved.</p><button type="button" id="review-imported-pattern">Review latest pattern</button>`;
      if (income) html += '<input type="hidden" name="sign" value="1">';
      else if (group)
        html += select(
          'sign',
          'Cash direction for group adjustments',
          [
            ['1', 'Money in'],
            ['-1', 'Money out'],
          ],
          own.sign || Math.sign(state.model.forecastValues.get(id).find((v) => v !== 0)) || -1,
        );
      if (id === 'sales:recurring')
        html +=
          input(
            'monthly_base',
            'Baseline recurring income per month (£)',
            own.base ?? R.recurringRunRate(state.actuals),
            'number',
            'min="0" max="1000000000" step="0.01" required',
          ) +
          input(
            'income_base_month',
            'Baseline month',
            (own.anchor || own.growth_anchor || state.actuals.as_of).slice(0, 7),
            'month',
            'required',
          ) +
          '<button type="button" id="use-xero-run-rate">Use current recurring run rate</button><p class="muted income-help">The baseline stays fixed until you edit it. Growth is added once per month; invoice payment dates do not shift money between future months.</p>';
      if (id === 'sales:non_recurring' && !productControlled)
        html +=
          input(
            'units',
            'Business installations per month',
            own.units ?? 10,
            'number',
            'min="0" max="1000000" step="1" required',
          ) +
          input(
            'unit_price',
            'Income per installation (£)',
            own.unit_price ?? 150,
            'number',
            'min="0" max="1000000000" step="0.01" required',
          ) +
          '<p id="installation-total" class="income-help"></p>';
      if (id === 'sales:non_recurring' && productControlled)
        html +=
          '<input type="hidden" name="units" value="' +
          (own.units ?? 10) +
          '"><input type="hidden" name="unit_price" value="' +
          (own.unit_price ?? 150) +
          '">';
      if (productControlled)
        html +=
          '<p class="income-help">Growth, churn and installation income come from the product model. The month exceptions below still apply.</p><button type="button" id="edit-sales-from-rule">Edit product model</button>';
      if (!group)
        html +=
          input(
            'base',
            'Amount per occurrence (£)',
            r.base,
            'number',
            'min="0" max="1000000000" step="0.01" required',
          ) +
          select(
            'sign',
            'Cash direction',
            [
              ['1', 'Money in'],
              ['-1', 'Money out'],
            ],
            r.sign,
          ) +
          input('anchor', 'Regular / first payment date', r.anchor, 'date', 'required') +
          input('end', 'Stop after (optional)', r.end || '', 'date');
      if (!group && own.end)
        html += `<p class="rule-stop-summary">This rule stops on <strong>${dateName(own.end)}</strong>.</p><label class="model-switch"><input type="checkbox" name="remove_end">Allow this rule to continue indefinitely if I clear its stop date</label>`;
      html += select(
        'growth_mode',
        'Growth',
        productControlled
          ? [['product', 'Use product sales and churn']]
          : [
              ['inherit', group ? 'Keep each item’s growth' : 'Use inherited growth'],
              ['static', 'Keep static'],
              ['percent', 'Increase or decrease by a percentage'],
              ['amount', 'Increase by a fixed £ amount each month'],
            ],
        productControlled
          ? 'product'
          : own.increment !== undefined
            ? 'amount'
            : own.growth === undefined
              ? 'inherit'
              : own.growth === 0
                ? 'static'
                : 'percent',
      );
      html +=
        '<div id="growth-fields">' +
        input('growth', 'Growth (%)', r.growth || 0, 'number', 'min="-100" max="1000" step="0.01"') +
        select(
          'growth_period',
          'Growth period',
          [
            ['annual', 'Per year · compounded'],
            ['monthly', 'Per month · compounded'],
          ],
          r.growth_period,
        ) +
        '</div>';
      html +=
        '<div id="increment-fields">' +
        input(
          'increment',
          group ? 'Monthly increase for this whole group (£)' : 'Monthly increase (£)',
          own.increment ?? 0,
          'number',
          'min="-1000000000" max="1000000000" step="0.01"',
        ) +
        (id === 'sales:recurring'
          ? '<input type="hidden" name="growth_anchor" value="' +
            (own.anchor || own.growth_anchor || state.actuals.as_of).slice(0, 7) +
            '">'
          : input(
              'growth_anchor',
              'Baseline month (increase begins next month)',
              (own.growth_anchor || state.actuals.as_of).slice(0, 7),
              'month',
            )) +
        '<p class="muted">This is added cumulatively each month. A group increase is applied once to its total.</p></div>';
      if (!group) {
        const share = r.share || {};
        html +=
          '<div id="share-fields"><h3>Repay a share of sales</h3><p class="muted">The rate is a share of cash sales, not an annual interest rate. Payments stop at the remaining balance.</p>' +
          input(
            'share_balance',
            'Outstanding balance after in-transit payments (£)',
            share.balance,
            'number',
            'min="0" max="1000000000" step="0.01"',
          ) +
          input(
            'share_rate',
            'Share of sales (%)',
            share.rate ?? 3.791,
            'number',
            'min="0" max="100" step="0.001"',
          ) +
          input('share_as_of', 'Statement date', share.as_of || state.actuals.as_of, 'date') +
          select(
            'share_basis',
            'Sales included',
            [...state.model.map.values()]
              .filter(
                (n) => n.kind === 'group' && R.ancestors(n, state.model.map).some((a) => a.id === 'sales'),
              )
              .map((n) => [n.id, pathOf(n)]),
            share.basis || 'sales',
          ) +
          (share.pending?.length
            ? '<p class="muted">Statement collections in transit: ' +
              precise.format(share.pending.reduce((sum, p) => sum + p.amount, 0)) +
              '. Matched against Xero bank movements before forecasting the remaining deductions.</p>'
            : '') +
          '</div>';
        const l = r.loan || {};
        html +=
          '<div id="loan-fields"><h3>Loan terms</h3><p class="muted">Uses Canonical’s shared repayment calculation. Any remaining principal is paid in the final month.</p>' +
          input(
            'loan_balance',
            'Outstanding principal (£)',
            l.balance,
            'number',
            'min="0" max="1000000000" step="0.01"',
          ) +
          input('loan_rate', 'Annual interest (%)', l.rate, 'number', 'min="0" max="100" step="0.01"') +
          input(
            'loan_term',
            'Remaining repayments (months)',
            l.term,
            'number',
            'min="1" max="600" step="1"',
          ) +
          input(
            'loan_payment',
            'Monthly repayment (£); 0 calculates it',
            l.payment ?? 0,
            'number',
            'min="0" max="100000000" step="0.01"',
          ) +
          `<label class="model-switch"><input name="loan_paused" type="checkbox" ${l.suspend_payments ? 'checked' : ''}>No regular company repayments planned; retain the book balance</label>` +
          '</div>';
        if (r.trend_monthly !== null && r.trend_monthly !== undefined)
          html += `<p class="trend-note">Recent cash trend: ${r.trend_monthly > 0 ? '+' : ''}${r.trend_monthly}% per month, comparing the last three full months with the previous three. <button type="button" id="use-trend">Use this trend</button></p>`;
      }
      if (R.ancestors(node, state.model.map).some((a) => a.id === 'cogs'))
        html += `<label class="model-switch"><input name="connection_cost_eligible" type="checkbox" ${R.ruleFor(node, state.model.map, state.plan, state.actuals.as_of).connection_cost_eligible !== false ? 'checked' : ''}>Include in the existing installation-cost allowance</label><p class="muted income-help">Leave this off for fixed transit, rental and supplier contracts. These costs remain payable alongside new connection costs.</p>`;
      html += `<label>Forecast note<textarea name="rule_note" rows="3" maxlength="2000">${esc(own.note || '')}</textarea></label>`;
      if (!group && !income && !['loan', 'sales_share'].includes(r.frequency))
        html += `<details class="dated-uplifts" ${own.uplifts?.length ? 'open' : ''}><summary>Dated percentage changes</summary><p class="muted">A single step from the chosen payment date, after cost reductions. It does not repeat or compound every month. Whole-month overrides still take priority.</p><div id="dated-uplift-rows">${[...(own.uplifts || []), { id: '', name: '', start: '', percent: '', basis_adjustment: 0, note: '' }].map((c) => `<div class="dated-uplift-row" data-uplift-id="${esc(c.id)}">${input('uplift_name', 'Name', c.name, 'text', 'maxlength="140"')}${input('uplift_start', 'From', c.start, 'date')}${input('uplift_percent', 'Change (%)', c.percent, 'number', 'min="-100" max="1000" step="0.01"')}<label>Planning note<textarea name="uplift_note" maxlength="2000" rows="2">${esc(c.note || '')}</textarea></label><details><summary>Protected credit in the baseline</summary>${input('uplift_basis', 'Credit added back for percentage calculation (£)', c.basis_adjustment || 0, 'number', 'min="0" max="1000000000" step="0.01"')}<p class="basis">Use this only when a fixed credit belongs outside the change. The credit itself stays unchanged.</p></details></div>`).join('')}</div></details>`;
      if (!group && !income)
        html += `<details class="dated-reductions" ${own.reductions?.length ? 'open' : ''}><summary>Permanent cost reductions</summary><p class="muted">Reduce this payment from a date, without changing recorded actuals. Reductions are capped at the payment amount.</p><div id="reduction-rows">${[...(own.reductions || []), { start: '', amount: '', note: '' }].map((c) => `<div class="reduction-row">${input('reduction_start', 'From', c.start, 'date')}${input('reduction_amount', 'Reduce by (£)', c.amount, 'number', 'min="0" max="1000000000" step="0.01"')}${input('reduction_note', 'Reason', c.note, 'text', 'maxlength="500"')}</div>`).join('')}</div></details>`;
      const exceptionMonths = Array.from({ length: Math.max(24, state.plan.horizon) }, (_, i) =>
        R.monthAdd(state.actuals.as_of, i),
      );
      const sales = R.ancestors(node, state.model.map).some((n) => n.id === 'sales');
      html +=
        '<section class="month-exceptions"><h3>Month exceptions</h3><p class="muted">' +
        (sales
          ? 'Add an extra receipt for one month, set a whole-month total, exclude the forecast, or pause an increase.'
          : 'Keep the rule, exclude a month, set a whole-month total, or pause an increase.') +
        ' Recorded actuals are preserved.</p><div class="exception-list">' +
        exceptionMonths
          .map((m) => {
            const o = own.overrides?.[m] || {},
              mode = o.exclude
                ? 'exclude'
                : o.amount !== undefined
                  ? 'amount'
                  : o.uplift !== undefined
                    ? 'uplift'
                    : o.skip_growth
                      ? 'skip_growth'
                      : 'rule';
            const options = [
              ['rule', 'Use rule'],
              ['uplift', sales ? 'Add extra income' : 'Add fee / extra payment'],
              ['exclude', 'Exclude forecast'],
              ['amount', 'Set month total'],
              ['skip_growth', 'Skip growth this month'],
            ];
            return (
              '<div class="exception-row"><label>' +
              monthName(m) +
              '<select data-month="' +
              m +
              '">' +
              options
                .map(
                  ([v, label]) =>
                    '<option value="' + v + '" ' + (mode === v ? 'selected' : '') + '>' + label + '</option>',
                )
                .join('') +
              '</select></label><label class="exception-amount" ' +
              (!['amount', 'uplift'].includes(mode) ? 'hidden' : '') +
              '><span>' +
              (mode === 'uplift' ? 'Extra (£)' : 'Total (£)') +
              '</span><input type="number" data-month-amount="' +
              m +
              '" min="0" max="1000000000" step="0.01" value="' +
              (o.amount !== undefined
                ? Math.abs(o.amount)
                : o.uplift !== undefined
                  ? Math.abs(o.uplift)
                  : '') +
              '"></label><label class="exception-note" ' +
              (mode !== 'uplift' ? 'hidden' : '') +
              '>Reason (optional)<input data-month-note="' +
              m +
              '" maxlength="500" value="' +
              esc(o.note || '') +
              '"></label></div>'
            );
          })
          .join('') +
        '</div></section>';
      $('editor-fields').innerHTML = html;
      for (const select of document.querySelectorAll('[data-month]'))
        select.onchange = () => {
          const row = select.closest('.exception-row'),
            wrap = row.querySelector('.exception-amount'),
            extra = select.value === 'uplift';
          wrap.hidden = !['amount', 'uplift'].includes(select.value);
          wrap.querySelector('span').textContent = extra ? 'Extra (£)' : 'Total (£)';
          wrap.querySelector('input').required = !wrap.hidden;
          row.querySelector('.exception-note').hidden = !extra;
        };
      if ($('edit-sales-from-rule'))
        $('edit-sales-from-rule').onclick = () => {
          $('rule-dialog').close();
          openSalesEditor();
        };
      if ($('use-xero-run-rate'))
        $('use-xero-run-rate').onclick = () => {
          const f = $('rule-form').elements;
          f.monthly_base.value = R.recurringRunRate(state.actuals);
          f.income_base_month.value = state.actuals.as_of.slice(0, 7);
          f.growth_anchor.value = state.actuals.as_of.slice(0, 7);
        };
      if ($('installation-total')) {
        const total = () => {
          const f = $('rule-form').elements;
          $('installation-total').textContent =
            'Monthly installation income: ' + money(Number(f.units.value) * Number(f.unit_price.value));
        };
        for (const name of ['units', 'unit_price']) $('rule-form').elements[name].oninput = total;
        total();
      }
      // Show only fields appropriate to the selected rule type while keeping values in the shared form.
      const updateFields = () => {
        const loan = $('rule-form').elements.frequency.value === 'loan',
          share = $('rule-form').elements.frequency.value === 'sales_share';
        $('increment-fields').hidden = $('rule-form').elements.growth_mode.value !== 'amount';
        for (const e of $('increment-fields').querySelectorAll('input'))
          e.required = !$('increment-fields').hidden;
        if ($('share-fields')) {
          $('share-fields').hidden = !share;
          for (const e of $('share-fields').querySelectorAll('input,select')) e.required = share;
        }
        $('growth-fields').hidden = $('rule-form').elements.growth_mode.value !== 'percent';
        if ($('loan-fields')) {
          $('loan-fields').hidden = !loan;
          for (const e of $('loan-fields').querySelectorAll('input'))
            e.required = loan && e.type !== 'checkbox';
        }
      };
      $('rule-form').elements.frequency.addEventListener('change', updateFields);
      $('rule-form').elements.growth_mode.addEventListener('change', updateFields);
      updateFields();
      if ($('review-imported-pattern'))
        $('review-imported-pattern').onclick = () => {
          const f = $('rule-form').elements, suggested = node.suggestion;
          f.frequency.value = suggested.frequency === 'review' ? 'excluded' : suggested.frequency;
          f.base.value = suggested.base;
          f.sign.value = suggested.sign;
          f.anchor.value = suggested.anchor;
          f.growth_mode.value = 'static';
          updateFields();
        };
      if ($('use-trend'))
        $('use-trend').onclick = () => {
          const f = $('rule-form').elements;
          f.growth_mode.value = 'percent';
          f.growth.value = r.trend_monthly;
          f.growth_period.value = 'monthly';
          updateFields();
        };
      if (importTerms && r.frequency !== 'sales_share' && !group) {
        const f = $('rule-form').elements;
        f.frequency.value = 'loan';
        f.sign.value = '-1';
        f.anchor.value = nextDate(r.anchor || state.actuals.as_of, state.actuals.as_of);
        f.loan_balance.value = Math.max(
          0,
          R.adjustedSnapshot(state.actuals, state.plan).loans.find((l) => l.name === node.loan_family)
            ?.balance ?? 0,
        );
        f.loan_payment.value = r.base || 0;
        updateFields();
      }
      $('reset-rule').hidden = !state.plan.rules[id];
      $('rule-dialog').showModal();
    }
    $('rule-form').addEventListener('submit', (event) => {
      event.preventDefault();
      const node = state.model.map.get(editing),
        f = event.target.elements,
        r = {};
      const group = node.kind === 'group';
      if (f.frequency.value !== 'inherit') r.frequency = f.frequency.value;
      if (f.connection_cost_eligible) r.connection_cost_eligible = f.connection_cost_eligible.checked;
      else if (typeof state.plan.rules[editing]?.connection_cost_eligible === 'boolean')
        r.connection_cost_eligible = state.plan.rules[editing].connection_cost_eligible;
      r.sign = Number(f.sign.value);
      if (f.rule_name.value.trim()) r.name = f.rule_name.value.trim();
      if (f.rule_note.value.trim()) r.note = f.rule_note.value.trim();
      if (!group) {
        r.base = Number(f.base.value);
        r.anchor = f.anchor.value;
        if (f.end.value) r.end = f.end.value;
        else if (state.plan.rules[editing]?.end && !f.remove_end?.checked) {
          $('editor-error').textContent =
            'This rule has a stop date. Keep or change it, or explicitly allow it to continue indefinitely.';
          $('editor-error').hidden = false;
          return;
        }
      }
      if (f.growth_mode.value === 'amount') {
        r.increment = Number(f.increment.value);
        r.growth = 0;
        r.growth_anchor = f.growth_anchor.value + '-01';
      } else if (f.growth_mode.value !== 'inherit') {
        r.growth = f.growth_mode.value === 'static' ? 0 : Number(f.growth.value);
        r.growth_period = f.growth_period.value;
      }
      if (f.growth_mode.value === 'product') {
        const old = state.plan.rules[editing] || {};
        for (const key of ['increment', 'growth', 'growth_anchor', 'growth_period'])
          if (old[key] !== undefined) r[key] = old[key];
      }
      if (editing === 'sales:recurring') {
        r.base = Number(f.monthly_base.value);
        r.anchor = f.income_base_month.value + '-01';
        if (r.increment !== undefined) r.growth_anchor = r.anchor;
      }
      if (editing === 'sales:non_recurring') {
        r.units = Number(f.units.value);
        r.unit_price = Number(f.unit_price.value);
      }
      if (r.frequency === 'loan') {
        r.loan = {
          balance: Number(f.loan_balance.value),
          rate: Number(f.loan_rate.value),
          term: Number(f.loan_term.value),
          payment: Number(f.loan_payment.value),
        };
        if (f.loan_paused?.checked) r.loan.suspend_payments = true;
      }
      if (r.frequency === 'sales_share')
        r.share = {
          balance: Number(f.share_balance.value),
          rate: Number(f.share_rate.value),
          basis: f.share_basis.value,
          as_of: f.share_as_of.value,
          pending: state.plan.rules[editing]?.share?.pending || [],
        };
      const overrides = {},
        sign = Number(f.sign.value);
      for (const select of document.querySelectorAll('[data-month]')) {
        const m = select.dataset.month;
        if (select.value === 'exclude') overrides[m] = { exclude: true };
        else if (select.value === 'amount')
          overrides[m] = {
            amount: sign * Number(document.querySelector('[data-month-amount="' + m + '"]').value),
          };
        else if (select.value === 'uplift')
          overrides[m] = {
            uplift: sign * Number(document.querySelector('[data-month-amount="' + m + '"]').value),
          };
        else if (select.value === 'skip_growth') overrides[m] = { skip_growth: true };
        const note = document.querySelector('[data-month-note="' + m + '"]').value.trim();
        if (overrides[m] && note) overrides[m].note = note;
        const previous = state.plan.rules[editing]?.overrides?.[m];
        if (
          previous?.invoice_id &&
          previous.uplift === overrides[m]?.uplift &&
          (previous.note || '') === note
        )
          overrides[m].invoice_id = previous.invoice_id;
      }
      // Keep exceptions beyond the currently displayed editor range.
      for (const [m, o] of Object.entries(state.plan.rules[editing]?.overrides || {}))
        if (!document.querySelector('[data-month="' + m + '"]')) overrides[m] = o;
      if (Object.keys(overrides).length) r.overrides = overrides;
      if (node.evidence_id && r.frequency === 'excluded') delete r.overrides;
      const reductions = [...document.querySelectorAll('.reduction-row')]
        .map((row) => ({
          start: row.querySelector('[name="reduction_start"]').value,
          amount: Number(row.querySelector('[name="reduction_amount"]').value),
          note: row.querySelector('[name="reduction_note"]').value.trim(),
        }))
        .filter((c) => c.start && c.amount > 0);
      if (reductions.length) r.reductions = reductions;
      const upliftRows = document.querySelectorAll('.dated-uplift-row');
      if (upliftRows.length) {
        if (
          [...upliftRows].some(
            (row) =>
              row.querySelector('[name="uplift_start"]').value &&
              (!row.querySelector('[name="uplift_name"]').value.trim() ||
                row.querySelector('[name="uplift_percent"]').value === ''),
          )
        ) {
          $('editor-error').textContent = 'Give each dated change a name and percentage.';
          $('editor-error').hidden = false;
          return;
        }
        const uplifts = [...upliftRows]
          .filter((row) => row.querySelector('[name="uplift_start"]').value)
          .map((row) => {
            const item = {
              id: row.dataset.upliftId || 'uplift:' + crypto.randomUUID(),
              name: row.querySelector('[name="uplift_name"]').value.trim(),
              start: row.querySelector('[name="uplift_start"]').value,
              percent: Number(row.querySelector('[name="uplift_percent"]').value),
              note: row.querySelector('[name="uplift_note"]').value.trim(),
            };
            const basis = Number(row.querySelector('[name="uplift_basis"]').value);
            if (basis) item.basis_adjustment = basis;
            return item;
          });
        if (uplifts.length) r.uplifts = uplifts;
      } else if (state.plan.rules[editing]?.uplifts) r.uplifts = state.plan.rules[editing].uplifts;
      if (state.plan.rules[editing]?.final_bill) r.final_bill = state.plan.rules[editing].final_bill;
      if (typeof state.plan.rules[editing]?.show_zero === 'boolean')
        r.show_zero = state.plan.rules[editing].show_zero;
      const previous = state.plan.rules[editing];
      state.plan.rules[editing] = r;
      try {
        render();
        ruleSaved(editing);
        changed();
        $('rule-dialog').close();
      } catch (error) {
        if (previous) state.plan.rules[editing] = previous;
        else delete state.plan.rules[editing];
        $('editor-error').textContent = error.message;
        $('editor-error').hidden = false;
      }
    });
    $('reset-rule').onclick = () => {
      delete state.plan.rules[editing];
      render();
      changed();
      $('rule-dialog').close();
    };
    $('close-editor').onclick = () => $('rule-dialog').close();
    function openAdd(kind) {
      if (!state.model) return;
      addKind = kind;
      $('add-form').reset();
      $('add-kind').textContent = kind === 'group' ? 'Add group' : 'Add forecast item';
      $('add-title').textContent = kind === 'group' ? 'A place for related items.' : 'Something to plan for.';
      $('add-line-fields').hidden = kind === 'group';
      $('add-form').elements.anchor.required = kind !== 'group';
      $('add-form').elements.anchor.value = nextDate(state.actuals.as_of, state.actuals.as_of);
      $('add-parent').innerHTML = [...state.model.map.values()]
        .filter((n) => n.kind === 'group')
        .map((n) => `<option value="${esc(n.id)}">${esc(pathOf(n))}</option>`)
        .join('');
      $('add-parent').value = 'operating';
      $('add-error').hidden = true;
      $('add-dialog').showModal();
    }
    $('add-annual-event').onclick = () => {
      openAdd('line');
      $('add-parent').value = 'group:sales:annual-events';
      $('add-form').elements.sign.value = '1';
      $('add-form').elements.frequency.value = 'annual';
    };
    $('add-group').onclick = () => openAdd('group');
    $('add-item').onclick = () => openAdd('line');
    $('close-add').onclick = () => $('add-dialog').close();
    $('add-form').addEventListener('submit', (event) => {
      event.preventDefault();
      const f = event.target.elements,
        id = (addKind === 'group' ? 'group:' : 'manual:') + crypto.randomUUID(),
        node = { id, label: f.label.value.trim(), parent: f.parent.value };
      if (addKind === 'group') state.plan.groups.push(node);
      else {
        state.plan.manuals.push(node);
        state.plan.rules[id] = {
          frequency: f.frequency.value,
          base: Number(f.base.value),
          sign: Number(f.sign.value),
          anchor: f.anchor.value,
          growth: 0,
          growth_period: 'annual',
        };
        if (node.parent === 'group:sales:annual-events') {
          node.annual_event = true;
          state.plan.rules[id].note =
            'Annual event receipt. Edit the amount, cash payment date and recurrence here.';
        }
      }
      try {
        state.expanded.add(node.parent);
        render();
        changed();
        $('add-dialog').close();
      } catch (error) {
        state.plan.groups = state.plan.groups.filter((n) => n.id !== id);
        state.plan.manuals = state.plan.manuals.filter((n) => n.id !== id);
        delete state.plan.rules[id];
        $('add-error').textContent = error.message;
        $('add-error').hidden = false;
      }
    });
    // Populate VAT assumptions from the current plan before editing them.
    function openVatEditor() {
      const c = { ...CanonicalVAT.defaults, ...state.plan.vat_model },
        f = $('vat-form').elements;
      for (const k of ['sales_rate', 'supplier_rate', 'frequency', 'lag', 'payment_day', 'quarter_end'])
        f[k].value = c[k];
      f.enabled.checked = c.enabled;
      $('vat-profile-note').textContent =
        'Xero setting: ' +
        (state.actuals.vat?.xero_basis || 'not recorded') +
        ' / ' +
        (state.actuals.vat?.xero_period || 'not recorded') +
        '. The starting cash-payment assumption is monthly, two months after the invoicing month, around the 11th, matching the recent recorded payments. Change this if the payment arrangement changes.';
      const choices = [...state.model.map.values()].filter(
        (n) =>
          n.kind === 'line' &&
          !n.director_commitment_id &&
          !n.known_bill &&
          !n.adjustment_for &&
          !n.forecast_source &&
          R.ancestors(n, state.model.map).some((a) =>
            ['cogs', 'operating', 'capex', 'financing'].includes(a.id),
          ) &&
          state.model.values.get(n.id).some((v) => v),
      );
      $('vat-overrides').innerHTML = choices
        .map(
          (n) =>
            `<label class="vat-treatment-row"><span>${esc(n.label)}<small>${esc(pathOf(n))}</small></span><select data-vat-id="${esc(n.id)}" aria-label="VAT treatment for ${esc(n.label)}"><option value="auto" ${c.input_overrides[n.id] === undefined ? 'selected' : ''}>From Xero / default</option>${[0, 5, 20].map((rate) => `<option value="${rate}" ${c.input_overrides[n.id] === rate ? 'selected' : ''}>${rate === 0 ? 'No recoverable VAT' : rate + '% recoverable'}</option>`).join('')}${![undefined, 0, 5, 20].includes(c.input_overrides[n.id]) ? `<option selected value="${c.input_overrides[n.id]}">${c.input_overrides[n.id]}%</option>` : ''}</select></label>`,
        )
        .join('');
      $('vat-calculation').innerHTML =
        `<div class="table-scroll"><table><thead><tr><th>Cash payment</th><th>Invoice month</th><th>Sales VAT</th><th>Recoverable cost VAT</th><th>Net VAT</th></tr></thead><tbody>${(
          state.model.vatInfo?.details || []
        )
          .filter((d) => state.model.months.includes(d.due.slice(0, 7)))
          .map(
            (d) =>
              `<tr><th>${dateName(d.due)}</th><td>${monthName(d.period)}</td><td>${money(d.output)}</td><td>${money(d.input)}</td><td>${money(d.net)}</td></tr>`,
          )
          .join('')}</tbody></table></div>`;
      $('vat-error').hidden = true;
      $('vat-dialog').showModal();
    }
    $('close-vat').onclick = () => $('vat-dialog').close();
    $('cancel-vat').onclick = () => $('vat-dialog').close();
    $('vat-form').onsubmit = (event) => {
      event.preventDefault();
      const f = event.target.elements,
        previous = state.plan.vat_model,
        c = {
          ...CanonicalVAT.defaults,
          ...previous,
          input_overrides: { ...previous?.input_overrides },
          enabled: f.enabled.checked,
        };
      for (const k of ['sales_rate', 'supplier_rate', 'lag', 'payment_day', 'quarter_end'])
        c[k] = Number(f[k].value);
      c.frequency = f.frequency.value;
      for (const select of $('vat-overrides').querySelectorAll('[data-vat-id]')) {
        if (select.value === 'auto') delete c.input_overrides[select.dataset.vatId];
        else c.input_overrides[select.dataset.vatId] = Number(select.value);
      }
      state.plan.vat_model = c;
      try {
        render();
        changed();
        $('vat-dialog').close();
      } catch (e) {
        state.plan.vat_model = previous;
        $('vat-error').textContent = e.message;
        $('vat-error').hidden = false;
      }
    };
    return { openEditor, openAdd, openVatEditor };
  }
  return { create };
});
