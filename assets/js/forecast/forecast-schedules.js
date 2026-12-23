/** Calculate dated repayment, growth and rule override schedules for the forecast. */
(function (root, factory) {
  'use strict';
  const common = typeof module === 'object' && module.exports;
  const utils = common ? require('./forecast-utils.js') : root.CanonicalForecastUtils;
  const loanMath = common ? require('../financing/loan-math.js') : root.CanonicalLoanMath;
  const api = factory(utils, loanMath);
  if (common) module.exports = api;
  else root.CanonicalForecastSchedules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (utils, loanMath) {
  'use strict';
  const { cents, monthIndex, monthAdd, dayInMonth } = utils;

  // Identify recurring outgoing loan instalments so later scheduling can treat unpaid current-month payments correctly.
  function recurringRepayment(node, rule) {
    return (
      !!(node.loan_family || /^manual:vehicle:[a-z]{2}\d{2}[a-z]{3}$/.test(node.id)) &&
      ['monthly', 'quarterly', 'annual'].includes(rule.frequency) &&
      (rule.sign || -1) < 0
    );
  }

  // Schedules return integer pennies. An unpaid recurring borrowing instalment
  // may include the current month; its actual cash is deducted by the pipeline.
  function scheduled(rule, months, asOf, includeCurrent = false) {
    const values = months.map(() => 0);
    if (['review', 'excluded'].includes(rule.frequency) || !rule.base) return values;
    const anchor = rule.anchor || asOf,
      anchorIndex = monthIndex(anchor),
      day = Number(anchor.slice(8, 10)),
      spacing = { monthly: 1, quarterly: 3, annual: 12 }[rule.frequency],
      factor = 1 + Number(rule.growth || 0) / 100,
      reductions = rule.reductions || [],
      uplifts = rule.uplifts || [];
    for (let i = 0; i < months.length; i++) {
      const m = months[i];
      const distance = monthIndex(m) - anchorIndex;
      let due;
      if (rule.frequency === 'one_off') {
        if (m !== anchor.slice(0, 7)) continue;
        due = anchor;
      } else {
        if (!spacing || distance < 0 || distance % spacing) continue;
        due = dayInMonth(m, day);
      }
      if (
        (due <= asOf && !(includeCurrent && m === asOf.slice(0, 7))) ||
        (rule.end && due > rule.end)
      )
        continue;
      const period = rule.growth_period === 'monthly' ? i : i / 12;
      let reduction = 0;
      for (const change of reductions) if (change.start <= due) reduction += change.amount;
      // Dated percentage steps apply once from their cash date. Scaling after
      // reductions removes departing staff at their increased cost, without a tail.
      let amount = Math.max(
        0,
        rule.base * (factor === 1 ? 1 : Math.pow(factor, period)) - reduction,
      );
      for (const change of uplifts)
        if (change.start <= due && amount > 0) {
          // A protected credit stays fixed while the underlying staff cost changes.
          amount = Math.max(
            0,
            amount + ((amount + (change.basis_adjustment || 0)) * change.percent) / 100,
          );
        }
      values[i] = cents(amount) * (rule.sign || -1);
    }
    return values;
  }

  // Match recorded monthly cash to the oldest due. A moving queue head avoids
  // rescanning years of fully settled instalments on every new payment month.
  // This is cash reconciliation only; the shared schedule still owns interest,
  // principal and the dates used by the ledger and refinance quotations.
  function unpaidInstalments(rule, asOf, planned, balance, cashHistory, interestOnly) {
    const current = asOf.slice(0, 7),
      anchor = rule.anchor || asOf,
      day = Number(anchor.slice(8, 10)),
      next = new Date(asOf + 'T12:00:00Z');
    next.setUTCDate(next.getUTCDate() + 1);
    const tomorrow = next.toISOString().slice(0, 10),
      catchup = tomorrow.slice(0, 7) === current ? tomorrow : asOf,
      outstanding = [];
    let dueMonth = anchor.slice(0, 7),
      head = 0;
    for (let n = 0; dueMonth <= current && n < 600; n++, dueMonth = monthAdd(dueMonth, 1)) {
      const due = dayInMonth(dueMonth, day),
        priorOverride = dueMonth < current ? rule.overrides?.[dueMonth] : null;
      let target = interestOnly ? Math.round((balance * rule.loan.rate) / 1200) : planned;
      if (priorOverride?.exclude) target = 0;
      else if (priorOverride?.amount !== undefined) target = Math.max(0, -cents(priorOverride.amount));
      else if (priorOverride?.uplift !== undefined)
        target = Math.max(0, target - cents(priorOverride.uplift));
      if (target && (!rule.end || due <= rule.end)) outstanding.push({ due, paid: 0, remaining: target });
      // Excess cash does not prepay unissued instalments: principal already reflects it.
      let paid = Math.max(0, -cents(cashHistory[dueMonth] || 0));
      while (paid && head < outstanding.length) {
        const entry = outstanding[head],
          applied = Math.min(paid, entry.remaining);
        entry.paid += applied;
        entry.remaining -= applied;
        paid -= applied;
        if (!entry.remaining) head++;
      }
    }
    return outstanding.slice(head).map((entry) => ({
      ...entry,
      date: entry.due <= asOf ? catchup : entry.due,
    }));
  }

  // Keep regular instalments separate from dated principal-only cash. Extra
  // principal reduces the balance before any same-day interest/payment calculation.
  function loanSchedule(rule, months, asOf, cashHistory) {
    if (!loanMath) throw Error('The shared loan calculator is unavailable.');
    const loan = rule.loan,
      interestOnly = loan.repayment_style === 'interest_only',
      phased = loan.repayment_style === 'interest_then_amortising',
      interestMonths = phased ? loan.interest_only_months : 0,
      schedule = months.map(() => ({
        payment: 0,
        interest: 0,
        principal: 0,
        balance: loan.balance,
      }));
    let balance = cents(loan.balance);
    if (!balance) return { values: months.map(() => 0), schedule, warnings: [] };
    let planned = cents(
      loan.payment > 0
        ? loan.payment
        : loanMath.payment(loan.balance, loan.rate, loan.term - interestMonths),
    );
    const anchor = rule.anchor || asOf,
      day = Number(anchor.slice(8, 10));
    let activeRate = loan.rate;
    const fundingExtra = cents(loan.funding_extra || 0);
    const current = asOf.slice(0, 7),
      // Offers have no recorded cash. Only existing loans reconcile past instalments.
      pending = cashHistory
        ? unpaidInstalments(rule, asOf, planned, balance, cashHistory, interestOnly)
        : [];
    let month = anchor.slice(0, 7);
    if (cashHistory && month <= current) month = monthAdd(current, 1);
    else while (dayInMonth(month, day) <= asOf) month = monthAdd(month, 1);
    const extras = (rule.model_principal_payments || [])
        .filter((payment) => payment.date > asOf)
        .sort((a, b) => a.date.localeCompare(b.date)),
      payments = new Map(),
      events = [],
      warnings = [];
    let nextExtra = 0;
    const record = (date) => events.push({ date, balance, order: events.length });
    const applyExtra = (payment) => {
      balance = Math.max(0, balance - cents(payment.amount));
      record(payment.date);
    };
    for (let i = 0; !loan.suspend_payments && i < loan.term && balance > 0; i++) {
      const unpaid = pending[i],
        offset = i - pending.length,
        date = unpaid
          ? unpaid.date
          : phased && i >= interestMonths
            ? dayInMonth(
                monthAdd(loan.capital_start, i - interestMonths),
                Number(loan.capital_start.slice(8, 10)),
              )
            : dayInMonth(monthAdd(month, offset), day);
      if (rule.end && (unpaid ? unpaid.due : date) > rule.end) break;
      while (nextExtra < extras.length && extras[nextExtra].date <= date) {
        applyExtra(extras[nextExtra]);
        nextExtra++;
      }
      if (!balance) break;
      // A planned fixed-rate switch applies for its specified period. The
      // contractual follow-on rate supplies the assumption after the new deal expires.
      const renewal = loan.planned_renewal;
      const contractualRate = loan.rate_until && Number.isFinite(loan.follow_on_rate) && date > loan.rate_until ? loan.follow_on_rate : loan.rate;
      const paymentRate = renewal && date >= renewal.starts_on && date <= renewal.ends_on ? renewal.rate : contractualRate;
      if (activeRate !== paymentRate) {
        activeRate = paymentRate;
        planned = cents(loanMath.payment(balance / 100, activeRate, Math.max(1, loan.term - i)));
      }
      if (phased && i === interestMonths && !(loan.payment > 0))
        planned = cents(loanMath.payment(balance / 100, activeRate, loan.term - interestMonths));
      const interest = Math.max(0, Math.round((balance * activeRate) / 1200) - (unpaid?.paid || 0));
      const paysInterestOnly = interestOnly || (phased && i < interestMonths);
      if ((i === 0 || (phased && i === interestMonths)) && !paysInterestOnly && planned <= interest)
        warnings.push(
          'The regular repayment does not cover the first month’s interest. The remaining balance is due at the end of the term.',
        );
      // Interest-only borrowing retains principal until the final instalment.
      // Dated extra principal payments above still reduce subsequent interest.
      const payment =
          unpaid
            ? Math.min(unpaid.remaining, balance + interest)
            : i === loan.term - 1 && !loan.open_ended
              ? balance + interest
              : paysInterestOnly
                ? interest
                : Math.min(planned, balance + interest),
        principal = payment - interest,
        bankPayment = payment > 0 ? Math.max(0, payment + fundingExtra) : 0;
      balance -= principal;
      cents(balance / 100);
      const key = date.slice(0, 7),
        previous = payments.get(key);
      payments.set(key, {
        payment: payment + (previous?.payment || 0),
        cash_payment: bankPayment + (previous?.cash_payment || 0),
        rate: activeRate,
        interest: interest + (previous?.interest || 0),
        principal: principal + (previous?.principal || 0),
        balance,
        ...(cashHistory && key === current
          ? {
              cash: [
                ...(previous?.cash || []),
                {
                  date,
                  payment: bankPayment / 100,
                  interest: interest / 100,
                  principal: principal / 100,
                  balance: balance / 100,
                  scheduled_for: unpaid?.due || date,
                },
              ],
            }
          : {}),
      });
      record(date);
    }
    while (nextExtra < extras.length && balance > 0) {
      applyExtra(extras[nextExtra]);
      nextExtra++;
    }
    events.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
    let closing = cents(loan.balance),
      event = 0;
    for (let i = 0; i < months.length; i++) {
      while (event < events.length && events[event].date.slice(0, 7) <= months[i]) {
        closing = events[event].balance;
        event++;
      }
      const payment = payments.get(months[i]);
      schedule[i] = payment
        ? {
            payment: payment.payment / 100,
            ...(fundingExtra ? { cash_payment: payment.cash_payment / 100 } : {}),
            ...(loan.funding_extra !== undefined || loan.follow_on_rate !== undefined || loan.planned_renewal ? { rate: payment.rate } : {}),
            interest: payment.interest / 100,
            principal: payment.principal / 100,
            balance: closing / 100,
            ...(payment.cash ? { cash: payment.cash } : {}),
            ...(extras.length ? { payment_balance: payment.balance / 100 } : {}),
          }
        : { payment: 0, interest: 0, principal: 0, balance: closing / 100 };
    }
    return {
      values: schedule.map((payment) => (payment.payment === 0 ? 0 : -cents(payment.cash_payment ?? payment.payment))),
      schedule,
      warnings,
    };
  }

  // Determine how many scheduled growth changes have occurred for the requested period.
  function growthSteps(rule, month) {
    const anchor = (rule.growth_anchor || month).slice(0, 7);
    let steps = 0;
    for (let m = monthAdd(anchor, 1); m <= month; m = monthAdd(m, 1))
      if (!rule.overrides?.[m]?.skip_growth) steps++;
    return steps;
  }

  // An explicit amount is the whole month target, including already recorded
  // cash. An uplift changes only remaining forecast cash. Never deduct actuals twice.
  function applyOverrides(series, rule, months, actual, sign) {
    for (let i = 0; i < months.length; i++) {
      const override = rule.overrides?.[months[i]];
      if (!override) continue;
      if (override.exclude) series[i] = 0;
      else if (override.amount !== undefined) {
        const target = cents(override.amount);
        series[i] = sign < 0 ? Math.min(0, target - actual[i]) : Math.max(0, target - actual[i]);
      } else if (override.uplift !== undefined) series[i] += cents(override.uplift);
    }
  }

  // Pending collections are transit cash, not another reduction of loan principal.
  // Retain the shared schedule signature; eligible dates are filtered upstream.
  function salesShare(rule, months, _asOf, sales, events, actual = []) {
    const share = rule.share,
      matched = new Set();
    let pending = 0;
    for (const payment of share.pending || []) {
      const found = events.findIndex(
        (e, i) =>
          !matched.has(i) &&
          e.date >= payment.collection &&
          e.date <=
            dayInMonth(monthAdd(payment.collection, 1), Number(payment.collection.slice(8, 10))) &&
          cents(-e.amount) === cents(payment.amount),
      );
      if (found >= 0) matched.add(found);
      else pending += cents(payment.amount);
    }
    const paid = events.reduce(
      (sum, e, i) =>
        sum + (e.date > share.as_of && !matched.has(i) ? Math.max(0, cents(-e.amount)) : 0),
      0,
    );
    let balance = Math.max(0, cents(share.balance) - paid);
    const openingBalance = balance / 100,
      schedule = [],
      values = [];
    for (let i = 0; i < months.length; i++) {
      let payment = Math.min(balance, Math.max(0, Math.round((sales[i] * share.rate) / 100)));
      const override = rule.overrides?.[months[i]];
      let transit = i === 0 && !override?.exclude ? pending : 0;
      if (override?.exclude || (rule.end && months[i] > rule.end.slice(0, 7))) payment = 0;
      else if (override?.amount !== undefined) {
        const remaining = Math.max(0, cents(-override.amount) + (actual[i] || 0));
        transit = Math.min(transit, remaining);
        payment = Math.min(balance, Math.max(0, remaining - transit));
      }
      balance -= payment;
      values.push(-payment - transit);
      schedule.push({
        payment: (payment + transit) / 100,
        remittance: payment / 100,
        pending: transit / 100,
        interest: 0,
        principal: payment / 100,
        balance: balance / 100,
      });
    }
    return { values, schedule, openingBalance, pending: pending / 100 };
  }

  return { recurringRepayment, scheduled, loanSchedule, growthSteps, applyOverrides, salesShare };
});
