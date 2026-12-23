/** Receivables advance: one fixed fee, variable daily receipts, no amortising APR. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalPipeAdvance = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const cents = (n) => Math.round((n + Number.EPSILON) * 100),
    money = (n) => cents(n) / 100;
  const date = (s) =>
    typeof s === 'string' &&
    /^20\d{2}-\d{2}-\d{2}$/.test(s) &&
    !isNaN(Date.parse(s)) &&
    new Date(s + 'T12:00:00Z').toISOString().slice(0, 10) === s;
  function validate(c) {
    if (
      c.type !== 'sales_advance' ||
      !date(c.drawdown) ||
      !date(c.quoted_at) ||
      c.quoted_at > c.drawdown ||
      !['auto', 'additional', 'replace'].includes(c.refinance) ||
      c.basis !== 'sales:recurring' ||
      typeof c.existing_id !== 'string'
    )
      throw Error('Check the advance date, quote date and refinancing choice.');
    for (const [k, min, max] of [
      ['amount', 0.01, 1e9],
      ['fee_percent', 0, 100],
      ['maximum_advance', 0.01, 1e9],
      ['maximum_sales_percent', 0.001, 100],
      ['existing_balance', 0, 1e9],
      ['existing_sales_percent', 0, 100],
    ])
      if (!Number.isFinite(c[k]) || c[k] < min || c[k] > max)
        throw Error('Check the Pipe amount and quoted pricing.');
    if (c.strategy !== undefined && !['staged', 'buffer'].includes(c.strategy))
      throw Error('Choose manual or automatic monthly advances.');
    if (
      c.strategy === 'buffer' &&
      (!c.drawdowns ||
        !Number.isInteger(c.cover_months) ||
        c.cover_months < 1 ||
        c.cover_months > 120 ||
        !Number.isInteger(c.offer_day) ||
        c.offer_day < 1 ||
        c.offer_day > 28 ||
        !Number.isFinite(c.monthly_offer) ||
        c.monthly_offer < 25000 ||
        c.monthly_offer > c.maximum_advance ||
        !Number.isFinite(c.cash_buffer) ||
        c.cash_buffer < 0 ||
        c.cash_buffer > 1e9)
    )
      throw Error('Check the monthly offer, offer day, cover period and minimum month-end cash.');
    if (c.drawdowns !== undefined) {
      if (
        !Array.isArray(c.drawdowns) ||
        (!c.drawdowns.length && c.strategy !== 'buffer') ||
        c.drawdowns.length > 120 ||
        c.refinance !== 'additional'
      )
        throw Error('Enter up to 60 staged advances, keeping the existing advance separate.');
      const ids = new Set();
      let total = 0,
        first = null;
      for (const d of c.drawdowns) {
        if (
          !d ||
          typeof d.id !== 'string' ||
          !/^[A-Za-z0-9:._-]{1,100}$/.test(d.id) ||
          ids.has(d.id) ||
          !date(d.date) ||
          d.date < c.quoted_at ||
          !Number.isFinite(d.amount) ||
          d.amount < 25000 ||
          d.amount > c.maximum_advance ||
          cents(d.amount) % 2500000
        )
          throw Error('Each staged advance needs a valid date and an amount in £25,000 steps.');
        ids.add(d.id);
        total += cents(d.amount);
        if (!first || d.date < first) first = d.date;
      }
      if (c.strategy !== 'buffer' && (cents(c.amount) !== total || c.drawdown !== first))
        throw Error('The staged total and first funding date must match the drawdown schedule.');
    }
  }
  function quote(c, balance = c.existing_balance) {
    validate(c);
    balance = money(Math.max(0, balance));
    const rate = (advance) =>
      Math.round((advance / c.maximum_advance) * c.maximum_sales_percent * 1000) / 1000;
    const refinance =
      balance > 0 &&
      (c.refinance === 'replace' ||
        (c.refinance === 'auto' &&
          rate(c.amount) + c.existing_sales_percent > c.maximum_sales_percent + 0.000001));
    const rollover = refinance ? balance : 0,
      gross = money(c.amount + rollover),
      fee = money((gross * c.fee_percent) / 100),
      sales_percent = rate(gross);
    if (cents(gross) > cents(c.maximum_advance))
      throw Error(
        'The advance including rollover exceeds the captured offer limit. Reduce the cash requested or refresh the quote.',
      );
    if (
      !refinance &&
      balance > 0 &&
      sales_percent + c.existing_sales_percent > c.maximum_sales_percent + 0.000001
    )
      throw Error(
        'The combined sales deduction exceeds the captured offer. Choose automatic refinancing or replace the existing advance.',
      );
    return {
      net: c.amount,
      gross,
      fee,
      total: money(gross + fee),
      sales_percent,
      rollover,
      refinance,
    };
  }
  /** A dated receipt is counted once, and only recurring-invoice descendants qualify. */
  function receipts(months, map, future, parts, basis, asOf, helpers) {
    if (!map.has(basis) || !helpers.ancestors(map.get(basis), map).some((n) => n.id === 'sales'))
      throw Error('Monthly recurring invoice receipts are unavailable.');
    const rows = [];
    for (const node of map.values())
      if (node.kind === 'line' && helpers.ancestors(node, map).some((n) => n.id === basis))
        for (const p of parts.get(node.id) || []) rows.push({ ...p });
    const out = [];
    months.forEach((month, i) => {
      const target = future.get(basis)?.[i] || 0;
      if (target <= 0) return;
      let when = helpers.dayInMonth(month, 10);
      if (when <= asOf)
        when = new Date(Date.parse(asOf + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
      if (when.slice(0, 7) !== month) return;
      const fitted = helpers.fitReceiptParts(
        rows.filter((p) => p.date.slice(0, 7) === month),
        target,
        { date: when, amount: 0 },
      );
      for (const p of fitted)
        if (p.date > asOf && p.amount > 0) out.push({ date: p.date, amount: money(p.amount) });
    });
    const byDate = new Map();
    for (const p of out) byDate.set(p.date, (byDate.get(p.date) || 0) + cents(p.amount));
    return [...byDate]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, v]) => ({ date, amount: v / 100 }));
  }
  // Model the drawdown and repayments using the configured sales receipts and fixed fee.
  function calculate(c, months, eligible, asOf, oldInfo, oldRule, oldEvents = []) {
    validate(c);
    if (c.drawdowns) return calculateStaged(c, months, eligible, asOf, oldRule, oldEvents);
    if (c.drawdown <= asOf) throw Error('Move the funding date after the latest Xero snapshot.');
    const latestLender = oldInfo?.lender_date >= c.quoted_at;
    let opening = cents(latestLender ? oldInfo.openingBalance : c.existing_balance);
    // The captured lender balance is dated evidence. Later recorded repayments reduce it.
    const pending = oldRule?.share?.pending || [];
    for (const e of oldEvents)
      if (
        !latestLender &&
        e.date > c.quoted_at &&
        e.date <= asOf &&
        e.amount < 0 &&
        !pending.some((p) => p.collection <= e.date && cents(p.amount) === cents(-e.amount))
      )
        opening = Math.max(0, opening - cents(-e.amount));
    let book = cents(oldInfo?.openingBalance || 0),
      oldPending = cents(oldInfo?.pending || 0),
      oldPayments = [];
    for (const p of oldInfo?.eligible || eligible)
      if (p.date < c.drawdown) {
        const paid = Math.min(opening, cents((p.amount * c.existing_sales_percent) / 100));
        opening -= paid;
        book = Math.max(0, book - paid);
        if (paid) oldPayments.push({ date: p.date, amount: -paid / 100 });
      }
    const q = quote(c, opening / 100),
      cash = [],
      schedule = [],
      oldSchedule = [],
      oldValues = [],
      feeTotal = cents(q.fee),
      total = cents(q.total);
    let remaining = total,
      feePaid = 0,
      paymentPaid = 0,
      rolled = false,
      payoff = null;
    for (const month of months) {
      let payment = 0,
        interest = 0,
        principal = 0;
      const events = eligible.filter((p) => p.date.slice(0, 7) === month && p.date >= c.drawdown);
      for (const p of events) {
        const paid = Math.min(remaining, cents((p.amount * q.sales_percent) / 100));
        if (!paid) continue;
        remaining -= paid;
        paymentPaid += paid;
        const allocated = remaining === 0 ? feeTotal : Math.round((paymentPaid * feeTotal) / total),
          fee = allocated - feePaid;
        feePaid = allocated;
        cash.push({ date: p.date, amount: -paid / 100, kind: 'repayment' });
        payment += paid;
        interest += fee;
        principal += paid - fee;
        if (!remaining) payoff = p.date;
      }
      schedule.push({
        month,
        date: cash.filter((p) => p.date.slice(0, 7) === month).at(-1)?.date || month + '-01',
        payment: payment / 100,
        interest: interest / 100,
        principal: principal / 100,
        balance: month < c.drawdown.slice(0, 7) ? 0 : remaining / 100,
      });
    }
    // Rollover is internal refinancing. The bank receives the net amount once;
    // do not invent a second cash settlement for the old advance.
    if (q.refinance) {
      let balance = cents(oldInfo?.openingBalance || 0);
      for (const month of months) {
        let payment = 0;
        for (const p of oldPayments.filter((p) => p.date.slice(0, 7) === month)) {
          const paid = Math.min(balance, cents(-p.amount));
          balance -= paid;
          payment += paid;
        }
        if (!rolled && month >= c.drawdown.slice(0, 7)) {
          balance = Math.max(0, balance - cents(q.rollover));
          rolled = true;
        }
        const transit = month === months[0] ? oldPending : 0;
        oldValues.push(-payment - transit);
        oldSchedule.push({
          payment: (payment + transit) / 100,
          remittance: payment / 100,
          pending: transit / 100,
          interest: 0,
          principal: payment / 100,
          balance: balance / 100,
        });
      }
    }
    cash.push({ date: c.drawdown, amount: c.amount, kind: 'advance' });
    return {
      ...q,
      cash,
      schedule,
      oldSchedule,
      oldValues,
      oldCash: oldPayments,
      book_residual: q.refinance ? Math.max(0, book - cents(q.rollover)) / 100 : 0,
      payoff,
      remaining: remaining / 100,
      total_paid: paymentPaid / 100,
    };
  }
  /** Repeat-advance assumption, not a committed revolving facility. Each advance
   * incurs its own fixed fee and pays its own quoted share of eligible receipts.
   * Future advances are never counted as borrowing before their funding date.
   */
  function calculateStaged(c, months, eligible, asOf, oldRule, oldEvents) {
    if (c.strategy !== 'buffer' && c.drawdown <= asOf)
      throw Error('Move the first staged funding date after the latest Xero snapshot.');
    const draws = [...c.drawdowns].sort(
        (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
      ),
      tranches = draws.map((d) => {
        const { drawdowns, ...single } = c;
        const q = quote(
          {
            ...single,
            strategy: undefined,
            amount: d.amount,
            drawdown: d.date,
            refinance: 'additional',
          },
          0,
        );
        return {
          ...q,
          id: d.id,
          date: d.date,
          issued: false,
          paid: 0,
          feePaid: 0,
          remaining: cents(q.total),
          payoff: null,
        };
      }),
      events = [
        ...tranches.map((t) => ({ date: t.date, kind: 'draw', tranche: t })),
        ...eligible
          .filter((p) => p.date > asOf && p.amount > 0)
          .map((p) => ({ ...p, kind: 'receipt' })),
      ].sort(
        (a, b) =>
          a.date.localeCompare(b.date) || (a.kind === 'draw' ? 0 : 1) - (b.kind === 'draw' ? 0 : 1),
      ),
      cash = tranches.map((t) => ({
        date: t.date,
        amount: t.net,
        kind: 'advance',
        drawdown_id: t.id,
      })),
      schedule = [],
      pending = oldRule?.share?.pending || [];
    let existing = cents(c.existing_balance),
      cursor = 0,
      peakRate = 0;
    for (const e of oldEvents)
      if (
        e.date > c.quoted_at &&
        e.date <= asOf &&
        e.amount < 0 &&
        !pending.some((p) => p.collection <= e.date && cents(p.amount) === cents(-e.amount))
      )
        existing = Math.max(0, existing - cents(-e.amount));
    for (const month of months) {
      let payment = 0,
        interest = 0,
        principal = 0,
        drawn = 0,
        lastDate = month + '-01';
      while (cursor < events.length && events[cursor].date.slice(0, 7) <= month) {
        const e = events[cursor++];
        if (e.kind === 'draw') {
          const active = tranches.filter((t) => t.issued && t.remaining > 0),
            combined =
              active.reduce((sum, t) => sum + t.sales_percent, e.tranche.sales_percent) +
              (existing > 0 ? c.existing_sales_percent : 0),
            outstanding =
              active.reduce((sum, t) => sum + cents(t.gross) - (t.paid - t.feePaid), existing) +
              cents(e.tranche.gross);
          // A renewed monthly offer is a scenario assumption. Manual schedules
          // still obey today's aggregate offer. Never pledge more than all receipts.
          if (
            combined > 100 ||
            (c.strategy !== 'buffer' &&
              (combined > c.maximum_sales_percent + 0.000001 ||
                outstanding > cents(c.maximum_advance)))
          )
            throw Error(
              'Staged advances exceed the captured outstanding limit or combined sales deduction on ' +
                e.date +
                '. Reduce or delay a drawdown.',
            );
          e.tranche.issued = true;
          peakRate = Math.max(
            peakRate,
            active.reduce((sum, t) => sum + t.sales_percent, e.tranche.sales_percent),
          );
          drawn += cents(e.tranche.net);
          lastDate = e.date;
          continue;
        }
        // Existing collections are already in the forecast. Track their lender
        // balance only for capacity; do not post those cash payments a second time.
        existing = Math.max(
          0,
          existing - Math.min(existing, cents((e.amount * c.existing_sales_percent) / 100)),
        );
        for (const t of tranches) {
          if (!t.issued || t.remaining <= 0) continue;
          const paid = Math.min(t.remaining, cents((e.amount * t.sales_percent) / 100));
          if (!paid) continue;
          t.remaining -= paid;
          t.paid += paid;
          const cumulativeFee =
              t.remaining === 0
                ? cents(t.fee)
                : Math.round((t.paid * cents(t.fee)) / cents(t.total)),
            fee = cumulativeFee - t.feePaid;
          t.feePaid = cumulativeFee;
          cash.push({ date: e.date, amount: -paid / 100, kind: 'repayment', drawdown_id: t.id });
          payment += paid;
          interest += fee;
          principal += paid - fee;
          lastDate = e.date;
          if (!t.remaining) t.payoff = e.date;
        }
      }
      schedule.push({
        month,
        date: lastDate,
        payment: payment / 100,
        interest: interest / 100,
        principal: principal / 100,
        drawn: drawn / 100,
        balance: tranches.reduce((sum, t) => sum + (t.issued ? t.remaining : 0), 0) / 100,
      });
    }
    const total = tranches.reduce((sum, t) => sum + cents(t.total), 0),
      paid = tranches.reduce((sum, t) => sum + t.paid, 0);
    return {
      net: c.amount,
      gross: c.amount,
      fee: tranches.reduce((sum, t) => sum + cents(t.fee), 0) / 100,
      total: total / 100,
      sales_percent: Math.round(peakRate * 1000) / 1000,
      rollover: 0,
      refinance: false,
      oldSchedule: [],
      oldValues: [],
      oldCash: [],
      book_residual: 0,
      cash: cash.sort((a, b) => a.date.localeCompare(b.date)),
      schedule,
      drawdowns: tranches.map((t) => ({
        ...t,
        paid: t.paid / 100,
        remaining: t.remaining / 100,
        feePaid: t.feePaid / 100,
      })),
      payoff: tranches.every((t) => t.payoff)
        ? tranches
            .map((t) => t.payoff)
            .sort()
            .at(-1)
        : null,
      remaining: (total - paid) / 100,
      total_paid: paid / 100,
    };
  }
  /** Monthly re-offers are assumed, never represented as committed credit.
   * Choose the smallest £25k advance that covers that month's closing cash,
   * including all repayments of earlier advances and the new advance itself.
   * Keeping each draw below the additional-cash offer avoids refinancing fees
   * on previously funded balances. Manual drawdown dates remain saved separately.
   */
  function buildBuffer(c, baseline, snapshot, helpers) {
    validate(c);
    const months = baseline.futureMonths,
      future = new Map([...baseline.forecastValues].map(([id, vs]) => [id, vs.map(cents)])),
      eligible = receipts(
        months,
        baseline.map,
        future,
        baseline.receiptParts,
        c.basis,
        snapshot.as_of,
        helpers,
      ),
      draws = [],
      oldRule = baseline.resolved.get(c.existing_id),
      oldEvents = baseline.map.get(c.existing_id)?.cash_events || [],
      end = helpers.monthAdd(c.drawdown, c.cover_months - 1),
      maxDraw = Math.floor(c.monthly_offer / 25000) * 25000;
    // Assess a proposed advance against the forecast context before applying it.
    const evaluate = () => {
      const compiled = {
        ...c,
        drawdowns: draws,
        amount: draws.reduce((sum, d) => sum + d.amount, 0) || c.amount,
        drawdown: draws[0]?.date || c.drawdown,
      };
      const calc = calculateStaged(compiled, months, eligible, snapshot.as_of, oldRule, oldEvents);
      let delta = 0;
      const cashByMonth = new Map();
      for (const t of calc.cash) {
        const m = t.date.slice(0, 7);
        cashByMonth.set(m, (cashByMonth.get(m) || 0) + cents(t.amount));
      }
      calc.coverage = baseline.months.map((month, i) => {
        delta += cashByMonth.get(month) || 0;
        return { month, cash: (cents(baseline.closing[i]) + delta) / 100 };
      });
      return calc;
    };
    let result = evaluate();
    for (const month of months) {
      if (month < c.drawdown.slice(0, 7) || month > end) continue;
      const row = result.coverage.find((r) => r.month === month);
      if (!row || cents(row.cash) >= cents(c.cash_buffer)) continue;
      // Today's offer can be taken after the snapshot. Subsequent offers arrive
      // on the nominated day; the current month's offer remains available.
      const tomorrow = new Date(Date.parse(snapshot.as_of + 'T12:00:00Z') + 86400000)
          .toISOString()
          .slice(0, 10),
        when = [c.drawdown, helpers.dayInMonth(month, c.offer_day), tomorrow].sort().at(-1);
      if (when.slice(0, 7) !== month) continue;
      const draw = { id: 'auto-' + month, date: when, amount: 0 };
      draws.push(draw);
      do {
        draw.amount += 25000;
        if (draw.amount > maxDraw)
          throw Error(
            'The assumed monthly Pipe offer cannot cover ' +
              month +
              '. Increase the offer assumption or add other funding.',
          );
        result = evaluate();
      } while (cents(result.coverage.find((r) => r.month === month).cash) < cents(c.cash_buffer));
    }
    // Without an advance there is no fee, debt, or synthetic funding event.
    result.net = draws.reduce((sum, d) => sum + d.amount, 0);
    result.gross = result.net;
    result.policy = {
      start: c.drawdown.slice(0, 7),
      end,
      cash_buffer: c.cash_buffer,
      offer_day: c.offer_day,
      monthly_offer: c.monthly_offer,
      peak_balance: Math.max(0, ...result.schedule.map((p) => p.balance)),
      repeat_funding_assumed: true,
    };
    return result;
  }
  function apply(
    snapshot,
    plan,
    map,
    future,
    months,
    resolved,
    schedules,
    shareInfo,
    parts,
    helpers,
  ) {
    const configs = plan._pipe_models || [];
    if (!configs.length) return [];
    if (configs.filter((c) => c.enabled).length > 1)
      throw Error('Enable one Pipe advance at a time.');
    const infos = [];
    for (const c of configs) {
      const info = {
        id: c.id,
        config: c,
        effective: false,
        error: null,
        settlements: [],
        schedule: [],
        payment: 0,
        total_interest: 0,
      };
      infos.push(info);
      if (c.strategy === 'buffer' && !c.enabled) {
        info.pending_preview = true;
        continue;
      }
      try {
        const eligible = receipts(months, map, future, parts, c.basis, snapshot.as_of, helpers),
          old = snapshot.nodes.find((n) => n.id === c.existing_id),
          oldInfo = shareInfo.get(c.existing_id),
          oldRule = resolved.get(c.existing_id);
        const calc =
          plan._pipe_results?.[c.id] ||
          calculate(c, months, eligible, snapshot.as_of, oldInfo, oldRule, old?.cash_events || []);
        Object.assign(info, {
          pipe: calc,
          schedule: calc.schedule.filter(
            (p) => p.payment > 0 || (c.drawdowns && (p.drawn > 0 || p.balance > 0)),
          ),
          principal: calc.total,
          repayment_principal: calc.gross,
          total_payment: calc.total,
          total_fees: calc.fee,
          payment: calc.schedule.find((p) => p.payment > 0)?.payment || 0,
          surplus: calc.net,
          payment_interest: calc.fee,
          group_id: 'scenario:' + c.id,
          payment_id: 'scenario:' + c.id + ':repayments',
          drawdown_id: 'scenario:' + c.id + ':advance',
        });
        if (!c.enabled) continue;
        if (calc.refinance && !oldInfo)
          throw Error('The existing Pipe repayment rule is unavailable for refinancing.');
        future.set(
          info.drawdown_id,
          months.map((m) =>
            calc.cash
              .filter((p) => p.kind === 'advance' && p.date.slice(0, 7) === m)
              .reduce((sum, p) => sum + cents(p.amount), 0),
          ),
        );
        future.set(
          info.payment_id,
          months.map((m) => -cents(calc.schedule.find((p) => p.month === m)?.payment || 0)),
        );
        schedules.set(info.payment_id, calc.schedule);
        if (calc.refinance) {
          future.set(c.existing_id, calc.oldValues);
          schedules.set(c.existing_id, calc.oldSchedule);
          shareInfo.set(c.existing_id, {
            ...oldInfo,
            schedule: calc.oldSchedule,
            values: calc.oldValues,
            model_rollover: true,
          });
        }
        info.effective = true;
      } catch (e) {
        info.error = e.message;
        if (c.enabled) throw Error(c.name + ': ' + e.message);
      }
    }
    return infos;
  }
  return { validate, quote, receipts, calculate, buildBuffer, apply };
});
