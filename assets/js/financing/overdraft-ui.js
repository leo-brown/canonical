/** Overdraft-specific panels in the shared borrowing editor. */
(function (root) {
  'use strict';
  root.CanonicalOverdraftUI = {
    create({ getState, R, $, esc, money, monthName, dateName, saveModel }) {
      const form = $('financing-model-form'),
        dialog = $('financing-model-dialog'),
        panel = $('financing-overdraft-fields');
      let original = null,
        active = false,
        timer;
      panel.innerHTML = `<div id="overdraft-terms"><p class="sales-model-note">As used: a negative bank balance uses the overdraft, and incoming cash reduces it. The credit limit does not create a cash advance or a capital repayment. The rate is an editable estimate; renewal is assumed and unconfirmed fees are excluded.</p></div><div id="overdraft-assumptions"><div class="financing-editor-fields"><label>Review / renewal interval (months)<input name="od_review_months" type="number" min="1" max="120" step="1" required></label><label>Fee per renewal (£)<input name="od_renewal_fee" type="number" min="0" max="1000000000" step="0.01" required></label><label>Excess / unarranged rate (% nominal annual)<input name="od_excess_rate" type="number" min="0" max="100" step="0.01" required></label></div><label>Planning assumptions / source<textarea name="od_note" rows="5" maxlength="2000"></textarea></label><p class="sales-model-note">The projection assumes renewal at the stated interval. Overdrafts remain repayable on demand. Unconfirmed fees set to zero are excluded from the estimate.</p></div><div id="overdraft-costs"></div><div id="overdraft-usage"></div>`;
      function draft() {
        const c = { ...original };
        for (const key of ['name', 'amount', 'term', 'rate', 'rate_period', 'fees', 'drawdown'])
          c[key] = ['name', 'rate_period', 'drawdown'].includes(key)
            ? form.elements[key].value
            : Number(form.elements[key].value);
        c.name = c.name.trim();
        c.enabled = form.elements.enabled.checked;
        c.review_months = Number(form.elements.od_review_months.value);
        c.renewal_fee = Number(form.elements.od_renewal_fee.value);
        c.excess_rate = Number(form.elements.od_excess_rate.value);
        c.note = form.elements.od_note.value;
        return c;
      }
      // Calculate the edited overdraft assumptions for display without saving the model.
      function preview() {
        clearTimeout(timer);
        try {
          const c = draft();
          root.CanonicalOverdraft.validate(c);
          const s = getState(),
            end = root.CanonicalRevolvingCredit.addMonths(c.drawdown, c.term),
            horizon = Math.max(
              s.plan.horizon,
              (Number(end.slice(0, 4)) - Number(s.actuals.as_of.slice(0, 4))) * 12 +
                Number(end.slice(5, 7)) -
                Number(s.actuals.as_of.slice(5, 7)) +
                2,
            ),
            m = R.forecast(
              s.actuals,
              {
                ...s.plan,
                financing_models: s.plan.financing_models.map((i) =>
                  i.id === c.id ? { ...c, enabled: true } : i,
                ),
              },
              { start: s.actuals.as_of.slice(0, 7), horizon },
            ),
            o = m.financingModels.find((i) => i.id === c.id).overdraft;
          $('overdraft-costs').innerHTML =
            `<div class="sales-editor-preview"><div><span>Interest on usage</span><strong>${money(o.total_interest)}</strong></div><div><span>Arrangement / renewal fees</span><strong>${money(o.total_fees)}</strong></div><div><span>Combined cost</span><strong>${money(o.total_cost)}</strong></div><div><span>Peak overdraft used</span><strong>${money(o.peak_used)}</strong></div></div><p class="sales-model-note">Costs use the ${c.term}-month projection from ${dateName(c.drawdown)}. Interest is estimated from daily usage interpolated between monthly bank positions, using the nominal equivalent of the quoted rate on a 365-day basis. Monthly interest is paid at month-end.</p>`;
          $('overdraft-usage').innerHTML =
            `${o.issues.length ? `<p class="error">${esc(o.issues[0].reason)} in ${monthName(o.issues[0].month)} by ${money(o.issues[0].amount)}.</p>` : ''}<div class="table-scroll loan-schedule-scroll"><table><thead><tr><th>Month</th><th>Bank balance</th><th>Overdraft used</th><th>Headroom</th><th>Interest</th><th>Fees</th><th>Above limit</th></tr></thead><tbody>${o.schedule
              .filter((r) => r.month >= c.drawdown.slice(0, 7) && r.month <= end.slice(0, 7))
              .map(
                (r) =>
                  `<tr><th>${monthName(r.month)}</th><td class="${r.bank_balance < 0 ? 'negative' : ''}">${money(r.bank_balance)}</td><td>${money(r.balance)}</td><td>${money(r.unused)}</td><td>${money(r.interest)}</td><td>${money(r.fees)}</td><td class="${r.excess ? 'negative' : ''}">${money(r.excess)}</td></tr>`,
              )
              .join('')}</tbody></table></div>`;
          $('financing-model-error').hidden = true;
        } catch (e) {
          $('financing-model-error').textContent = e.message;
          $('financing-model-error').hidden = false;
        }
      }
      function open(id) {
        const c = getState().plan.financing_models.find((i) => i.id === id);
        if (!c) return;
        original = structuredClone(c);
        active = true;
        for (const key of ['name', 'amount', 'term', 'rate', 'fees', 'drawdown'])
          form.elements[key].value = c[key];
        form.elements.enabled.checked = c.enabled;
        form.elements.rate_period.value = root.CanonicalBorrowingRates.period(c);
        form.elements.od_review_months.value = c.review_months;
        form.elements.od_renewal_fee.value = c.renewal_fee;
        form.elements.od_excess_rate.value = c.excess_rate;
        form.elements.od_note.value = c.note;
        dialog.showModal();
        preview();
      }
      form.addEventListener('input', () => {
        if (!active) return;
        clearTimeout(timer);
        timer = setTimeout(preview, 250);
      });
      form.addEventListener('change', () => {
        if (active) preview();
      });
      dialog.addEventListener('close', () => {
        active = false;
        clearTimeout(timer);
      });
      function save() {
        try {
          const c = draft();
          root.CanonicalOverdraft.validate(c);
          saveModel(c);
          dialog.close();
        } catch (e) {
          $('financing-model-error').textContent = e.message;
          $('financing-model-error').hidden = false;
        }
      }
      function offerRow(c, i) {
        return `<tr><th>${esc(c.name)}<small>As-used bank overdraft · ${i?.effective ? 'included' : 'switched off'}</small></th><td>${money(c.amount)}<small>Limit, not cash funding</small></td><td>Interest on usage</td><td>${esc(root.CanonicalBorrowingRates.label(c))}<small>Review every ${c.review_months} months</small></td><td>${dateName(c.drawdown)}</td><td>Month-end interest</td><td><label class="model-switch"><input type="checkbox" data-toggle-financing="${esc(c.id)}" ${c.enabled ? 'checked' : ''} aria-label="Include ${esc(c.name)}"></label></td><td><button type="button" data-financing-model="${esc(c.id)}">Edit</button></td></tr>`;
      }
      return {
        open,
        save,
        offerRow,
        deactivate: () => {
          active = false;
          clearTimeout(timer);
        },
      };
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
