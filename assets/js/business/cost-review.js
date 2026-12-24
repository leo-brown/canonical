/** Cost and income opportunities: this module never changes forecast rows or rules. */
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
      const income = row.kind === 'income';
      if (
        (row.kind !== undefined && !['cost', 'income'].includes(row.kind)) ||
        !Object.hasOwn(periods, row.interval_months) ||
        !Number.isFinite(row.amount) ||
        !Number.isFinite(row.target) ||
        row.amount < 0 ||
        row.target < 0 ||
        (income ? row.target < row.amount : row.target > row.amount)
      )
        throw Error(income ? 'Set target income at or above current income.' : 'Use a target between zero and the current cost.');
      // Annualise in pence before normalising quarters into monthly equivalents.
      const annual = (Math.round(row.amount * 100) * (12 / row.interval_months)) / 100,
        targetAnnual = (Math.round(row.target * 100) * (12 / row.interval_months)) / 100;
      const gainAnnual = income ? targetAnnual - annual : annual - targetAnnual;
      return {
        ...row,
        monthly: annual / 12,
        targetMonthly: targetAnnual / 12,
        savingMonthly: gainAnnual / 12,
        savingAnnual: gainAnnual,
      };
    });
    const costs = rows.filter(row => row.kind !== 'income');
    const income = rows.filter(row => row.kind === 'income');
    const sumAnnual = items => Math.round(items.reduce((sum, row) => sum + row.savingAnnual, 0) * 100) / 100;
    const savingAnnual = sumAnnual(costs);
    const incomeAnnual = sumAnnual(income);
    return {
      rows: [...income, ...costs],
      monthly: costs.reduce((sum, row) => sum + row.monthly, 0),
      savingMonthly: savingAnnual / 12,
      savingAnnual,
      incomeMonthly: incomeAnnual / 12,
      incomeAnnual,
      totalMonthly: (savingAnnual + incomeAnnual) / 12,
      totalAnnual: savingAnnual + incomeAnnual,
    };
  }
  function create({ getState, $, esc, money, changed }) {
    let editing = null;
    function render() {
      const data = summary(getState().plan.cost_review || []);
      const hasIncome = data.rows.some(row => row.kind === 'income');
      $('cost-review-summary').innerHTML =
        `<div><span>Potential saving / month</span><strong>${money(data.savingMonthly)}</strong></div>
         <div><span>Potential saving / year</span><strong>${money(data.savingAnnual)}</strong></div>` +
        (hasIncome
          ? `<div><span>Extra income / month</span><strong>${money(data.incomeMonthly)}</strong></div>
             <div><span>Total gain / month</span><strong>${money(data.totalMonthly)}</strong></div>
             <div><span>Total gain / year</span><strong>${money(data.totalAnnual)}</strong></div>`
          : `<p>Current spend ${money(data.monthly)} / month</p>`);
      $('cost-review-rows').innerHTML = data.rows
        .map(
          (row) =>
            `<tr><th scope="row">${esc(row.name)}${row.kind === 'income' ? '<small>Income increase</small>' : ''}<small>${esc(row.note || '')}</small></th><td data-label="Current / month">${money(row.monthly)}${row.interval_months !== 1 ? `<small>${money(row.amount)} / ${periods[row.interval_months]}</small>` : ''}</td><td data-label="Target / month">${money(row.targetMonthly)}</td><td data-label="Gain / month" class="cost-review-saving">${money(row.savingMonthly)}</td><td data-label="Gain / year" class="cost-review-saving">${money(row.savingAnnual)}</td><td class="cost-review-action"><button type="button" data-edit-cost="${esc(row.id)}" aria-label="Edit ${esc(row.name)}">Edit</button></td></tr>`,
        )
        .join('');
      $('cost-review-empty').hidden = data.rows.length > 0;
    }
    function open(id) {
      const row = getState().plan.cost_review?.find((item) => item.id === id);
      editing = row?.id || null;
      const f = $('cost-review-form').elements;
      f.kind.value = row?.kind || 'cost';
      f.name.value = row?.name || '';
      f.amount.value = row?.amount ?? 0;
      f.interval_months.value = row?.interval_months || 1;
      f.target.value = row?.target ?? 0;
      f.note.value = row?.note || '';
      $('cost-review-title').textContent = row ? 'Review ' + row.name : 'Add an opportunity';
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
        ...(f.kind.value === 'income' ? { kind: 'income' } : {}),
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
