/** Dated Analysis annotations; this module reads forecasts without changing their figures. */
(function (root, factory) {
  'use strict';
  const analysis =
    typeof module === 'object' && module.exports ? require('./analysis.js') : root.CanonicalAnalysis;
  const api = factory(analysis);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalAnalysisEvents = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (analysis) {
  'use strict';
  const positive = (n) => (Number.isFinite(n) && n > 0 ? n : undefined);
  const rounded = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
  function monthEnd(month) {
    const [year, number] = month.split('-').map(Number);
    return month + '-' + String(new Date(Date.UTC(year, number, 0)).getUTCDate()).padStart(2, '0');
  }
  function finalInstalmentDate(rule) {
    const spacing = { monthly: 1, quarterly: 3, annual: 12 }[rule.frequency];
    if (!spacing || !rule.anchor || !rule.end) return null;
    const index = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1,
      anchor = index(rule.anchor);
    let steps = Math.floor((index(rule.end) - anchor) / spacing);
    const due = (step) => {
      const month = anchor + step * spacing,
        year = Math.floor(month / 12),
        number = (month % 12) + 1,
        prefix = year + '-' + String(number).padStart(2, '0');
      return (
        prefix +
        '-' +
        String(Math.min(Number(rule.anchor.slice(8, 10)), Number(monthEnd(prefix).slice(8, 10)))).padStart(
          2,
          '0',
        )
      );
    };
    if (steps >= 0 && due(steps) > rule.end) steps--;
    return steps >= 0 ? due(steps) : null;
  }

  /** Exact event dates annotate a month-end series value, never a second cash movement. */
  // Build dated financing annotations from the active forecast and evidence; these are chart markers, not cash movements.
  function collect(model, debt = {}, agreements = []) {
    const months = model.months || [],
      closing = model.closing || [],
      values = debt.values || [],
      events = [],
      seen = new Set(),
      settled = new Set();
    function add(id, label, type, date, series, priority, amount, detail) {
      if (typeof date !== 'string') return;
      const month = date.slice(0, 7),
        index = months.indexOf(month),
        value = (series === 'cash' ? closing : values)[index];
      if (index < 0 || !Number.isFinite(value) || seen.has(id)) return;
      const event = { id, label, type, month, index, date, series, value, priority, detail };
      if (Number.isFinite(amount)) event.amount = rounded(amount);
      events.push(event);
      seen.add(id);
      return event;
    }
    if (months.length) {
      const summary = analysis.summarize(months, closing),
        low = summary.lowIndex,
        recovery = summary.recoveryIndex;
      if (low >= 0 && months[low])
        add(
          'milestone:lowest-cash',
          'Lowest cash',
          'lowest_cash',
          monthEnd(months[low]),
          'cash',
          0,
          undefined,
          'Lowest month-end cash balance in this view.',
        );
      if (recovery >= 0 && months[recovery])
        add(
          'milestone:cash-positive',
          'Cash positive',
          'cash_positive',
          monthEnd(months[recovery]),
          'cash',
          1,
          undefined,
          summary.minimum >= 0
            ? 'First positive month-end in this view.'
            : 'First positive month-end after the lowest cash point in this view.',
        );
      // A negative opening is not a new crossing. Missing cash breaks continuity,
      // and rounded pence keep a fractional rounding artefact from becoming an event.
      let previousCash = Number.isFinite(model.opening?.[0]) ? Math.round(model.opening[0] * 100) : null;
      for (let i = 0; i < months.length; i++) {
        if (!Number.isFinite(closing[i])) {
          previousCash = null;
          continue;
        }
        const cash = Math.round(closing[i] * 100);
        if (previousCash !== null && previousCash >= 0 && cash < 0) {
          add(
            'milestone:cash-negative',
            'Cash drops below zero',
            'cash_negative',
            monthEnd(months[i]),
            'cash',
            1,
            undefined,
            'First observed month-end crossing from a non-negative cash balance to below £0 in this view. The forecast does not establish an exact day within the month.',
          );
          break;
        }
        previousCash = cash;
      }
      if (debt.debtFreeMonth && debt.status !== 'needs_terms')
        add(
          'milestone:debt-free',
          'Debt free',
          'debt_free',
          monthEnd(debt.debtFreeMonth),
          'financing',
          2,
          undefined,
          'Projected month-end with all included loan balances cleared.' +
            (debt.exceptionInfo?.active?.length ? ' Active projection exceptions remain excluded.' : ''),
        );
      // Compare loan stock with closing cash, not the monthly financing cashflow.
      // Require an observed crossing: a view that starts already covered must not
      // invent a new milestone, and missing historical debt is never treated as zero.
      let previous = null;
      const preceding = debt.futureMonths?.indexOf(months[0]) - 1;
      if (
        preceding >= 0 &&
        Number.isFinite(model.opening?.[0]) &&
        Number.isFinite(debt.futureValues?.[preceding])
      )
        previous = Math.round(model.opening[0] * 100) - Math.round(debt.futureValues[preceding] * 100);
      for (let i = 0; i < months.length; i++) {
        if (!Number.isFinite(closing[i]) || !Number.isFinite(values[i]) || values[i] < 0) {
          previous = null;
          continue;
        }
        const surplus = Math.round(closing[i] * 100) - Math.round(values[i] * 100);
        if (previous !== null && previous <= 0 && surplus > 0) {
          const event = add(
            'milestone:cash-exceeds-borrowing',
            'Cash exceeds borrowing',
            'cash_exceeds_borrowing',
            monthEnd(months[i]),
            'cash',
            2,
            undefined,
            'First observed month-end crossing where closing cash exceeds the total loan balance in this projection.' +
              (debt.status === 'needs_terms'
                ? ' Unresolved loan coverage remains subject to reconciliation.'
                : ''),
          );
          if (event) {
            event.borrowing = rounded(values[i]);
            event.surplus = surplus / 100;
          }
          break;
        }
        previous = surplus;
      }
    }
    for (const info of model.financingModels || []) {
      if (!info.effective) continue;
      const config = info.config || {},
        name = config.name || info.id,
        id = 'model:' + info.id;
      if (config.type === 'equity') {
        add(
          id + ':equity',
          name + ' equity received',
          'funding',
          config.drawdown,
          'financing',
          3,
          config.amount,
          'New shares; full proceeds enter bank cash, with no interest or repayment obligation.',
        );
        continue;
      }
      if (config.type === 'overdraft') {
        add(
          id + ':available',
          name + ' available',
          'funding',
          config.drawdown,
          'financing',
          3,
          undefined,
          'Overdraft limit available; there is no funding advance.',
        );
        continue;
      }
      if (config.type === 'revolving') {
        for (const [i, t] of info.facility.cash.entries())
          if (t.kind === 'drawdown' || t.kind === 'repayment')
            add(
              id + ':facility:' + i,
              name + ' · ' + t.label,
              t.kind === 'drawdown' ? 'funding' : 'settlement',
              t.date,
              'financing',
              t.kind === 'drawdown' ? 3 : 4,
              Math.abs(t.amount),
              'Dated revolving facility movement; plotted against month-end borrowing.',
            );
        continue;
      }
      if (config.type === 'sales_advance') {
        for (const [i, draw] of (info.pipe.drawdowns || [{ date: config.drawdown, net: config.amount }]).entries())
          add(
            id + ':funding' + (config.drawdowns ? ':' + i : ''),
            name + ' advance',
            'funding',
            draw.date,
            'financing',
            3,
            draw.net,
            'Net bank cash received; the fixed fee for this advance is included in its repayment cap.',
          );
        if (info.pipe.payoff)
          add(
            id + ':final-payment',
            name + ' paid off',
            'final_payment',
            info.pipe.payoff,
            'financing',
            6,
            undefined,
            'Projected from monthly recurring Direct Debit receipts only.',
          );
        continue;
      }
      const funding =
        Number.isFinite(info.principal) && Number.isFinite(info.grant ?? 0)
          ? info.principal + (info.grant ?? 0)
          : undefined;
      add(
        id + ':funding',
        name + ' funding',
        'funding',
        config.drawdown,
        'financing',
        3,
        funding,
        'Funding date; plotted against the month-end total loan balance.',
      );
      for (const settlement of info.settlements || []) {
        if (!(settlement.amount > 0) || settlement.already_repaid) continue;
        const date = settlement.date || config.drawdown,
          target = settlement.loan_id || settlement.name;
        const label = settlement.name + (settlement.fully_repaid ? ' repaid in full' : ' partial repayment');
        const eventId = id + ':settlement:' + target + ':' + date;
        add(
          eventId,
          label,
          'settlement',
          date,
          'financing',
          4,
          settlement.amount,
          name + ' principal repayment; plotted against the month-end total loan balance.',
        );
        if (settlement.fully_repaid && seen.has(eventId)) settled.add(target + '|' + date.slice(0, 7));
      }
      const first = info.schedule?.find((p) => p.date === config.first_payment),
        last = info.schedule?.at(-1);
      add(
        id + ':first-payment',
        name + ' first payment',
        'first_payment',
        config.first_payment,
        'financing',
        5,
        positive(first?.payment),
        'First repayment date; plotted against the month-end total loan balance.',
      );
      if (last)
        add(
          id + ':final-payment',
          name + ' final payment',
          'final_payment',
          last.date,
          'financing',
          6,
          positive(last.payment),
          'Final repayment date; plotted against the month-end total loan balance.',
        );
    }
    // Existing-loan balances already include model settlements. Keep the precise full
    // settlement marker instead of adding a second payoff annotation for that month.
    for (const loan of debt.loans || []) {
      if (
        !(loan.opening > 0) ||
        loan.method === 'unresolved' ||
        !loan.future?.length ||
        !loan.future.every(Number.isFinite)
      )
        continue;
      let lastPositive = -1;
      loan.future.forEach((balance, index) => {
        if (balance > 0.005) lastPositive = index;
      });
      const index = lastPositive + 1,
        month = debt.futureMonths?.[index],
        id = loan.loan_id || loan.id;
      if (!month || index >= loan.future.length || settled.has(id + '|' + month)) continue;
      add(
        'payoff:' + id,
        loan.name + ' paid off',
        'payoff',
        monthEnd(month),
        'financing',
        7,
        undefined,
        'Projected payoff month; plotted against the month-end total loan balance.',
      );
    }
    // Separate agreements may share one Xero loan account. Give each its own
    // final-payment annotation without adding another balance or cash movement.
    for (const agreement of agreements) {
      if (agreement.evidence_only || !agreement.xero_balance_group || !agreement.loan_id) continue;
      const id = agreement.loan_id,
        rule = model.resolved?.get(id),
        date = rule && finalInstalmentDate(rule);
      if (!date) continue;
      const index = months.indexOf(date.slice(0, 7)),
        cash = model.forecastValues?.get(id);
      if (
        index < 0 ||
        !(cash?.[index] < -0.005) ||
        cash.slice(index + 1).some((v) => v < -0.005) ||
        settled.has(id + '|' + date.slice(0, 7))
      )
        continue;
      if (
        Object.entries(rule.overrides || {}).some(
          ([month, value]) =>
            month > date.slice(0, 7) &&
            !value.exclude &&
            ((value.amount || 0) < 0 || (value.uplift || 0) < 0),
        )
      )
        continue;
      const provisional =
          agreement.end_date_confirmed === false || !!(agreement.end_date && rule.end !== agreement.end_date),
        name = agreement.nickname || agreement.name;
      const label = name + (provisional ? ' paid off (provisional)' : ' paid off!');
      const event = add(
        'agreement:' + agreement.id + ':payoff',
        label,
        'agreement_payoff',
        date,
        'financing',
        7,
        -cash[index],
        'Projected final scheduled cash payment for ' +
          (agreement.registration || agreement.name) +
          '.' +
          (provisional
            ? ' The agreement end is provisional; commencement or the edited payment dates still need confirmation.'
            : ''),
      );
      if (event) {
        event.loan_id = id;
        event.agreement_id = agreement.id;
        event.provisional = provisional;
      }
    }
    return events.sort(
      (a, b) =>
        a.index - b.index ||
        a.date.localeCompare(b.date) ||
        a.priority - b.priority ||
        a.id.localeCompare(b.id),
    );
  }
  return { collect };
});
