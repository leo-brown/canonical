/** Display and edit supplier payable assumptions using the existing forecast and liability data. */
(function (root) {
  'use strict';
  function create({ getState, $, esc, money, dateName, monthName, changed, renderWorkspace, alertError }) {
    let editing = null,
      limit = 80;
    const searchKey = 'canonical.cashflow.bills.search';
    try {
      $('bills-search').value = localStorage.getItem(searchKey) || '';
    } catch {}
    // Find the payable projection belonging to this supplier rule for the current display.
    function resultFor(id) {
      return getState().model?.billsInfo?.bills.find((row) => row.id === id);
    }
    function label(id) {
      const s = getState(),
        node = s.model.map.get(id);
      return node ? CashflowRules.presentation(node, s.plan).name : 'Forecast charge';
    }
    function render() {
      const { actuals, model } = getState(),
        info = model.billsInfo;
      if (!info) {
        $('bills-summary').textContent = 'Supplier bills have not been added to this saved snapshot yet.';
        return;
      }
      const query = $('bills-search').value.toLowerCase(),
        rows = info.bills.filter(
          (row) =>
            row.bill.amount > 0 &&
            (!query || (row.bill.supplier + ' ' + row.bill.number).toLowerCase().includes(query)),
        );
      const outstanding = info.bills.reduce((sum, row) => sum + row.bill.amount, 0),
        removed = info.removals.reduce((sum, row) => sum + row.amount, 0),
        review = info.bills.filter((row) => row.review).length;
      $('bills-summary').innerHTML =
        `<strong>${money(outstanding)} unpaid in Xero</strong><span>${money(removed)} of predictions replaced</span><span>${review} to review</span><small>Cached Xero position: ${dateName(actuals.as_of)}. Xero planned payment dates are used automatically; a date saved here takes priority. Past planned dates stay visible; unpaid balances are carried forward after this bank position. Only outstanding balances are added; paid portions and allocated credits are excluded.</small>`;
      $('bills-table').innerHTML =
        `<thead><tr><th>Supplier / bill</th><th>Planned payment</th><th>Outstanding</th><th>Forecast reconciliation</th><th></th></tr></thead><tbody>${rows
          .map((row) => {
            const b = row.bill,
              dates = [...new Set(row.payments.map((p) => p.date))],
              matched = row.matches.reduce((sum, m) => sum + m.amount, 0),
              status =
                row.status === 'covered'
                  ? 'Excluded by plan'
                  : row.status === 'instalments'
                    ? 'Existing instalments'
                    : row.status === 'matched'
                      ? 'Replaces forecast'
                      : 'Additional bill';
            const paymentLabel =
              row.status === 'covered'
                ? 'Excluded'
                : row.final_bill && row.final_bill.planned_outstanding === 0
                  ? 'No further payment'
                  : row.overdue_planned
                    ? dateName(row.planned_date)
                    : dates.length > 1
                      ? dates.length + ' payments from ' + dateName(dates[0])
                      : dateName(dates[0] || row.date);
            const adjustment = row.final_bill
              ? `Planned outstanding ${money(row.final_bill.planned_outstanding)}; expected credit ${money(row.final_bill.expected_credit)}. `
              : '';
            const details = [
              ...new Set(row.matches.map((m) => label(m.line_id) + ' · ' + monthName(m.month))),
            ].join('; ');
            return `<tr data-bill-id="${esc(b.id)}"><th scope="row">${esc(b.supplier)}<small><a href="https://go.xero.com/AccountsPayable/View.aspx?InvoiceID=${encodeURIComponent(b.id)}" target="_blank" rel="noopener">${esc(b.number)}</a></small></th><td>${esc(paymentLabel)}${row.overdue_planned ? `<small>Unpaid · cash projected ${dateName(row.cash_date)}</small>` : ''}<small>${row.date_source === 'canonical' ? 'Canonical date override' + (b.planned ? ' · Xero planned ' + dateName(b.planned) : '') : row.date_source === 'xero_planned' ? 'Xero planned ' + dateName(b.planned) : 'Estimated from due date / terms'}</small><small>Xero due ${dateName(b.due)}${b.due && b.due <= actuals.as_of ? ' · overdue' : ''}</small></td><td>${money(b.amount)}</td><td><span class="bill-status ${row.review ? 'bill-review' : ''}">${esc(status)}${row.review ? ' · review' : ''}</span><small>${esc(adjustment)}${matched ? money(matched) + ' forecast replaced. ' : ''}${esc(details || row.note || 'No corresponding prediction removed.')} ${esc(row.review_reason || '')}</small></td><td><button type="button" data-edit-bill="${esc(b.id)}" aria-label="Review ${esc(b.supplier)} bill ${esc(b.number)}">Review</button></td></tr>`;
          })
          .join('')}</tbody>`;
      const charges = info.slots
        .filter(
          (slot) =>
            slot.remaining > 0.005 &&
            slot.month >= actuals.as_of.slice(0, 7) &&
            (!query || label(slot.line_id).toLowerCase().includes(query)),
        )
        .sort((a, b) => a.date.localeCompare(b.date) || label(a.line_id).localeCompare(label(b.line_id)));
      $('charges-table').innerHTML =
        `<thead><tr><th>Predicted charge still to come</th><th>Planned date</th><th>Remaining prediction</th><th></th></tr></thead><tbody>${charges
          .slice(0, limit)
          .map(
            (slot) =>
              `<tr><th scope="row">${esc(label(slot.line_id))}</th><td>${dateName(slot.date)}</td><td>${money(slot.remaining)}</td><td><button type="button" data-rule="${esc(slot.line_id)}">Edit timing</button></td></tr>`,
          )
          .join('')}</tbody>`;
      $('more-charges').hidden = charges.length <= limit;
      $('bills-paid-note').textContent =
        info.bills.filter((row) => row.bill.amount === 0 && row.matches.length).length +
        ' recently paid bills also replace predictions where payment was made before the forecast charge date.';
    }
    function open(id) {
      const s = getState(),
        row = resultFor(id);
      if (!row) return;
      editing = id;
      const form = $('bill-form'),
        o = s.plan.payables?.overrides?.[id] || {};
      $('bill-title').textContent = row.bill.supplier + ' · ' + row.bill.number;
      $('bill-facts').textContent =
        money(row.bill.amount) +
        ' outstanding of ' +
        money(row.bill.total) +
        ' in Xero. ' +
        (row.final_bill
          ? 'Planned final outstanding ' +
            money(row.final_bill.planned_outstanding) +
            '; expected cancellation credit ' +
            money(row.final_bill.expected_credit) +
            '. '
          : '') +
        (row.bill.planned
          ? 'Xero planned payment ' +
            dateName(row.bill.planned) +
            '. Leave the payment date blank to use it. '
          : '') +
        'Changing this plan does not change the Xero bill.';
      form.elements.mode.value = o.mode || row.mode || 'auto';
      form.elements.payment_date.value = o.payment_date || '';
      form.elements.payment_date.min = CanonicalPayables.nextDay(s.actuals.as_of);
      form.elements.payment_date.placeholder = row.date;
      const target = o.target_id || row.final_bill?.target_id || row.matches[0]?.line_id || '',
        ids = [...new Set(s.model.billsInfo.slots.map((slot) => slot.line_id))];
      if (target && !ids.includes(target)) ids.push(target);
      form.elements.target_id.innerHTML =
        '<option value="">Choose a predicted charge</option>' +
        ids.map((id) => `<option value="${esc(id)}">${esc(label(id))}</option>`).join('');
      form.elements.target_id.value = target;
      form.elements.forecast_month.value =
        o.forecast_month ||
        row.matches[0]?.month ||
        s.model.resolved.get(target)?.final_bill?.forecast_month ||
        row.date.slice(0, 7);
      form.elements.treatment.value = o.treatment || 'replace';
      form.elements.note.value = o.note || row.note || '';
      $('bill-error').hidden = true;
      update();
      $('bill-dialog').showModal();
    }
    function update() {
      const f = $('bill-form'),
        mode = f.elements.mode.value;
      for (const name of ['target_id', 'forecast_month', 'treatment'])
        f.elements[name].closest('label').hidden = !['match', 'instalments'].includes(mode);
      f.elements.target_id.required = ['match', 'instalments'].includes(mode);
      f.elements.note.required = mode === 'exclude';
    }
    $('bill-form').elements.mode.onchange = update;
    $('bill-form').onsubmit = (event) => {
      event.preventDefault();
      const s = getState(),
        f = event.currentTarget,
        o = { mode: f.elements.mode.value },
        previous = s.plan.payables;
      if (f.elements.payment_date.value) o.payment_date = f.elements.payment_date.value;
      if (['match', 'instalments'].includes(o.mode)) {
        o.target_id = f.elements.target_id.value;
        o.forecast_month = f.elements.forecast_month.value;
        o.treatment = f.elements.treatment.value;
      }
      if (f.elements.note.value.trim()) o.note = f.elements.note.value.trim();
      if (o.mode === 'exclude' && !o.note) {
        $('bill-error').textContent = 'Explain where this bill is already covered.';
        $('bill-error').hidden = false;
        return;
      }
      try {
        s.plan.payables = { ...previous, overrides: { ...previous?.overrides, [editing]: o } };
        renderWorkspace();
        changed();
        $('bill-dialog').close();
      } catch (error) {
        s.plan.payables = previous;
        $('bill-error').textContent = error.message;
        $('bill-error').hidden = false;
      }
    };
    $('reset-bill').onclick = () => {
      const s = getState(),
        previous = s.plan.payables;
      try {
        const overrides = { ...previous?.overrides };
        delete overrides[editing];
        s.plan.payables = { ...previous, overrides };
        renderWorkspace();
        changed();
        $('bill-dialog').close();
      } catch (error) {
        s.plan.payables = previous;
        alertError(error);
      }
    };
    $('close-bill').onclick = () => $('bill-dialog').close();
    $('bills-table').onclick = (event) => {
      const button = event.target.closest('[data-edit-bill]');
      if (button) open(button.dataset.editBill);
    };
    $('bills-search').oninput = () => {
      try {
        localStorage.setItem(searchKey, $('bills-search').value);
      } catch {}
      render();
    };
    $('more-charges').onclick = () => {
      limit += 100;
      render();
    };
    return { render, open };
  }
  root.CanonicalPayablesUI = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
