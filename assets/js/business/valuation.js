/** Read-only valuation: Xero trailing earnings plus the existing operating/pay model. */
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(
    node ? require('../forecast/rules.js') : root.CashflowRules,
    node ? require('./director-pay.js') : root.CanonicalDirectorPay,
    node ? require('../financing/debt.js') : root.CanonicalDebt,
  );
  if (node) module.exports = api;
  else root.CanonicalValuation = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (R, Pay, Debt) {
  'use strict';
  const cache = new WeakMap(),
    round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
  const index = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
  function defaultMonth(data, asOf) {
    const m = data.year_end_month || 12,
      day = data.year_end_day || 31;
    let year = Number(asOf.slice(0, 4));
    if (`${year}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}` >= asOf) year--;
    return `${year}-${String(m).padStart(2, '0')}`;
  }
  function enterpriseValue(ebitda, multiple) {
    if (!Number.isFinite(multiple) || multiple < 3 || multiple > 12)
      throw Error('Choose a multiplier between 3× and 12×.');
    return Number.isFinite(ebitda) && ebitda > 0 ? round(ebitda * multiple) : null;
  }
  function future(actuals, plan, model, end) {
    const current = actuals.as_of.slice(0, 7),
      count = index(end) - index(current) + 1;
    if (count <= 0) return new Map();
    if (count > 120) throw Error('Choose a valuation month within the next five years.');
    const saved = cache.get(model);
    if (saved && saved.actuals === actuals && saved.plan === plan && saved.end >= end) return saved.rows;
    const complete = model.months[0] === current && model.months.at(-1) >= end;
    const projection = complete ? model : R.forecast(actuals, plan, { start: current, horizon: count });
    const months = projection.months.filter((m) => m >= current && m <= end);
    const config = plan.director_pay || {
      enabled: false,
      start: actuals.as_of,
      year_end_month: actuals.director_pay_basis?.year_end_month || 12,
      year_end_day: actuals.director_pay_basis?.year_end_day || 31,
      stages: [],
      tax_losses: 0,
      tax_rate: 0,
      dividend_percent: 0,
      annual_depreciation: 0,
      annual_other_interest: 0,
      profit_overrides: {},
      employer_ni_threshold: 0,
      employer_ni_rate: 0,
    };
    const rows = new Map(
      Pay.profitProjection(actuals, { ...plan, director_pay: config }, projection, months, {
        ebitda: true,
      }).rows.map((r) => [r.month, r.ebitda]),
    );
    cache.set(model, { actuals, plan, end, rows, projection, debt: null });
    return rows;
  }
  function period(data, month, forecast = new Map()) {
    const start = R.monthAdd(month, -11),
      annual = data.annual?.[month];
    let total = 0,
      actualMonths = 0,
      forecastMonths = 0;
    const missing = [],
      actualRows = [];
    for (let i = 0; i < 12; i++) {
      const m = R.monthAdd(start, i),
        actual = data.months?.[m];
      if (Number.isFinite(actual?.ebitda)) {
        total += actual.ebitda;
        actualMonths++;
        actualRows.push(actual);
      } else if (Number.isFinite(forecast.get(m))) {
        total += forecast.get(m);
        forecastMonths++;
      } else missing.push(m);
    }
    if (missing.length && annual && annual.start === start + '-01')
      return {
        month,
        start,
        ebitda: annual.ebitda,
        actualMonths: 12,
        forecastMonths: 0,
        missing: [],
        bridge: annual,
        source: 'Xero actual',
      };
    let bridge = null;
    const keys = ['net_profit', 'tax', 'interest', 'interest_income', 'depreciation', 'dividends', 'ebitda'];
    if (actualMonths === 12 && actualRows.every((row) => keys.every((key) => Number.isFinite(row[key])))) {
      bridge = Object.fromEntries(
        keys.map((key) => [key, round(actualRows.reduce((sum, row) => sum + row[key], 0))]),
      );
      const items = new Map();
      for (const row of actualRows)
        for (const item of row.items || []) {
          const key = item.account + ':' + item.kind;
          if (!items.has(key)) items.set(key, { ...item, amount: 0 });
          items.get(key).amount = round(items.get(key).amount + item.amount);
        }
      bridge.items = [...items.values()].filter((item) => Math.abs(item.amount) >= 0.005);
    }
    return {
      month,
      start,
      ebitda: missing.length ? null : round(total),
      actualMonths,
      forecastMonths,
      missing,
      bridge,
      source: forecastMonths ? (actualMonths ? 'Actual + forecast' : 'Forecast') : 'Xero actual',
    };
  }
  function equityValue(enterprise, cash, debt) {
    return [enterprise, cash, debt].every(Number.isFinite) ? round(enterprise + cash - debt) : null;
  }
  function position(actuals, plan, model, data, month, evidence) {
    const cards = (actuals.loans || []).filter((loan) => /credit card/i.test(loan.name));
    if (month < actuals.as_of.slice(0, 7)) {
      const cash = actuals.cash_history?.[month]?.closing;
      const loans = actuals.debt_history?.[month]?.total;
      const credit = cards.length ? data.credit_card_history?.[month] : 0;
      return {
        cash: Number.isFinite(cash) ? cash : null,
        debt: Number.isFinite(loans) && Number.isFinite(credit) ? round(loans + credit) : null,
        creditCards: credit ?? null,
        basis: 'Xero month-end book balances',
      };
    }
    const saved = cache.get(model);
    if (!saved) return { cash: null, debt: null, creditCards: null, basis: 'Projection unavailable' };
    // Hiding a reconciliation exception from the chart does not extinguish that debt.
    saved.debt ??= Debt.project(actuals, { ...plan, projection_exceptions: [] }, saved.projection, evidence);
    const i = saved.projection.months.indexOf(month),
      j = saved.debt.futureMonths.indexOf(month);
    let credit = 0;
    for (const card of cards) {
      const schedule = saved.projection.schedules?.get(card.line_id),
        row = schedule?.[i];
      credit += Math.max(0, Number.isFinite(row?.balance) ? row.balance : card.balance || 0);
    }
    const balance = saved.debt.futureValues[j];
    return {
      cash: saved.projection.closing[i] ?? null,
      debt: Number.isFinite(balance) ? round(balance + credit) : null,
      creditCards: round(credit),
      basis:
        'Canonical borrowing and cash projection; unmodelled credit cards held at their latest book balance',
      issues: saved.debt.issues,
    };
  }
  // Combine recorded trailing earnings and forecast periods for a comparable valuation series.
  function project(actuals, plan, model, data, month, multiple = 8, evidence = {}) {
    if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) throw Error('Choose a valid valuation month.');
    enterpriseValue(1, multiple);
    const last = R.monthAdd(month, 36),
      projected = future(actuals, plan, model, last);
    return Array.from({ length: 4 }, (_, i) => {
      const row = period(data, R.monthAdd(month, i * 12), projected);
      const value = enterpriseValue(row.ebitda, multiple),
        balance = position(actuals, plan, model, data, row.month, evidence);
      return {
        ...row,
        value,
        ...balance,
        equity: equityValue(value, balance.cash, balance.debt),
        baseline: i === 0,
      };
    });
  }
  /** Forward earnings already reflect sales, ceases and operating costs. Do not add a churn premium. */
  function openingBenchmark(rows, model, multiple, discountRate = 20) {
    if (!Number.isFinite(discountRate) || discountRate < 0 || discountRate > 100)
      throw Error('Choose a discount rate between 0% and 100%.');
    const base = rows[0],
      forward = rows[1];
    if (!base || !forward) throw Error('The opening benchmark needs the selected year and next year.');
    const forwardValue = enterpriseValue(forward.ebitda, multiple),
      enterprise = forwardValue === null ? null : round(forwardValue / (1 + discountRate / 100)),
      churn = model.productProjection?.churnModel,
      monthlyChurn =
        churn?.mode === 'connections' &&
        Number.isFinite(churn.monthly_rate) &&
        churn.monthly_rate >= 0 &&
        churn.monthly_rate <= 100
          ? churn.monthly_rate
          : null;
    return {
      month: base.month,
      forwardMonth: forward.month,
      ebitda: base.ebitda,
      forwardEbitda: forward.ebitda,
      multiple,
      discountRate,
      forwardValue,
      enterprise,
      cash: base.cash,
      debt: base.debt,
      equity: equityValue(enterprise, base.cash, base.debt),
      earningsGrowth:
        Number.isFinite(base.ebitda) && base.ebitda > 0 && Number.isFinite(forward.ebitda)
          ? (forward.ebitda / base.ebitda - 1) * 100
          : null,
      monthlyChurn,
      annualRetention: monthlyChurn === null ? null : 100 * (1 - monthlyChurn / 100) ** 12,
      referenceStops: churn?.reference_stops,
      referenceConnections: churn?.reference_connections,
      forecastMonths: forward.forecastMonths,
    };
  }
  return { defaultMonth, enterpriseValue, equityValue, period, project, openingBenchmark };
});
