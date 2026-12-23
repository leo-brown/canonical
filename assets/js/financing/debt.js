/** Loan stocks for Analysis. Cashflow, interest and repayment schedules remain shared. */
(function (root, factory) {
  'use strict';
  const rules = typeof module === 'object' && module.exports ? require('../forecast/rules.js') : root.CashflowRules;
  const exceptions =
    typeof module === 'object' && module.exports
      ? require('./projection-exceptions.js')
      : root.CanonicalProjectionExceptions;
  const api = factory(rules, exceptions);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalDebt = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (R, projectionExceptions) {
  'use strict';
  const cents = (n) => Math.round((Math.abs(n) + Number.EPSILON) * 100) * Math.sign(n);
  const monthIndex = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;

  /** Find an existing loan's original forecast row, including user-created rows. */
  function rowId(loan, map, plan) {
    return map.has(loan.line_id)
      ? loan.line_id
      : (plan.manuals || []).find((n) => n.loan_family === loan.name)?.id;
  }

  /** Keep enough of the shared forecast to reach each entered repayment term. */
  // Select the forecast model used by debt calculations so loans and cash share the same time horizon.
  function projectionModel(snapshot, plan, model, evidence) {
    let count = Math.max(model.futureMonths.length, 24);
    const current = snapshot.as_of.slice(0, 7);
    const include = (month) => {
      if (month) count = Math.max(count, monthIndex(month) - monthIndex(current) + 2);
    };
    for (const r of model.resolved.values()) {
      if (r.frequency === 'loan' && r.loan && !r.loan.open_ended) include(R.monthAdd(r.anchor || snapshot.as_of, r.loan.term));
      if (r.end) include(r.end);
    }
    for (const m of model.financingModels || [])
      if (m.effective) include(m.config.type === 'overdraft' ? m.overdraft.expiry : m.schedule.at(-1)?.month);
    for (const a of evidence.agreements || []) if (!a.evidence_only) include(a.end_date);
    count = Math.min(600, count);
    if (
      count <= model.futureMonths.length &&
      model.months[0] === current &&
      model.months.length === model.futureMonths.length
    )
      return model;
    return R.forecast(snapshot, plan, { start: current, horizon: count });
  }

  /** Allocate a known aggregate book principal over its documented payment dates.
   * This is a forecast allocation, not a claim that Xero records individual balances.
   * Fees and final purchase options are outside this instalment basis.
   */
  function allocatedBalance(balance, rules, months, asOf, agreements = []) {
    const instalments = months.map(() => 0);
    rules.forEach((rule, index) => {
      const weights = R.scheduled(rule, months, asOf).map((v) => Math.max(0, -v));
      const agreement = agreements[index];
      // A contractual final balloon replaces the regular instalment. Include
      // it in aggregate principal allocation; administrative fees stay outside.
      if (agreement?.balloon > 0 && rule.frequency !== 'excluded') {
        const date = agreement.end_date,
          at = date && months.indexOf(date.slice(0, 7));
        if (date > asOf && at >= 0 && (!rule.end || date <= rule.end)) weights[at] = cents(agreement.balloon);
      }
      weights.forEach((value, i) => (instalments[i] += value));
    });
    const total = instalments.reduce((a, b) => a + b, 0);
    if (!total) return null;
    let paid = 0;
    return instalments.map((v) => {
      paid += v;
      return Math.max(0, Math.round((balance * (total - paid)) / total));
    });
  }

  /** Return recorded loan principal plus enabled borrowing models, month by month.
   * Credit cards are separate short-term borrowing. Debit director balances never
   * offset money owed to another lender. Unknown debt is retained, rather than
   * disappearing when the visible table or an inferred cash pattern ends.
   */
  function project(snapshot, plan, model, evidence = {}) {
    snapshot = R.adjustedSnapshot(snapshot, plan);
    plan = R.adjustedPlan(snapshot, plan);
    const current = snapshot.as_of.slice(0, 7),
      issues = [],
      assumptions = [],
      loans = [];
    let forecast;
    try {
      forecast = projectionModel(snapshot, plan, model, evidence);
    } catch {
      forecast = model;
      issues.push({
        id: 'projection-range',
        name: 'Longer loan projection',
        balance: null,
        reason: 'The longer projection exceeds the saved forecast limits. Review the growth assumptions.',
        kind: 'projection',
      });
    }
    const months = forecast.futureMonths,
      agreements = evidence.agreements || [];
    for (const item of snapshot.borrowingAdjustmentInfo?.issues || [])
      issues.push({
        id: item.id || 'borrowing-adjustment',
        name: item.name || 'Borrowing adjustment',
        balance: item.amount ?? null,
        reason: item.reason,
        kind: 'classification',
      });
    for (const item of snapshot.borrowingAdjustmentInfo?.adjustments || [])
      assumptions.push({
        id: item.id,
        name: item.name,
        text:
          'User-identified lending reclassification in Canonical; raw Xero balances and bank cash remain unchanged. ' +
          (item.note || ''),
      });
    const allRecorded = (snapshot.loans || []).filter(
      (l) => l.balance > 0.005 && !/credit card/i.test(l.name),
    );
    const exceptionInfo = projectionExceptions?.evaluate(snapshot, plan, forecast) || {
      loans: snapshot.loans || [],
      statuses: [],
      active: [],
      excludedBalance: 0,
      issues: [],
    };
    issues.push(...exceptionInfo.issues);
    const recorded = exceptionInfo.loans.filter((l) => l.balance > 0.005 && !/credit card/i.test(l.name));
    const currentBalanceBeforeExceptions = allRecorded.reduce((sum, l) => sum + cents(l.balance), 0) / 100;
    const currentBalance = recorded.reduce((sum, l) => sum + cents(l.balance), 0) / 100;
    function issue(loan, reason, kind = 'terms') {
      issues.push({
        id: loan.line_id || loan.id,
        name: loan.name,
        balance: loan.balance ?? null,
        reason,
        kind,
      });
    }
    for (const loan of recorded) {
      const id = rowId(loan, forecast.map, plan),
        rule = id && forecast.resolved.get(id),
        opening = cents(loan.balance);
      const matched = agreements.find((a) => !a.evidence_only && a.loan_id === id);
      const grouped = agreements.filter((a) => !a.evidence_only && a.xero_balance_group === loan.line_id);
      let values = months.map(() => opening),
        method = 'unresolved';
      if (rule?.frequency === 'loan' && rule.loan) {
        // Principal events have already changed these schedule balances. Never subtract them again.
        const schedule = R.loanSchedule(
          { ...rule, loan: { ...rule.loan, balance: loan.balance } },
          months,
          snapshot.as_of,
          forecast.map.get(id)?.history || {},
        ).schedule;
        values = schedule.map((p) => cents(p.balance));
        method = 'amortisation';
        if (Math.abs(rule.loan.balance - loan.balance) > 0.01)
          issue(
            loan,
            loan.mortgage ? 'The forecast starting principal differs from the tracked mortgage balance.' : 'The entered starting principal differs from the current Xero book balance.',
            'balance',
          );
        const actualCash = forecast.forecastValues.get(id) || [];
        for (let i = 0; i < months.length; i++) {
          const extra = (rule.model_principal_payments || [])
            .filter((p) => p.date.slice(0, 7) === months[i])
            .reduce((v, p) => v + cents(p.amount), 0);
          if (Math.abs(cents(-(actualCash[i] || 0)) - cents(schedule[i].cash_payment ?? schedule[i].payment) - extra) > 1) {
            issue(
              loan,
              'Cash exceptions differ from its amortisation schedule. The debt curve follows the entered loan terms.',
              'cash_exception',
            );
            break;
          }
        }
      } else if (rule?.frequency === 'sales_share') {
        const schedule = forecast.schedules.get(id),
          info = forecast.shareInfo.get(id);
        if (schedule?.length && info) {
          values = schedule.map((p) => cents(p.balance));
          method = 'sales_share';
          // In-transit collections reduce lender principal before they leave bank cash.
          if (Math.abs(loan.balance - info.openingBalance - info.pending) > 50)
            issue(
              loan,
              'The Xero balance differs from lender principal plus collections in transit.',
              'balance',
            );
        } else issue(loan, 'The sales-linked repayment schedule is unavailable.');
      } else if (grouped.length && grouped.every((a) => forecast.resolved.get(a.loan_id)?.end)) {
        const rules = grouped.map((a) => forecast.resolved.get(a.loan_id));
        const allocated = allocatedBalance(opening, rules, months, snapshot.as_of, grouped);
        if (allocated) {
          values = allocated;
          method = 'allocated';
          assumptions.push({
            id: loan.line_id,
            name: loan.name,
            text: 'One Xero principal balance is allocated over the entered facility schedules, including documented final balloons. Individual principal splits are estimated; the aggregate is counted once.',
          });
          if (grouped.some((a) => a.end_date_confirmed === false))
            issue(
              loan,
              'One or more facility end dates are provisional; the dated cashflow is a planning assumption until commencement is confirmed.',
              'terms',
            );
        } else issue(loan, 'No future instalments are available to allocate the remaining principal.');
      } else if (rule?.end && (rule.frequency === 'monthly' || rule.frequency === 'quarterly')) {
        const cash = forecast.forecastValues.get(id) || [];
        const total = months.reduce((sum, _, i) => sum + Math.max(0, cents(-(cash[i] || 0))), 0);
        // A zero-interest plan whose remaining cash exactly reconciles to Xero is exact.
        if (Math.abs(total - opening) <= 1) {
          let paid = 0;
          values = months.map((_, i) => {
            paid += Math.max(0, cents(-(cash[i] || 0)));
            return Math.max(0, opening - paid);
          });
          method = 'principal_cash';
        } else if (matched) {
          const allocated = allocatedBalance(opening, [rule], months, snapshot.as_of);
          if (allocated) {
            values = allocated;
            method = 'allocated';
            assumptions.push({
              id: loan.line_id,
              name: loan.name,
              text: 'Remaining Xero principal is allocated across the documented remaining instalments. Future finance charges and purchase fees are not added to principal.',
            });
          } else issue(loan, 'The remaining principal has no future dated instalments.');
        } else
          issue(
            loan,
            'A cash end date alone does not establish the remaining principal and interest split. Enter loan repayment terms.',
          );
      } else {
        issue(
          loan,
          /director/i.test(loan.name)
            ? 'No principal repayment timetable is entered for this director loan.'
            : 'Cash payments are recorded, but principal repayment terms are not entered. This balance is carried forward.',
        );
      }
      loans.push({
        id: loan.line_id,
        name: loan.name,
        opening: loan.balance,
        method,
        future: values.map((v) => v / 100),
      });
    }

    // Documentary commitments with no Xero balance mapping cannot safely be added a
    // second time or silently treated as paid off. Keep them visible in coverage.
    for (const a of agreements) {
      if (
        a.evidence_only ||
        a.xero_balance_group ||
        allRecorded.some((l) => l.line_id === a.loan_id) ||
        !forecast.map.has(a.loan_id)
      )
        continue;
      issue(
        { id: a.id, name: a.name, balance: a.principal },
        'This finance agreement is not reconciled to a Xero loan balance. Its treatment in total borrowing needs confirming.',
        'unmatched_agreement',
      );
    }

    for (const info of forecast.financingModels || []) {
      if (info.effective && info.config.type === 'sales_advance' && info.pipe.book_residual > 50)
        issue(
          { id: info.id, name: info.config.name, balance: info.pipe.book_residual },
          'The captured Pipe rollover differs from Xero. The remaining book balance is retained until reconciled.',
          'pipe_rollover',
        );
      if (!info.effective) continue;
      const c = info.config;
      if (c.type === 'equity') continue;
      if (c.type === 'overdraft') {
        loans.push({
          id: info.payment_id,
          name: c.name,
          opening: 0,
          method: 'model',
          future: months.map((month) => info.overdraft.balance_by_month[month] || 0),
        });
        for (const issue of info.overdraft.issues)
          issues.push({
            id: info.id,
            name: c.name,
            balance: issue.amount,
            reason: issue.reason + ' in ' + issue.month,
            kind: 'overdraft_limit',
          });
        continue;
      }
      if (c.type === 'revolving') {
        loans.push({
          id: info.payment_id,
          name: c.name,
          opening: 0,
          method: 'model',
          future: months.map((month) => info.facility.balance_by_month[month] || 0),
        });
        continue;
      }
      const repayment = new Map(info.schedule.map((p) => [p.month, p]));
      let balance = cents(info.principal),
        lastPayment = false;
      const values = months.map((month) => {
        if (month < c.drawdown.slice(0, 7)) return 0;
        // Principal stays flat until the shared repayment schedule starts.
        const p = repayment.get(month);
        if (p) {
          balance = cents(p.balance);
          lastPayment = p.balance < 0.005;
        }
        return lastPayment ? 0 : balance;
      });
      loans.push({
        id: info.payment_id,
        name: c.name,
        opening: 0,
        method: 'model',
        future: values.map((v) => v / 100),
      });
    }
    const futureCents = months.map((_, i) =>
      loans.reduce((sum, loan) => sum + cents(loan.future[i] || 0), 0),
    );
    const historical = snapshot.debt_history || {};
    const values = model.months.map((month) => {
      if (month < current) return historical[month]?.total ?? null;
      const i = months.indexOf(month);
      return i < 0 ? null : futureCents[i] / 100;
    });
    // A transient zero before a later drawdown is not the debt-free milestone.
    let lastPositive = -1;
    futureCents.forEach((v, i) => {
      if (v > 0) lastPositive = i;
    });
    const candidate = lastPositive + 1;
    let debtFreeMonth = null,
      status = issues.length ? 'needs_terms' : 'beyond_projection';
    if (!issues.length && candidate < months.length) {
      debtFreeMonth = months[candidate];
      status = currentBalance < 0.005 && lastPositive < 0 ? 'already_zero' : 'complete';
    }
    return {
      months: model.months,
      values,
      currentBalance,
      currentBalanceBeforeExceptions,
      exceptionInfo,
      debtFreeMonth,
      status,
      issues,
      assumptions,
      historicalAvailable: model.months.some((m) => m < current && historical[m]),
      loans,
      futureMonths: months,
      futureValues: futureCents.map((v) => v / 100),
      basis:
        (snapshot.borrowingAdjustmentInfo?.active
          ? 'Canonical-adjusted signed loan records; raw Xero balances are separately retained. '
          : '') +
        (exceptionInfo.active.length
          ? 'Explicit residual exceptions exclude ' +
            exceptionInfo.excludedBalance.toFixed(2) +
            ' GBP from projected borrowing only; original Xero balances and historical stocks remain intact. '
          : '') +
        (snapshot.provider === 'monzo' ? 'Entered mortgage principal, with later repayments estimated, plus enabled borrowing models. ' : 'Positive Xero loan principal, including director loans, plus enabled borrowing models. ') + '  Credit cards are separate. Grants, fees and future interest are excluded from principal. Model principal stays unchanged until its first payment date, then follows the shared repayment schedule. Unresolved balances stay outstanding and unmatched finance agreements prevent a confirmed debt-free date.',
    };
  }
  return { project };
});
