/** Revolving facility: dated principal movements, monthly interest and a final balloon.
 * Monthly or nominal annual quotes share a monthly basis. Each period uses its actual day
 * count, without compounding; payments/fees are cash expenses, never new principal.
 */
(function (root, factory) {
  const common = typeof module === 'object' && module.exports,
    api = factory(
      common ? require('./borrowing-rates.js') : root.CanonicalBorrowingRates,
      common ? require('./revolving-advances.js') : root.CanonicalRevolvingAdvances,
    );
  if (common) module.exports = api;
  else root.CanonicalRevolvingCredit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (rates, advances) {
  'use strict';
  const day = 86400000,
    cents = (n) => Math.round((n + Number.EPSILON) * 100),
    round = (n) => cents(n) / 100;
  function validDate(s) {
    return (
      typeof s === 'string' &&
      /^20\d{2}-\d{2}-\d{2}$/.test(s) &&
      !Number.isNaN(Date.parse(s)) &&
      new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s
    );
  }
  function addMonths(date, n) {
    const d = new Date(date + 'T00:00:00Z'),
      wanted = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + n);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(wanted, last));
    return d.toISOString().slice(0, 10);
  }
  const days = (a, b) => (Date.parse(b) - Date.parse(a)) / day;
  function validate(c) {
    if (c.type !== 'revolving' || !['full', 'staged', 'buffer'].includes(c.strategy))
      throw Error('Choose full, cash-buffer or manual drawdowns.');
    rates.validate(c);
    for (const [key, min, max] of [
      ['amount', 0.01, 1e9],
      ['fees', 0, 1e9],
      ['drawdown_fee', 0, 1e9],
      ['drawdown_percent', 0, 100],
      ['unused_rate', 0, 100],
    ])
      if (typeof c[key] !== 'number' || !Number.isFinite(c[key]) || c[key] < min || c[key] > max)
        throw Error('Check the facility limit, monthly rates and fees.');
    if (
      c.interest_accrual !== undefined &&
      !['monthly_period', 'daily_365'].includes(c.interest_accrual)
    )
      throw Error('Choose a valid interest accrual basis.');
    if (c.note !== undefined && (typeof c.note !== 'string' || c.note.length > 2000))
      throw Error('Keep the planning note within 2,000 characters.');
    if (
      c.review_months !== undefined &&
      (!Number.isInteger(c.review_months) || c.review_months < 0 || c.review_months > 600)
    )
      throw Error('Enter a review interval of 0–600 months.');
    if (
      c.renewal_fee !== undefined &&
      (!Number.isFinite(c.renewal_fee) ||
        c.renewal_fee < 0 ||
        c.renewal_fee > 1e9 ||
        (c.renewal_fee > 0 && !c.review_months))
    )
      throw Error('Enter the renewal fee and its review interval.');
    for (const key of ['min_hold_months', 'repay_lookahead'])
      if (c[key] !== undefined && (!Number.isInteger(c[key]) || c[key] < 0 || c[key] > 24))
        throw Error('Use 0–24 months for the hold and forward cash check.');
    if (!Number.isInteger(c.term) || c.term < 1 || c.term > 600 || !validDate(c.drawdown))
      throw Error('Enter a valid start date and a term of 1–600 months.');
    const maturity = addMonths(c.drawdown, c.term);
    if (!validDate(maturity)) throw Error('The facility must mature before 2100.');
    if (c.interest_basis === 'flat') {
      if (
        !Number.isInteger(c.advance_term) ||
        c.advance_term < 1 ||
        c.advance_term > 60 ||
        !Number.isInteger(c.redraw_delay) ||
        c.redraw_delay < 0 ||
        c.redraw_delay > 30 ||
        typeof c.redraw_capital !== 'boolean' ||
        !Number.isFinite(c.redraw_rate) ||
        c.redraw_rate < 0 ||
        c.redraw_rate > 100 ||
        !Number.isFinite(c.minimum_advance) ||
        c.minimum_advance < 0.01 ||
        c.minimum_advance > c.amount ||
        !['calendar_month', '30_days'].includes(c.payment_interval) ||
        c.strategy === 'buffer' ||
        c.unused_rate !== 0 ||
        !validDate(addMonths(maturity, c.advance_term))
      )
        throw Error(
          'Check the advance term, redraw policy and minimum advance. Flat advances use full or manual drawdowns and no unused-credit fee.',
        );
      if (c.redraw_policy !== undefined && !['always', 'cash_buffer'].includes(c.redraw_policy))
        throw Error('Choose when repaid capital should be redrawn.');
      if (
        c.redraw_policy === 'cash_buffer' &&
        (!Number.isFinite(c.cash_buffer) || c.cash_buffer < 0 || c.cash_buffer > 1e9)
      )
        throw Error('Enter the cash buffer for needs-based redraws.');
    }
    if (
      c.strategy === 'buffer' &&
      (!Number.isFinite(c.cash_buffer) ||
        c.cash_buffer < 0 ||
        c.cash_buffer > 1e9 ||
        !Number.isFinite(c.step_amount) ||
        c.step_amount < 0.01 ||
        c.step_amount > c.amount)
    )
      throw Error(
        'Set a cash buffer and a drawdown/repayment step no larger than the credit limit.',
      );
    if (!Array.isArray(c.transactions) || c.transactions.length > 200)
      throw Error('Keep up to 200 facility transactions.');
    const ids = new Set();
    for (const t of c.transactions) {
      if (
        typeof t.id !== 'string' ||
        !/^[A-Za-z0-9_-]{1,60}$/.test(t.id) ||
        ids.has(t.id) ||
        !['drawdown', 'repayment'].includes(t.type) ||
        !validDate(t.date) ||
        typeof t.amount !== 'number' ||
        !Number.isFinite(t.amount) ||
        t.amount < 0.01 ||
        t.amount > 1e9
      )
        throw Error('Check each transaction date, type and amount.');
      if (
        t.date < c.drawdown ||
        t.date > maturity ||
        (t.type === 'drawdown' && t.date === maturity)
      )
        throw Error(
          'Transactions must fall within the facility term; drawdowns must precede maturity.',
        );
      ids.add(t.id);
    }
    // Instalments release credit between manual transactions; their calculator
    // validates the dated balance rather than summing draws in isolation.
    if (c.interest_basis === 'flat') return maturity;
    let balance = 0;
    for (const t of c.transactions
      .map((t, order) => ({ ...t, order }))
      .sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order)) {
      balance += cents(t.amount) * (t.type === 'drawdown' ? 1 : -1);
      if (balance > cents(c.amount))
        throw Error('The ' + t.date + ' drawdown exceeds the facility limit.');
      if (balance < 0) throw Error('The ' + t.date + ' repayment exceeds the drawn balance.');
    }
    return maturity;
  }
  function calculate(c, strategy = c.strategy, baseline = null) {
    if (strategy === 'buffer') return buildBuffer(c, baseline);
    const maturity = validate(c);
    if (!['full', 'staged'].includes(strategy)) throw Error('Choose full or staged drawdowns.');
    if (c.interest_basis === 'flat')
      return advances.calculate(c, strategy, maturity, addMonths, baseline);
    const limit = cents(c.amount),
      principal = (
        strategy === 'full'
          ? [{ id: 'full', date: c.drawdown, type: 'drawdown', amount: c.amount }]
          : c.transactions
      )
        .map((t, order) => ({ ...t, order }))
        .sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
    let drawn = 0,
      peak = 0,
      totalDraws = 0;
    const cash = [];
    const add = (date, kind, amount, label) => {
      if (amount) cash.push({ date, kind, amount: amount / 100, label });
    };
    add(c.drawdown, 'fees', -cents(c.fees), 'Arrangement fee');
    if (c.review_months)
      for (let i = c.review_months; i < c.term; i += c.review_months)
        add(addMonths(c.drawdown, i), 'fees', -cents(c.renewal_fee || 0), 'Facility renewal fee');
    for (const t of principal) {
      const amount = cents(t.amount),
        signed = t.type === 'drawdown' ? amount : -amount;
      drawn += signed;
      if (drawn > limit)
        throw Error(
          'The ' +
            t.date +
            ' drawdown exceeds available credit by £' +
            ((drawn - limit) / 100).toLocaleString('en-GB') +
            '.',
        );
      if (drawn < 0) throw Error('The ' + t.date + ' repayment exceeds the drawn balance.');
      peak = Math.max(peak, drawn);
      if (signed > 0) {
        totalDraws += amount;
        add(t.date, 'drawdown', amount, 'Drawdown');
        add(
          t.date,
          'fees',
          -cents(c.drawdown_fee + (t.amount * c.drawdown_percent) / 100),
          'Drawdown fee',
        );
      } else add(t.date, 'repayment', -amount, 'Voluntary repayment');
    }
    const capitalDue = drawn / 100;
    // Half-open accrual periods: a draw earns interest from its date; a repayment
    // stops interest on its date. Same-day movements keep their entered order.
    let balance = 0,
      at = 0,
      totalInterest = 0,
      unusedFees = 0;
    const periods = [];
    for (let i = 0; i < c.term; i++) {
      const start = addMonths(c.drawdown, i),
        end = addMonths(c.drawdown, i + 1),
        count = days(start, end);
      let cursor = start,
        interest = 0,
        unused = 0;
      // Accumulate interest between dated principal movements.
      const accrue = (until) => {
        const elapsed = days(cursor, until),
          fraction = elapsed / count;
        interest +=
          c.interest_accrual === 'daily_365'
            ? (((balance * rates.annual(c)) / 100) * elapsed) / 365
            : ((balance * rates.monthly(c)) / 100) * fraction;
        unused += (((limit - balance) * c.unused_rate) / 100) * fraction;
        cursor = until;
      };
      while (at < principal.length && principal[at].date < end) {
        const t = principal[at++];
        accrue(t.date);
        balance += cents(t.amount) * (t.type === 'drawdown' ? 1 : -1);
      }
      accrue(end);
      const charge = Math.round(interest),
        fee = Math.round(unused);
      totalInterest += charge;
      unusedFees += fee;
      add(end, 'interest', -charge, 'Monthly interest');
      add(end, 'fees', -fee, 'Unused-credit fee');
      periods.push({ start, end, days: count, interest: charge / 100, unused_fee: fee / 100 });
    }
    // User repayments on maturity reduce the automatic balloon. Capital is paid
    // once, while the comparison still reports what is due on the maturity date.
    const maturityRepayments = principal
      .filter((t) => t.date === maturity)
      .reduce((sum, t) => sum + cents(t.amount), 0);
    add(maturity, 'repayment', -drawn, 'Capital due at maturity');
    cash.sort((a, b) => a.date.localeCompare(b.date));
    let closing = 0;
    const monthly = new Map();
    for (
      let m = c.drawdown.slice(0, 7);
      m <= maturity.slice(0, 7);
      m = addMonths(m + '-01', 1).slice(0, 7)
    )
      monthly.set(m, {
        month: m,
        date: m + '-01',
        drawdowns: 0,
        principal: 0,
        interest: 0,
        fees: 0,
        payment: 0,
        balance: 0,
        unused: 0,
      });
    for (const t of cash) {
      const row = monthly.get(t.date.slice(0, 7));
      if (t.kind === 'drawdown') row.drawdowns += cents(t.amount);
      else if (t.kind === 'repayment') row.principal -= cents(t.amount);
      else if (t.kind === 'interest') row.interest -= cents(t.amount);
      else row.fees -= cents(t.amount);
    }
    const schedule = [...monthly.values()].map((row) => {
      closing += row.drawdowns - row.principal;
      const active = row.month < maturity.slice(0, 7);
      return {
        ...row,
        date: row.month === maturity.slice(0, 7) ? maturity : addMonths(row.month + '-01', 1),
        drawdowns: row.drawdowns / 100,
        principal: row.principal / 100,
        interest: row.interest / 100,
        fees: row.fees / 100,
        payment: (row.principal + row.interest + row.fees) / 100,
        balance: closing / 100,
        unused: active ? (limit - closing) / 100 : 0,
      };
    });
    const totalFees = -cash
      .filter((t) => t.kind === 'fees')
      .reduce((sum, t) => sum + cents(t.amount), 0);
    return {
      strategy,
      maturity,
      periods,
      cash,
      schedule,
      balance_by_month: Object.fromEntries(schedule.map((p) => [p.month, p.balance])),
      total_interest: totalInterest / 100,
      total_fees: totalFees / 100,
      total_cost: (totalInterest + totalFees) / 100,
      capital_due: capitalDue + maturityRepayments / 100,
      balloon: drawn / 100,
      peak_balance: peak / 100,
      total_drawn: totalDraws / 100,
      unused_fees: unusedFees / 100,
    };
  }
  /** Compile a reversible monthly policy into ordinary dated movements. The
   * baseline is cash with this facility removed, including all other selected
   * models. Principal is never treated as income. Interest/fees are recalculated
   * after each change so the cash target includes the facility's own costs.
   */
  function buildBuffer(c, baseline) {
    const maturity = validate(c);
    if (
      !baseline?.months?.length ||
      baseline.months.length !== baseline.closing?.length ||
      !baseline.closing.every(Number.isFinite)
    )
      throw Error('A cashflow baseline is needed to build the facility schedule.');
    const transactions = [],
      issues = [],
      cashByMonth = {},
      floor = cents(c.cash_buffer),
      step = cents(c.step_amount),
      limit = cents(c.amount);
    const manual = () => ({ ...c, strategy: 'staged', transactions });
    let result = calculate(manual(), 'staged');
    const closingDate = (month) =>
      new Date(Date.parse(addMonths(month + '-01', 1)) - day).toISOString().slice(0, 10);
    const bank = (month, calc) => {
      const i = baseline.months.indexOf(month);
      if (i < 0) throw Error('The cashflow baseline does not cover the full facility term.');
      return (
        cents(baseline.closing[i]) +
        calc.cash
          .filter((t) => t.date <= closingDate(month))
          .reduce((sum, t) => sum + cents(t.amount), 0)
      );
    };
    const balance = (date) =>
      transactions
        .filter((t) => t.date <= date)
        .reduce((sum, t) => sum + cents(t.amount) * (t.type === 'drawdown' ? 1 : -1), 0);
    const eligible = (date) => {
      const lots = [];
      for (const t of transactions.filter((t) => t.date <= date)) {
        let amount = cents(t.amount);
        if (t.type === 'drawdown') lots.push({ date: t.date, amount });
        else
          for (const lot of lots) {
            const paid = Math.min(lot.amount, amount);
            lot.amount -= paid;
            amount -= paid;
            if (!amount) break;
          }
      }
      return lots
        .filter((l) => addMonths(l.date, c.min_hold_months || 0) <= date)
        .reduce((sum, l) => sum + l.amount, 0);
    };
    for (
      let month = c.drawdown.slice(0, 7);
      month <= maturity.slice(0, 7);
      month = addMonths(month + '-01', 1).slice(0, 7)
    ) {
      const end = closingDate(month),
        drawDate = month + '-01' < c.drawdown ? c.drawdown : month + '-01';
      if (month < maturity.slice(0, 7)) {
        // Draw at the beginning of a month; sweep spare cash at its end. A £50k
        // buffer and £100k step produce the £150k repayment threshold.
        let passes = 0,
          entry = null;
        while (bank(month, result) < floor && passes++ < 32) {
          const available = Math.floor((limit - balance(drawDate)) / step);
          if (available < 1) break;
          const blocks = Math.min(
            available,
            Math.max(1, Math.ceil((floor - bank(month, result)) / step)),
          );
          if (!entry) {
            entry = {
              id: 'buffer-' + month + '-draw',
              date: drawDate,
              type: 'drawdown',
              amount: 0,
            };
            transactions.push(entry);
          }
          entry.amount = round(entry.amount + (blocks * step) / 100);
          result = calculate(manual(), 'staged');
        }
        const checkMonths = Array.from({ length: (c.repay_lookahead || 0) + 1 }, (_, i) =>
          addMonths(month + '-01', i).slice(0, 7),
        ).filter((m) => m < maturity.slice(0, 7));
        let blocks = Math.min(
          Math.floor(
            Math.max(0, Math.min(...checkMonths.map((m) => bank(m, result))) - floor) / step,
          ),
          Math.floor(eligible(end) / step),
        );
        // Keep separate draw/repay thresholds, wait for eligible draw cohorts, and
        // test upcoming cash without assuming another draw to cover a repayment.
        if (blocks > 0) {
          const sweep = {
            id: 'buffer-' + month + '-repay',
            date: end,
            type: 'repayment',
            amount: (blocks * step) / 100,
          };
          transactions.push(sweep);
          let passes = 0;
          while (blocks > 0 && passes++ < 32) {
            sweep.amount = (blocks * step) / 100;
            const candidate = calculate(manual(), 'staged'),
              shortfall = Math.max(0, ...checkMonths.map((m) => floor - bank(m, candidate)));
            if (!shortfall) {
              result = candidate;
              break;
            }
            blocks -= Math.max(1, Math.ceil(shortfall / step));
          }
          if (blocks <= 0 || passes > 32) transactions.pop();
        }
      }
      const cash = bank(month, result);
      cashByMonth[month] = cash / 100;
      if (cash < floor)
        issues.push({
          month,
          cash: cash / 100,
          shortfall: (floor - cash) / 100,
          reason:
            month === maturity.slice(0, 7)
              ? 'Capital due at maturity'
              : 'Credit limit or step size prevents another draw',
        });
    }
    return {
      ...result,
      strategy: 'buffer',
      generated_transactions: transactions.map((t) => ({ ...t })),
      policy: {
        cash_buffer: c.cash_buffer,
        step_amount: c.step_amount,
        min_hold_months: c.min_hold_months || 0,
        repay_lookahead: c.repay_lookahead || 0,
        cash_by_month: cashByMonth,
        issues,
      },
    };
  }
  function compare(c, baseline = null) {
    return {
      full: calculate(c, 'full', baseline),
      staged: calculate(c, c.strategy === 'buffer' ? 'buffer' : 'staged', baseline),
    };
  }
  // Translate the facility calculation into the rows consumed by the common cash forecast.
  function forecastRows(c, result) {
    return [
      ['advance', 'Facility drawdowns', 'drawdown', 1],
      ['repayments', 'Capital repayments', 'repayment', -1],
      ['interest', 'Monthly facility interest', 'interest', -1],
      ['fees', 'Facility fees', 'fees', -1],
    ].map(([suffix, label, kind, sign]) => {
      const overrides = {};
      for (const t of result.cash.filter((t) => t.kind === kind)) {
        const month = t.date.slice(0, 7),
          o = overrides[month] || (overrides[month] = { amount: 0, note: '' });
        o.amount = round(o.amount + t.amount);
        o.note +=
          (o.note ? ' · ' : '') +
          t.date +
          ': ' +
          t.label +
          ' £' +
          Math.abs(t.amount).toLocaleString('en-GB');
      }
      return {
        suffix,
        label,
        rule: { frequency: 'one_off', anchor: c.drawdown, base: 0, sign, growth: 0, overrides },
      };
    });
  }
  return { addMonths, validate, calculate, compare, buildBuffer, forecastRows };
});
