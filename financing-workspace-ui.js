/** Funding model controls and dialogs. Each proposed save is calculated before committing the assumption. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalFinancingWorkspaceUI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function create({
    state,
    $,
    R,
    esc,
    money,
    precise,
    dateName,
    monthName,
    render,
    changed,
    alertError,
    loanMetric,
    clearLoanDetails,
  }) {
    let financingEditing = null,
      displayedFinancingModel = null,
      financingEditorReturn = null,
      financingRatePeriod = null;
    function updateRepaymentInputs() {
      for (const row of $('financing-targets').querySelectorAll('.financing-target-row')) {
        const checked = row.querySelector('[name="replace_ids"]').checked,
          mode = row.querySelector('[data-repayment-mode]'),
          label = row.querySelector('.financing-target-amount'),
          input = label.querySelector('input');
        mode.disabled = !checked;
        label.hidden = !checked || mode.value !== 'partial';
        input.required = !label.hidden;
        input.disabled = label.hidden;
      }
      updateFinancingTargetQuotes();
    }
    $('financing-targets').addEventListener('change', updateRepaymentInputs);
    // Top controls use the same saved model flags and enable/disable path as the Loans table.
    function modelButtonsMarkup(configs) {
      return configs
        .map((c) => {
          const amount = Number(c.amount),
            scaled = amount >= 1000000 ? amount / 1000000 : amount / 1000,
            suffix = amount >= 1000000 ? 'mil' : 'k',
            funding =
              amount === 0
                ? 'Set amount'
                : amount >= 1000
                  ? '£' +
                    scaled.toLocaleString('en-GB', {
                      maximumFractionDigits: 1,
                    }) +
                    suffix
                  : money(amount),
            name = String(c.name)
              .toLowerCase()
              .replace(/[£,\s]/g, ''),
            hasAmount = [
              String(amount),
              amount / 1000 + 'k',
              amount / 1000000 + 'm',
              amount / 1000000 + 'mil',
            ].some((value) => name.includes(value));
          return `<div class="financing-model-button-group ${c.enabled ? 'is-active' : ''}" data-model-id="${esc(c.id)}" role="group" aria-label="${esc(c.name)} funding model"><button type="button" class="financing-model-toggle" data-toggle-financing="${esc(c.id)}" aria-pressed="${!!c.enabled}" aria-label="Include ${esc(c.name)} funding model in the forecast"><span>${esc(c.name)}</span>${c.type === 'sales_advance' && c.strategy === 'buffer' ? '<small>£25k steps · Auto</small>' : hasAmount && c.type !== 'revolving' && c.type !== 'overdraft' ? '' : `<small>${esc(funding + (c.type === 'overdraft' ? ' limit · As used' : c.type === 'revolving' ? ' limit · ' + (c.strategy === 'buffer' ? 'Auto' : c.strategy === 'staged' ? 'Manual' : 'Upfront') : ''))}</small>`}</button><button type="button" class="financing-model-edit" data-financing-model="${esc(c.id)}" aria-label="Edit ${esc(c.name)} funding model" title="Edit ${esc(c.name)} funding model"><svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m12.5 3.5 4 4M3.5 16.5l4-1 10-10a1.5 1.5 0 0 0-4-4l-10 10-1 4Z"/></svg></button></div>`;
        })
        .join('');
    }
    function renderFinancingModels() {
      const configs = state.plan.financing_models || [],
        items = state.model.financingModels || [];
      const host = $('financing-model-toggles');
      if (host) {
        host.innerHTML = modelButtonsMarkup(configs);
        for (const group of host.querySelectorAll('[data-model-id]')) {
          const colour = globalThis.CanonicalModelColours?.forModel(group.dataset.modelId) || {
            stroke: '#8b66b2',
            background: '#f0e8f8',
            border: '#b49bcf',
          };
          for (const key of ['stroke', 'background', 'border'])
            group.style.setProperty('--model-' + key, colour[key]);
        }
        host.hidden = !configs.length;
      }
      $('financing-models').innerHTML = configs.length
        ? `<div class="table-scroll loans-table-scroll"><table class="loan-offers-table"><caption>Funding offers · editable scenarios included when selected</caption><thead><tr><th>Offer</th><th>Total funding</th><th>Monthly payment</th><th>Rate / term</th><th>Drawdown</th><th>First payment</th><th>Include</th><th></th></tr></thead><tbody>${configs
            .map((c) => {
              const info = items.find((m) => m.id === c.id);
              if (c.type === 'sales_advance') return pipeView.offerRow(c, info);
              if (c.type === 'equity')
                return `<tr><th>${esc(c.name)}<small>New shares · ${c.enabled ? 'Included' : 'Switched off'}</small></th><td>${money(c.amount)}</td><td>None</td><td>Equity · no repayment</td><td>${dateName(c.drawdown)}</td><td>None</td><td><input type="checkbox" data-toggle-financing="${esc(c.id)}" ${c.enabled ? 'checked' : ''} aria-label="Include ${esc(c.name)}"></td><td><button type="button" data-financing-model="${esc(c.id)}">Edit / balances</button></td></tr>`;
              if (c.type === 'revolving') return revolvingView.offerRow(c, info);
              if (c.type === 'overdraft') return overdraftView.offerRow(c, info);
              return `<tr><th>${esc(c.name)}<small>${info?.error ? esc(info.error) : info?.effective ? 'Included in forecast' : info?.funding_shortfall ? 'Switched off · ' + money(info.funding_shortfall) + ' funding shortfall' : 'Switched off'}</small></th><td>${info?.pending_amount ? 'Enter amount' : money(c.amount)}${info?.grant ? `<small class="offer-grant">${money(info.grant)} grant · ${money(info.principal)} loan</small>` : ''}</td><td>${info?.pending_amount ? '—' : money(info?.payment || 0)}${c.repayment_style === 'interest_only' ? '<small>Interest only · capital at end</small>' : c.repayment_style === 'interest_then_amortising' ? '<small>Then ' + money(info?.capital_payment || 0) + ' capital + interest</small>' : ''}</td><td>${esc(CanonicalBorrowingRates.label(c))}<small>${c.repayment_style === 'interest_then_amortising' ? CanonicalFinancingModels.repaymentTiming(c).interest_only_months + ' interest-only + ' + c.term + ' capital payments' : CanonicalFinancingModels.repaymentTiming(c).repayment_months + ' monthly ' + (c.repayment_style === 'interest_only' ? 'interest payments' : 'payments')}</small></td><td>${dateName(c.drawdown)}</td><td>${dateName(c.first_payment)}</td><td><label class="model-switch"><input type="checkbox" data-toggle-financing="${esc(c.id)}" ${c.enabled ? 'checked' : ''} aria-label="Include ${esc(c.name)} funding model"></label></td><td><div class="loan-row-actions"><button type="button" data-financing-model="${esc(c.id)}">Edit</button><button type="button" data-open-financing="${esc(c.id)}" ${info?.error ? 'disabled' : ''}>Schedule</button></div></td></tr>`;
            })
            .join('')}</tbody></table></div>`
        : '<p>No loan offers saved.</p>';
    }
    function openFinancingEditor(id) {
      const config = state.plan.financing_models?.find((c) => c.id === id);
      if (!config) return;
      if (config.type === 'sales_advance') {
        pipeView.open(id);
        return;
      }
      if (config.type === 'equity') {
        equityView.open(id);
        return;
      }
      financingEditing = id;
      revolvingView.deactivate();
      overdraftView.deactivate();
      borrowingTabs.open(
        config.type === 'revolving'
          ? 'revolving'
          : config.type === 'overdraft'
            ? 'overdraft'
            : 'term',
      );
      const facility = config.type === 'revolving',
        overdraft = config.type === 'overdraft',
        credit = facility || overdraft,
        f = $('financing-model-form').elements;
      f.name.value = config.name;
      f.borrowing_type.value = overdraft
        ? 'overdraft'
        : facility
          ? 'revolving'
          : config.repayment_style || 'amortising';
      f.borrowing_type.disabled = credit;
      $('financing-model-title').textContent = config.name;
      $('borrowing-amount-label').textContent = credit ? 'Credit limit (£)' : 'Total funding (£)';
      $('borrowing-term-label').textContent = overdraft
        ? 'Projection horizon (months)'
        : facility
          ? 'Facility term (months) · awaiting confirmation'
          : 'Repayment term (months)';
      $('financing-model-dialog').classList.toggle('facility-dialog', credit);
      $('financing-term-fields').hidden = credit;
      $('financing-overdraft-fields').hidden = !overdraft;
      $('financing-facility-fields').hidden = !facility;
      for (const el of $('financing-term-fields').querySelectorAll('input,select,button'))
        el.disabled = credit;
      for (const el of document.querySelectorAll(
        '[data-borrowing-kind="revolving"] input,[data-borrowing-kind="revolving"] select,[data-borrowing-kind="revolving"] button,#financing-facility-fields input,#financing-facility-fields select,#financing-facility-fields button',
      ))
        el.disabled = !facility;
      for (const el of document.querySelectorAll(
        '[data-borrowing-kind="overdraft"] input,[data-borrowing-kind="overdraft"] select,[data-borrowing-kind="overdraft"] textarea',
      ))
        el.disabled = !overdraft;
      f.rate.value = config.rate;
      f.interest_basis.value = config.interest_basis || 'balance';
      f.rate_period.value = CanonicalBorrowingRates.period(config);
      financingRatePeriod = f.rate_period.value;
      updateBorrowingRate();
      $('financing-model-error').hidden = true;
      f.first_payment.setCustomValidity('');
      const earliest = new Date(state.actuals.as_of + 'T12:00:00Z');
      earliest.setUTCDate(earliest.getUTCDate() + 1);
      f.drawdown.min = earliest.toISOString().slice(0, 10);
      if (facility) {
        revolvingView.open(id);
        return;
      }
      if (overdraft) {
        f.drawdown.min = '';
        overdraftView.open(id);
        return;
      }
      for (const key of ['amount', 'rate', 'term', 'fees', 'drawdown', 'first_payment'])
        f[key].value = key === 'amount' && config[key] === 0 ? '' : config[key];
      f.term.value =
        config.repayment_style === 'interest_then_amortising'
          ? config.term
          : CanonicalFinancingModels.repaymentTiming(config).repayment_months;
      f.capital_start.value =
        config.capital_start ||
        R.dayInMonth(
          R.monthAdd(config.first_payment, 12),
          Number(config.first_payment.slice(8, 10)),
        );
      f.amount.placeholder = 'Enter loan amount';
      f.grant_percent.value = config.grant_percent ?? 0;
      f.enabled.checked = config.enabled;
      const next = new Date(state.actuals.as_of + 'T12:00:00Z');
      next.setUTCDate(next.getUTCDate() + 1);
      f.drawdown.min = next.toISOString().slice(0, 10);
      // Keep saved selections visible when a newer Xero snapshot clears a loan or
      // removes its row. Shared targets stay selectable; allocation caps the cash.
      const selected = new Set([
        ...config.replace_ids,
        ...Object.keys(config.partial_repayments || {}),
      ]);
      const choices = R.adjustedSnapshot(state.actuals, state.plan).loans.filter(
        (l) =>
          selected.has(l.line_id) ||
          (l.balance > 0 &&
            state.model.map.has(l.line_id) &&
            state.model.resolved.get(l.line_id)?.loan),
      );
      for (const line_id of selected)
        if (!choices.some((l) => l.line_id === line_id))
          choices.push({
            line_id,
            name: state.model.map.get(line_id)?.label || line_id,
            balance: null,
          });
      $('financing-targets').innerHTML =
        choices
          .map((l) => {
            const partial = config.partial_repayments?.[l.line_id],
              checked = config.replace_ids.includes(l.line_id) || partial !== undefined;
            return `<div class="financing-target-row" data-target-id="${esc(l.line_id)}"><label class="financing-target-name"><input type="checkbox" name="replace_ids" value="${esc(l.line_id)}" ${checked ? 'checked' : ''}><span>${esc(l.name)}<small><strong data-target-balance>Projected balance at funding</strong></small><small>${l.balance === null ? 'Not in the latest Xero snapshot' : (l.adjusted ? 'Canonical · ' + precise.format(l.balance) + ' · raw Xero ' + precise.format(l.xero_balance) : 'Xero · ' + precise.format(l.balance)) + ' at ' + dateName(state.actuals.as_of)}</small><small data-target-effect hidden></small></span></label><select data-repayment-mode aria-label="Repayment type for ${esc(l.name)}"><option value="full" ${partial === undefined ? 'selected' : ''}>Repay in full</option><option value="partial" ${partial !== undefined ? 'selected' : ''}>Partial repayment</option></select><label class="financing-target-amount">Amount (£)<input type="number" data-partial-amount aria-label="Partial repayment for ${esc(l.name)}" min="0.01" max="1000000000" step="0.01" value="${partial ?? ''}"></label></div>`;
          })
          .join('') || '<p>No fixed-term loans are available to refinance.</p>';
      updateRepaymentInputs();
      updateFinancingTiming();
      $('financing-model-error').hidden = true;
      $('financing-model-dialog').showModal();
    }
    // Translate the shared editor fields into a proposed financing model before it can be saved.
    function readFinancingDraft() {
      const original = state.plan.financing_models?.find((c) => c.id === financingEditing);
      if (!original || ['revolving', 'overdraft'].includes(original.type)) return null;
      const f = $('financing-model-form').elements,
        next = {
          ...original,
          name: f.name.value.trim(),
          rate_period: f.rate_period.value,
          repayment_style: f.borrowing_type.value,
        };
      for (const key of ['amount', 'rate', 'term', 'fees']) next[key] = Number(f[key].value);
      next.term_basis = 'repayments';
      if (next.repayment_style === 'interest_then_amortising')
        next.capital_start = f.capital_start.value;
      else delete next.capital_start;
      if (Number(f.grant_percent.value) || next.grant_percent !== undefined)
        next.grant_percent = Number(f.grant_percent.value);
      for (const key of ['drawdown', 'first_payment']) next[key] = f[key].value;
      next.enabled = f.enabled.checked;
      delete next.holiday_months;
      delete next.holiday_interest;
      next.replace_ids = [];
      const partial = {};
      for (const input of $('financing-targets').querySelectorAll(
        'input[name="replace_ids"]:checked',
      )) {
        const row = input.closest('.financing-target-row');
        if (row.querySelector('[data-repayment-mode]').value === 'partial')
          partial[input.value] = Number(row.querySelector('[data-partial-amount]').value);
        else next.replace_ids.push(input.value);
      }
      if (Object.keys(partial).length || next.partial_repayments !== undefined)
        next.partial_repayments = partial;
      return next;
    }
    // Recalculate the displayed target quotes when the proposal changes.
    function updateFinancingTargetQuotes() {
      const draft = readFinancingDraft();
      if (!draft) return;
      const rows = [...$('financing-targets').querySelectorAll('[data-target-id]')],
        preview = CanonicalFinancingModels.quoteTargets(
          state.actuals,
          state.plan,
          draft,
          R,
          rows.map((row) => row.dataset.targetId),
        ),
        quotes = new Map(preview.quotes.map((q) => [q.loan_id, q]));
      for (const row of rows) {
        const quote = quotes.get(row.dataset.targetId),
          balance = row.querySelector('[data-target-balance]'),
          effect = row.querySelector('[data-target-effect]'),
          checked = row.querySelector('[name="replace_ids"]').checked,
          error = preview.error || quote?.error;
        if (error || !quote) {
          balance.textContent = 'Balance at funding unavailable';
          effect.textContent = error || 'Review the loan terms.';
          effect.hidden = false;
          continue;
        }
        balance.textContent =
          'Projected ' + precise.format(quote.balance_before) + ' on ' + dateName(draft.drawdown);
        effect.hidden = !checked;
        effect.textContent = quote.already_repaid
          ? 'Already cleared · no duplicate repayment'
          : Object.prototype.hasOwnProperty.call(draft.partial_repayments || {}, quote.loan_id)
            ? 'Repay ' +
              precise.format(quote.amount) +
              ' · ' +
              precise.format(quote.remaining) +
              ' remains'
            : 'Repay in full on funding';
      }
    }
    function updateBorrowingRate() {
      const f = $('financing-model-form').elements,
        config = state.plan?.financing_models?.find((c) => c.id === financingEditing);
      if (!config) return;
      const quote = {
        ...config,
        rate: Number(f.rate.value),
        rate_period: f.rate_period.value,
        ...(config.type === 'revolving' ? { interest_basis: f.interest_basis.value } : {}),
      };
      f.rate.max = CanonicalBorrowingRates.maximum(quote);
      f.rate_period.querySelector('[value="effective_annual"]').disabled =
        quote.interest_basis === 'flat';
      f.rate_period.querySelector('[value="monthly"]').textContent =
        quote.interest_basis === 'flat' ? 'Monthly (flat)' : 'Monthly';
      f.rate_period.querySelector('[value="annual"]').textContent =
        quote.interest_basis === 'flat' ? 'Annual (flat)' : 'Annual (nominal)';
      try {
        CanonicalBorrowingRates.validate(quote);
        $('borrowing-rate-hint').textContent =
          CanonicalBorrowingRates.equivalent(quote) +
          '. Changing the period converts the rate and preserves the cost. Fees are separate.';
      } catch (e) {
        $('borrowing-rate-hint').textContent = e.message;
      }
    }
    $('financing-model-form').elements.rate.addEventListener('input', updateBorrowingRate);
    $('financing-model-form').elements.rate_period.addEventListener('change', () => {
      const f = $('financing-model-form').elements;
      try {
        f.rate.value = CanonicalBorrowingRates.convert(
          Number(f.rate.value),
          financingRatePeriod || f.rate_period.value,
          f.rate_period.value,
        );
        financingRatePeriod = f.rate_period.value;
        updateBorrowingRate();
      } catch (e) {
        $('borrowing-rate-hint').textContent = e.message;
      }
    });
    $('financing-model-form').addEventListener('input', updateFinancingTargetQuotes);
    $('financing-model-form').addEventListener('change', (event) => {
      if (!event.target.closest('#financing-targets')) updateFinancingTargetQuotes();
    });
    function updateFinancingTiming() {
      const f = $('financing-model-form').elements,
        hint = $('financing-timing-hint');
      f.first_payment.setCustomValidity('');
      f.capital_start.setCustomValidity('');
      if (
        state.plan?.financing_models?.find((c) => c.id === financingEditing)?.type &&
        ['revolving', 'overdraft'].includes(
          state.plan.financing_models.find((c) => c.id === financingEditing).type,
        )
      )
        return;
      const phased = f.borrowing_type.value === 'interest_then_amortising';
      $('financing-capital-start').hidden = !phased;
      f.capital_start.disabled = !phased;
      $('borrowing-term-label').textContent = phased
        ? 'Capital repayment term (months)'
        : 'Repayment term (months)';
      $('financing-first-payment-label').textContent = phased
        ? 'First interest payment'
        : 'First payment date';
      $('financing-term-explanation').textContent = phased
        ? 'Interest is paid monthly from the first payment date. Capital and interest repayments begin on the second date, over the capital repayment term. No interest is added before the first payment. Grant funding and upfront fees are received or paid once on funding.'
        : 'The repayment term is the number of monthly payments, counted from the first payment date. Moving that date moves the final payment. Principal stays unchanged until then; no interest is added before repayments start. The grant is included in total funding and arrives once with the loan. Fees are paid once on funding.';
      if (!f.drawdown.value || !f.first_payment.value || !f.term.value) {
        hint.textContent = 'Enter the funding date, first payment date and repayment term.';
        return;
      }
      try {
        const timing = CanonicalFinancingModels.repaymentTiming({
            drawdown: f.drawdown.value,
            first_payment: f.first_payment.value,
            term: Number(f.term.value),
            term_basis: 'repayments',
            repayment_style: f.borrowing_type.value,
            capital_start: f.capital_start.value,
          }),
          last = R.dayInMonth(
            R.monthAdd(f.first_payment.value, timing.repayment_months - 1),
            Number((phased ? f.capital_start.value : f.first_payment.value).slice(8, 10)),
          );
        hint.textContent = phased
          ? timing.interest_only_months +
            ' monthly interest-only payments from ' +
            dateName(f.first_payment.value) +
            '; then ' +
            timing.capital_months +
            ' capital and interest payments from ' +
            dateName(f.capital_start.value) +
            ' to ' +
            dateName(last) +
            '.'
          : timing.repayment_months +
            ' monthly ' +
            (timing.repayment_months === 1 ? 'payment' : 'payments') +
            ' from ' +
            dateName(f.first_payment.value) +
            ' to ' +
            dateName(last) +
            (f.borrowing_type.value === 'interest_only'
              ? '. Principal is repaid with the final interest payment.'
              : '. Principal stays unchanged until repayments begin.');
      } catch (e) {
        hint.textContent = e.message;
        (phased ? f.capital_start : f.first_payment).setCustomValidity(e.message);
      }
    }
    for (const key of ['drawdown', 'first_payment', 'capital_start', 'term'])
      $('financing-model-form').elements[key].addEventListener('input', updateFinancingTiming);
    $('financing-model-form').elements.borrowing_type.addEventListener(
      'change',
      updateFinancingTiming,
    );
    function closeFinancingEditor() {
      $('financing-model-dialog').close();
    }
    $('close-financing-model').onclick = closeFinancingEditor;
    $('cancel-financing-model').onclick = closeFinancingEditor;
    $('financing-model-dialog').addEventListener('close', () => {
      financingEditing = null;
      if (financingEditorReturn) {
        const id = financingEditorReturn;
        financingEditorReturn = null;
        openFinancingDetails(id);
      }
    });
    $('financing-model-form').onsubmit = (event) => {
      event.preventDefault();
      if (
        state.plan.financing_models.find((c) => c.id === financingEditing)?.type === 'overdraft'
      ) {
        overdraftView.save();
        return;
      }
      if (
        state.plan.financing_models.find((c) => c.id === financingEditing)?.type === 'revolving'
      ) {
        revolvingView.save();
        return;
      }
      const previous = state.plan.financing_models,
        index = previous.findIndex((c) => c.id === financingEditing),
        next = readFinancingDraft();
      state.plan.financing_models = previous.map((c, i) => (i === index ? next : c));
      try {
        if (!next.name) throw Error('Give the model a name.');
        const check = R.forecast(state.actuals, state.plan, {
            start: state.viewStart,
          }),
          info = check.financingModels.find((c) => c.id === next.id);
        if (info.error) throw Error(info.error);
        render(check);
        changed();
        $('financing-model-dialog').close();
      } catch (e) {
        state.plan.financing_models = previous;
        $('financing-model-error').textContent = e.message;
        $('financing-model-error').hidden = false;
      }
    };
    // Toggle the proposed flags, validate once, then reuse that model for rendering.
    // On rejection restore the original array before exposing the error.
    // Pipe alternatives share one captured offer; switch between them, rather
    // than double-counting two incompatible funding scenarios.
    function withPipeAlternative(configs, next) {
      return configs.map((c) =>
        c.id === next.id
          ? next
          : next.enabled && next.type === 'sales_advance' && c.type === 'sales_advance'
            ? { ...c, enabled: false }
            : c,
      );
    }
    function setModelEnabled(id, enabled, source) {
      const config = state.plan.financing_models.find((c) => c.id === id);
      if (enabled && config?.amount === 0) {
        if (source?.matches('input')) source.checked = false;
        openFinancingEditor(id);
        return;
      }
      const previous = state.plan.financing_models,
        hostId = source?.closest('#financing-model-toggles,#financing-models')?.id,
        kind = source?.matches('input') ? 'input' : 'button';
      const restoreFocus = () => {
        if (hostId)
          [...($(hostId)?.querySelectorAll(kind + '[data-toggle-financing]') || [])]
            .find((el) => el.dataset.toggleFinancing === id)
            ?.focus({ preventScroll: true });
      };
      state.plan.financing_models =
        config?.type === 'sales_advance'
          ? withPipeAlternative(previous, { ...config, enabled })
          : previous.map((c) => (c.id === id ? { ...c, enabled } : c));
      try {
        const check = R.forecast(state.actuals, state.plan, {
            start: state.viewStart,
          }),
          info = check.financingModels.find((m) => m.id === id);
        if (enabled && info?.error) throw Error(info.error);
        render(check);
        changed();
        restoreFocus();
      } catch (e) {
        state.plan.financing_models = previous;
        render();
        alertError(e);
        restoreFocus();
      }
    }
    document.addEventListener('change', (event) => {
      const input = event.target.closest('input[data-toggle-financing]');
      if (input) setModelEnabled(input.dataset.toggleFinancing, input.checked, input);
    });
    function openFinancingDetails(id) {
      const info = state.model.financingModels?.find((m) => m.id === id);
      if (info?.config && ['revolving', 'overdraft', 'sales_advance'].includes(info.config.type)) {
        openFinancingEditor(id);
        return;
      }
      if (info?.pending_amount) {
        openFinancingEditor(id);
        return;
      }
      if (!info || info.error) return;
      const c = info.config;
      displayedFinancingModel = id;
      clearLoanDetails();
      $('loan-detail-kind').textContent =
        'Loan model · ' + (info.effective ? 'included in forecast' : 'preview · switched off');
      $('loan-detail-title').textContent = c.name + ' · ' + money(c.amount);
      const metrics = [
        loanMetric(
          'Repayable loan principal',
          precise.format(info.principal),
          CanonicalBorrowingRates.label(c) + ' · ' + info.repayment_months + ' monthly payments',
        ),
        loanMetric(
          c.repayment_style === 'interest_only'
            ? 'Monthly interest'
            : c.repayment_style === 'interest_then_amortising'
              ? 'Initial monthly interest'
              : 'Monthly repayment',
          precise.format(info.payment),
          'First payment ' +
            dateName(c.first_payment) +
            (c.repayment_style === 'interest_only'
              ? ' · principal due ' + dateName(info.schedule.at(-1)?.date)
              : c.repayment_style === 'interest_then_amortising'
                ? ' · then ' +
                  precise.format(info.capital_payment) +
                  ' from ' +
                  dateName(c.capital_start)
                : ''),
        ),
        loanMetric(
          info.funding_shortfall ? 'Funding shortfall' : 'Cash left on funding',
          precise.format(info.funding_shortfall || info.surplus),
          'After settlements and fees',
        ),
        loanMetric(
          'Total interest',
          precise.format(info.total_interest),
          c.repayment_style === 'interest_only'
            ? 'Interest on outstanding principal; capital repaid at the end'
            : c.repayment_style === 'interest_then_amortising'
              ? 'Interest-only phase, then reducing-balance repayments'
              : 'Monthly reducing balance from the first payment',
        ),
      ];
      const settle = info.settlements.length
        ? `<div class="table-scroll"><table><thead><tr><th>Repayment on ${dateName(c.drawdown)}</th><th>Amount</th><th>Balance left</th></tr></thead><tbody>${info.settlements.map((s) => `<tr><th>${esc(s.name)}<small>${s.already_repaid ? 'Already cleared · no duplicate repayment' : s.fully_repaid ? 'Repaid in full' : precise.format(s.monthly_payment) + ' monthly continues'}</small></th><td>${precise.format(s.amount)}</td><td>${precise.format(s.remaining)}</td></tr>`).join('')}</tbody></table></div>`
        : '';
      const cash = `<dl class="financing-cash-breakdown"><div><dt>Loan advance · ${dateName(c.drawdown)}</dt><dd>${precise.format(info.principal)}</dd></div>${info.grant ? `<div><dt>Grant funding · ${c.grant_percent}%</dt><dd>${precise.format(info.grant)}</dd></div>` : ''}<div><dt>Existing loan settlements</dt><dd>${precise.format(-info.settlements.reduce((v, s) => v + s.amount, 0))}</dd></div><div><dt>Upfront fees</dt><dd>${precise.format(-c.fees)}</dd></div><div><dt>Cash retained from the advance</dt><dd>${precise.format(info.surplus)}</dd></div></dl>`;
      const table = `<div class="table-scroll loan-schedule-scroll" tabindex="0" aria-label="${esc(c.name)} model repayment schedule"><table class="loan-schedule-table"><thead><tr><th>Payment date</th><th>Payment</th><th>Interest</th><th>Capital</th><th>Closing balance</th></tr></thead><tbody>${info.schedule.map((p) => `<tr><th>${dateName(p.date)}</th><td>${precise.format(p.payment)}</td><td>${precise.format(p.interest)}</td><td>${precise.format(p.principal)}</td><td>${precise.format(p.balance)}</td></tr>`).join('')}</tbody><tfoot><tr><th>Total</th><td>${precise.format(info.total_payment)}</td><td>${precise.format(info.payment_interest)}</td><td>${precise.format(info.repayment_principal)}</td><td>£0.00</td></tr></tfoot></table></div>`;
      const repaymentSummary =
        c.repayment_style === 'interest_then_amortising'
          ? info.interest_only_months +
            ' monthly interest-only payments from ' +
            dateName(c.first_payment) +
            '; then ' +
            info.capital_months +
            ' capital and interest payments from ' +
            dateName(c.capital_start) +
            ' to ' +
            dateName(info.schedule.at(-1)?.date) +
            '.'
          : info.repayment_months +
            ' monthly repayments from ' +
            dateName(c.first_payment) +
            ' to ' +
            dateName(info.schedule.at(-1)?.date) +
            '.';
      const repaymentNote =
        c.repayment_style === 'interest_only'
          ? 'Monthly payments cover interest only; ' +
            precise.format(info.principal) +
            ' capital is due with the final payment. No interest is added before the first payment.'
          : c.repayment_style === 'interest_then_amortising'
            ? 'Principal stays unchanged during the interest-only phase, then is repaid over the specified capital term. No interest is added before the first payment.'
            : 'Principal stays unchanged until repayments begin; no interest is added before the first payment.';
      $('loan-detail-content').innerHTML =
        `<div class="loan-detail-metrics">${metrics.join('')}</div>${cash}<p class="loan-detail-basis"><strong>${esc(repaymentSummary)}</strong> ${esc(repaymentNote)}</p>${settle}<p class="loan-detail-basis">Funding and repayment dates are editable planning assumptions. ${info.grant ? 'The grant forms part of total funding and is received once with the loan; it carries no interest or repayments. ' : ''}Settlements use Xero principal, less scheduled capital paid before funding; any settlement charges need to be included in fees. Full repayments stop future instalments. Partial repayments keep the existing monthly payment and bring the payoff forward. Opening cash comes from Xero.</p><div class="loan-schedule-heading"><h3>${info.repayment_months} monthly repayments</h3><span>Final payment ${dateName(info.schedule.at(-1)?.date)}</span></div>${table}`;
      $('edit-loan-detail').textContent = 'Edit funding model';
      $('loan-detail-dialog').showModal();
    }
    const pipeView = CanonicalPipeAdvanceUI.create({
      getState: () => ({ actuals: state.actuals, plan: state.plan, model: state.model }),
      R,
      $,
      esc,
      money,
      precise,
      dateName,
      save: (next) => {
        const previous = state.plan.financing_models;
        state.plan.financing_models = withPipeAlternative(previous, next);
        try {
          const check = R.forecast(state.actuals, state.plan, { start: state.viewStart });
          const info = check.financingModels.find((c) => c.id === next.id);
          if (info.error) throw Error(info.error);
          render(check);
          changed();
        } catch (e) {
          state.plan.financing_models = previous;
          throw e;
        }
      },
    });
    const revolvingView = CanonicalRevolvingCreditUI.create({
      getState: () => ({
        actuals: state.actuals,
        plan: state.plan,
        model: state.model,
      }),
      R,
      $,
      esc,
      money,
      dateName,
      monthName,
      saveModel: (next) => {
        const previous = state.plan.financing_models;
        state.plan.financing_models = previous.map((c) => (c.id === next.id ? next : c));
        try {
          const check = R.forecast(state.actuals, state.plan, {
              start: state.viewStart,
            }),
            info = check.financingModels.find((c) => c.id === next.id);
          if (next.enabled && info?.error) throw Error(info.error);
          render(check);
          changed();
        } catch (e) {
          state.plan.financing_models = previous;
          throw e;
        }
      },
    });
    const overdraftView = CanonicalOverdraftUI.create({
      getState: () => ({
        actuals: state.actuals,
        plan: state.plan,
        model: state.model,
      }),
      R,
      $,
      esc,
      money,
      dateName,
      monthName,
      saveModel: (next) => {
        const previous = state.plan.financing_models;
        state.plan.financing_models = previous.map((c) => (c.id === next.id ? next : c));
        try {
          render();
          changed();
        } catch (e) {
          state.plan.financing_models = previous;
          throw e;
        }
      },
    });
    const borrowingTabs = CanonicalBorrowingEditorTabs.create({
      $,
      dateName,
      getKind: () =>
        state.plan?.financing_models?.find((c) => c.id === financingEditing)?.type || 'term',
      esc,
      money,
      termPreview: () => {
        const draft = readFinancingDraft();
        if (!draft) throw Error('Open a term loan to view its costs.');
        const result = R.forecast(state.actuals, {
          ...state.plan,
          financing_models: state.plan.financing_models.map((c) => (c.id === draft.id ? draft : c)),
        });
        const info = result.financingModels.find((c) => c.id === draft.id);
        if (info.error) throw Error(info.error);
        return info;
      },
    });
    const equityView = CanonicalEquityUI.create({
      $,
      esc,
      money,
      dateName,
      monthName,
      getState: () => ({
        actuals: state.actuals,
        plan: state.plan,
        model: state.model,
      }),
      save: (next) => {
        const previous = state.plan.financing_models;
        state.plan.financing_models = previous.map((c) => (c.id === next.id ? next : c));
        try {
          const check = R.forecast(state.actuals, state.plan, {
              start: state.viewStart,
            }),
            info = check.financingModels.find((c) => c.id === next.id);
          if (next.enabled && info?.error) throw Error(info.error);
          render(check);
          changed();
        } catch (error) {
          state.plan.financing_models = previous;
          throw error;
        }
      },
    });
    function clearOpenedDetails() {
      displayedFinancingModel = null;
    }
    function editOpenedDetails() {
      if (!displayedFinancingModel) return false;
      const id = displayedFinancingModel;
      $('loan-detail-dialog').close();
      financingEditorReturn = id;
      openFinancingEditor(id);
      return true;
    }
    return {
      renderFinancingModels,
      openFinancingEditor,
      setModelEnabled,
      openFinancingDetails,
      clearOpenedDetails,
      editOpenedDetails,
    };
  }
  return { create };
});
