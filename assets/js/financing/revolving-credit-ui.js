/** Revolving facility panel inside the shared borrowing-model form. */
(function (root) {
  'use strict';
  root.CanonicalRevolvingCreditUI = {
    create({ getState, R, $, esc, money, dateName, monthName, saveModel }) {
      const RC = root.CanonicalRevolvingCredit,
        rates = root.CanonicalBorrowingRates,
        dialog = $('financing-model-dialog'),
        form = $('financing-model-form'),
        panel = $('financing-facility-fields');
      panel.innerHTML = `<div class="facility-advance-terms"><label>Repayment / interest model<select name="interest_basis"><option value="balance">Interest only on the drawn balance</option><option value="flat">Amortising advances · flat monthly fee</option></select></label><div id="facility-flat-fields" class="financing-editor-fields"><label>Instalments per advance<input name="advance_term" type="number" min="1" max="60" step="1" required></label><label>Subsequent advances · monthly flat fee (%)<input name="redraw_rate" type="number" min="0" max="100" step="any" required></label><label>Minimum advance (£)<input name="minimum_advance" type="number" min="0.01" max="1000000000" step="0.01" required></label><label>Instalment dates<select name="payment_interval"><option value="30_days">Every 30 days</option><option value="calendar_month">Calendar monthly</option></select></label><label><input name="redraw_capital" type="checkbox">Redraw repaid capital</label><label>When to redraw<select name="redraw_policy"><option value="cash_buffer">Only when forecast cash needs it</option><option value="always">Keep recycling all repaid capital</option></select></label><label>Minimum forecast cash (£)<input name="flat_cash_buffer" type="number" min="0" max="1000000000" step="0.01" required></label><label>Redraw delay (business days)<input name="redraw_delay" type="number" min="0" max="30" step="1" required></label></div></div><div class="facility-rate-presets"><span>Monthly rate presets</span><button type="button" data-facility-rate="1">1%</button><button type="button" data-facility-rate="1.1">1.1%</button><button type="button" data-facility-rate="1.2">1.2%</button></div>
   <p id="facility-maturity" class="sales-model-note"></p>
   <details class="facility-optional"><summary>Interest accrual, reviews and optional fees</summary><div class="financing-editor-fields"><label>Interest accrual<select name="interest_accrual"><option value="monthly_period">Monthly rate, prorated by billing-period days</option><option value="daily_365">Annual nominal equivalent, actual days / 365</option></select></label><label>Review / renewal every … months<input name="review_months" type="number" min="0" max="600" step="1" required></label><label>Fee per renewal (£)<input name="renewal_fee" type="number" min="0" max="1000000000" step="0.01" required></label><label>Fee per drawdown (£)<input name="drawdown_fee" type="number" min="0" max="1000000000" step="0.01" required></label><label>Fee per drawdown (%)<input name="drawdown_percent" type="number" min="0" max="100" step="0.01" required></label><label>Monthly fee on unused credit (%)<input name="unused_rate" type="number" min="0" max="100" step="0.01" required></label></div><p class="sales-model-note">A review interval assumes the facility is renewed for this projection. Zero fees exclude unconfirmed charges; they do not represent a fee-free offer.</p></details>
   <fieldset class="facility-strategy"><legend>Use in the cashflow forecast</legend><label><input type="radio" name="strategy" value="full">Full limit upfront</label><label><input type="radio" name="strategy" value="buffer">Automatic cash buffer</label><label><input type="radio" name="strategy" value="staged">Manual · fixed dates</label></fieldset>
   <div id="facility-policy"><div class="financing-editor-fields"><label>Cash buffer (£)<input name="cash_buffer" type="number" min="0" max="1000000000" step="0.01" required></label><label>Draw / repayment step (£)<input name="step_amount" type="number" min="0.01" max="1000000000" step="0.01" required></label><label>Minimum hold after a draw (months)<input name="min_hold_months" type="number" min="0" max="24" step="1" required></label><label>Check future cash before repaying (months)<input name="repay_lookahead" type="number" min="0" max="24" step="1" required></label></div><p id="facility-policy-hint" class="sales-model-note"></p><p class="sales-model-note">Automatic mode recalculates dates when other models or forecast assumptions change. Uses projected month-end cash. Drawdowns are dated at the start of the month; surplus repayments at its end. Interest and fees are included when working out the amount needed. Editing a generated date or amount switches to a manual schedule.</p></div>
   <div class="loan-schedule-heading"><h3>Drawdowns and repayments</h3><div class="facility-add-actions"><button type="button" data-facility-add="drawdown">Add drawdown</button><button type="button" data-facility-add="repayment">Add repayment</button><button type="button" id="facility-clear-examples" hidden>Clear example top-ups</button></div></div><p class="sales-model-note">Drawdowns increase borrowing; repayments reduce it and free up credit to redraw. Use the actions beside a month’s cash figures to add a movement or pay off its remaining balance. The cash-buffer rule generates these dates. Edit them to use a manual schedule, or add a specific drawdown or repayment. Same-day transactions run in the order listed.</p><p id="facility-schedule-note" class="sales-model-note" role="status"></p>
   <div class="table-scroll facility-transactions"><table><thead><tr><th>Date</th><th>Transaction</th><th>Amount (£)</th><th></th></tr></thead><tbody id="facility-transactions"></tbody></table></div>
   <p id="facility-error" class="error" role="alert" hidden></p><div id="facility-preview"></div>
   <p id="facility-interest-note" class="sales-model-note">Interest is charged only on drawn principal, prorated daily using the actual days in each monthly billing period. Interest and unused-credit fees are paid on the start-date anniversary each month. Accrual uses the selected billing-period or annual/365 basis. EAR quotes are converted to a monthly equivalent; interest uses that equivalent rate on the balance actually drawn. There is no interest compounding. Arrangement fees are paid at the start; drawdown fees when drawn. The remaining capital is paid automatically at maturity. The comparison previews this facility as included, using Xero opening cash and all other selected models. Available credit is shown separately from bank cash.</p>
   <label>Planning assumptions / source<textarea name="note" rows="4" maxlength="2000"></textarea></label>
   `;
      let original = null,
        timer = null,
        active = false;
      const fields = [
        'name',
        'amount',
        'drawdown',
        'term',
        'rate',
        'rate_period',
        'fees',
        'drawdown_fee',
        'drawdown_percent',
        'unused_rate',
        'cash_buffer',
        'step_amount',
        'interest_accrual',
        'review_months',
        'renewal_fee',
        'note',
        'min_hold_months',
        'repay_lookahead',
        'interest_basis',
        'advance_term',
        'redraw_rate',
        'minimum_advance',
        'payment_interval',
        'redraw_delay',
        'redraw_policy',
      ];
      function transactionRow(t) {
        return `<tr data-facility-transaction="${esc(t.id)}"><td><input type="date" data-field="date" value="${esc(t.date)}" aria-label="Transaction date" required></td><td><select data-field="type" aria-label="Transaction type"><option value="drawdown" ${t.type === 'drawdown' ? 'selected' : ''}>Drawdown</option><option value="repayment" ${t.type === 'repayment' ? 'selected' : ''}>Repayment</option></select></td><td><input type="number" data-field="amount" value="${t.amount || ''}" min="0.01" max="1000000000" step="0.01" aria-label="Transaction amount" required></td><td><button type="button" data-remove-facility="${esc(t.id)}" aria-label="Remove transaction">Remove</button></td></tr>`;
      }
      function exampleTopUp(t, c) {
        const match = /^stage-([2-5])$/.exec(t.id);
        return (
          !!match &&
          t.type === 'drawdown' &&
          t.amount === 100000 &&
          t.date === RC.addMonths(c.drawdown, (Number(match[1]) - 1) * 6)
        );
      }
      function updateActions() {
        const c = draft(),
          flat = c.interest_basis === 'flat',
          disabled = c.strategy === 'full';
        $('facility-flat-fields').hidden = !flat;
        for (const el of $('facility-flat-fields').querySelectorAll('input,select'))
          el.disabled = !flat;
        for (const name of [
          'redraw_rate',
          'redraw_capital',
          'minimum_advance',
          'redraw_delay',
          'redraw_policy',
          'flat_cash_buffer',
        ]) {
          form.elements[name].disabled = !flat;
          form.elements[name].closest('label').hidden = !flat;
        }
        form.elements.flat_cash_buffer.closest('label').hidden =
          !flat || c.redraw_policy !== 'cash_buffer';
        form.querySelector('[name="strategy"][value="buffer"]').disabled = flat;
        form.elements.rate_period.querySelector('[value="effective_annual"]').disabled = flat;
        $('borrowing-term-label').textContent = flat
          ? 'Redraw horizon (months) · assumption'
          : 'Facility term (months) · awaiting confirmation';
        for (const name of ['interest_accrual', 'unused_rate']) form.elements[name].disabled = flat;
        form.querySelector('.facility-rate-presets').hidden = flat;
        $('facility-interest-note').textContent = flat
          ? 'Each advance has its own instalments and monthly flat fee on its original amount. Redraws assume lender approval, available credit and the stated notice period. Redraw fees are monthly, separate from any one-off drawdown fee. The redraw horizon is a planning assumption; after it, outstanding advances run off on their own schedules. Actual Funding Request payment dates and the advance term still need confirmation.'
          : 'Interest is charged on drawn principal using the selected accrual basis. Capital is paid at facility maturity; interest and fees do not create additional principal.';
        for (const el of form.querySelectorAll(
          '[data-facility-add],#facility-transactions input,#facility-transactions select,#facility-transactions button,#facility-clear-examples',
        ))
          el.disabled = disabled;
        $('facility-clear-examples').hidden =
          c.strategy !== 'staged' || !c.transactions.some((t) => exampleTopUp(t, c));
        $('facility-policy').hidden = c.strategy !== 'buffer';
        for (const name of ['cash_buffer', 'step_amount', 'min_hold_months', 'repay_lookahead'])
          form.elements[name].disabled = c.strategy !== 'buffer';
        $('facility-policy-hint').textContent =
          'Top up in ' +
          money(c.step_amount) +
          ' blocks if cash falls below ' +
          money(c.cash_buffer) +
          '. Repay when cash reaches ' +
          money(c.cash_buffer + c.step_amount) +
          ', leaving at least ' +
          money(c.cash_buffer) +
          '. Drawn capital is held at least ' +
          c.min_hold_months +
          ' months; repayments also check the following ' +
          c.repay_lookahead +
          ' months of cash.';
      }
      // Read the proposed terms and movement dates without changing the saved financing model.
      function draft() {
        const next = { ...original };
        for (const key of fields)
          next[key] = [
            'name',
            'drawdown',
            'rate_period',
            'interest_accrual',
            'note',
            'interest_basis',
            'payment_interval',
            'redraw_policy',
          ].includes(key)
            ? form.elements[key].value
            : Number(form.elements[key].value);
        next.name = next.name.trim();
        next.enabled = form.elements.enabled.checked;
        next.redraw_capital = form.elements.redraw_capital.checked;
        if (next.interest_basis === 'flat')
          next.cash_buffer = Number(form.elements.flat_cash_buffer.value);
        next.strategy = form.elements.strategy.value;
        next.transactions = [...$('facility-transactions').querySelectorAll('tr')].map((row) => ({
          id: row.dataset.facilityTransaction,
          date: row.querySelector('[data-field="date"]').value,
          type: row.querySelector('[data-field="type"]').value,
          amount: Number(row.querySelector('[data-field="amount"]').value),
        }));
        if (next.strategy === 'buffer') next.transactions = [];
        return next;
      }
      function previewAdvances(c, host, monthlyOpen) {
        const state = getState(),
          initial = RC.calculate({ ...c, redraw_capital: false });
        const baselineEnd = RC.addMonths(c.drawdown, c.term + c.advance_term),
          baselineCount =
            (Number(baselineEnd.slice(0, 4)) - Number(state.actuals.as_of.slice(0, 4))) * 12 +
            Number(baselineEnd.slice(5, 7)) -
            Number(state.actuals.as_of.slice(5, 7)) +
            1;
        const baseline =
          c.redraw_capital && c.redraw_policy === 'cash_buffer'
            ? R.forecast(
                state.actuals,
                {
                  ...state.plan,
                  financing_models: state.plan.financing_models.filter((m) => m.id !== c.id),
                },
                { start: state.actuals.as_of.slice(0, 7), horizon: baselineCount },
              )
            : null;
        const selected = RC.calculate(c, c.strategy, baseline);
        const current = state.actuals.as_of.slice(0, 7),
          end = selected.maturity;
        const count =
          (Number(end.slice(0, 4)) - Number(current.slice(0, 4))) * 12 +
          Number(end.slice(5, 7)) -
          Number(current.slice(5, 7)) +
          1;
        const projection = R.forecast(
          state.actuals,
          {
            ...state.plan,
            financing_models: state.plan.financing_models.map((m) =>
              m.id === c.id ? { ...c, enabled: true } : m,
            ),
          },
          { start: current, horizon: count },
        );
        const bank = new Map(projection.months.map((m, i) => [m, projection.closing[i]]));
        $('facility-maturity').textContent =
          c.advance_term +
          ' instalments per advance · ' +
          (c.payment_interval === '30_days' ? 'every 30 days' : 'calendar monthly') +
          '. Redraws stop in this scenario on ' +
          dateName(selected.redraw_until) +
          '; remaining advances run off by ' +
          dateName(end) +
          '. The facility itself is open-ended, subject to cancellation.';
        const metrics = [
          ['Interest / monthly fees', 'total_interest'],
          ['One-off fees', 'total_fees'],
          ['Combined finance cost', 'total_cost'],
          ['Total drawn, including recycled capital', 'total_drawn'],
          ['Peak drawn balance', 'peak_balance'],
        ];
        const first = initial.advances[0];
        host.innerHTML = `<h3>Advance repayments and redraws</h3><p class="sales-model-note">${first ? money(first.original) + ' initially: ' + money(first.monthly_capital + first.monthly_fee) + ' per instalment, including ' + money(first.monthly_fee) + ' flat monthly fee. ' : ''}The final principal instalment adjusts for penny rounding. Subsequent advances use ${esc(c.redraw_rate)}% monthly on their original amount. Redraws require approval and are not guaranteed.</p><div class="table-scroll"><table class="facility-comparison"><thead><tr><th>Through final repayment</th><th>Without automatic redraws</th><th>Selected redraw policy</th></tr></thead><tbody>${metrics.map(([label, key]) => `<tr><th>${esc(label)}</th><td>${money(initial[key])}</td><td>${money(selected[key])}</td></tr>`).join('')}</tbody></table></div>${c.evidence_id ? `<p><a href="?api=loan-document&amp;agreement=${encodeURIComponent(c.evidence_id)}&amp;document=agreement" target="_blank" rel="noopener">Read the facility agreement</a></p>` : ''}<details><summary>Individual advances · ${selected.advances.length}</summary><div class="table-scroll"><table><thead><tr><th>Drawn</th><th>Original amount</th><th>Capital per instalment</th><th>Monthly flat fee</th><th>Last instalment</th></tr></thead><tbody>${selected.advances.map((a) => `<tr><th>${dateName(a.date)}</th><td>${money(a.original)}</td><td>${money(a.monthly_capital)}</td><td>${money(a.monthly_fee)}</td><td>${dateName(a.final_payment)}</td></tr>`).join('')}</tbody></table></div></details><details class="facility-monthly" ${monthlyOpen ? 'open' : ''}><summary>Monthly cash and credit</summary><div class="table-scroll"><table><thead><tr><th>Month</th><th>Bank cash</th><th>Drawn balance</th><th>Unused credit</th><th>Flat fees</th><th>Drawdowns</th><th>Capital repaid</th></tr></thead><tbody>${selected.schedule.map((p) => `<tr><th>${monthName(p.month)}</th><td>${money(bank.get(p.month) || 0)}</td><td>${money(p.balance)}</td><td>${money(p.unused)}</td><td>${money(p.interest)}</td><td>${money(p.drawdowns)}</td><td>${money(p.principal)}</td></tr>`).join('')}</tbody></table></div></details><details><summary>Dated payments and redraws</summary><div class="table-scroll"><table><thead><tr><th>Date</th><th>Movement</th><th>Cash</th></tr></thead><tbody>${selected.cash.map((t) => `<tr><th>${dateName(t.date)}</th><td>${esc(t.label)}</td><td>${money(t.amount)}</td></tr>`).join('')}</tbody></table></div></details>`;
        $('facility-monthly-preview').replaceChildren(host.querySelector('.facility-monthly'));
        if (selected.policy?.issues?.length)
          host.insertAdjacentHTML(
            'beforeend',
            `<p class="sales-model-note">The £${c.cash_buffer.toLocaleString('en-GB')} cash buffer cannot be met in ${selected.policy.issues.length} months: first ${monthName(selected.policy.issues[0].month)} (${money(selected.policy.issues[0].cash)}). Juice can only redraw capital already repaid, subject to the limit and notice period.</p>`,
          );
        $('facility-error').hidden = true;
      }
      function preview() {
        clearTimeout(timer);
        capGeneratedRepayments();
        updateActions();
        const host = $('facility-preview'),
          monthlyOpen =
            $('facility-monthly-preview').querySelector('.facility-monthly')?.open ?? true;
        try {
          const c = draft();
          RC.validate(c);
          if (c.interest_basis === 'flat') {
            previewAdvances(c, host, monthlyOpen);
            return;
          }
          const state = getState(),
            end = RC.addMonths(c.drawdown, c.term),
            current = state.actuals.as_of.slice(0, 7),
            count =
              (Number(end.slice(0, 4)) - Number(current.slice(0, 4))) * 12 +
              Number(end.slice(5, 7)) -
              Number(current.slice(5, 7)) +
              1,
            mode = c.strategy === 'buffer' ? 'buffer' : 'staged';
          $('facility-maturity').textContent =
            c.term +
            ' months · capital due ' +
            dateName(end) +
            '. ' +
            'Term is a planning assumption pending lender confirmation.';
          const forecasts = {};
          for (const strategy of ['full', mode])
            forecasts[strategy] = R.forecast(
              state.actuals,
              {
                ...state.plan,
                financing_models: state.plan.financing_models.map((m) =>
                  m.id === c.id ? { ...c, strategy, enabled: true } : m,
                ),
              },
              { start: current, horizon: count },
            );
          for (const result of Object.values(forecasts)) {
            const info = result.financingModels.find((m) => m.id === c.id);
            if (info.error) throw Error(info.error);
          }
          const comparison = {
            full: forecasts.full.financingModels.find((m) => m.id === c.id).facility,
            staged: forecasts[mode].financingModels.find((m) => m.id === c.id).facility,
          };
          if (c.strategy === 'buffer') {
            $('facility-transactions').innerHTML = comparison.staged.generated_transactions
              .map(transactionRow)
              .join('');
            c.transactions = comparison.staged.generated_transactions;
            updateActions();
          }
          const metrics = [
            ['Total interest', 'total_interest'],
            ['Total fees', 'total_fees'],
            ['Combined cost', 'total_cost'],
            ['Capital due · ' + dateName(end), 'capital_due'],
            ['Peak drawn balance', 'peak_balance'],
            ['Total drawn over term', 'total_drawn'],
          ];
          const selected = c.strategy === 'full' ? comparison.full : comparison.staged,
            cash = new Map(
              forecasts[c.strategy].months.map((month, i) => [
                month,
                forecasts[c.strategy].closing[i],
              ]),
            );
          host.innerHTML = `<h3>Full versus staged</h3><p class="sales-model-note">Full: the entire limit on the start date, with capital repaid at maturity. ${mode === 'buffer' ? 'Cash buffer: generated drawdowns and surplus repayments using your buffer and step.' : 'Manual: the dated transactions above.'} Any remaining capital is repaid at maturity. Both use the same rates and fees.</p><div class="table-scroll"><table class="facility-comparison"><thead><tr><th>Over the ${c.term}-month term</th><th>Full upfront</th><th>${mode === 'buffer' ? 'Cash buffer' : 'Manual schedule'}</th></tr></thead><tbody>${metrics.map(([label, key]) => `<tr><th>${esc(label)}</th><td>${money(comparison.full[key])}</td><td>${money(comparison.staged[key])}</td></tr>`).join('')}</tbody></table></div><p class="facility-saving">${mode === 'buffer' ? 'Cash-buffer' : 'Manual'} combined cost ${comparison.staged.total_cost <= comparison.full.total_cost ? 'saves ' + money(comparison.full.total_cost - comparison.staged.total_cost) : 'adds ' + money(comparison.staged.total_cost - comparison.full.total_cost)} over the term.</p><details class="facility-monthly" ${monthlyOpen ? 'open' : ''}><summary>Monthly cash and credit · ${c.strategy === 'full' ? 'full upfront' : c.strategy === 'buffer' ? 'cash buffer' : 'manual'} scenario</summary><div class="table-scroll loan-schedule-scroll"><table><thead><tr><th>Month</th><th>Adjust borrowing</th><th>Bank cash</th><th>Drawn balance</th><th>Unused credit</th><th>Interest paid</th><th>Fees paid</th><th>Drawdowns</th><th>Capital repaid</th></tr></thead><tbody>${selected.schedule
            .map((p) => {
              const next = RC.addMonths(p.month + '-01', 1),
                last = new Date(Date.parse(next) - 86400000).toISOString().slice(0, 10),
                repayDate = last < end ? last : end,
                drawDate = p.month + '-01' < c.drawdown ? c.drawdown : p.month + '-01',
                balance =
                  Math.round(
                    c.transactions
                      .filter((t) => t.date <= repayDate)
                      .reduce((sum, t) => sum + (t.type === 'drawdown' ? t.amount : -t.amount), 0) *
                      100,
                  ) / 100,
                editable = c.strategy !== 'full';
              return `<tr><th>${monthName(p.month)}</th><td><div class="facility-month-actions"><button type="button" data-facility-month-action="drawdown" data-date="${drawDate}" ${!editable || drawDate >= end ? 'disabled' : ''} aria-label="Add drawdown in ${monthName(p.month)}">Draw</button><button type="button" data-facility-month-action="repayment" data-date="${repayDate}" ${!editable || balance <= 0 ? 'disabled' : ''} aria-label="Add repayment in ${monthName(p.month)}">Repay</button><button type="button" data-facility-month-action="payoff" data-date="${repayDate}" data-amount="${balance}" ${!editable || balance <= 0 ? 'disabled' : ''} aria-label="Pay off balance in ${monthName(p.month)}">Pay off</button></div></td><td class="${cash.get(p.month) < 0 ? 'negative' : ''}">${money(cash.get(p.month) ?? 0)}</td><td>${money(p.balance)}</td><td>${money(p.unused)}</td><td>${money(p.interest)}</td><td>${money(p.fees)}</td><td>${money(p.drawdowns)}</td><td>${money(p.principal)}</td></tr>`;
            })
            .join('')}</tbody></table></div></details>`;
          $('facility-monthly-preview').replaceChildren(host.querySelector('.facility-monthly'));
          const gaps = selected.policy?.issues || [];
          if (gaps.length)
            host.insertAdjacentHTML(
              'beforeend',
              `<p class="sales-model-note">Cash is below the buffer in ${gaps.length} ${gaps.length === 1 ? 'month' : 'months'}: first ${monthName(gaps[0].month)} (${money(gaps[0].cash)}). ${esc(gaps[0].reason)}. The schedule keeps the credit limit and the capital repayment at maturity.</p>`,
            );
          $('facility-error').hidden = true;
        } catch (e) {
          host.innerHTML = '';
          $('facility-monthly-preview').innerHTML = '';
          $('facility-error').textContent = e.message;
          $('facility-error').hidden = false;
        }
      }
      function open(id) {
        const c = getState().plan.financing_models.find((m) => m.id === id);
        if (!c) return;
        active = true;
        original = structuredClone(c);
        for (const key of fields)
          form.elements[key].value =
            c[key] ??
            {
              interest_basis: 'balance',
              redraw_policy: 'always',
              advance_term: 12,
              redraw_rate: rates.monthly(c),
              minimum_advance: Math.min(5000, c.amount),
              payment_interval: 'calendar_month',
              redraw_delay: 3,
            }[key] ??
            (key === 'rate_period'
              ? rates.period(c)
              : key === 'interest_accrual'
                ? 'monthly_period'
                : ['review_months', 'renewal_fee', 'min_hold_months', 'repay_lookahead'].includes(
                      key,
                    )
                  ? 0
                  : key === 'cash_buffer'
                    ? 50000
                    : key === 'step_amount'
                      ? Math.min(100000, c.amount)
                      : '');
        form.elements.enabled.checked = c.enabled;
        form.elements.redraw_capital.checked = c.redraw_capital || false;
        form.elements.flat_cash_buffer.value = c.cash_buffer ?? 10000;
        form.elements.strategy.value = c.strategy;
        $('facility-transactions').innerHTML = c.transactions.map(transactionRow).join('');
        $('facility-schedule-note').textContent = '';
        dialog.showModal();
        preview();
      }
      function manualEdits(target = null) {
        if (form.elements.strategy.value === 'buffer') {
          form.elements.strategy.value = 'staged';
          $('facility-schedule-note').textContent =
            'Switched to manual dates. The cash-buffer rule will not overwrite these edits.';
        }
        const row = target?.closest('[data-facility-transaction]');
        if (row?.dataset.facilityTransaction.startsWith('buffer-'))
          row.dataset.facilityTransaction = 'txn-' + crypto.randomUUID();
      }
      // An extra manual repayment may clear principal before the generated sweep.
      // Cap those derived sweeps, while retaining amounts the user entered directly.
      function capGeneratedRepayments() {
        if (form.elements.strategy.value !== 'staged') return;
        let balance = 0;
        const rows = [...$('facility-transactions').children]
          .map((row, order) => ({
            row,
            order,
            date: row.querySelector('[data-field="date"]').value,
          }))
          .sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
        for (const { row } of rows) {
          const type = row.querySelector('[data-field="type"]').value,
            input = row.querySelector('[data-field="amount"]');
          let amount = Math.round(Number(input.value) * 100);
          if (
            type === 'repayment' &&
            row.dataset.facilityTransaction.startsWith('buffer-') &&
            amount > Math.max(0, balance)
          ) {
            amount = Math.max(0, balance);
            if (!amount) {
              row.remove();
              continue;
            }
            input.value = amount / 100;
          }
          balance += amount * (type === 'drawdown' ? 1 : -1);
        }
      }
      function addMovement(type, date, amount = 0) {
        manualEdits();
        const c = draft(),
          rows = $('facility-transactions');
        if (c.strategy !== 'staged' || c.transactions.length >= 200) return;
        const movement = { id: 'txn-' + crypto.randomUUID(), date, type, amount };
        rows.innerHTML = [...c.transactions, movement]
          .map((t, order) => ({ ...t, order }))
          .sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order)
          .map(transactionRow)
          .join('');
        const row = [...rows.children].find((el) => el.dataset.facilityTransaction === movement.id);
        row.querySelector('[data-field="amount"]').focus();
        $('facility-schedule-note').textContent =
          (type === 'drawdown' ? 'Drawdown' : 'Repayment') +
          ' added for ' +
          dateName(date) +
          '. ' +
          (amount
            ? 'Review the amount and the updated cash figures, then save.'
            : 'Enter its amount, then save the revised schedule.');
        if (amount) preview();
        else updateActions();
      }
      form.addEventListener('input', (event) => {
        if (!active) return;
        if (event.target.closest('#facility-transactions')) manualEdits(event.target);
        clearTimeout(timer);
        timer = setTimeout(preview, 200);
      });
      form.addEventListener('change', (event) => {
        if (!active) return;
        if (event.target.closest('#facility-transactions')) manualEdits(event.target);
        if (event.target.name === 'interest_basis') {
          if (event.target.value === 'flat') {
            if (form.elements.strategy.value === 'buffer') form.elements.strategy.value = 'full';
            if (form.elements.rate_period.value === 'effective_annual') {
              form.elements.rate.value = rates.convert(
                Number(form.elements.rate.value),
                'effective_annual',
                'monthly',
              );
              form.elements.rate_period.value = 'monthly';
            }
          }
          form.elements.rate.dispatchEvent(new Event('input', { bubbles: true }));
        }
        preview();
      });
      form.addEventListener('click', (event) => {
        if (!active) return;
        const rate = event.target.closest('[data-facility-rate]');
        if (rate) {
          form.elements.rate_period.value = 'monthly';
          form.elements.rate_period.dispatchEvent(new Event('change', { bubbles: true }));
          form.elements.rate.value = rate.dataset.facilityRate;
          form.elements.rate.dispatchEvent(new Event('input', { bubbles: true }));
          preview();
          return;
        }
        const remove = event.target.closest('[data-remove-facility]');
        if (remove) {
          manualEdits();
          remove.closest('tr').remove();
          preview();
          return;
        }
        const add = event.target.closest('[data-facility-add]');
        if (add) {
          addMovement(add.dataset.facilityAdd, form.elements.drawdown.value);
          return;
        }
        const monthly = event.target.closest('[data-facility-month-action]');
        if (monthly) {
          const payoff = monthly.dataset.facilityMonthAction === 'payoff';
          addMovement(
            payoff ? 'repayment' : monthly.dataset.facilityMonthAction,
            monthly.dataset.date,
            payoff ? Number(monthly.dataset.amount) : 0,
          );
          return;
        }
        if (event.target.closest('#facility-clear-examples')) {
          const c = draft(),
            keep = c.transactions.filter((t) => !exampleTopUp(t, c));
          $('facility-transactions').innerHTML = keep.map(transactionRow).join('');
          $('facility-schedule-note').textContent =
            'Removed ' +
            (c.transactions.length - keep.length) +
            ' illustrative top-ups from this draft. Add the draws and repayments you expect, then save.';
          preview();
        }
      });
      function save() {
        try {
          const c = draft();
          if (!c.name) throw Error('Give the model a name.');
          RC.validate(c);
          saveModel(c);
          dialog.close();
        } catch (e) {
          $('facility-error').textContent = e.message;
          $('facility-error').hidden = false;
        }
      }
      dialog.addEventListener('close', () => {
        active = false;
        clearTimeout(timer);
      });
      function offerRow(c, info) {
        return `<tr><th>${esc(c.name)}<small>Revolving facility · ${c.strategy === 'full' ? 'full upfront' : c.strategy === 'buffer' ? 'cash buffer' : 'manual'}${info?.error ? ' · ' + esc(info.error) : info?.effective ? ' · included' : ' · switched off'}</small></th><td>${money(c.amount)}<small>Credit limit</small></td><td>${c.interest_basis === 'flat' ? 'Capital + flat fee' : 'Interest only'}<small>${info?.pending_preview ? 'Open editor to compare' : money(info?.facility?.total_interest || 0) + ' over term'}</small></td><td>${esc(rates.label(c))}<small>${c.interest_basis === 'flat' ? c.advance_term + ' instalments per advance' : c.term + ' months · assumed'}</small></td><td>${dateName(c.drawdown)}</td><td>${dateName(c.interest_basis === 'flat' && c.payment_interval === '30_days' ? CanonicalCashTiming.add(c.drawdown, 30) : RC.addMonths(c.drawdown, 1))}</td><td><label class="model-switch"><input type="checkbox" data-toggle-financing="${esc(c.id)}" ${c.enabled ? 'checked' : ''} aria-label="Include ${esc(c.name)} borrowing model"></label></td><td><div class="loan-row-actions"><button type="button" data-financing-model="${esc(c.id)}">Edit &amp; compare</button></div></td></tr>`;
      }
      return {
        open,
        offerRow,
        save,
        deactivate: () => {
          active = false;
          clearTimeout(timer);
        },
      };
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
