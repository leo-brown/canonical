/** Pipe pricing edits are assumptions only; this form never contacts the lender. */
(function (root) {
  'use strict';
  root.CanonicalPipeAdvanceUI = {
    create({ getState, R, $, esc, money, precise, dateName, save }) {
      const f = $('pipe-form');
      let editing = null,
        base = null,
        eligible = null,
        until = '', autoKey = '', autoResult = null, previewTimer = null;
      const fields = [
        'name',
        'amount',
        'drawdown',
        'refinance',
        'fee_percent',
        'maximum_advance',
        'maximum_sales_percent',
        'existing_balance',
        'existing_sales_percent',
        'quoted_at',
      ];
      function draft() {
        const original = getState().plan.financing_models.find((c) => c.id === editing),
          c = { ...original };
        for (const k of fields)
          c[k] = ['name', 'drawdown', 'refinance', 'quoted_at'].includes(k)
            ? f.elements[k].value
            : Number(f.elements[k].value);
        c.enabled = f.elements.enabled.checked;
        if (original.drawdowns) {
          c.strategy = f.elements.strategy.value;
          for (const k of ['cash_buffer', 'cover_months', 'monthly_offer', 'offer_day']) c[k] = Number(f.elements[k].value);
          c.drawdowns = [...$('pipe-drawdowns').querySelectorAll('[data-pipe-draw]')].map((row) => ({
            id: row.dataset.pipeDraw,
            date: row.querySelector('[data-pipe-draw-date]').value,
            amount: Number(row.querySelector('[data-pipe-draw-amount]').value),
          }));
          if (c.strategy !== 'buffer') {
            c.amount = c.drawdowns.reduce((sum, d) => sum + d.amount, 0);
            c.drawdown = c.drawdowns.map((d) => d.date).sort()[0] || '';
          }
          c.refinance = 'additional';
        }
        return c;
      }
      function projection(c) {
        const s = getState(),
          need = R.monthAdd(c.drawdowns ? c.drawdowns.map((d) => d.date).sort().at(-1) : c.drawdown, 24);
        if (base && until >= need) return;
        const count = Math.min(
          120,
          (Number(need.slice(0, 4)) - Number(s.actuals.as_of.slice(0, 4))) * 12 +
            Number(need.slice(5, 7)) -
            Number(s.actuals.as_of.slice(5, 7)) +
            1,
        );
        base = R.forecast(
          s.actuals,
          { ...s.plan, financing_models: s.plan.financing_models.filter((c) => c.type !== 'sales_advance') },
          { start: s.actuals.as_of.slice(0, 7), horizon: Math.max(24, count) },
        );
        until = base.months.at(-1);
        const future = new Map(
          [...base.forecastValues].map(([id, values]) => [id, values.map((n) => Math.round(n * 100))]),
        );
        eligible = CanonicalPipeAdvance.receipts(
          base.futureMonths,
          base.map,
          future,
          base.receiptParts,
          c.basis,
          s.actuals.as_of,
          {
            ancestors: R.ancestors,
            dayInMonth: R.dayInMonth,
            fitReceiptParts: CanonicalSalesReceipts.fitReceiptParts,
          },
        );
      }
      function policyFields() {
        const staged = !!getState().plan.financing_models.find((c) => c.id === editing)?.drawdowns,
          auto = staged && f.elements.strategy.value === 'buffer';
        for (const el of f.querySelectorAll('[data-pipe-auto]')) el.hidden = !auto;
        for (const k of ['cash_buffer', 'cover_months', 'monthly_offer', 'offer_day']) f.elements[k].disabled = !auto;
        $('pipe-manual-fields').hidden = auto;
        for (const el of $('pipe-manual-fields').querySelectorAll('input,button')) el.disabled = auto;
        $('pipe-single-date').hidden = staged && !auto;
        f.elements.drawdown.disabled = staged && !auto;
        if (auto) f.elements.drawdown.min = f.elements.quoted_at.value;
      }
      function preview() {
        clearTimeout(previewTimer);
        policyFields();
        try {
          const c = draft();
          CanonicalPipeAdvance.validate(c);
          const s = getState();
          let p;
          if (c.strategy === 'buffer') {
            const key = JSON.stringify(c);
            if (key !== autoKey) {
              const plan = {...s.plan, financing_models: s.plan.financing_models.map((m) => m.id === c.id ? {...c, enabled: true} : m.type === 'sales_advance' ? {...m, enabled: false} : m)},
                result = R.forecast(s.actuals, plan, {start: s.actuals.as_of.slice(0, 7), horizon: c.cover_months});
              autoResult = result.financingModels.find((m) => m.id === c.id)?.pipe;
              if (!autoResult) throw Error('Automatic funding preview is unavailable.');
              autoKey = key;
            }
            p = autoResult;
          } else {
            projection(c);
            p = CanonicalPipeAdvance.calculate(
              c,
              base.futureMonths,
              eligible,
              s.actuals.as_of,
              base.shareInfo.get(c.existing_id),
              base.resolved.get(c.existing_id),
              base.map.get(c.existing_id)?.cash_events || [],
            );
          }
          const tiles = [
            ['Net bank cash' + (c.drawdowns ? ' · all advances' : ''), precise.format(p.net)],
            [c.drawdowns ? 'Staged advances' : 'Gross advance', c.drawdowns ? String(p.drawdowns.length) : precise.format(p.gross)],
            ['Fixed fee' + (c.drawdowns ? ' · all advances' : ''), precise.format(p.fee)],
            ['Total to repay', precise.format(p.total)],
            [c.drawdowns ? 'Peak recurring DD deduction' : 'Daily recurring DD deduction', p.sales_percent + '%'],
            ['Projected payoff', p.payoff ? dateName(p.payoff) : 'Beyond this projection'],
          ];
          $('pipe-quote').innerHTML =
            tiles.map(([k, v]) => `<div><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join('') +
            `<p class="sales-model-note">${p.refinance ? `${precise.format(p.rollover)} of the old advance is refinanced internally; its future collections stop on funding.` : 'The existing advance keeps its separate repayment schedule.'} ${p.book_residual > 50 ? `${precise.format(p.book_residual)} of Xero book balance remains for reconciliation.` : ''}</p><details><summary>Projected repayments</summary><div class="table-scroll"><table><thead><tr><th>Month</th><th>Repayment</th><th>Fixed fee portion</th><th>Still to repay</th></tr></thead><tbody>${p.schedule
              .filter((row) => row.payment > 0)
              .map(
                (row) =>
                  `<tr><th>${esc(row.month)}</th><td>${precise.format(row.payment)}</td><td>${precise.format(row.interest)}</td><td>${precise.format(row.balance)}</td></tr>`,
              )
              .join(
                '',
              )}</tbody></table></div><p class="sales-model-note">Timing uses the same dated recurring receipts as the ledger. Daily sales are grouped by forecast collection date; future collection timings remain estimates. The fixed fee is allocated proportionately across repayments for profit modelling, with no extra fee cash payment.</p></details>`;
          if (p.policy) {
            $('pipe-quote').insertAdjacentHTML('afterbegin', `<p class="sales-model-note"><strong>Repeat funding assumption.</strong> Similar offers on day ${p.policy.offer_day} each month; up to ${precise.format(p.policy.monthly_offer)} new cash per offer. Peak new borrowing including fees: <strong>${precise.format(p.policy.peak_balance)}</strong>. All existing advances remain separate. Future offers and the accumulated repayment share require lender agreement.</p>`);
            $('pipe-quote').insertAdjacentHTML('beforeend', `<details><summary>Month-end cash after Pipe</summary><div class="table-scroll"><table><thead><tr><th>Month</th><th>Closing cash</th></tr></thead><tbody>${p.coverage.filter((r) => r.month >= p.policy.start && r.month <= p.policy.end).map((r) => `<tr><th>${esc(r.month)}</th><td>${precise.format(r.cash)}</td></tr>`).join('')}</tbody></table></div></details>`);
          }
          if (p.drawdowns) {
            for (const row of $('pipe-drawdowns').querySelectorAll('[data-pipe-draw]')) {
              const draw = p.drawdowns.find((d) => d.id === row.dataset.pipeDraw);
              row.querySelector('[data-pipe-draw-fee]').textContent = draw ? precise.format(draw.fee) : '—';
            }
            $('pipe-quote').insertAdjacentHTML('beforeend', `<details><summary>Each advance and its projected payoff</summary><div class="table-scroll"><table><thead><tr><th>Funding date</th><th>Net cash</th><th>Fixed fee</th><th>Recurring DD</th><th>Projected payoff</th></tr></thead><tbody>${p.drawdowns.map((d) => `<tr><th>${esc(dateName(d.date))}</th><td>${precise.format(d.net)}</td><td>${precise.format(d.fee)}</td><td>${d.sales_percent}%</td><td>${d.payoff ? esc(dateName(d.payoff)) : 'Beyond projection'}</td></tr>`).join('')}</tbody></table></div></details>`);
          }
          $('pipe-error').hidden = true;
          return c;
        } catch (e) {
          $('pipe-error').textContent = e.message;
          $('pipe-error').hidden = false;
          return null;
        }
      }
      function drawdownRow(d) {
        return `<tr data-pipe-draw="${esc(d.id)}"><td><input type="date" data-pipe-draw-date value="${esc(d.date)}" required aria-label="Staged funding date"></td><td><input type="number" data-pipe-draw-amount value="${d.amount}" min="25000" step="25000" max="1000000000" required aria-label="Staged net advance (£)"></td><td data-pipe-draw-fee>—</td><td><button type="button" data-remove-pipe-draw aria-label="Remove this drawdown">Remove</button></td></tr>`;
      }
      $('pipe-add-drawdown').onclick = () => {
        const rows = [...$('pipe-drawdowns').querySelectorAll('[data-pipe-draw]')];
        if (rows.length >= 60) return;
        const last = rows.at(-1)?.querySelector('[data-pipe-draw-date]').value || f.elements.drawdown.value;
        $('pipe-drawdowns').insertAdjacentHTML('beforeend', drawdownRow({ id: crypto.randomUUID(), date: R.monthAdd(last, 2) + '-01', amount: 25000 }));
        preview();
      };
      $('pipe-drawdowns').addEventListener('click', (event) => {
        const button = event.target.closest('[data-remove-pipe-draw]');
        if (!button) return;
        button.closest('[data-pipe-draw]').remove(); preview();
      });
      $('pipe-drawdowns').addEventListener('input', preview);
      function open(id) {
        const s = getState(),
          c = s.plan.financing_models.find((c) => c.id === id);
        if (!c) return;
        editing = id;
        base = null;
        until = ''; autoKey = ''; autoResult = null;
        $('pipe-title').textContent = c.name;
        for (const k of fields) f.elements[k].value = c[k];
        f.elements.enabled.checked = c.enabled;
        const staged = Array.isArray(c.drawdowns);
        f.elements.strategy.value = c.strategy || 'staged';
        for (const [k, fallback] of Object.entries({cash_buffer: 1, cover_months: 60, monthly_offer: Math.floor(c.maximum_advance / 25000) * 25000, offer_day: 3})) f.elements[k].value = c[k] ?? fallback;
        $('pipe-single-amount').hidden = staged; $('pipe-single-date').hidden = staged;
        f.elements.amount.disabled = staged; f.elements.drawdown.disabled = staged;
        f.elements.refinance.disabled = staged;
        $('pipe-staged-fields').hidden = !staged;
        $('pipe-drawdowns').innerHTML = staged ? c.drawdowns.map(drawdownRow).join('') : '';
        f.elements.drawdown.min = new Date(Date.parse(s.actuals.as_of + 'T12:00:00Z') + 86400000)
          .toISOString()
          .slice(0, 10);
        $('pipe-evidence').innerHTML =
          `<table><caption>Captured GoCardless / Pipe offer · ${esc(dateName(c.quoted_at))}</caption><thead><tr><th>Net cash</th><th>Gross advance</th><th>Fixed fee</th><th>Daily sales %</th><th>Rollover</th></tr></thead><tbody>${c.quote_samples.map((q) => `<tr><td>${precise.format(q.net)}</td><td>${precise.format(q.gross)}</td><td>${precise.format(q.fee)}</td><td>${q.rate}%</td><td>${precise.format(q.rollover)}</td></tr>`).join('')}</tbody></table>`;
        preview();
        $('pipe-dialog').showModal();
      }
      f.addEventListener('change', preview);
      // Schedule the proposal preview so edits can be reflected without immediately saving them.
      const queuePreview = () => {clearTimeout(previewTimer); previewTimer = setTimeout(preview, 300);};
      for (const k of ['cash_buffer', 'cover_months', 'monthly_offer', 'offer_day']) f.elements[k].addEventListener('input', queuePreview);
      for (const k of [
        'amount',
        'fee_percent',
        'maximum_advance',
        'maximum_sales_percent',
        'existing_balance',
        'existing_sales_percent',
      ])
        f.elements[k].addEventListener('input', queuePreview);
      f.onsubmit = (e) => {
        e.preventDefault();
        const c = preview();
        if (!c) return;
        try {
          if (!c.name.trim()) throw Error('Give the model a name.');
          save(c);
          $('pipe-dialog').close();
        } catch (e) {
          $('pipe-error').textContent = e.message;
          $('pipe-error').hidden = false;
        }
      };
      for (const b of f.querySelectorAll('[data-close-pipe]')) b.onclick = () => $('pipe-dialog').close();
      function offerRow(c, info) {
        return `<tr><th>${esc(c.name)}<small>${c.strategy === 'buffer' ? 'Automatic monthly offers · assumed' : c.drawdowns ? c.drawdowns.length + ' staged advances' : 'Receivables advance'} · ${info?.error ? esc(info.error) : c.enabled ? 'Included' : 'Switched off'}</small></th><td>${money(info?.pipe?.net ?? c.amount)}<small>${c.strategy === 'buffer' ? 'Total projected advances' : c.drawdowns ? 'Total planned cash' : 'Net cash'}</small></td><td>Variable<small>${info?.pipe?.sales_percent ?? '—'}% of recurring DD</small></td><td>${info?.pipe ? precise.format(info.pipe.fee) : '—'} fixed fee<small>Payoff ${info?.pipe?.payoff ? esc(dateName(info.pipe.payoff)) : 'beyond projection'}</small></td><td>${dateName(c.drawdown)}</td><td>${info?.pipe?.cash?.find((p) => p.kind === 'repayment') ? dateName(info.pipe.cash.find((p) => p.kind === 'repayment').date) : 'With eligible receipts'}</td><td><input type="checkbox" data-toggle-financing="${esc(c.id)}" ${c.enabled ? 'checked' : ''} aria-label="Include ${esc(c.name)}"></td><td><button type="button" data-financing-model="${esc(c.id)}">Edit / repayments</button></td></tr>`;
      }
      return { open, offerRow };
    },
  };
})(globalThis);
