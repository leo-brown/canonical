/** Candidate savings only: this module never changes forecast rows or rules. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalCostReview = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const periods = { 1: 'month', 3: 'quarter', 12: 'year' };
  // Prepare the candidate cost review from forecast values for display and comparison.
  function summary(candidates = []) {
    const rows = candidates.map((row) => {
      if (
        !Object.hasOwn(periods, row.interval_months) ||
        !Number.isFinite(row.amount) ||
        !Number.isFinite(row.target) ||
        row.amount < 0 ||
        row.target < 0 ||
        row.target > row.amount
      )
        throw Error('Use a target between zero and the current cost.');
      // Annualise in pence before normalising quarters into monthly equivalents.
      const annual = (Math.round(row.amount * 100) * (12 / row.interval_months)) / 100,
        targetAnnual = (Math.round(row.target * 100) * (12 / row.interval_months)) / 100;
      return {
        ...row,
        monthly: annual / 12,
        targetMonthly: targetAnnual / 12,
        savingMonthly: (annual - targetAnnual) / 12,
        savingAnnual: annual - targetAnnual,
      };
    });
    return {
      rows,
      monthly: rows.reduce((sum, row) => sum + row.monthly, 0),
      savingMonthly: rows.reduce((sum, row) => sum + row.savingMonthly, 0),
      savingAnnual: rows.reduce((sum, row) => sum + row.savingAnnual, 0),
    };
  }
  function create({ getState, $, esc, money, changed }) {
    let editing = null;
    function render() {
      const data = summary(getState().plan.cost_review || []);
      $('cost-review-summary').innerHTML =
        `<div><span>Potential saving / month</span><strong>${money(data.savingMonthly)}</strong></div><div><span>Potential saving / year</span><strong>${money(data.savingAnnual)}</strong></div><p>${data.rows.length} candidate${data.rows.length === 1 ? '' : 's'} · current spend ${money(data.monthly)} / month. Targets are for review only.</p>`;
      $('cost-review-rows').innerHTML = data.rows
        .map(
          (row) =>
            `<tr><th scope="row">${esc(row.name)}<small>${esc(row.note || '')}</small></th><td data-label="Current / month">${money(row.monthly)}${row.interval_months !== 1 ? `<small>${money(row.amount)} / ${periods[row.interval_months]}</small>` : ''}</td><td data-label="Target / month">${money(row.targetMonthly)}</td><td data-label="Saving / month" class="cost-review-saving">${money(row.savingMonthly)}</td><td data-label="Saving / year" class="cost-review-saving">${money(row.savingAnnual)}</td><td class="cost-review-action"><button type="button" data-edit-cost="${esc(row.id)}" aria-label="Edit ${esc(row.name)}">Edit</button></td></tr>`,
        )
        .join('');
      $('cost-review-empty').hidden = data.rows.length > 0;
    }
    function open(id) {
      const row = getState().plan.cost_review?.find((item) => item.id === id);
      editing = row?.id || null;
      const f = $('cost-review-form').elements;
      f.name.value = row?.name || '';
      f.amount.value = row?.amount ?? 0;
      f.interval_months.value = row?.interval_months || 1;
      f.target.value = row?.target ?? 0;
      f.note.value = row?.note || '';
      $('cost-review-title').textContent = row ? 'Review ' + row.name : 'Add a cost candidate';
      $('remove-cost-review').hidden = !row;
      $('cost-review-error').hidden = true;
      $('cost-review-dialog').showModal();
    }
    $('cost-review-form').onsubmit = (event) => {
      event.preventDefault();
      const { plan } = getState(),
        f = event.target.elements;
      const row = {
        id: editing || 'cost:' + crypto.randomUUID(),
        name: f.name.value.trim(),
        amount: Number(f.amount.value),
        interval_months: Number(f.interval_months.value),
        target: Number(f.target.value),
        note: f.note.value.trim(),
      };
      try {
        if (!row.name) throw Error('Give this candidate a name.');
        const candidates = editing
          ? (plan.cost_review || []).map((item) => (item.id === editing ? row : item))
          : [...(plan.cost_review || []), row];
        if (candidates.length > 100) throw Error('Keep the review to 100 candidates.');
        summary(candidates);
        plan.cost_review = candidates;
        render();
        changed();
        $('cost-review-dialog').close();
      } catch (error) {
        $('cost-review-error').textContent = error.message;
        $('cost-review-error').hidden = false;
      }
    };
    $('remove-cost-review').onclick = () => {
      const { plan } = getState();
      plan.cost_review = (plan.cost_review || []).filter((row) => row.id !== editing);
      render();
      changed();
      $('cost-review-dialog').close();
    };
    $('add-cost-review').onclick = () => open(null);
    $('close-cost-review').onclick = () => $('cost-review-dialog').close();
    $('cost-review-rows').onclick = (event) => {
      const button = event.target.closest('[data-edit-cost]');
      if (button) open(button.dataset.editCost);
    };
    return { render };
  }
  return { summary, create };
});
