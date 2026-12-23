/** An overdraft is a negative bank balance, not a cash advance. Only interest
 * and fees enter cashflow. Monthly usage is interpolated between projected bank
 * positions for a daily-interest estimate; the ledger's actual cash stays intact.
 */
(function (root, factory) {
  const node = typeof module === 'object' && module.exports,
    api = factory(
      node ? require('./borrowing-rates.js') : root.CanonicalBorrowingRates,
      node ? require('./revolving-credit.js') : root.CanonicalRevolvingCredit,
    );
  if (node) module.exports = api;
  else root.CanonicalOverdraft = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (rates, dates) {
  'use strict';
  const day = 86400000,
    cents = (n) => Math.round((n + Number.EPSILON) * 100),
    index = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
  const validDate = (s) =>
    typeof s === 'string' &&
    /^20\d{2}-\d{2}-\d{2}$/.test(s) &&
    !Number.isNaN(Date.parse(s)) &&
    new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
  function validate(c) {
    rates.validate(c);
    if (
      c.type !== 'overdraft' ||
      !Number.isFinite(c.amount) ||
      c.amount <= 0 ||
      c.amount > 1e9 ||
      !Number.isInteger(c.term) ||
      c.term < 1 ||
      c.term > 600 ||
      !validDate(c.drawdown) ||
      !validDate(dates.addMonths(c.drawdown, c.term))
    )
      throw Error('Check the overdraft limit, availability date and projection horizon.');
    for (const key of ['fees', 'renewal_fee'])
      if (!Number.isFinite(c[key]) || c[key] < 0 || c[key] > 1e9) throw Error('Check the overdraft fees.');
    if (
      !Number.isInteger(c.review_months) ||
      c.review_months < 1 ||
      c.review_months > 120 ||
      !Number.isFinite(c.excess_rate) ||
      c.excess_rate < 0 ||
      c.excess_rate > 100 ||
      typeof c.note !== 'string' ||
      c.note.length > 2000
    )
      throw Error('Check the review interval, excess rate and planning note.');
  }
  // Average negative part of a linear bank-balance path, including zero crossings.
  function averageUsed(a, b) {
    if (a >= 0 && b >= 0) return 0;
    if (a <= 0 && b <= 0) return -(a + b) / 2;
    return a < 0 ? (a * a) / (2 * (b - a)) : (b * b) / (2 * (a - b));
  }
  function feeEvents(c) {
    const out = [{ date: c.drawdown, amount: c.fees }];
    for (let n = c.review_months; n < c.term; n += c.review_months)
      out.push({ date: dates.addMonths(c.drawdown, n), amount: c.renewal_fee });
    return out.filter((e) => e.amount > 0);
  }
  // Evaluate overdraft interest and fees using the bank balance and the configured terms.
  function calculate(snapshot, model, c, old = {}) {
    validate(c);
    const expiry = dates.addMonths(c.drawdown, c.term),
      fees = feeEvents(c),
      schedule = [],
      issues = [];
    let priorOld = 0,
      priorNew = 0,
      totalInterest = 0,
      totalFees = 0;
    for (let i = 0; i < model.months.length; i++) {
      const month = model.months[i],
        next = dates.addMonths(month + '-01', 1),
        oldCharge = old[month] || { interest: 0, fees: 0 },
        oldNow = cents(oldCharge.interest + oldCharge.fees),
        rawOpen = cents(i === 0 ? snapshot.cash : model.opening[i]) + priorOld,
        rawClose = cents(model.closing[i]) + priorOld + oldNow;
      const periodStart =
          i === 0 ? new Date(Date.parse(snapshot.as_of) + day).toISOString().slice(0, 10) : month + '-01',
        periodDays = (Date.parse(next) - Date.parse(periodStart)) / day,
        fee = cents(
          fees
            .filter((e) => e.date > snapshot.as_of && e.date.slice(0, 7) === month)
            .reduce((s, e) => s + e.amount, 0),
        );
      const open = rawOpen - priorNew,
        preInterest = rawClose - priorNew - fee,
        start = periodStart > c.drawdown ? periodStart : c.drawdown,
        active = start < next,
        elapsed = active ? (Date.parse(next) - Date.parse(start)) / day : 0,
        atStart =
          active && periodDays > 0
            ? open + ((preInterest - open) * (Date.parse(start) - Date.parse(periodStart))) / day / periodDays
            : preInterest;
      const usedAverage = active ? averageUsed(atStart / 100, preInterest / 100) : 0,
        expired = month > expiry.slice(0, 7) || (month === expiry.slice(0, 7) && expiry <= start),
        excessAverage = active ? averageUsed(atStart / 100 + c.amount, preInterest / 100 + c.amount) : 0;
      const interest = active
          ? cents(
              (((expired
                ? usedAverage * c.excess_rate
                : (usedAverage - excessAverage) * rates.annual(c) + excessAverage * c.excess_rate) /
                100) *
                elapsed) /
                365,
            )
          : 0,
        bank = (preInterest - interest) / 100,
        used = active ? Math.max(0, -bank) : 0,
        excess = expired ? used : Math.max(0, used - c.amount);
      totalInterest += interest;
      totalFees += fee;
      priorOld += oldNow;
      priorNew += fee + interest;
      const row = {
        month,
        date: new Date(Date.parse(next) - day).toISOString().slice(0, 10),
        bank_balance: bank,
        balance: used,
        unused: active && !expired ? Math.max(0, c.amount - used) : 0,
        excess,
        interest: interest / 100,
        fees: fee / 100,
        payment: (interest + fee) / 100,
        principal: 0,
        average_used: usedAverage,
        expired,
      };
      schedule.push(row);
      if (excess > 0.005)
        issues.push({
          month,
          amount: excess,
          reason: expired
            ? 'Overdraft projection ends; renewal or repayment needs confirmation'
            : 'Overdraft limit exceeded',
        });
    }
    return {
      schedule,
      expiry,
      total_interest: totalInterest / 100,
      total_fees: totalFees / 100,
      total_cost: (totalInterest + totalFees) / 100,
      peak_used: Math.max(0, ...schedule.map((r) => r.balance)),
      balance_by_month: Object.fromEntries(schedule.map((r) => [r.month, r.balance])),
      issues,
    };
  }
  function forecast(snapshot, plan, view, run) {
    const configs = plan.financing_models.filter((c) => c.type === 'overdraft'),
      active = configs.filter((c) => c.enabled);
    configs.forEach(validate);
    if (active.length > 1) throw Error('Only one enabled overdraft can cover this bank cash position.');
    // A disabled limit has no cash effect. Its editor explicitly enables a draft
    // for previews; normal forecast updates must not solve that unused scenario.
    if (!active.length) {
      const out = run(
          snapshot,
          { ...plan, financing_models: plan.financing_models.filter((c) => c.type !== 'overdraft') },
          view,
        ),
        lookup = new Map((out.financingModels || []).map((i) => [i.id, i]));
      for (const c of configs)
        lookup.set(c.id, {
          id: c.id,
          config: c,
          effective: false,
          error: null,
          pending_preview: true,
          settlements: [],
          schedule: [],
          principal: 0,
          payment: 0,
          total_interest: 0,
          total_fees: 0,
        });
      out.financingModels = plan.financing_models.map((c) => lookup.get(c.id));
      return out;
    }
    const current = snapshot.as_of.slice(0, 7),
      viewEnd = dates.addMonths((view.start || current) + '-01', (view.horizon || plan.horizon || 12) - 1),
      end = configs.reduce((end, c) => {
        const expiry = dates.addMonths(c.drawdown, c.term);
        return expiry > end ? expiry : end;
      }, viewEnd),
      count = Math.max(plan.horizon || 12, index(end) - index(current) + 2);
    let charges = new Map(configs.map((c) => [c.id, {}])),
      calcs = new Map(),
      base,
      result,
      settled = false;
    function prepared() {
      const p = {
        ...plan,
        financing_models: plan.financing_models.filter((c) => c.type !== 'overdraft'),
        rules: { ...plan.rules },
        groups: [...(plan.groups || [])],
        manuals: [...(plan.manuals || [])],
      };
      for (const c of active) {
        const group = 'scenario:' + c.id;
        p.groups.push({
          id: group,
          parent: 'financing',
          label: c.name + ' · overdraft charges',
          financing_model_id: c.id,
        });
        for (const kind of ['interest', 'fees']) {
          const id = group + ':' + kind,
            overrides = {};
          for (const [m, o] of Object.entries(charges.get(c.id)))
            if (o[kind])
              overrides[m] = {
                amount: -o[kind],
                note: 'Overdraft ' + kind + ' only; the credit limit is not a cash advance.',
              };
          p.manuals.push({
            id,
            parent: group,
            label: kind === 'interest' ? 'As-used overdraft interest' : 'Overdraft fees',
            financing_model_id: c.id,
          });
          p.rules[id] = { frequency: 'one_off', base: 0, sign: -1, anchor: c.drawdown, growth: 0, overrides };
        }
      }
      return p;
    }
    for (let pass = 0; pass < 24; pass++) {
      base = prepared();
      result = run(snapshot, base, { start: current, horizon: count });
      const next = new Map();
      for (const c of configs) {
        const calc = calculate(snapshot, result, c, c.enabled ? charges.get(c.id) : {});
        calcs.set(c.id, calc);
        next.set(
          c.id,
          Object.fromEntries(calc.schedule.map((r) => [r.month, { interest: r.interest, fees: r.fees }])),
        );
      }
      settled = active.every((c) => JSON.stringify(next.get(c.id)) === JSON.stringify(charges.get(c.id)));
      charges = next;
      if (settled) break;
    }
    if (!settled)
      throw Error(
        'Overdraft interest and the automatic facilities did not settle. Review the cash-buffer settings.',
      );
    base = prepared();
    const out = run(snapshot, base, view),
      lookup = new Map((out.financingModels || []).map((i) => [i.id, i]));
    for (const c of configs) {
      const overdraft = calcs.get(c.id),
        group = 'scenario:' + c.id;
      lookup.set(c.id, {
        id: c.id,
        config: c,
        effective: c.enabled,
        error: null,
        overdraft,
        group_id: group,
        payment_id: group + ':interest',
        settlements: [],
        schedule: overdraft.schedule,
        principal: 0,
        payment: 0,
        total_interest: overdraft.total_interest,
        total_fees: overdraft.total_fees,
      });
      if (c.enabled && overdraft.issues.length)
        out.warnings.push(
          c.name + ': ' + overdraft.issues[0].reason + ' in ' + overdraft.issues[0].month + '.',
        );
    }
    out.financingModels = plan.financing_models.map((c) => lookup.get(c.id));
    return out;
  }
  return { validate, averageUsed, calculate, forecast };
});
