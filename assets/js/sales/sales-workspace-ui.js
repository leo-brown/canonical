/** Sales catalogue, cached pipeline and product assumptions editor. Calculation remains in the sales model. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalSalesWorkspaceUI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function create({
    state,
    $,
    R,
    S,
    esc,
    money,
    precise,
    monthName,
    dateName,
    dateTimeName,
    input,
    select,
    pathOf,
    render,
    changed,
    switchTab,
    api,
    alertError,
    renderSourceButtons,
  }) {
    function renderRecurring() {
      renderPipeline();
      const data = state.actuals.recurring_sales,
        templates = data?.templates || [],
        query = $('recurring-search').value.trim().toLowerCase(),
        ending = $('recurring-filter').value === 'ending';
      $('sales-model-mode').value = state.plan.sales_model?.enabled ? 'products' : 'fixed';
      const recurring = state.plan.rules['sales:recurring'] || {},
        install = state.plan.rules['sales:non_recurring'] || {},
        growth = recurring.increment || 0,
        base = recurring.base ?? R.recurringRunRate(state.actuals),
        units = install.units ?? 0,
        price = install.unit_price ?? 0;
      $('recurring-summary').innerHTML = [
        [
          'Recurring baseline · ' +
            monthName((recurring.anchor || recurring.growth_anchor || state.actuals.as_of).slice(0, 7)),
          money(base),
        ],
        ['Monthly recurring increase', money(growth)],
        ['Business installations / month', `${units} × ${money(price)}`],
        ['Monthly installation income', money(units * price)],
      ]
        .map(([label, value]) => `<div><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`)
        .join('');
      renderProductCatalog();
      let rows = templates
        .filter(
          (t) =>
            (!ending || t.end) &&
            (!query || [t.customer, t.reference, t.description].join(' ').toLowerCase().includes(query)),
        )
        .sort(
          (a, b) => (a.end || '9999').localeCompare(b.end || '9999') || a.customer.localeCompare(b.customer),
        );
      $('recurring-table').innerHTML =
        `<caption>${rows.length.toLocaleString()} schedules${query ? ' matching your search' : ''}. Amounts include VAT. These are Xero schedules, not individual forecast rules.</caption><thead><tr><th scope="col">Customer / Reference</th><th scope="col">Invoice amount</th><th scope="col">Repeats</th><th scope="col">Next invoice</th><th scope="col">End date</th></tr></thead><tbody>${
          rows
            .slice(0, state.recurringLimit)
            .map(
              (t) =>
                `<tr><th scope="row"><span>${esc(t.customer)}</span>${t.reference ? `<small>${esc(t.reference)}</small>` : ''}</th><td>${precise.format(t.amount)}</td><td>Every ${t.period === 1 ? '' : t.period + ' '}${t.unit === 'MONTHLY' ? (t.period === 1 ? 'month' : 'months') : t.period === 1 ? 'week' : 'weeks'}</td><td>${dateName(t.next)}</td><td>${t.end ? dateName(t.end) : 'Continues'}</td></tr>`,
            )
            .join('') || '<tr><td colspan="5">No schedules match.</td></tr>'
        }</tbody>`;
      $('more-recurring').hidden = rows.length <= state.recurringLimit;
      const external = data?.external_billing,
        billing = $('external-billing');
      billing.hidden = !external;
      if (external) {
        billing.innerHTML =
          `<summary>Current billing customers · ${money(external.run_rate)} / month</summary><p>${esc(external.basis)} Billing period ${esc(monthName(external.billing_periods?.[0] || external.billing_month))} – ${esc(monthName(external.billing_month))}. ${external.cancelled.length ? 'Cancelled accounts: ' + esc(external.cancelled.join(', ')) + '.' : ''}</p><div class="table-scroll recurring-scroll"><table><thead><tr><th scope="col">Customer</th><th scope="col">Average monthly billed amount</th><th scope="col">Last receipt</th><th scope="col">Payment timing</th></tr></thead><tbody>${external.customers.map((c) =>
            `<tr><th scope="row">${esc(c.customer)}</th><td>${precise.format(c.amount)}</td><td>${dateName(c.last_payment)}</td><td>${Number.isInteger(c.payment_days) ? c.payment_days + ' days after invoice' : Number.isInteger(c.payment_day) ? 'Usually day ' + c.payment_day : 'Xero invoice terms'}</td></tr>`
          ).join('') || '<tr><td colspan="4">No current paying customers for this billing period.</td></tr>'}</tbody></table></div>`;
      }
      const known = data?.open_invoices || [];
      $('recurring-unpaid').innerHTML =
        `<summary>Known unpaid invoices · ${money(known.reduce((sum, i) => sum + i.amount, 0))}</summary><p>Future months use the monthly income assumptions above. These invoices are shown for reference and are not added again on top of the recurring baseline. Use a month uplift for extra receipts.</p><div class="reconciliation-table-scroll"><table class="reconciliation-table"><thead><tr><th>Customer</th><th>Expected payment</th><th>Amount</th><th>Type</th></tr></thead><tbody>${known.map((i) => `<tr><th scope="row">${esc(i.customer || i.reference || 'Invoice')}<small>${esc(i.reference || '')}</small></th><td>${dateName(i.due)}${i.xero_due ? `<small>Xero due ${dateName(i.xero_due)}</small>` : ''}</td><td>${precise.format(i.amount)}</td><td>${i.forecast_excluded ? 'Cancelled account · excluded from forecast' : i.recurring ? 'Recurring invoice already issued' : 'Non-recurring invoice'}</td></tr>`).join('')}</tbody></table></div>`;
      $('recurring-unpaid').hidden = !known.length;
      const overdue = data?.overdue_invoices;
      const sourceBasis = external
        ? 'The imported recurring run rate averages the selected complete billing months for current paying customers and includes any active Xero schedules.'
        : 'The imported recurring run rate uses active Xero schedules.';
      const baselineBasis = Number.isFinite(recurring.base)
        ? `Saved monthly baseline ${money(recurring.base)} from ${monthName((recurring.anchor || state.actuals.as_of).slice(0, 7))}. ${recurring.note || ''}`.trim() + ' ' + sourceBasis
        : sourceBasis;
      $('recurring-basis').textContent =
        (data?.complete
          ? baselineBasis + ' Payment-date timing is averaged for full future months. The monthly increase is cumulative; known schedule end dates reduce the run rate from the following month. Installation income uses the number of installs × the fee. Both assumptions and dated uplifts are editable.'
          : 'Repeating schedules have not been imported yet. Update Xero data to load them.') +
        (overdue?.amount
          ? ` ${money(overdue.amount)} of overdue sales invoices needs collection review and is kept outside the automatic forecast.`
          : '') +
        (data?.invalid_count ? ` ${data.invalid_count} unsupported schedules need review.` : '');
    }
    function salesPreviewMonth(m) {
      const next = R.monthAdd(state.actuals.as_of, 1);
      return next < m.start.slice(0, 7) ? m.start.slice(0, 7) : next;
    }
    // The stop review is a dated, cached audit. Opening this panel makes no API calls.
    function renderServiceChurnReview() {
      const section = $('service-churn-review'),
        review = state.plexusData?.churn_review;
      section.hidden = !review;
      if (!review) return;
      const current =
        S.stats(state.plan.sales_model, salesPreviewMonth(state.plan.sales_model)).churn /
        (1 + state.plan.sales_model.vat_rate / 100);
      section.innerHTML = `<summary>Service stops · ${monthName(review.from)} – ${monthName(review.to)} · reviewed ${dateName(review.as_of)}</summary><div class="churn-comparison"><div><span>Terminal service loss / month · excluding VAT</span><strong>${money(review.average_mrc_net)}</strong></div><div><span>Current churn assumption / month · excluding VAT</span><strong>${money(current)}</strong></div><div><span>Stopped live services / month</span><strong>${Math.round(review.average_services)}</strong></div></div><div class="table-scroll"><table class="history-table"><thead><tr><th>Stop month</th><th>Services stopped</th><th>Customers</th><th>Recurring value lost · ex VAT</th><th>Invoice-report loss · ex VAT</th></tr></thead><tbody>${review.monthly.map((r) => `<tr><th>${monthName(r.month)}</th><td>${r.services}</td><td>${r.customers}</td><td>${money(r.lost_mrc_net)}</td><td>${r.invoice_loss_net === null ? '—' : money(r.invoice_loss_net)}</td></tr>`).join('')}</tbody></table></div><p class="churn-review-note">${esc(review.basis)} The current month is excluded from the average. This review is a dated snapshot; the ordinary Plexus fetch keeps its existing request budget. Change the forecast allowance in Advanced sales editor.</p><details><summary>Recorded stops in the review</summary><div class="table-scroll"><table><thead><tr><th>Service</th><th>Completed stop date</th><th>Recurring value · ex VAT</th></tr></thead><tbody>${review.events.map((e) => `<tr><th>#${esc(e.service_id)}</th><td>${dateName(e.date)}</td><td>${money(e.mrc_net)}</td></tr>`).join('')}</tbody></table></div></details>`;
    }
    function salesGrowthSummary(m) {
      return (m.growth_rules || []).length
        ? `<section class="sales-growth-summary" aria-label="Named recurring growth rules">${[
            ...m.growth_rules,
          ]
            .sort((a, b) => a.start.localeCompare(b.start))
            .map(
              (r) =>
                `<div class="sales-growth-summary-row"><span><strong>${esc(r.name)}</strong><small>From ${monthName(r.start.slice(0, 7))}</small></span><span class="sales-growth-amount"><strong>${money(r.net_growth)}</strong><small>Net growth / month</small></span><label><input type="checkbox" data-growth-toggle="${esc(r.id)}" ${r.enabled ? 'checked' : ''} aria-label="Enable ${esc(r.name)}"><span>${r.enabled ? 'On' : 'Off'}</span></label><button type="button" data-growth-edit="${esc(r.id)}">Edit</button></div>`,
            )
            .join('')}</section>`
        : '';
    }
    function growthRuleEditorRow(r) {
      return `<div class="sales-growth-editor-row" data-growth-row="${esc(r.id)}"><label class="sales-growth-enabled"><input type="checkbox" data-growth-field="enabled" ${r.enabled ? 'checked' : ''} aria-label="Enable growth rule"><span>On</span></label><label>Rule name<input data-growth-field="name" value="${esc(r.name)}" maxlength="100" required></label><label>Income from<input type="month" data-growth-field="start" value="${r.start.slice(0, 7)}" required></label><label>Net growth / month (£)<input type="number" data-growth-field="net_growth" value="${r.net_growth}" min="-1000000000" max="1000000000" step="1" required></label><button type="button" data-remove-growth="${esc(r.id)}" aria-label="Remove ${esc(r.name)}">×</button></div>`;
    }
    function salesGrowthEditor(m) {
      return `<section class="sales-growth-editor"><div class="sales-growth-heading"><h3>Named growth rules</h3><button type="button" id="add-growth-rule">Add rule</button></div><p class="sales-model-note">Set total net recurring growth per month, including VAT and after normal churn. Each rule applies from its invoice month until a later enabled rule begins. Product volumes, install fees and connection costs scale together. With Plexus, related installs fall in the preceding service month. Monthly exceptions and known bookings still apply.</p><div id="sales-growth-editor-rows">${(m.growth_rules || []).map(growthRuleEditorRow).join('')}</div></section>`;
    }
    function renderProductCatalog() {
      renderServiceChurnReview();
      const m = state.plan.sales_model;
      if (!m) {
        $('product-catalog').innerHTML = '';
        return;
      }
      const month = salesPreviewMonth(m),
        stat =
          (m.enabled ? state.model.productProjection?.months.find((row) => row.month === month) : null) ||
          S.stats(m, month),
        historyData = state.plexusData?.synced_at ? state.plexusData.history.slice(-6) : m.history,
        trend = S.trend({ ...m, history: historyData }),
        basis = state.plexusData?.synced_at
          ? 'excluding VAT'
          : m.history_includes_vat
            ? 'including VAT'
            : 'excluding VAT';
      const at = state.model.months.indexOf(month),
        embedded = at >= 0 ? state.model.forecastValues.get('cogs:product-model:included')?.[at] || 0 : null,
        connectionForecast =
          at >= 0 ? -(state.model.forecastValues.get('cogs:product-model:forecast')?.[at] || 0) : null;
      const costPreview = !m.enabled
        ? 'The product-cost forecast is switched off.'
        : at < 0
          ? 'Select a period containing ' + monthName(month) + ' to see its cost allocation.'
          : 'For ' +
            monthName(month) +
            ', ' +
            precise.format(embedded) +
            ' is credited and ' +
            precise.format(connectionForecast) +
            ' of modelled costs is included.';
      if (m.enabled)
        $('recurring-summary').innerHTML = [
          ['Assumed new recurring income · cash', money(stat.new_recurring)],
          ['Assumed monthly churn · cash', money(stat.churn)],
          ['Net growth when trend applies · cash', money(stat.net)],
          ['Assumed new connections / month', stat.connections.toFixed(2)],
        ]
          .map(([label, value]) => `<div><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`)
          .join('');
      $('sales-models-list').innerHTML = salesGrowthSummary(m);
      $('product-catalog').innerHTML =
        `<div class="product-catalog-scroll"><table class="product-catalog-table"><caption>${esc(m.name || 'Current sales trend')} · planning product mix</caption><thead><tr><th>Product</th><th>Monthly tariff</th><th>New connections</th><th>Installation fee</th><th>New monthly income · cash</th></tr></thead><tbody>${m.products
          .map((p) => {
            const s = stat.products.find((s) => s.id === p.id);
            return `<tr><th scope="row">${esc(p.name)}<small>${esc(p.segment)}</small></th><td>${precise.format(p.monthly_price)} ${p.price_includes_vat ? 'inc VAT' : '+ VAT'}</td><td>${p.sales_count} every ${p.sales_period === 1 ? 'month' : p.sales_period + ' months'}<small>${s.count.toFixed(2)} / month${p.sales_growth ? ' · ' + p.sales_growth + '% monthly trend' : ''}</small></td><td>${p.install_fee ? precise.format(p.install_fee) + (p.fee_includes_vat ? ' inc VAT' : ' + VAT') : 'No fee'}</td><td>${precise.format(s.new_recurring)}</td></tr>`;
          })
          .join(
            '',
          )}<tr class="calibration-row"><th colspan="4" scope="row">Unallocated recurring growth · calibration to observed sales</th><td>${precise.format(stat.calibration)}</td></tr></tbody></table></div><p class="sales-model-note">The split is a working estimate. The calibration accounts for the recurring income the quoted product mix does not explain; it assumes no extra connections. ${m.enabled ? 'This product model is active.' : 'The forecast currently uses the saved fixed-growth assumptions.'}</p><div class="connection-cost-summary"><div><span>Business installation income</span><strong>${money(stat.fees)} / month</strong></div><div><span>Connections × cash cost</span><strong>${stat.connections.toFixed(2)} × ${money(stat.unit_cost)} = ${money(stat.connection_cost)}</strong></div><div><span>Cost treatment</span><strong>${m.cost_mode === 'delta' ? 'Change from reference volume' : 'Replace selected cost rows'}</strong></div></div><p class="sales-model-note">${m.cost_mode === 'delta' ? `The existing cost budget is treated as covering ${m.reference_connections.toFixed(2)} installations at ${money(m.reference_unit_cost)}. The embedded-cost credit is capped at the eligible installation-cost budget; identified fixed supplier contracts are excluded. ${costPreview} This is provisional until the connection-related cost rows are identified.` : 'Selected forecast costs are credited back before the modelled connection costs are added. Other cost-of-sales lines stay in the budget.'} Installation fees are currently entered as ${m.products.filter((p) => p.segment === 'business').every((p) => p.fee_includes_vat) ? 'VAT-inclusive cash amounts' : 'shown in the product table'}; their VAT basis is editable.</p>`;
      const details = $('sales-history');
      const wasOpen = details.open;
      details.innerHTML = `<summary>Observed sales trend · ${trend.count} months · ${precise.format(trend.net)} net / month ${basis}</summary><div class="history-controls"><label>Average<select id="history-lookback"><option value="3" ${m.lookback === 3 ? 'selected' : ''}>Latest 3 months</option><option value="6" ${m.lookback === 6 ? 'selected' : ''}>Latest 6 months</option></select></label><label>Report amount basis<select id="history-vat" ${state.plexusData?.synced_at ? 'disabled' : ''}><option value="ex" ${!m.history_includes_vat ? 'selected' : ''}>Excluding VAT</option><option value="inc" ${m.history_includes_vat ? 'selected' : ''}>Including VAT</option></select></label><button id="fit-history">Fit working assumptions to this trend</button></div><p class="sales-model-note">Average additions ${precise.format(trend.growth)}, churn ${precise.format(trend.churn)}, net ${precise.format(trend.net)}, and ${trend.installs.toFixed(2)} installs per month. ${state.plexusData?.synced_at ? 'These are the exact Plexus figures, excluding VAT. Fitting copies this cached history into the planning assumptions.' : 'These are the supplied rounded historical figures; choose their VAT basis before fitting.'}</p><div class="product-catalog-scroll"><table class="history-table"><thead><tr><th>Month</th><th>New recurring</th><th>Churn</th><th>Net</th><th>Installs</th><th>New / lost customers</th><th>Recurring total</th></tr></thead><tbody>${[
        ...historyData,
      ]
        .sort((a, b) => b.month.localeCompare(a.month))
        .map(
          (h) =>
            `<tr><th scope="row">${monthName(h.month)}</th><td>${money(h.growth)}</td><td class="negative">${money(-h.churn)}</td><td>${money(h.net)}</td><td>${h.installs}</td><td>${h.new_customers} / ${h.lost_customers}</td><td>${precise.format(h.total)}</td></tr>`,
        )
        .join('')}</tbody></table></div>`;
      details.open = wasOpen;
      $('model-history-controls').replaceChildren(details.querySelector('.history-controls'));
      $('history-lookback').onchange = () => {
        state.plan.sales_model.lookback = Number($('history-lookback').value);
        renderProductCatalog();
        changed();
      };
      $('history-vat').onchange = () => {
        state.plan.sales_model.history_includes_vat = $('history-vat').value === 'inc';
        renderProductCatalog();
        changed();
      };
      $('fit-history').onclick = () => {
        const previous = state.plan.sales_model;
        try {
          state.plan.sales_model = S.fitHistory(
            state.plexusData?.synced_at
              ? {
                  ...state.plan.sales_model,
                  history: state.plexusData.history.slice(-6),
                  history_includes_vat: false,
                }
              : state.plan.sales_model,
          );
          render();
          changed();
        } catch (e) {
          state.plan.sales_model = previous;
          alertError(e);
        }
      };
    }
    function productEditorRow(p) {
      return `<tr data-product-row="${esc(p.id)}"><td><input data-product-field="name" value="${esc(p.name)}" maxlength="100" aria-label="Product name" required><select data-product-field="segment" aria-label="Customer type"><option value="residential" ${p.segment === 'residential' ? 'selected' : ''}>Residential</option><option value="business" ${p.segment === 'business' ? 'selected' : ''}>Business</option></select></td><td><input data-product-field="monthly_price" type="number" min="0" max="1000000000" step="0.01" value="${p.monthly_price}" aria-label="Monthly tariff" required><select data-product-field="price_includes_vat" aria-label="Tariff VAT basis"><option value="inc" ${p.price_includes_vat ? 'selected' : ''}>Inc VAT</option><option value="ex" ${!p.price_includes_vat ? 'selected' : ''}>Plus VAT</option></select></td><td><input data-product-field="sales_count" type="number" min="0" max="1000000" step="any" value="${p.sales_count}" aria-label="New connections per period" required></td><td><input data-product-field="sales_period" type="number" min="1" max="120" step="1" value="${p.sales_period}" aria-label="Sales period in months" required></td><td><input data-product-field="install_fee" type="number" min="0" max="1000000000" step="0.01" value="${p.install_fee}" aria-label="Installation fee" required><select data-product-field="fee_includes_vat" aria-label="Fee VAT basis"><option value="inc" ${p.fee_includes_vat ? 'selected' : ''}>Inc VAT</option><option value="ex" ${!p.fee_includes_vat ? 'selected' : ''}>Plus VAT</option></select></td><td><input data-product-field="sales_growth" type="number" min="-100" max="1000" step="0.01" value="${p.sales_growth}" aria-label="Monthly volume trend percent" required></td><td><button type="button" data-remove-product="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">×</button></td></tr>`;
    }
    function salesMonthsEditor(m) {
      const months = Array.from({ length: Math.max(24, state.plan.horizon) }, (_, i) =>
        R.monthAdd(state.actuals.as_of, i + 1),
      );
      return `<div class="sales-month-scroll"><table class="sales-months"><thead><tr><th>Month</th>${m.products.map((p) => `<th>${esc(p.name)}</th>`).join('')}<th>Churn ${m.churn_includes_vat ? 'inc VAT' : 'ex VAT'}</th><th>Unallocated growth ${m.calibration_includes_vat ? 'inc VAT' : 'ex VAT'}</th><th>Note</th></tr></thead><tbody>${months
        .map((month) => {
          const o = m.overrides?.[month] || {},
            s = S.stats(
              m,
              month,
              state.actuals.plexus?.synced_at && m.pipeline_mode !== 'assumptions'
                ? R.monthAdd(month, 1)
                : month,
            );
          return `<tr data-sales-month="${month}"><th scope="row">${monthName(month)}</th>${m.products.map((p) => `<td><input type="number" min="0" max="1000000" step="any" data-product-override="${esc(p.id)}" value="${o.sales?.[p.id] ?? ''}" placeholder="${s.products.find((x) => x.id === p.id).count.toFixed(2)}" aria-label="${esc(p.name)} connections in ${monthName(month)}"></td>`).join('')}<td><input type="number" min="0" max="1000000000" step="0.01" data-churn-override value="${o.churn ?? ''}" placeholder="${m.churn}" aria-label="Churn in ${monthName(month)}"></td><td><input type="number" min="-1000000000" max="1000000000" step="0.01" data-calibration-override value="${o.calibration ?? ''}" placeholder="${S.round(s.calibration / (m.calibration_includes_vat ? 1 : 1 + m.vat_rate / 100))}" aria-label="Unallocated recurring growth in ${monthName(month)}"></td><td><input data-sales-month-note maxlength="500" value="${esc(o.note || '')}" aria-label="Sales assumption note for ${monthName(month)}"></td></tr>`;
        })
        .join('')}</tbody></table></div>`;
    }
    // Read into a cloned draft, retaining exceptions outside the displayed months.
    // Saving applies this draft only after the shared forecast accepts it.
    function readSalesEditor({ validate = true } = {}) {
      const f = $('sales-model-form').elements,
        m = structuredClone(salesEditorDraft || state.plan.sales_model);
      m.churn_mode = f.churn_mode.value;
      m.churn_reference_connections = Number(f.churn_reference_connections.value);
      m.churn_reference_stops = Number(f.churn_reference_stops.value);
      m.name = f.model_name.value.trim();
      m.enabled = f.model_enabled.checked;
      m.start = f.model_start.value + '-01';
      m.pipeline_mode = f.pipeline_mode.value;
      m.assumptions_from = f.assumptions_from.value + '-01';
      for (const [field, name] of [
        ['vat_rate', 'model_vat'],
        ['churn', 'model_churn'],
        ['calibration', 'model_calibration'],
        ['unit_cost', 'model_cost'],
        ['cost_growth', 'model_cost_growth'],
        ['reference_connections', 'reference_connections'],
        ['reference_unit_cost', 'reference_unit_cost'],
      ])
        m[field] = Number(f[name].value);
      if (m.churn_mode === 'connections') {
        m.churn = S.round(m.churn_reference_stops * Number(f.churn_per_stop.value));
        f.model_churn.value = m.churn;
      }
      f.model_churn.readOnly = m.churn_mode === 'connections';
      f.churn_per_stop.disabled = m.churn_mode !== 'connections';
      m.churn_includes_vat = f.churn_vat.value === 'inc';
      m.calibration_includes_vat = f.calibration_vat.value === 'inc';
      m.cost_mode = f.cost_mode.value;
      m.replace_ids = [...f.replace_ids.selectedOptions].map((o) => o.value);
      m.products = [...document.querySelectorAll('[data-product-row]')].map((row) => {
        const value = (key) => row.querySelector('[data-product-field="' + key + '"]').value;
        return {
          id: row.dataset.productRow,
          name: value('name').trim(),
          segment: value('segment'),
          monthly_price: Number(value('monthly_price')),
          price_includes_vat: value('price_includes_vat') === 'inc',
          install_fee: Number(value('install_fee')),
          fee_includes_vat: value('fee_includes_vat') === 'inc',
          sales_count: Number(value('sales_count')),
          sales_period: Number(value('sales_period')),
          sales_growth: Number(value('sales_growth')),
        };
      });
      const shown = new Set(
          [...document.querySelectorAll('[data-sales-month]')].map((row) => row.dataset.salesMonth),
        ),
        overrides = {};
      for (const [month, o] of Object.entries(m.overrides || {})) if (!shown.has(month)) overrides[month] = o;
      for (const row of document.querySelectorAll('[data-sales-month]')) {
        const month = row.dataset.salesMonth,
          o = {},
          sales = {};
        for (const input of row.querySelectorAll('[data-product-override]'))
          if (input.value !== '') sales[input.dataset.productOverride] = Number(input.value);
        if (Object.keys(sales).length) o.sales = sales;
        const churn = row.querySelector('[data-churn-override]'),
          calibration = row.querySelector('[data-calibration-override]'),
          note = row.querySelector('[data-sales-month-note]').value.trim();
        if (churn.value !== '') o.churn = Number(churn.value);
        if (calibration.value !== '') o.calibration = Number(calibration.value);
        if (note) o.note = note;
        if (Object.keys(o).length) overrides[month] = o;
      }
      m.overrides = overrides;
      m.growth_rules = [...document.querySelectorAll('[data-growth-row]')].map((row) => {
        const field = (k) => row.querySelector('[data-growth-field="' + k + '"]');
        return {
          id: row.dataset.growthRow,
          name: field('name').value.trim(),
          enabled: field('enabled').checked,
          start: field('start').value + '-01',
          net_growth: Number(field('net_growth').value),
        };
      });
      if (validate) {
        if (!m.name) throw Error('Name the base sales rule.');
        S.validateGrowthRules(m);
      }
      return m;
    }
    // Refresh the preview using the current draft rather than the last saved sales plan.
    function updateSalesEditorPreview(event) {
      if (event?.target?.matches('[data-growth-field="start"]'))
        $('sales-model-form').elements.growth_preview_month.value = event.target.value;
      try {
        const m = readSalesEditor(),
          invoice = $('sales-model-form').elements.growth_preview_month.value;
        if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(invoice)) throw Error('Choose a preview month.');
        salesEditorPreviewMonth = invoice;
        const period =
            state.actuals.plexus?.synced_at && m.pipeline_mode !== 'assumptions'
              ? R.monthAdd(invoice, -1)
              : invoice,
          s = S.stats(m, period, invoice);
        $('sales-growth-preview-note').textContent =
          (s.growth_rule?.name || m.name) +
          ' · invoice income in ' +
          monthName(invoice) +
          (period !== invoice ? ' · installs in ' + monthName(period) : '');
        $('sales-editor-preview').innerHTML = [
          ['Tariff sales / new MRR', money(s.product_recurring)],
          ['Unallocated recurring growth', money(s.calibration)],
          ['New MRR less churn', `${money(s.new_recurring)} − ${money(s.churn)} = ${money(s.net)}`],
          ['Installation fees', money(s.fees)],
          ['New connections', s.connections.toFixed(2)],
          ['Gross connection costs', money(s.connection_cost)],
          ['Reference allowance', money(s.reference_cost)],
          ['Extra cash cost vs reference', money(s.cost_delta)],
        ]
          .map(([label, value]) => `<div><span>${label}</span><strong>${esc(value)}</strong></div>`)
          .join('');
        $('cost-replacements').hidden = m.cost_mode !== 'replace';
        $('sales-model-form').elements.replace_ids.required = m.cost_mode === 'replace';
        $('sales-model-error').hidden = true;
      } catch (e) {
        $('sales-model-error').textContent = e.message;
        $('sales-model-error').hidden = false;
      }
    }
    let salesEditorDraft = null,
      salesEditorPreviewMonth = null;
    function renderSalesEditorFields(m) {
      salesEditorDraft = structuredClone(m);
      const costRows = [...state.model.map.values()].filter(
        (n) =>
          !n.sales_model_component &&
          !n.adjustment_for &&
          R.ancestors(n, state.model.map).some((a) => a.id === 'cogs'),
      );
      $('sales-model-fields').innerHTML =
        `${input('model_name', 'Base sales rule name', m.name || 'Current sales trend', 'text', 'maxlength="100" required')}<label class="model-enabled"><input name="model_enabled" type="checkbox" ${m.enabled ? 'checked' : ''}>Use this product model for the forecast</label><div class="sales-assumption-grid">${select(
          'pipeline_mode',
          'Near-term sales source',
          [
            ['hybrid', 'Booked installs, then trend assumptions'],
            ['booked', 'Booked installs only'],
            ['assumptions', 'Product assumptions throughout'],
          ],
          m.pipeline_mode || 'assumptions',
        )}${input('assumptions_from', 'Trend assumptions from service month', (m.assumptions_from || m.start).slice(0, 7), 'month', 'required')}${input('model_start', 'First month', m.start.slice(0, 7), 'month', 'required')}${input('model_vat', 'VAT rate (%)', m.vat_rate, 'number', 'min="0" max="100" step="0.01" required')}${
          select(
            'churn_mode',
            'Churn follows',
            [
              ['fixed', 'Fixed lost income'],
              ['connections', 'Active connection base'],
            ],
            m.churn_mode || 'fixed',
          ) +
          input(
            'churn_reference_connections',
            'Reference live connections',
            m.churn_reference_connections ?? state.actuals.plexus?.active_connections ?? 1,
            'number',
            'min="1" max="10000000" step="1" required',
          ) +
          input(
            'churn_reference_stops',
            'Service stops / month at that base',
            m.churn_reference_stops ?? state.actuals.plexus?.churn_review?.average_services ?? 0,
            'number',
            'min="0" max="1000000" step="0.01" required',
          ) +
          input(
            'churn_per_stop',
            'Recurring income per cease (£)',
            Number(((m.churn_reference_stops || 0) > 0 ? m.churn / m.churn_reference_stops : 0).toFixed(6)),
            'number',
            'min="0" max="1000000000" step="any" required',
          ) +
          input(
            'model_churn',
            'Reference monthly income lost (£)',
            m.churn,
            'number',
            'min="0" max="1000000000" step="0.01" required',
          )
        }${select(
          'churn_vat',
          'Churn amount basis',
          [
            ['ex', 'Excluding VAT'],
            ['inc', 'Including VAT'],
          ],
          m.churn_includes_vat ? 'inc' : 'ex',
        )}${input('model_calibration', 'Unallocated recurring growth (£)', m.calibration, 'number', 'min="-1000000000" max="1000000000" step="0.01" required')}${select(
          'calibration_vat',
          'Unallocated growth basis',
          [
            ['ex', 'Excluding VAT'],
            ['inc', 'Including VAT'],
          ],
          m.calibration_includes_vat ? 'inc' : 'ex',
        )}${input('model_cost', 'Additional cash cost per connection (£)', m.unit_cost, 'number', 'min="0" max="1000000000" step="0.01" required')}${input('model_cost_growth', 'Connection cost trend (% per month)', m.cost_growth, 'number', 'min="-100" max="1000" step="0.01" required')}</div><p class="sales-model-note">Use additional costs only for expenses not already included elsewhere in the forecast. Sales frequency is averaged: one connection every three months contributes one third per month. In connection mode, ceases × income per cease sets the reference monthly loss; it scales with the active base. Lower the cease count to model an improvement. Month exceptions below can change loss for specific future months. VAT bases are explicit for each tariff and fee.</p>${salesGrowthEditor(m)}<div class="product-editor-scroll"><table class="product-editor-table"><thead><tr><th>Product / customer type</th><th>Monthly tariff / VAT</th><th>New connections</th><th>Every … months</th><th>Install fee / VAT</th><th>Volume trend % / month</th><th></th></tr></thead><tbody id="product-editor-rows">${m.products.map(productEditorRow).join('')}</tbody></table></div><button type="button" id="add-sales-product">Add product</button><div class="sales-growth-preview-heading">${input('growth_preview_month', 'Preview invoice month', salesEditorPreviewMonth || salesPreviewMonth(m), 'month', 'required')}<p id="sales-growth-preview-note" class="sales-model-note"></p></div><div id="sales-editor-preview" class="sales-editor-preview"></div><details class="sales-cost-advanced"><summary>Connection costs already included in the existing budget</summary><p class="sales-model-note">The working mode credits the assumed embedded connection costs and adds costs for forecast connections. That credit is capped at the existing outgoing cost budget. When the specific costs are known, replacement mode credits those selected forecast rows before adding the modelled connection costs.</p><div class="sales-assumption-grid">${select(
          'cost_mode',
          'Treatment',
          [
            ['delta', 'Adjust change from reference volume'],
            ['replace', 'Replace selected connection-cost rows'],
          ],
          m.cost_mode,
        )}${input('reference_connections', 'Reference installations / month', m.reference_connections, 'number', 'min="0" max="1000000" step="any" required')}${input('reference_unit_cost', 'Reference cash cost per connection (£)', m.reference_unit_cost, 'number', 'min="0" max="1000000000" step="0.01" required')}<div><button type="button" id="use-sales-reference">Use current mix as reference</button></div></div><div id="cost-replacements"><label>Included connection-cost rows to replace<select name="replace_ids" multiple size="8">${costRows.map((n) => `<option value="${esc(n.id)}" ${(m.replace_ids || []).includes(n.id) ? 'selected' : ''}>${esc(pathOf(n))}</option>`).join('')}</select></label><p class="sales-model-note">Choose connection-related rows only. Parent and child selections are counted once. Wholesale and other ongoing costs can stay in the existing budget.</p></div></details><details class="sales-month-advanced"><summary>Monthly sales, churn and growth exceptions</summary><p class="sales-model-note">Leave blank to use the normal trend. Enter the number of connections in that particular month. Changes to new recurring sales continue into later months; installation fees and costs occur once for those connections.</p>${salesMonthsEditor(m)}</details>`;
      $('add-growth-rule').onclick = () => {
        const draft = readSalesEditor({ validate: false }),
          last = [...(draft.growth_rules || [])].sort((a, b) => a.start.localeCompare(b.start)).at(-1);
        const start = last ? R.monthAdd(last.start, 1) : salesPreviewMonth(draft);
        draft.growth_rules.push({
          id: 'growth:' + crypto.randomUUID(),
          name: 'New growth rule',
          enabled: true,
          start: start + '-01',
          net_growth: 2000,
        });
        salesEditorPreviewMonth = start;
        renderSalesEditorFields(draft);
      };
      $('add-sales-product').onclick = () => {
        const draft = readSalesEditor({ validate: false });
        draft.products.push({
          id: 'product:' + crypto.randomUUID(),
          name: 'New product',
          segment: 'residential',
          monthly_price: 0,
          price_includes_vat: true,
          install_fee: 0,
          fee_includes_vat: true,
          sales_count: 0,
          sales_period: 1,
          sales_growth: 0,
        });
        renderSalesEditorFields(draft);
      };
      $('use-sales-reference').onclick = () => {
        const draft = readSalesEditor(),
          s = S.stats({ ...draft, growth_rules: [] }, salesPreviewMonth(draft));
        const f = $('sales-model-form').elements;
        f.reference_connections.value = s.connections;
        f.reference_unit_cost.value = s.unit_cost;
        updateSalesEditorPreview();
      };
      updateSalesEditorPreview();
    }
    let plexusTimer = null;
    function renderTariffChanges() {
      const rows = state.plexusData?.tariff_changes || [],
        ids = state.plexusWatch.service_ids || [];
      const upcoming = rows.filter((c) => c.state !== 'applied'),
        applied = rows.filter((c) => c.state === 'applied');
      const table = (changes) =>
        `<div class="table-scroll"><table><thead><tr><th>Service / new product</th><th>Effective</th><th>First invoice</th><th>Previous MRR</th><th>New MRR</th><th>Monthly change</th><th>Status</th></tr></thead><tbody>${changes.map((c) => `<tr><th>#${esc(c.service_id)} · ${esc(c.new_product_name)}<br><small>${esc(c.customer)}</small></th><td>${dateName(c.effective_at.slice(0, 10))}</td><td>${monthName(c.invoice_month)}</td><td>${precise.format(c.old_mrc_net)}</td><td>${precise.format(c.new_mrc_net)}</td><td>${precise.format(c.delta_mrc_net)}</td><td>${c.state === 'applied' ? 'Live' : 'Scheduled'}</td></tr>`).join('')}</tbody></table></div>`;
      // Activation and first billing can fall in different months. Keep applied
      // movements for the forecast baseline, but show them separately from upcoming work.
      return `<details id="pipeline-tariffs"><summary>Tariff changes · ${upcoming.length} upcoming${applied.length ? ` · ${applied.length} applied` : ''}</summary>
  <p class="sales-model-note">Amounts exclude VAT. Each price difference enters receipts in the first invoice month and continues in the recurring baseline.</p>
  ${upcoming.length ? table(upcoming) : '<p>No upcoming tariff changes in the latest tracked-service snapshot.</p>'}
  ${applied.length ? `<details id="pipeline-tariff-history"><summary>Applied changes · ${applied.length}</summary><p class="sales-model-note">These services are already live on their new tariff. The changes are retained to account for their first invoice and are included once in the forecast.</p>${table(applied)}</details>` : ''}
  ${(state.plexusData?.tariff_notes || []).map((n) => `<p class="sales-model-note">${esc(n)}</p>`).join('')}
  <details id="pipeline-tariff-settings"><summary>Tracked services · ${ids.length}</summary><p class="sales-model-note">The bulk report supplies installs and stops. Tariff changes are checked for the services listed here when you fetch Plexus latest.</p><form id="plexus-watch-form"><label>Service IDs to check (up to 10)<input name="service_ids" value="${esc(ids.join(', '))}" maxlength="120" placeholder="11741, 12345"></label><button type="submit">Save tracked services</button><span id="plexus-watch-note" class="muted"></span></form></details>
 </details>`;
    }
    function renderPipeline() {
      const section = $('pipeline');
      if (!state.plexusData?.synced_at) {
        section.innerHTML =
          '<p class="muted">Fetch Plexus latest to load booked installations and service movements.</p>';
        return;
      }
      const first = state.actuals.as_of.slice(0, 7),
        months = Array.from({ length: 6 }, (_, i) => R.monthAdd(first, i)),
        m = state.plan.sales_model,
        factor = 1 + (m?.vat_rate ?? 20) / 100;
      section.innerHTML = `<div class="pipeline-heading"><h2>What’s actually booked.</h2><small>Synced ${dateTimeName(state.plexusData.synced_at)}</small></div><div class="pipeline-scroll table-scroll"><table class="pipeline-table"><caption>Booked MRC and fees include VAT here. Recurring income starts in the following invoice month. Undated or overdue progress services are shown below, outside the dated forecast.</caption><thead><tr><th>Install month</th><th>Booked installs</th><th>New install MRR</th><th>Tariff MRR change</th><th>Known stops</th><th>Install fees</th><th>Recurring invoice</th><th>Forecast source</th></tr></thead><tbody>${months
        .map((period) => {
          const rows = state.plexusData.services.filter(
              (s) =>
                s.install_date &&
                s.install_date > state.actuals.as_of &&
                s.install_date.slice(0, 7) === period,
            ),
            report = state.plexusData.months.find((r) => r.month === period),
            hybrid =
              m?.enabled &&
              m.pipeline_mode === 'hybrid' &&
              period >= (m.assumptions_from || m.start).slice(0, 7);
          return `<tr><th>${monthName(period)}${period === first ? ' · remaining' : ''}</th><td>${rows.length}</td><td>${money(rows.reduce((sum, s) => sum + s.mrc_net, 0) * factor)}</td><td>${money(S.tariffMovement(state.actuals, m?.vat_rate ?? 20, R.monthAdd(period, 1)))}</td><td>${period > first ? money((report?.lost_mrc_net || 0) * factor) : 'In Xero baseline'}</td><td>${money(rows.reduce((sum, s) => sum + s.nrc_net, 0) * factor)}</td><td>${monthName(R.monthAdd(period, 1))}</td><td><span class="source-badge ${hybrid ? 'assumed' : ''}">${!m?.enabled ? 'Fixed growth' : m.pipeline_mode === 'assumptions' ? 'Product assumptions' : hybrid ? 'Booked + assumptions' : 'Booked installs'}</span></td></tr>`;
        })
        .join(
          '',
        )}</tbody></table></div><p class="sales-model-note">${m?.enabled && m.pipeline_mode === 'hybrid' ? `Booked installations drive the near term. From ${monthName(m.assumptions_from.slice(0, 7))}, the product model tops up to the assumed sales volume, including bookings once. ` : ''}Churn uses the larger of the estimated allowance and known stops, so those losses are not counted twice. Xero sets the existing recurring baseline and cash position.</p><details id="pipeline-services"><summary>${state.plexusData.services.length} services in progress · ${state.plexusData.undated_services} without an install date</summary><div class="table-scroll"><table><thead><tr><th>Service / Customer</th><th>Install date</th><th>Monthly cash</th><th>Install cash</th></tr></thead><tbody>${[
        ...state.plexusData.services,
      ]
        .sort((a, b) => (a.install_date || '9999').localeCompare(b.install_date || '9999'))
        .map(
          (s) =>
            `<tr><th>#${esc(s.id)} · ${esc(s.name)}<small>${esc(s.customer)}</small></th><td>${s.install_date ? dateName(s.install_date) + (s.install_date <= state.actuals.as_of ? ' · date passed' : '') : 'Unscheduled'}</td><td>${precise.format(s.mrc_net * factor)}</td><td>${precise.format(s.nrc_net * factor)}</td></tr>`,
        )
        .join('')}</tbody></table></div></details>${renderTariffChanges()}`;
      $('plexus-watch-form').onsubmit = async (event) => {
        event.preventDefault();
        const raw = event.target.elements.service_ids.value.trim(),
          ids = [...new Set(raw ? raw.split(/[\s,]+/) : [])];
        if (ids.length > 10 || ids.some((id) => !/^[1-9][0-9]{0,9}$/.test(id))) {
          $('plexus-watch-note').textContent = 'Enter up to 10 valid service IDs.';
          return;
        }
        const button = event.target.querySelector('button');
        button.disabled = true;
        try {
          state.plexusWatch = await api('plexus-watch', { service_ids: ids });
          $('plexus-watch-note').textContent = 'Saved. Fetch Plexus latest to check these services.';
        } catch (e) {
          $('plexus-watch-note').textContent = e.message;
        } finally {
          button.disabled = false;
        }
      };
    }
    async function checkPlexusSync() {
      try {
        const job = await api('plexus-sync');
        state.plexusSyncJob = job;
        renderSourceButtons();
        const active = ['queued', 'running', 'paused'].includes(job.status);
        $('plexus-refresh').disabled = active || job.next_allowed > Date.now() / 1000;
        $('plexus-status').hidden = !active && job.status !== 'error';
        $('plexus-status').textContent = job.message || '';
        if (job.synced_at && (!state.plexusData?.synced_at || job.synced_at > state.plexusData.synced_at)) {
          state.plexusData = await api('plexus');
          state.actuals.plexus = state.plexusData;
          render();
        }
        clearTimeout(plexusTimer);
        if (active) plexusTimer = setTimeout(checkPlexusSync, 4000);
      } catch (e) {
        $('plexus-status').textContent = e.message;
        $('plexus-status').hidden = false;
      }
    }
    $('plexus-refresh').onclick = async () => {
      try {
        $('plexus-refresh').disabled = true;
        await api('plexus-refresh', {});
        checkPlexusSync();
      } catch (e) {
        $('plexus-refresh').disabled = false;
        alertError(e);
      }
    };
    function openSalesEditor(ruleId = null) {
      if (!state.plan.sales_model) return;
      const rule =
        typeof ruleId === 'string' && state.plan.sales_model.growth_rules?.find((r) => r.id === ruleId);
      salesEditorPreviewMonth = rule ? rule.start.slice(0, 7) : salesPreviewMonth(state.plan.sales_model);
      renderSalesEditorFields(structuredClone(state.plan.sales_model));
      $('sales-model-dialog').showModal();
      if (rule)
        requestAnimationFrame(() => {
          const row = document.querySelector('[data-growth-row="' + rule.id + '"]');
          row?.scrollIntoView({ block: 'center', behavior: 'instant' });
          row?.querySelector('[data-growth-field="name"]')?.focus({ preventScroll: true });
        });
    }
    $('go-models').onclick = () => switchTab('models', true);
    $('edit-sales-model').onclick = openSalesEditor;
    $('close-sales-model').onclick = () => $('sales-model-dialog').close();
    $('cancel-sales-model').onclick = () => $('sales-model-dialog').close();
    $('sales-model-form').addEventListener('input', updateSalesEditorPreview);
    $('sales-model-form').addEventListener('change', updateSalesEditorPreview);
    $('sales-model-form').addEventListener('click', (event) => {
      const growth = event.target.closest('[data-remove-growth]');
      if (growth) {
        const draft = readSalesEditor({ validate: false });
        draft.growth_rules = draft.growth_rules.filter((r) => r.id !== growth.dataset.removeGrowth);
        renderSalesEditorFields(draft);
        return;
      }
      const remove = event.target.closest('[data-remove-product]');
      if (!remove) return;
      const draft = readSalesEditor({ validate: false }),
        id = remove.dataset.removeProduct;
      draft.products = draft.products.filter((p) => p.id !== id);
      for (const o of Object.values(draft.overrides || {})) if (o.sales) delete o.sales[id];
      renderSalesEditorFields(draft);
    });
    $('sales-model-form').addEventListener('submit', (event) => {
      event.preventDefault();
      const previous = state.plan.sales_model;
      try {
        const draft = readSalesEditor();
        if (!draft.products.length) throw Error('Keep at least one product in the model.');
        state.plan.sales_model = draft;
        render();
        changed();
        $('sales-model-dialog').close();
      } catch (e) {
        state.plan.sales_model = previous;
        $('sales-model-error').textContent = e.message;
        $('sales-model-error').hidden = false;
      }
    });
    $('models-panel').addEventListener('click', (event) => {
      const button = event.target.closest('[data-growth-edit]');
      if (button) openSalesEditor(button.dataset.growthEdit);
    });
    $('models-panel').addEventListener('change', (event) => {
      const input = event.target.closest('[data-growth-toggle]');
      if (!input) return;
      const rule = state.plan.sales_model.growth_rules.find((r) => r.id === input.dataset.growthToggle),
        previous = rule.enabled;
      try {
        rule.enabled = input.checked;
        render();
        changed();
        document.querySelector('[data-growth-toggle="' + rule.id + '"]')?.focus({ preventScroll: true });
      } catch (e) {
        rule.enabled = previous;
        render();
        alertError(e);
      }
    });
    $('sales-model-mode').onchange = () => {
      const previous = state.plan.sales_model.enabled;
      try {
        state.plan.sales_model.enabled = $('sales-model-mode').value === 'products';
        render();
        changed();
      } catch (e) {
        state.plan.sales_model.enabled = previous;
        alertError(e);
      }
    };
    return {
      renderRecurring,
      renderProductCatalog,
      openSalesEditor,
      checkPlexusSync,
    };
  }
  return { create };
});
