/** Pure chart geometry and financial summaries shared by the Analysis panel and tests. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalAnalysis = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  // Derive the headline cash measures from closing balances in the selected period.
  function summarize(months, closing) {
    if (!months.length) return { minimum: 0, lowIndex: 0, recoveryIndex: -1 };
    const known = closing.filter(Number.isFinite);
    if (!known.length) return { minimum: 0, lowIndex: -1, recoveryIndex: -1 };
    const minimum = Math.min(...known),
      lowIndex = closing.indexOf(minimum),
      recoveryIndex =
        minimum < 0 ? closing.findIndex((v, i) => i > lowIndex && v > 0) : closing.findIndex((v) => v > 0);
    return { minimum, lowIndex, recoveryIndex };
  }
  function directorDrawings(node, map, dividendCodes = []) {
    if (node.kind !== 'line') return false;
    if (/^manual:director:[^:]+:(dividend|interim)$/.test(node.id)) return true;
    let matched = dividendCodes.includes(node.account_code), root;
    for (let parent = node; parent; parent = map.get(parent.parent)) {
      root = parent.id;
      if (parent.id === 'financing:director-drawings' ||
          /\b(?:director drawings|dividends?)\b/i.test(parent.label || '')) matched = true;
    }
    return matched && ['financing', 'operating', 'people_tax'].includes(root);
  }

  function payrollCash(node, map, accounts = {}) {
    if (node.kind !== 'line') return false;
    if (/^manual:director:[^:]+:paye$/.test(node.id)) return true;
    let parent = node;
    while (parent.parent && map.has(parent.parent)) parent = map.get(parent.parent);
    if (parent.id !== 'people_tax') return false;
    const name = accounts[node.account_code]?.name || node.label || '';
    return /\b(?:wages?|salar(?:y|ies)|payroll|directors?['’]? remuneration)\b/i.test(name) &&
      !/\b(?:tax|national insurance|pension|student loan|deductions?)\b/i.test(name);
  }

  // Positive figures are net cash paid; refunds reduce the displayed amount.
  function cashPaid(model, include) {
    const rows = [...model.map.values()].filter(node => node.kind === 'line' && include(node));
    const cents = value => Math.round(Math.abs(value || 0) * 100) * Math.sign(value || 0);
    return {
      present: rows.length > 0,
      values: model.months.map((_, i) => rows.reduce((sum, node) =>
        sum - cents(model.values.get(node.id)?.[i]), 0) / 100),
    };
  }

  /** Gross borrowing cash outflows, before advances can net off repayments.
   * Use the adjusted leaf rows once: schedules and principal balances describe
   * the same money, so adding them again would double-count interest/payoffs.
   */
  function financingPayments(model, include = () => true, dividendCodes = []) {
    const cents = (value) => Math.round((Math.abs(value) + Number.EPSILON) * 100) * Math.sign(value),
      totals = model.months.map(() => 0),
      reimbursements = model.months.map(() => 0),
      unknown = new Set(),
      offers = new Map((model.financingModels || []).map((offer) => [offer.id, offer]));
    for (const node of model.map.values()) {
      if (node.kind !== 'line' || node.director_commitment_id || !include(node) ||
          directorDrawings(node, model.map, dividendCodes)) continue;
      if (node.reimbursement_of) {
        const actual = model.actualValues?.get(node.id) || [], future = model.forecastValues?.get(node.id) || [];
        model.months.forEach((_, i) => { reimbursements[i] += cents(actual[i] || 0) + cents(future[i] || 0); });
        continue;
      }
      const path = [];
      for (let parent = node; parent; parent = model.map.get(parent.parent)) path.push(parent);
      if (
        !path.some((parent) => parent.id === 'financing') ||
        path.some(
          (parent) => /credit card/i.test(parent.loan_family || '') || /^loan:.*credit-card/.test(parent.id),
        ) ||
        offers.get(node.financing_model_id)?.config.type === 'equity'
      )
        continue;
      const actual = model.actualValues?.get(node.id) || [],
        future = model.forecastValues?.get(node.id) || [],
        events = new Map();
      for (const event of node.cash_events || []) {
        if (!event.date || !Number.isFinite(event.amount)) continue;
        const month = event.date.slice(0, 7),
          summary = events.get(month) || { net: 0, paid: 0 };
        summary.net += cents(event.amount);
        // Transfers to loan liabilities (for example Pipe) are repayments;
        // only a transfer explicitly marked cash-to-cash is excluded here.
        if (!event.internal_transfer) summary.paid += event.returned_payment ? -Math.max(0, cents(event.amount)) : Math.max(0, -cents(event.amount));
        events.set(month, summary);
      }
      model.months.forEach((month, i) => {
        const recorded = cents(actual[i] || 0),
          evidence = events.get(month);
        if (evidence && evidence.net === recorded) totals[i] += evidence.paid;
        else if (recorded) {
          // The importer separates outgoing loan: rows from drawdown: rows.
          // Other mixed rows without complete cash detail remain unknown.
          if (node.id.startsWith('loan:') && recorded < 0) totals[i] -= recorded;
          else if (!node.id.startsWith('drawdown:')) unknown.add(month);
        }
        totals[i] += Math.max(0, -cents(future[i] || 0));
      });
    }
    return {
      values: totals.map((value, i) => (unknown.has(model.months[i]) ? null : value / 100)),
      netValues: totals.map((value, i) => unknown.has(model.months[i]) ? null : (value - reimbursements[i]) / 100),
      unknownMonths: model.months.filter((month) => unknown.has(month)),
    };
  }
  /** Monthly cash spending, net of operating refunds, with financing outflows
   * added once. Project funding and other cash movements are separate. */
  function expenditure(model, payments = financingPayments(model).netValues) {
    const costs = ['cogs', 'operating', 'people_tax', 'capex'];
    return model.months.map((month, i) => {
      if (!Number.isFinite(payments[i])) return null;
      const total = costs.reduce((sum, id) => sum - (model.values.get(id)?.[i] || 0), payments[i]);
      return Math.round(total * 100) / 100;
    });
  }
  /** Explain a projected payoff without converting an unreconciled balance to zero. */
  // Find the first qualifying point in the projected debt series for the summary.
  function loanMilestone(debt) {
    const months = debt.futureMonths || [],
      values = debt.futureValues || [],
      loans = debt.loans || [];
    if (!months.length || values.length !== months.length || !values.every(Number.isFinite))
      return { kind: 'unknown' };
    let last = -1;
    values.forEach((value, i) => {
      if (Math.round(value * 100) > 0) last = i;
    });
    const end = values.at(-1),
      remaining = loans.filter(
        (loan) => Number.isFinite(loan.future?.at(-1)) && Math.round(loan.future.at(-1) * 100) > 0,
      );
    let scheduledEnd = -1;
    for (const loan of loans) {
      if (
        loan.method === 'unresolved' ||
        !loan.future?.length ||
        !loan.future.every(Number.isFinite) ||
        Math.round(loan.future.at(-1) * 100) > 0
      )
        continue;
      let positive = -1;
      loan.future.forEach((v, i) => {
        if (Math.round(v * 100) > 0) positive = i;
      });
      if (positive >= 0 || loan.opening > 0) scheduledEnd = Math.max(scheduledEnd, positive + 1);
    }
    if (Math.round(end * 100) > 0)
      return {
        kind:
          remaining.length && remaining.every((loan) => loan.method === 'unresolved')
            ? 'residual'
            : 'ongoing',
        balance: end,
        remaining: remaining.map((loan) => loan.name),
        scheduledEndMonth: months[scheduledEnd] || null,
      };
    return {
      kind: 'provisional',
      date: months[last + 1] || null,
      scheduledEndMonth: months[scheduledEnd] || null,
    };
  }
  /** Plot only recorded values. Null months split a series instead of becoming zero or a bridge. */
  function chart(months, series, width = 1000) {
    width = Math.max(280, width);
    const height = 320,
      left = 76,
      right = 18,
      top = 20,
      bottom = 43;
    const all = series.flatMap((s) => s.values).filter(Number.isFinite);
    const low = Math.min(0, ...all),
      high = Math.max(0, ...all),
      raw = (high - low || 100) / 4;
    const power = 10 ** Math.floor(Math.log10(raw)),
      step = [1, 2, 5, 10].map((v) => v * power).find((v) => v >= raw);
    const min = Math.floor(low / step) * step,
      max = Math.ceil(high / step) * step || step;
    const x = (i) => left + (i * (width - left - right)) / Math.max(1, months.length - 1);
    const y = (v) => height - bottom - ((v - min) * (height - top - bottom)) / (max - min),
      ticks = [];
    for (let n = min; n <= max + 0.01; n += step) ticks.push(n);
    const plotted = series.map((s) => {
      const points = s.values.map((v, i) => (Number.isFinite(v) ? [x(i), y(v)] : null)),
        segments = [];
      let segment = [];
      for (const point of points) {
        if (point) {
          segment.push(point);
          continue;
        }
        if (segment.length) segments.push(segment);
        segment = [];
      }
      if (segment.length) segments.push(segment);
      return { ...s, points, segments };
    });
    return {
      width,
      height,
      left,
      right,
      top,
      bottom,
      min,
      max,
      ticks,
      x: months.map((_, i) => x(i)),
      series: plotted,
      zero: y(0),
    };
  }
  return { summarize, financingPayments, expenditure, loanMilestone, chart, directorDrawings, payrollCash, cashPaid };
});
