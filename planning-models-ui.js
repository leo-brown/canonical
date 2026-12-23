/** Editors for installation-driven stock and auditable borrowing classification. */
(function (root) {
  'use strict';
  function create({ getState, $, esc, money, dateName, monthName, changed, renderWorkspace, openLoan }) {
    let editingStock = null;
    const unit = new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: 'GBP',
      minimumFractionDigits: 2,
      maximumFractionDigits: 3,
    }).format;
    // Present the available borrowing classifications from the current model and documented evidence.
    function renderBorrowing() {
      const { actuals, plan } = getState(),
        effective = CashflowRules.adjustedSnapshot(actuals, plan),
        info = effective.borrowingAdjustmentInfo,
        configs = plan.borrowing_adjustments || [];
      const cards = configs
        .map((config) => {
          const raw = actuals.loans.find((l) => l.line_id === config.source_loan_id),
            source = effective.loans.find((l) => l.line_id === config.source_loan_id),
            target = effective.loans.find((l) => l.line_id === config.target_loan_id);
          return `<article class="planning-model-card"><div class="toolbar"><h3>${esc(config.name)}</h3><button type="button" data-open-adjusted-loan="${esc(config.name)}" ${target ? '' : 'disabled'}>Loan particulars / schedule</button></div><p><strong>${money(target?.balance || 0)}</strong> modelled borrowing · Xero source DLA ${money(raw?.balance || 0)} → Canonical ${money(source?.balance || 0)}</p><p class="basis">${esc(config.note || '')}</p><details><summary>Source transactions and Xero bridge</summary><p class="basis">These existing receipts are reassigned within the model. Bank cash and total historical cash movements are unchanged. A debit director balance remains separate from the lender liability.</p><ul>${config.source_transactions.map((t) => `<li>${dateName(t.date)} · ${money(t.amount)} · <a href="https://go.xero.com/Bank/ViewTransaction.aspx?bankTransactionID=${encodeURIComponent(t.source_id)}" target="_blank" rel="noopener">Xero receipt</a></li>`).join('')}</ul><label class="model-switch"><input type="checkbox" data-toggle-borrowing="${esc(config.id)}" ${config.enabled ? 'checked' : ''}>Include this classification and repayment schedule</label><p class="basis">Switching off shows the original Xero classification and removes the separate repayment forecast.</p></details></article>`;
        })
        .join('');
      const reviews = (info?.issues || [])
        .map((row) => `<p class="basis planning-review">${esc(row.reason)}</p>`)
        .join('');
      $('borrowing-adjustment-cards').innerHTML = cards + reviews;
      $('loan-adjustment-summary').innerHTML = configs.length
        ? `<details class="planning-model-card"><summary>Canonical borrowing adjustments · ${configs.length}</summary><p class="basis">The balances below include the documented modelling split. Original Xero book balances remain labelled separately.</p>${reviews}<button type="button" data-open-adjusted-loan="${esc(configs[0].name)}" ${info?.active ? '' : 'disabled'}>View ${esc(configs[0].name)}</button></details>`
        : '';
    }
    function render() {
      const { plan, model } = getState();
      renderBorrowing();
      $('stock-model-cards').innerHTML = (plan.stock_models || [])
        .map((config) => {
          const item = model.stockInfo?.models.find((row) => row.config.id === config.id),
            next = item?.payments.find((p) => model.months.includes(p.month)),
            reviews = item?.review || [];
          return `<article class="planning-model-card"><div class="toolbar"><h3>${esc(config.name)}</h3><button type="button" data-edit-stock="${esc(config.id)}">Edit stock model</button></div><p>${unit(config.unit_cost)} including VAT × ${config.units_per_connection} per installation · replenished ${config.lag_months} month${config.lag_months === 1 ? '' : 's'} later</p><p class="basis">${esc(config.note || '')}</p>${next ? `<p><strong>${money(next.amount)}</strong> budget on ${dateName(next.date)} · ${next.connections.toLocaleString('en-GB', { maximumFractionDigits: 2 })} installations in ${monthName(next.source_month)}</p>` : ''}${reviews.map((row) => `<p class="basis planning-review">${esc(row.reason)}</p>`).join('')}<details><summary>Replenishment budget before known bills</summary><div class="table-scroll"><table class="bills-table"><thead><tr><th>Purchase date</th><th>Install month</th><th>Connections</th><th>Cash budget</th></tr></thead><tbody>${(
            item?.payments || []
          )
            .filter((p) => model.months.includes(p.month))
            .map(
              (p) =>
                `<tr><td>${dateName(p.date)}</td><td>${monthName(p.source_month)}</td><td>${p.connections.toLocaleString('en-GB', { maximumFractionDigits: 2 })}</td><td>${money(p.amount)}</td></tr>`,
            )
            .join('')}</tbody></table></div></details></article>`;
        })
        .join('');
    }
    function openStock(id) {
      const c = getState().plan.stock_models?.find((row) => row.id === id);
      if (!c) return;
      editingStock = id;
      const f = $('stock-model-form').elements;
      for (const key of ['name', 'unit_cost', 'units_per_connection', 'lag_months', 'first_payment', 'note'])
        f[key].value = c[key] ?? '';
      for (const key of ['enabled', 'included_in_connection_cost']) f[key].checked = c[key];
      $('stock-model-error').hidden = true;
      $('stock-model-dialog').showModal();
    }
    $('stock-model-form').onsubmit = (event) => {
      event.preventDefault();
      const { plan } = getState(),
        old = plan.stock_models,
        f = event.target.elements;
      try {
        plan.stock_models = old.map((row) =>
          row.id === editingStock
            ? {
                ...row,
                name: f.name.value.trim(),
                unit_cost: Number(f.unit_cost.value),
                units_per_connection: Number(f.units_per_connection.value),
                lag_months: Number(f.lag_months.value),
                first_payment: f.first_payment.value,
                included_in_connection_cost: f.included_in_connection_cost.checked,
                enabled: f.enabled.checked,
                note: f.note.value,
              }
            : row,
        );
        renderWorkspace();
        changed();
        $('stock-model-dialog').close();
      } catch (e) {
        plan.stock_models = old;
        $('stock-model-error').textContent = e.message;
        $('stock-model-error').hidden = false;
      }
    };
    $('close-stock-model').onclick = () => $('stock-model-dialog').close();
    document.addEventListener('click', (event) => {
      const stock = event.target.closest('[data-edit-stock]');
      if (stock) openStock(stock.dataset.editStock);
      const loan = event.target.closest('[data-open-adjusted-loan]');
      if (loan) openLoan(loan.dataset.openAdjustedLoan);
    });
    document.addEventListener('change', (event) => {
      const input = event.target.closest('[data-toggle-borrowing]');
      if (!input) return;
      const { plan } = getState(),
        old = plan.borrowing_adjustments;
      try {
        plan.borrowing_adjustments = old.map((row) =>
          row.id === input.dataset.toggleBorrowing ? { ...row, enabled: input.checked } : row,
        );
        renderWorkspace();
        changed();
      } catch {
        plan.borrowing_adjustments = old;
        input.checked = !input.checked;
      }
    });
    return { render, renderBorrowing, openStock };
  }
  root.CanonicalPlanningModelsUI = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
