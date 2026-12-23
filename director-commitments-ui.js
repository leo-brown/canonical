/** Edit and display private director commitments using the shared model and saved plan. */
(function (root) {
  'use strict';
  function create({ getState, $, esc, money, dateName, monthName, changed, renderWorkspace, alertError }) {
    let editing = null;
    const exact = new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: 'GBP',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format;
    // Display saved director commitments from the current plan rather than duplicating their calculations here.
    function render() {
      const s = getState(),
        infos = s.model.directorCommitmentsInfo?.commitments || [];
      $('director-commitment-cards').innerHTML = infos
        .map(
          (info) =>
            `<article class="director-commitment-card"><div><h3>${esc(info.config.name)}</h3><p>${exact(info.config.monthly_payment)} / month · ${info.remaining.length} payments left</p><p><strong>Stops ${dateName(info.end)}</strong>${info.config.date_provisional ? ' · planning date' : ''}</p><small>${info.config.enabled ? (info.config.funding_mode === 'top_up' ? 'Extra dividend funding enabled' : 'Within the planned dividend/drawings budget') : 'Excluded from the model'}</small></div><button type="button" data-edit-commitment="${esc(info.config.id)}">Model / edit</button><details><summary>Repayment schedule and source</summary><p class="basis">${esc(info.config.note || '')}</p><p class="basis">Original amount ${money(info.config.original_amount)} · rate ${info.config.annual_rate}% for reference · remaining scheduled cash ${exact(info.total)}. The schedule uses fixed contractual payments, without adding interest again.</p><div class="table-scroll"><table class="bills-table"><thead><tr><th>Date</th><th>Personal repayment</th></tr></thead><tbody>${info.remaining.map((row) => `<tr><td>${dateName(row.date)}</td><td>${exact(row.amount)}</td></tr>`).join('')}</tbody></table></div></details></article>`,
        )
        .join('');
      const allocations = CanonicalDirectorCommitments.allocations(s.plan, s.model);
      $('director-available-cash').innerHTML =
        `<thead><tr><th>Month</th>${allocations.map((row) => `<th>${esc(row.owner)} · company pay</th><th>Commitments</th><th>Available after commitments</th>`).join('')}</tr></thead><tbody>${s.model.months.map((month, i) => `<tr><th>${monthName(month)}</th>${allocations.map((row) => `<td>${exact(row.pay[i] + row.extra[i])}</td><td>${exact(-row.repayments[i])}</td><td>${exact(row.available[i])}</td>`).join('')}</tr>`).join('')}</tbody>`;
      const a = (s.loanEvidence?.agreements || []).find((a) => a.id === 'director-commitments');
      $('director-commitment-docs').innerHTML = a
        ? `<div class="loan-document-list">${a.documents.map((doc) => `<a href="${esc(doc.url)}" target="_blank" rel="noopener">${esc(doc.title)} · PDF</a>`).join('')}</div>`
        : '';
    }
    function open(id) {
      const s = getState(),
        existing = s.plan.director_commitments?.find((row) => row.id === id);
      editing = existing?.id || null;
      const c = existing || {
        name: 'New director commitment',
        owner: CanonicalDirectorCommitments.owners(s.plan)[0] || '',
        monthly_payment: 0,
        final_payment: 0,
        remaining_payments: 60,
        next_payment: s.actuals.as_of,
        original_amount: 0,
        annual_rate: 0,
        funding_mode: 'inside_dividends',
        enabled: true,
        note: '',
      };
      const f = $('director-commitment-form');
      for (const key of [
        'name',
        'owner',
        'monthly_payment',
        'final_payment',
        'remaining_payments',
        'next_payment',
        'original_amount',
        'annual_rate',
        'funding_mode',
        'note',
      ])
        f.elements[key].value = c[key] ?? '';
      f.elements.settlement_date.value = c.settlement_date || '';
      f.elements.settlement_amount.value = c.settlement_amount ?? '';
      f.elements.enabled.checked = c.enabled;
      $('director-commitment-error').hidden = true;
      $('director-commitment-dialog').showModal();
    }
    $('director-commitment-cards').onclick = (event) => {
      const button = event.target.closest('[data-edit-commitment]');
      if (button) open(button.dataset.editCommitment);
    };
    $('add-director-commitment').onclick = () => open(null);
    $('close-director-commitment').onclick = () => $('director-commitment-dialog').close();
    $('director-commitment-form').onsubmit = (event) => {
      event.preventDefault();
      const s = getState(),
        f = event.target,
        previous = s.plan.director_commitments || [],
        old = previous.find((row) => row.id === editing) || {},
        config = { ...old, id: editing || 'director:' + crypto.randomUUID() };
      for (const key of ['name', 'owner', 'next_payment', 'funding_mode', 'note'])
        config[key] = f.elements[key].value;
      for (const key of [
        'monthly_payment',
        'final_payment',
        'remaining_payments',
        'original_amount',
        'annual_rate',
      ])
        config[key] = Number(f.elements[key].value);
      config.enabled = f.elements.enabled.checked;
      delete config.settlement_date;
      delete config.settlement_amount;
      if (f.elements.settlement_date.value) {
        config.settlement_date = f.elements.settlement_date.value;
        config.settlement_amount = Number(f.elements.settlement_amount.value);
        if (!f.elements.settlement_amount.value) {
          $('director-commitment-error').textContent =
            'Enter a quoted settlement amount for the early-payment model.';
          $('director-commitment-error').hidden = false;
          return;
        }
      }
      try {
        s.plan.director_commitments = previous.filter((row) => row.id !== editing).concat(config);
        renderWorkspace();
        changed();
        $('director-commitment-dialog').close();
      } catch (error) {
        s.plan.director_commitments = previous;
        alertError(error);
      }
    };
    return { render, open };
  }
  root.CanonicalDirectorCommitmentsUI = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
