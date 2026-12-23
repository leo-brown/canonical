/** Amortising revolving advances. Each draw owns its original-principal flat fee
 * and instalments; recycling principal never cancels those obligations. */
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(
    node ? require('./borrowing-rates.js') : root.CanonicalBorrowingRates,
    node ? require('../forecast/cash-timing.js') : root.CanonicalCashTiming,
  );
  if (node) module.exports = api;
  else root.CanonicalRevolvingAdvances = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (rates, timing) {
  'use strict';
  const cents = (n) => Math.round((n + Number.EPSILON) * 100);
  // Track each separately dated draw and repayment on the shared revolving facility schedule.
  function calculate(c, strategy, until, addMonths, baseline = null) {
    const needsCash = c.redraw_policy === 'cash_buffer' && c.redraw_capital;
    if (
      needsCash &&
      (!baseline?.months?.length || baseline.months.length !== baseline.closing?.length)
    )
      throw Error('Cash-needed redraws require the forecast without this facility.');
    const baselineCash = new Map(
      (baseline?.months || []).map((m, i) => [m, cents(baseline.closing[i])]),
    );
    const limit = cents(c.amount),
      minimum = cents(c.minimum_advance),
      cash = [],
      advances = [],
      queue = new Map(),
      requests = new Map();
    let balance = 0,
      peak = 0,
      totalDrawn = 0,
      reserved = 0,
      repaidCapital = 0;
    const event = (date) => {
      if (!queue.has(date)) queue.set(date, { due: [], manual: [], redraw: 0 });
      return queue.get(date);
    };
    const add = (date, kind, n, label) => {
      if (n) cash.push({ date, kind, amount: n / 100, label });
    };
    const dueDate = (date, n) =>
      timing.businessRoll(
        c.payment_interval === '30_days' ? timing.add(date, 30 * n) : addMonths(date, n),
      );
    // Include fees and committed instalments still to come in the funding month,
    // rather than testing cash before that month's bills have been paid.
    function cashAtMonthEnd(date) {
      const month = date.slice(0, 7);
      if (!baselineCash.has(month))
        throw Error('Extend the cash forecast through the redraw horizon.');
      let cashAtEnd = baselineCash.get(month);
      for (const t of cash) if (t.date.slice(0, 7) <= month) cashAtEnd += cents(t.amount);
      for (const a of advances) {
        if (a.settled) continue;
        let remaining = a.remaining;
        for (
          let n = a.paid + 1;
          n <= c.advance_term && dueDate(a.date, n).slice(0, 7) <= month;
          n++
        ) {
          const capital = n === c.advance_term ? remaining : Math.min(a.principal, remaining);
          cashAtEnd -= capital + a.fee;
          remaining -= capital;
        }
      }
      for (const [at, pending] of queue)
        if (at.slice(0, 7) <= month) {
          cashAtEnd += pending.redraw;
          if (pending.redraw)
            cashAtEnd -= cents(
              c.drawdown_fee + ((pending.redraw / 100) * c.drawdown_percent) / 100,
            );
          for (const t of pending.manual)
            cashAtEnd += cents(t.amount) * (t.type === 'drawdown' ? 1 : -1);
        }
      return cashAtEnd;
    }
    const draw = (date, n, label) => {
      if (n < minimum)
        throw Error(
          'Each advance must be at least £' + c.minimum_advance.toLocaleString('en-GB') + '.',
        );
      if (balance + n > limit) throw Error('The ' + date + ' advance exceeds available credit.');
      const week = timing.add(date, -((new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7));
      requests.set(week, (requests.get(week) || 0) + 1);
      if (requests.get(week) > 3)
        throw Error('More than three advances in one week; adjust the drawdown dates.');
      balance += n;
      peak = Math.max(peak, balance);
      totalDrawn += n;
      const rate = advances.length ? c.redraw_rate : rates.monthly(c);
      const a = {
        date,
        original: n,
        remaining: n,
        principal: Math.floor(n / c.advance_term),
        fee: Math.round((n * rate) / 100),
        paid: 0,
      };
      advances.push(a);
      add(date, 'drawdown', n, label);
      add(
        date,
        'fees',
        -cents(c.drawdown_fee + ((n / 100) * c.drawdown_percent) / 100),
        'Drawdown fee',
      );
      for (let i = 1; i <= c.advance_term; i++) event(dueDate(date, i)).due.push(a);
    };
    const transactions =
      strategy === 'full'
        ? [{ date: c.drawdown, type: 'drawdown', amount: c.amount }]
        : c.transactions;
    for (const t of transactions) event(t.date).manual.push(t);
    add(c.drawdown, 'fees', -cents(c.fees), 'Arrangement fee');
    for (let i = c.review_months || c.term; i < c.term; i += c.review_months || c.term)
      add(addMonths(c.drawdown, i), 'fees', -cents(c.renewal_fee || 0), 'Facility renewal fee');
    let maturity = c.drawdown;
    while (queue.size) {
      const date = [...queue.keys()].sort()[0],
        e = queue.get(date);
      queue.delete(date);
      maturity = date;
      let principal = 0,
        interest = 0;
      for (const a of e.due) {
        a.paid++;
        const n = a.paid === c.advance_term ? a.remaining : Math.min(a.principal, a.remaining);
        a.remaining -= n;
        principal += n;
        interest += a.fee;
      }
      balance -= principal;
      repaidCapital += principal;
      add(date, 'repayment', -principal, 'Scheduled advance capital');
      add(date, 'interest', -interest, 'Flat monthly fee on each original advance');
      // Voluntary payments settle whole advances only. The remaining whole
      // instalment fees are cancelled, matching the agreement's early-payoff rule.
      for (const t of e.manual) {
        const n = cents(t.amount);
        if (t.type === 'drawdown') draw(date, n, 'Advance');
        else {
          let left = n;
          const cleared = [];
          for (const a of advances) {
            if (a.remaining && a.remaining <= left) {
              left -= a.remaining;
              cleared.push(a);
              if (!left) break;
            }
          }
          if (left)
            throw Error(
              'Early repayment must settle whole advances; enter their remaining capital.',
            );
          for (const a of cleared) {
            a.remaining = 0;
            a.settled = true;
            for (const future of queue.values()) future.due = future.due.filter((x) => x !== a);
          }
          balance -= n;
          repaidCapital += n;
          add(date, 'repayment', -n, 'Early settlement · remaining whole-period fees cancelled');
        }
      }
      if (e.redraw) {
        reserved -= e.redraw;
        repaidCapital -= e.redraw;
        draw(date, e.redraw, 'Redraw of repaid capital · assumed approved');
      }
      if (c.redraw_capital && date < until) {
        const available = Math.min(repaidCapital - reserved, limit - balance - reserved);
        if (available >= minimum) {
          const funding = timing.businessDays(date, c.redraw_delay);
          if (funding < until) {
            let amount = available;
            if (needsCash) {
              const gap = cents(c.cash_buffer) - cashAtMonthEnd(funding);
              if (gap <= 0) continue;
              // Optional draw fees consume bank cash too. A minimum-sized final
              // redraw may exceed the gap, but can never exceed released credit.
              if (c.drawdown_percent >= 100) throw Error('The draw fee leaves no usable cash.');
              amount = Math.min(
                available,
                Math.max(
                  minimum,
                  Math.ceil((gap + cents(c.drawdown_fee)) / (1 - c.drawdown_percent / 100)),
                ),
              );
            }
            if (funding === date) {
              repaidCapital -= amount;
              draw(date, amount, 'Same-day redraw · timing assumption');
            } else {
              event(funding).redraw += amount;
              reserved += amount;
            }
          }
        }
      }
    }
    cash.sort((a, b) => a.date.localeCompare(b.date));
    const months = new Map();
    for (
      let date = c.drawdown.slice(0, 7) + '-01';
      date.slice(0, 7) <= maturity.slice(0, 7);
      date = addMonths(date, 1)
    )
      months.set(date.slice(0, 7), {
        month: date.slice(0, 7),
        date,
        drawdowns: 0,
        principal: 0,
        interest: 0,
        fees: 0,
      });
    for (const t of cash) {
      const r = months.get(t.date.slice(0, 7));
      r[
        t.kind === 'drawdown'
          ? 'drawdowns'
          : t.kind === 'repayment'
            ? 'principal'
            : t.kind === 'interest'
              ? 'interest'
              : 'fees'
      ] += cents(t.amount) * (t.kind === 'drawdown' ? 1 : -1);
    }
    let closing = 0;
    const schedule = [...months.values()].map((r) => {
      closing += r.drawdowns - r.principal;
      return {
        ...r,
        drawdowns: r.drawdowns / 100,
        principal: r.principal / 100,
        interest: r.interest / 100,
        fees: r.fees / 100,
        payment: (r.principal + r.interest + r.fees) / 100,
        balance: closing / 100,
        unused: r.month < until.slice(0, 7) ? (limit - closing) / 100 : 0,
      };
    });
    const sum = (kind) =>
      -cash.filter((t) => t.kind === kind).reduce((n, t) => n + cents(t.amount), 0) / 100;
    const policy = needsCash
      ? {
          cash_buffer: c.cash_buffer,
          cash_by_month: Object.fromEntries(
            schedule
              .filter((r) => baselineCash.has(r.month))
              .map((r) => [
                r.month,
                ((baselineCash.get(r.month) || 0) +
                  cash
                    .filter((t) => t.date.slice(0, 7) <= r.month)
                    .reduce((sum, t) => sum + cents(t.amount), 0)) /
                  100,
              ]),
          ),
          issues: [],
        }
      : null;
    if (policy)
      for (const month of baseline.months) {
        if (month < c.drawdown.slice(0, 7) || month >= until.slice(0, 7)) continue;
        const closing =
          (baselineCash.get(month) +
            cash
              .filter((t) => t.date.slice(0, 7) <= month)
              .reduce((sum, t) => sum + cents(t.amount), 0)) /
          100;
        if (closing < c.cash_buffer - 0.005)
          policy.issues.push({
            month,
            cash: closing,
            reason:
              'The released capital, minimum advance or redraw notice limits the available top-up.',
          });
      }
    return {
      ...(policy ? { policy } : {}),
      strategy,
      maturity,
      redraw_until: until,
      cash,
      schedule,
      periods: [],
      balance_by_month: Object.fromEntries(schedule.map((r) => [r.month, r.balance])),
      total_interest: sum('interest'),
      total_fees: sum('fees'),
      total_cost: sum('interest') + sum('fees'),
      capital_due: 0,
      balloon: 0,
      peak_balance: peak / 100,
      total_drawn: totalDrawn / 100,
      unused_fees: 0,
      advances: advances.map((a) => ({
        date: a.date,
        original: a.original / 100,
        monthly_capital: a.principal / 100,
        monthly_fee: a.fee / 100,
        final_payment: dueDate(a.date, c.advance_term),
      })),
    };
  }
  return { calculate };
});
