/** Read-only loan detail and repayment progress calculations from the current evidence and forecast. */
(function (root, factory) {
  'use strict';
  const rules = typeof module === 'object' && module.exports ? require('../forecast/rules.js') : root.CashflowRules;
  const api = factory(rules);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalLoanDetails = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (R) {
  'use strict';
  const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
  const monthIndex = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
  const sum = (rows, key) => round(rows.reduce((total, row) => total + (row[key] || 0), 0));
  function rowId(loan, model, plan) {
    return model.map.has(loan.line_id)
      ? loan.line_id
      : (plan.manuals || []).find((n) => n.loan_family === loan.name)?.id || null;
  }
  function build(snapshot, plan, loan, model, agreement = null) {
    const id = rowId(loan, model, plan),
      node = id && model.map.get(id),
      rule = id && model.resolved.get(id),
      current = snapshot.as_of.slice(0, 7);
    const kind = agreement
      ? 'agreement'
      : rule?.frequency === 'loan' && rule.loan
        ? 'fixed'
        : rule?.frequency === 'sales_share' && rule.share
          ? 'sales_share'
          : 'pattern';
    let rows = [],
      warnings = [],
      openingBalance = null,
      terms = kind === 'fixed' ? rule.loan : null,
      share = kind === 'sales_share' ? rule.share : null,
      projection = null;
    let pending = 0,
      history = [];
    if (loan.recorded_payments?.length)
      history = [...loan.recorded_payments].filter(e => e.date <= snapshot.as_of).sort((a,b) => b.date.localeCompare(a.date));
    else if (node?.cash_events?.length)
      history = [...node.cash_events]
        .filter((e) => e.date <= snapshot.as_of)
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, loan.mortgage ? node.cash_events.length : 24)
        .map((e) => ({ ...e, date: e.date, amount: e.amount }));
    else if (node)
      history = Object.entries(node.history || {})
        .sort(([a], [b]) => b.localeCompare(a))
        .slice(0, 12)
        .map(([month, amount]) => ({ month, amount }));
    if (kind === 'sales_share') {
      // This is the same sales projection used by the main cashflow, independent of the
      // user's visible historical window. No remote data is fetched by opening a loan.
      projection = R.forecast(snapshot, plan, { start: current, horizon: Math.max(24, plan.horizon || 24) });
      let schedule = projection.schedules.get(id) || [];
      if (schedule.at(-1)?.balance > 0.005 && schedule.some((p) => p.remittance > 0)) {
        try {
          projection = R.forecast(snapshot, plan, { start: current, horizon: 120 });
          schedule = projection.schedules.get(id) || [];
        } catch {
          warnings.push(
            'The longer forecast exceeds the current assumption limits. The available schedule is shown.',
          );
        }
      }
      const info = projection.shareInfo.get(id);
      openingBalance = info.openingBalance;
      pending = info.pending;
      rows = (projection.schedules.get(id) || []).map((p, i) => ({
        month: projection.futureMonths[i],
        payment: p.payment,
        forecast_cash: p.payment,
        principal: p.principal,
        interest: null,
        closing: p.balance,
        remittance: p.remittance,
        pending: p.pending,
        sales: info.eligible ? info.eligible.filter((p) => p.date.slice(0,7) === projection.futureMonths[i]).reduce((sum,p) => sum + p.amount,0) : projection.forecastValues.get(share.basis)[i],
      }));
    } else if (node) {
      let count = Math.max(24, plan.horizon || 24);
      if (kind === 'agreement') {
        const end = rule.end || R.monthAdd(rule.anchor, agreement.instalments - 1) + '-01';
        count = Math.min(600, Math.max(count, monthIndex(end) - monthIndex(current) + 1));
      }
      if (kind === 'fixed') {
        openingBalance = terms.balance;
        let first = (rule.anchor || snapshot.as_of).slice(0, 7),
          day = Number((rule.anchor || snapshot.as_of).slice(8, 10));
        while (R.dayInMonth(first, day) <= snapshot.as_of) first = R.monthAdd(first, 1);
        if (!terms.open_ended) count = Math.min(600, Math.max(count, monthIndex(first) - monthIndex(current) + terms.term));
      }
      // Project only this already-resolved loan for fixed terms and pattern estimates.
      // The shared engine applies its cashflow exceptions; no second amortisation formula.
      const localSnapshot = {
        as_of: snapshot.as_of,
        cash: 0,
        nodes: [
          { id: 'loan-detail-root', parent: null, kind: 'group', label: 'Loan' },
          { ...node, parent: 'loan-detail-root', suggestion: rule },
        ],
      };
      projection = R.forecast(
        localSnapshot,
        { horizon: count, opening: null, rules: { [id]: rule }, manuals: [], groups: [] },
        { start: current, horizon: count, includePrincipalCash: false },
      );
      const schedule = projection.schedules.get(id) || [];
      warnings.push(...projection.warnings);
      const base =
        kind === 'agreement'
          ? R.scheduled(rule, projection.futureMonths, snapshot.as_of, R.recurringRepayment(node, rule)).map(
              (v, i) =>
                Math.max(0, round(-v / 100 + (i === 0 ? Math.min(0, node.history?.[current] || 0) : 0))),
            )
          : null;
      let remaining = base ? round(base.reduce((a, b) => a + b, 0)) : null;
      rows = projection.months.flatMap((month, i) => {
        const p = schedule[i],
          cash = -projection.forecastValues.get(id)[i] || 0;
        if (base) remaining = round(remaining - base[i]);
        const row = {
          month,
          date:
            kind === 'fixed' || kind === 'agreement'
              ? p?.cash?.[0]?.date ||
                R.dayInMonth(month, Number((rule.anchor || snapshot.as_of).slice(8, 10)))
              : null,
          payment: base ? base[i] : (p?.payment ?? cash),
          fees: base ? round(cash - base[i]) : null,
          forecast_cash: cash,
          expected_cash: p?.cash_payment ?? p?.payment ?? cash,
          rate: p?.rate ?? terms?.rate ?? null,
          interest: p?.interest ?? null,
          principal: p?.principal ?? null,
          closing: base ? remaining : (p?.payment_balance ?? p?.balance ?? null),
          note: rule.overrides?.[month]?.note || '',
        };
        if (kind === 'fixed' && p?.cash?.length && Math.abs(cash - p.payment) < 0.005)
          return p.cash.map((part) => ({
            ...row,
            date: part.date,
            payment: part.payment,
            forecast_cash: part.payment,
            interest: part.interest,
            principal: part.principal,
            closing: part.balance,
            note:
              part.scheduled_for < part.date
                ? 'Unpaid instalment originally due ' + part.scheduled_for
                : row.note,
          }));
        return [row];
      });
    }
    const settlements = (model.financingModels || [])
        .filter((m) => m.effective)
        .flatMap((m) => m.settlements.map((s) => ({ ...s, model_name: m.config.name })))
        .filter((s) => s.loan_id === id && s.amount > 0)
        .sort((a, b) => a.date.localeCompare(b.date)),
      settlement = settlements.at(-1) || null;
    if (kind === 'fixed' && settlements.length) {
      const full = settlements.find((s) => s.fully_repaid);
      if (full) rows = rows.filter((r) => r.date < full.date);
      for (const s of settlements)
        rows.push({
          month: s.date.slice(0, 7),
          date: s.date,
          payment: s.amount,
          forecast_cash: s.amount,
          interest: 0,
          principal: s.amount,
          closing: s.remaining || 0,
          model_principal: true,
          note: s.model_name + ' modelled ' + (s.fully_repaid ? 'settlement' : 'partial repayment'),
        });
      rows.sort(
        (a, b) => a.date.localeCompare(b.date) || Number(!!b.model_principal) - Number(!!a.model_principal),
      );
    }
    const hasCashExceptions =
      kind === 'fixed' && rows.some((r) => Math.abs(r.forecast_cash - (r.expected_cash ?? r.payment)) > 0.005);
    if (hasCashExceptions)
      warnings.push(
        'Month exceptions change cashflow payments. The interest, capital and balances below follow the saved loan terms; the separate cashflow column shows those exceptions.',
      );
    if (kind === 'fixed' || kind === 'sales_share' || kind === 'agreement') {
      const last = rows.findLastIndex(
        (r) => Math.abs(r.payment) > 0.005 || Math.abs(r.forecast_cash) > 0.005,
      );
      const cleared = last >= 0 && rows[last].closing <= 0.005;
      if (cleared) rows = rows.slice(0, last + 1);
      if (!cleared && openingBalance > 0.005)
        warnings.push(terms?.open_ended ? 'Interest-only payments continue with the principal outstanding. No repayment date has been entered.' : 'The balance is not cleared within the displayed schedule.');
    }
    const activeRows = rows.filter((r) => Math.abs(r.payment) > 0.005 || Math.abs(r.forecast_cash) > 0.005),
      next = rows.find((r) => Math.abs(r.forecast_cash) > 0.005) || null,
      last = activeRows.at(-1) || null;
    const payoff = last && last.closing !== null && last.closing <= 0.005 ? last.month : null;
    if (kind === 'fixed' || kind === 'agreement')
      rows = rows.filter((r) => Math.abs(r.payment) > 0.005 || Math.abs(r.forecast_cash) > 0.005);
    return {
      id,
      name: loan.name,
      raw_book_balance: loan.xero_balance ?? loan.balance,
      adjusted: !!loan.adjusted,
      kind,
      model_settlement: settlement,
      model_settlements: settlements,
      rule: rule || null,
      book_balance: Number.isFinite(loan.balance) ? loan.balance : null,
      as_of: snapshot.as_of,
      opening_balance: openingBalance,
      terms,
      share,
      pending,
      rows,
      history,
      warnings,
      has_cash_exceptions: hasCashExceptions,
      next,
      payoff,
      payment_count: activeRows.length,
      total_payment: sum(rows, 'payment'),
      total_forecast_cash: sum(rows, 'forecast_cash'),
      total_principal: ['pattern', 'agreement'].includes(kind) ? null : sum(rows, 'principal'),
      total_interest: kind === 'fixed' ? sum(rows, 'interest') : null,
      total_pending: sum(rows, 'pending'),
      total_remittance: sum(rows, 'remittance'),
      ending_balance: rows.at(-1)?.closing ?? openingBalance,
    };
  }
  /** Reconstruct the recent instalment split backwards from the current balance.
   *  The entered rates and lender instalments are estimates for historical months;
   *  a reversed funding transfer must never be counted as principal repaid.
   */
  function recentMortgageRepayments(loan, history, terms, limit = 3) {
    const mortgage = loan.mortgage;
    if (!mortgage || mortgage.repayment_style === 'contractual_balance' || !Number.isFinite(loan.balance) || !Number.isFinite(mortgage.rate)) return null;
    const months = new Map();
    for (const event of history) {
      if (!event.date) continue;
      const month = event.date.slice(0, 7);
      if (!months.has(month)) months.set(month, []);
      months.get(month).push(event);
    }
    const evidence = new Map((mortgage.lender_history || []).map(row => [row.date.slice(0, 7), row]));
    const recentMonths = [...new Set([...months.keys(), ...evidence.keys()])].sort().reverse();
    let closing = loan.balance;
    const rows = [];
    for (const month of recentMonths) {
      const events = months.get(month) || [];
      const lender = evidence.get(month);
      const debit = events.find(event => event.amount < 0);
      if (!debit && !lender) continue;
      const event = lender || debit;
      const cash = round(-sum(events, 'amount'));
      const rate = mortgage.follow_on_rate != null && mortgage.rate_until && event.date > mortgage.rate_until ? mortgage.follow_on_rate : mortgage.rate;
      const lenderInstalment = rate === mortgage.rate ? mortgage.payment : terms?.payment || mortgage.payment;
      const payment = lender ? lender.payment : cash <= 0 ? 0 : mortgage.funding_account ? Math.min(cash, lenderInstalment) : cash;
      const returned = payment <= 0 && (cash <= 0 || !!lender);
      if (Number.isFinite(lender?.closing)) closing = lender.closing;
      let interest = 0, principal = 0;
      const verifiedInterest = Number.isFinite(lender?.interest);
      if (verifiedInterest) {
        interest = lender.interest;
        principal = round(payment - interest);
      } else if (payment > 0) {
        if (mortgage.repayment_style === 'interest_only') interest = payment;
        else {
          const opening = round((closing + payment) / (1 + rate / 1200));
          interest = round(opening * rate / 1200);
          principal = round(payment - interest);
        }
      }
      rows.push({ ...event, payment, interest, principal, closing, cash, returned, estimated: payment > 0 && !verifiedInterest, lender_evidence: !!lender });
      closing = round(closing + principal);
      if (rows.length === limit) break;
    }
    return rows.reverse();
  }
  /** Match recorded instalments without inferring payments from elapsed dates. */
  function repaymentProgress(snapshot, model, agreement, agreements = []) {
    const cents = (value) => Math.round((value + Number.EPSILON) * 100);
    const base = cents(agreement.instalment_cash || 0);
    const finite = (value) => typeof value === 'number' && Number.isFinite(value);
    const contract =
      finite(agreement.principal) && finite(agreement.finance_charges)
        ? cents(agreement.principal + agreement.finance_charges)
        : agreement.balloon > 0
          ? finite(agreement.regular_payment_count)
            ? cents(
                agreement.regular_payment_count *
                  (agreement.contract_instalment_cash ?? agreement.instalment_cash) +
                  agreement.balloon,
              )
            : null
          : finite(agreement.instalments) && base > 0
            ? cents(agreement.instalments * (agreement.contract_instalment_cash ?? agreement.instalment_cash))
            : null;
    function match(event, facility) {
      if (!event.date || event.date > snapshot.as_of || !finite(event.amount) || event.amount >= 0)
        return null;
      const from = facility.first_payment_date || facility.start_date || '';
      if ((from && event.date < from) || (facility.end_date && event.date > facility.end_date)) return null;
      const amount = cents(-event.amount),
        regular = cents(facility.instalment_cash || 0);
      if (finite(facility.vat_initial) && amount === cents(facility.vat_initial)) return null;
      if (facility.balloon > 0 && amount === cents(facility.balloon)) return { amount, count: 1 };
      if (!regular) return null;
      const fees = [
        0,
        cents(facility.documentation_fee || 0),
        cents(facility.annual_fee || 0),
        cents(facility.purchase_option || 0),
      ];
      for (const fee of new Set(fees)) {
        const paid = amount - fee,
          count = Math.round(paid / regular);
        if (count >= 1 && count <= (facility.instalments || 600) && Math.abs(paid - count * regular) <= 1)
          return { amount: paid, count };
      }
      return null;
    }
    const node = model.map.get(agreement.loan_id),
      candidates = [];
    for (const event of node?.cash_events || []) candidates.push({ event, direct: true });
    const group = agreement.xero_balance_group && model.map.get(agreement.xero_balance_group);
    const siblings = agreements.filter(
      (a) => !a.evidence_only && a.xero_balance_group === agreement.xero_balance_group,
    );
    if (group && group !== node)
      for (const event of group.cash_events || []) {
        const matches = siblings.filter((a) => match(event, a));
        if (matches.length === 1 && matches[0].loan_id === agreement.loan_id)
          candidates.push({ event, direct: false });
      }
    const invoiceIds = new Set(
      (agreement.xero_matches || []).filter((x) => x.type === 'Invoices').map((x) => x.id),
    );
    // Do not assign a shared invoice to more than one documented facility.
    for (const other of agreements)
      if (other.loan_id !== agreement.loan_id && !other.evidence_only)
        for (const x of other.xero_matches || []) if (x.type === 'Invoices') invoiceIds.delete(x.id);
    if (invoiceIds.size)
      for (const other of model.map.values())
        if (other.kind === 'line')
          for (const event of other.cash_events || [])
            if (invoiceIds.has(event.source_invoice_id)) candidates.push({ event, direct: false });
    const seen = new Set(),
      matched = [];
    let paid = 0,
      count = 0;
    for (const { event, direct } of candidates) {
      const part = match(event, agreement);
      if (!part) continue;
      const key =
        (event.source_feed || event.source || '') +
        ':' +
        (event.source_id || `${event.date}:${event.amount}`);
      if (seen.has(key)) continue;
      seen.add(key);
      paid += part.amount;
      count += part.count;
      matched.push({ ...event, instalment_amount: part.amount / 100, allocated_from_shared: !direct });
    }
    matched.sort((a, b) => b.date.localeCompare(a.date));
    return {
      paid: paid / 100,
      contract: contract === null ? null : contract / 100,
      remaining: contract === null ? null : Math.max(0, contract - paid) / 100,
      percent: contract > 0 && matched.length ? Math.min(100, Math.max(0, (paid / contract) * 100)) : null,
      instalments: count,
      transactions: matched.length,
      matched,
      first: matched.at(-1)?.date || null,
      latest: matched[0]?.date || null,
      basis:
        'Recorded instalment payments, including finance charges. Initial deposits and separate fees are excluded; this is not principal repaid or a lender settlement quote.',
    };
  }

  return { build, rowId, recentMortgageRepayments, repaymentProgress };
});
