/** A dated statement of the existing forecast; this module never recalculates it. */
(function (root, factory) {
  const api = factory(
    typeof module === 'object' && module.exports ? require('../forecast/rules.js') : root.CashflowRules,
    typeof module === 'object' && module.exports ? require('../forecast/cash-timing.js') : root.CanonicalCashTiming,
  );
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalLedger = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (R, Timing) {
  'use strict';
  const cache = new WeakMap();
  const cents = (n) => Math.round((Math.abs(n) + Number.EPSILON) * 100) * Math.sign(n),
    sum = (rows) => rows.reduce((n, r) => n + cents(r.amount), 0);
  function directDebitSettlements(actuals, account) {
    const pack = actuals.direct_debit_settlements;
    if (!pack || pack.as_of !== actuals.as_of || !account || pack.bank_id !== account.id)
      return { transfers: [], unassigned: account?.balance || 0 };
    let remaining = Math.max(0, cents(account.balance ?? pack.balance ?? 0));
    const transfers = [],
      explicit = pack.transfers || [],
      covered = new Set(explicit.map((p) => p.charge_date).filter(Boolean)),
      rows = [
        ...explicit,
        ...(pack.charges || [])
          .filter((p) => !covered.has(p.date))
          .map((p) => ({
            ...p,
            charge_date: p.date,
            date: Timing.businessDays(p.date, 2),
            confirmed: false,
          })),
      ];
    for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
      if (
        !row.date ||
        row.date <= actuals.as_of ||
        (row.charge_date && row.charge_date > actuals.as_of) ||
        !Number.isFinite(row.amount) ||
        row.amount <= 0
      )
        continue;
      const amount = Math.min(remaining, cents(row.amount));
      if (!amount) continue;
      transfers.push({ ...row, amount: amount / 100 });
      remaining -= amount;
    }
    return {
      transfers,
      unassigned: remaining / 100,
      reported_pending: pack.reported_pending,
      reported_confirmed: pack.reported_confirmed,
    };
  }
  function directDebitAccount(actuals, accounts) {
    const id = actuals.direct_debit_settlements?.bank_id;
    return accounts.find((a) => id ? a.id === id : a.name === 'Direct Debit - GBP');
  }
  function primaryBank(actuals, accounts) {
    if (actuals.primary_bank_id) {
      const account = accounts.find((a) => a.id === actuals.primary_bank_id && a.current);
      if (!account) throw Error('The configured main cash account is unavailable. Check Settings.');
      return account;
    }
    const dd = directDebitAccount(actuals, accounts);
    return accounts.find((a) => a.current && a.id !== dd?.id);
  }
  // Index each immutable payment list once per ledger build. Keep the original
  // order within a month so penny totals and stable transaction IDs stay identical.
  function monthlyParts() {
    const lists = new WeakMap();
    return (rows, month, field = 'date') => {
      if (!rows) return [];
      let fields = lists.get(rows);
      if (!fields) lists.set(rows, (fields = new Map()));
      let months = fields.get(field);
      if (!months) {
        months = new Map();
        for (const row of rows) {
          const key = row[field]?.slice(0, 7);
          if (!months.has(key)) months.set(key, []);
          months.get(key).push(row);
        }
        fields.set(field, months);
      }
      return months.get(month) || [];
    };
  }

  // Integer pennies, in source order: shared by statement totals and its monthly
  // conservation check. Internal transfer filtering happens before this helper.
  function cashTotals(rows) {
    let income = 0,
      paid = 0;
    const months = new Map();
    for (const row of rows) {
      const value = cents(row.amount),
        month = row.date.slice(0, 7);
      if (row.amount > 0) income += value;
      if (row.amount < 0) paid += value;
      months.set(month, (months.get(month) || 0) + value);
    }
    return { income: income / 100, paid: -paid / 100, months };
  }

  function forecast(actuals, plan, model, accounts) {
    // Balances affect Direct Debit transfers; eligibility affects the selected bank.
    // The API replaces source packs, so those references also bound cache reuse.
    const key = JSON.stringify(accounts.map((a) => [a.id, a.name, a.current, a.balance])),
      saved = cache.get(model);
    if (saved?.key === key && saved.actuals === actuals && saved.plan === plan) return saved.rows;
    const main = primaryBank(actuals, accounts),
      dd = directDebitAccount(actuals, accounts);
    if (!main) throw Error('The main cash account is unavailable.');
    const out = [],
      models = new Map((model.financingModels || []).map((m) => [m.id, m])),
      payments = new Map(),
      stocks = new Map(),
      inMonth = monthlyParts(),
      futureIndex = new Map(model.futureMonths.map((month, i) => [month, i]));
    const index = (map, key, value) => {
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(value);
    };
    for (const p of model.billsInfo?.payments || [])
      index(payments, p.row_id + ':' + p.date.slice(0, 7), {
        date: p.date,
        amount: -p.amount,
        planned_date: p.planned_date,
        overdue_planned: p.overdue_planned,
      });
    for (const info of model.stockInfo?.models || [])
      for (const p of info.payments) stocks.set(info.config.row_id + ':' + p.month, p.date);
    for (const node of model.map.values()) {
      if (node.kind !== 'line') continue;
      const values = model.forecastValues.get(node.id);
      if (!values?.some((v) => v)) continue;
      const info = models.get(node.financing_model_id),
        rule = model.resolved.get(node.id) || plan.rules[node.id] || {},
        display = R.presentation(node, plan),
        equity = info?.config.type === 'equity',
        supplier =
          !info && !node.known_bill
            ? R.ancestors(node, model.map)
                .reverse()
                .find((n) => n.id.startsWith('contact:')) || model.map.get(node.stock_source_parent)
            : null,
        payee = supplier ? R.presentation(supplier, plan).name : '';
      for (let i = 0; i < model.months.length; i++) {
        const month = model.months[i],
          amount = values[i];
        if (!amount) continue;
        let parts = [],
          estimated = true;
        if (model.receiptParts?.has(node.id)) parts = inMonth(model.receiptParts.get(node.id), month);
        else if (node.known_bill) {
          parts = payments.get(node.id + ':' + month) || [];
          estimated = false;
        } else if (info?.config.type === 'sales_advance') {
          parts = inMonth(info.pipe.cash, month).filter(
            (p) => p.kind === (node.id === info.drawdown_id ? 'advance' : 'repayment'),
          );
        } else if (info?.config.type === 'revolving') {
          const suffix = node.id.slice(info.group_id.length + 1),
            kind = { advance: 'drawdown', repayments: 'repayment', interest: 'interest', fees: 'fees' }[
              suffix
            ];
          parts = inMonth(info.facility?.cash, month).filter((p) => p.kind === kind);
          estimated = false;
        } else if (info?.config.type === 'overdraft') {
          const kind = node.id.endsWith(':fees') ? 'fees' : 'interest';
          parts = inMonth(info.overdraft?.schedule, month, 'month')
            .filter((p) => p[kind])
            .map((p) => ({ date: p.date, amount: -p[kind] }));
        } else if (info && node.id === info.payment_id) {
          parts = inMonth(info.schedule, month, 'month').map((p) => ({ date: p.date, amount: -p.payment }));
          estimated = false;
        } else if (node.id === model.vatInfo?.config.line_id) {
          parts = inMonth(model.vatInfo.details, month, 'due').map((p) => ({ date: p.due, amount: -p.net }));
        } else if (rule.frequency === 'sales_share' && model.shareInfo.get(node.id)?.cash) {
          parts = inMonth(model.shareInfo.get(node.id).cash, month);
        } else if (rule.frequency === 'loan') {
          const extras = inMonth(rule.model_principal_payments, month)
            .filter((p) => p.date > actuals.as_of)
            .map((p) => ({ date: p.date, amount: -p.amount, extra: true }));
          parts = [...extras];
          const normal = (cents(amount) - sum(extras)) / 100;
          const scheduled = model.schedules.get(node.id)?.[futureIndex.get(month)]?.cash;
          if (scheduled && sum(scheduled.map((p) => ({ amount: -p.payment }))) === cents(normal))
            parts.push(
              ...scheduled.map((p) => ({
                date: p.date,
                amount: -p.payment,
                planned_date: p.scheduled_for,
                overdue_planned: p.scheduled_for < p.date,
              })),
            );
          else if (normal)
            parts.push({
              date: R.dayInMonth(month, Number((rule.anchor || actuals.as_of).slice(8, 10))),
              amount: normal,
            });
        }
        if (sum(parts) !== cents(amount)) {
          let date =
            stocks.get(node.id + ':' + month) ||
            R.dayInMonth(month, Number((rule.anchor || actuals.as_of).slice(8, 10)));
          if (node.forecast_source === 'recurring_sales')
            date = Timing.collection(month + '-01', plan.cash_timing);
          if (equity || (info && /:advance$|:grant$|:fees$/.test(node.id)))
            date = R.dayInMonth(month, Number(info.config.drawdown.slice(8, 10)));
          parts = [{ date, amount }];
        }
        for (let j = 0; j < parts.length; j++) {
          const p = parts[j];
          if (!p.amount) continue;
          let date = p.date;
          if (date <= actuals.as_of && month === actuals.as_of.slice(0, 7))
            date =
              Timing.add(actuals.as_of, 1).slice(0, 7) === month
                ? Timing.add(actuals.as_of, 1)
                : actuals.as_of;
          const bank = p.bank_id
              ? accounts.find(a => a.current && a.id === p.bank_id) || main
              : (node.forecast_source === 'recurring_sales' || model.receiptParts?.has(node.id)) && dd
                ? dd
                : main,
            id = 'forecast:' + node.id + ':' + month + ':' + j;
          const row = {
            id,
            date,
            amount: p.amount,
            bank_id: bank.id,
            bank_name: bank.name,
            description:
              (info
                ? info.config.name + ' · '
                : p.customer
                  ? p.customer + ' · '
                  : payee && !display.name.toLowerCase().startsWith(payee.toLowerCase())
                    ? payee + ' · '
                    : '') +
              display.name +
              (p.extra ? ' · principal settlement' : ''),
            reference: '',
            planned_date: p.planned_date || null,
            overdue_planned: p.overdue_planned === true,
            kind: node.known_bill
              ? p.overdue_planned
                ? 'Past planned bill'
                : 'Bill'
              : info
                ? 'Model'
                : 'Forecast',
            forecast: true,
            estimated,
            rule_id: node.id,
            bill_id: node.bill_id,
            model_id: node.financing_model_id,
            note:
              rule.overrides?.[month]?.note ||
              rule.note ||
              'Expected cash date from the saved forecast rule.',
          };
          out.push(row);
          if (bank === dd && !model.receiptParts?.has(node.id)) {
            const transfer = {
              ...row,
              date: p.payout_date || date,
              description: 'Expected Direct Debit settlement to ' + main.name,
              kind: 'Transfer',
              transfer: true,
              internal_transfer: true,
              rule_id: null,
            };
            out.push(
              { ...transfer, id: id + ':out', amount: -p.amount },
              { ...transfer, id: id + ':in', bank_id: main.id, bank_name: main.name, amount: p.amount },
            );
          }
        }
      }
    }
    if (dd)
      for (const [node, parts] of model.receiptParts || [])
        for (const [i, p] of parts.entries()) {
          if (p.bank_id && p.bank_id !== dd.id) continue;
          const id = 'dd-payout:' + node + ':' + i,
            row = {
              date: p.payout_date,
              description: 'Expected Direct Debit settlement to ' + main.name,
              reference: '',
              kind: 'Transfer',
              transfer: true,
              internal_transfer: true,
              forecast: true,
              estimated: true,
              rule_id: null,
              note: 'Estimated payout two England and Wales business days after the Direct Debit charge; regular bank holidays included.',
            };
          out.push(
            { ...row, id: id + ':out', bank_id: dd.id, bank_name: dd.name, amount: -p.amount },
            { ...row, id: id + ':in', bank_id: main.id, bank_name: main.name, amount: p.amount },
          );
        }
    for (const [i, p] of directDebitSettlements(actuals, dd).transfers.entries()) {
      const id = 'dd-settlement:' + p.date + ':' + i,
        row = {
          date: p.date,
          description: (p.confirmed ? 'Confirmed' : 'Expected') + ' Direct Debit settlement to ' + main.name,
          reference: '',
          kind: 'Transfer',
          transfer: true,
          internal_transfer: true,
          forecast: true,
          estimated: !p.confirmed,
          rule_id: null,
          charge_date: p.charge_date || null,
          note: p.confirmed
            ? 'Reported confirmed payout; this cash is already recorded in the Direct Debit holding account.'
            : 'Estimated payout two England and Wales business days after a recorded Direct Debit charge; this is already existing cash.',
        };
      out.push(
        { ...row, id: id + ':out', bank_id: dd.id, bank_name: dd.name, amount: -p.amount },
        { ...row, id: id + ':in', bank_id: main.id, bank_name: main.name, amount: p.amount },
      );
    }
    // A multi-line supplier bill is one bank payment on each planned payment date.
    const grouped = new Map(),
      rows = [];
    for (const r of out) {
      if (!r.bill_id && !r.internal_transfer) {
        rows.push(r);
        continue;
      }
      const key = r.internal_transfer
          ? 'dd-batch:' + r.bank_id + ':' + r.date + ':' + Math.sign(r.amount)
          : 'bill:' + r.bank_id + ':' + r.bill_id + ':' + r.date,
        old = grouped.get(key);
      if (old) {
        old.amount = (cents(old.amount) + cents(r.amount)) / 100;
        old.estimated = old.estimated || r.estimated;
        if (r.internal_transfer && old.estimated) {
          old.description = 'Expected Direct Debit settlement to ' + main.name;
          old.note = 'Projected batch includes estimated payout timing; this is an internal cash transfer.';
        }
      } else grouped.set(key, { ...r, id: key });
    }
    const result = [...rows, ...grouped.values()].sort(
      (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
    );
    cache.set(model, { key, actuals, plan, rows: result });
    return result;
  }
  // Combine the selected recorded and forecast periods while preserving the statement running balance.
  function statement(actuals, plan, model, data, { includeActual = false, allHistory = false } = {}) {
    const first = allHistory ? data.from : model.months[0] + '-01',
      last = allHistory ? actuals.as_of : R.dayInMonth(model.months.at(-1), 31),
      past = last <= actuals.as_of,
      history = (includeActual && first <= actuals.as_of) || past,
      all = data.bank === 'all',
      bank = data.accounts.find((a) => a.id === data.bank),
      main = primaryBank(actuals, data.accounts);
    const from = history ? (data.from || first) : first > actuals.as_of ? first : Timing.add(actuals.as_of, 1),
      future = allHistory ? [] : forecast(actuals, plan, model, data.accounts).filter(
        (r) =>
          (all || r.bank_id === data.bank) &&
          r.date >= from &&
          r.date <= last &&
          (!all || !r.internal_transfer),
      );
    let opening = data.opening,
      observed = false,
      reportedOpening = null,
      reconciliation = 0;
    const events = [];
    if (!history) {
      if (first > actuals.as_of) {
        const total = model.opening[0],
          balances = new Map(data.accounts.map((a) => [a.id, cents(a.balance)])),
          dd = directDebitAccount(actuals, data.accounts);
        if (dd) {
          let balance = balances.get(dd.id);
          for (const parts of model.receiptParts?.values() || [])
            for (const p of parts) {
              if (p.bank_id && p.bank_id !== dd.id) continue;
              if (p.date > actuals.as_of && p.date < first) balance += cents(p.amount);
              if (p.payout_date > actuals.as_of && p.payout_date < first) balance -= cents(p.amount);
            }
          for (const p of directDebitSettlements(actuals, dd).transfers)
            if (p.date < first) balance -= cents(p.amount);
          balances.set(dd.id, balance);
        }
        const other =
          data.accounts
            .filter((a) => a.current && a.id !== main.id)
            .reduce((s, a) => s + (balances.get(a.id) || 0), 0) / 100;
        opening = all ? total : bank.id === main.id ? total - other : (balances.get(bank.id) || 0) / 100;
      } else opening = data.balance;
      const observation = data.observation;
      if (first <= actuals.as_of && observation?.date === actuals.as_of) {
        observed = true;
        reportedOpening = observation.balance;
        reconciliation = (cents(data.balance) - cents(reportedOpening)) / 100;
        if (reconciliation)
          events.push({
            id: 'reconciliation',
            date: actuals.as_of,
            amount: 0,
            adjustment: reconciliation,
            description: 'Reported balance difference · comparison only',
            kind: 'Reconciliation',
            reconciliation: true,
            note: 'Comparison only: the reported balance does not change the forecast. Ledger and cashflow both start from Xero book cash.',
          });
      }
    }
    const actual = history
      ? (data.transactions || [])
          .filter((r) => !all || !r.internal_transfer)
          .map((r) => ({
            ...r,
            kind: r.transfer ? 'Transfer' : r.reconciled === false ? (r.source === 'Monzo' ? 'Pending' : 'Unreconciled') : 'Recorded',
            forecast: false,
          }))
      : [];
    const projected = cashTotals(future),
      recorded = history ? cashTotals(actual) : null,
      futureIncome = projected.income,
      futurePaid = projected.paid;
    const offsetOpening = data.offset_opening ?? opening;
    let cash = cents(data.offset ? offsetOpening : opening);
    const rows = [...events, ...actual, ...(data.has_more || data.filtered ? [] : future)]
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          (a.reconciliation
            ? -1
            : b.reconciliation
              ? 1
              : (a.created && b.created ? Date.parse(a.created) - Date.parse(b.created) : (b.amount > 0) - (a.amount > 0)) || a.id.localeCompare(b.id)),
      )
      .map((r) => {
        cash = data.filtered && Number.isFinite(r.running_balance)
          ? cents(r.running_balance)
          : cash + cents(r.amount);
        return { ...r, balance: cash / 100, book_balance: cash / 100 };
      });
    const income =
        (history ? (data.range_income ?? recorded.income) : 0) + futureIncome,
      paid = (history ? (data.range_paid ?? recorded.paid) : 0) + futurePaid,
      projectedClosing = (cents(opening) + cents(income) - cents(paid)) / 100;
    // Reject a dated statement that disagrees with the shared monthly model.
    // Reported observations never enter either side of this conservation check.
    if (all && !history) {
      let balance = cents(opening);
      for (let i = 0; i < model.months.length; i++) {
        const month = model.months[i];
        if (month < actuals.as_of.slice(0, 7)) continue;
        balance += (projected.months.get(month) || 0);
        if (balance !== cents(model.closing[i]))
          throw Error(
            'Ledger cash does not reconcile with the cashflow for ' +
              month +
              '. Reload the latest data before using this projection.',
          );
      }
    }
    return {
      rows,
      opening,
      observed,
      reportedOpening,
      reconciliation,
      history,
      from,
      last,
      closing: cash / 100,
      bookClosing: cash / 100,
      projectedClosing,
      projectedBookClosing: projectedClosing,
      income,
      paid,
    };
  }
  return { forecast, statement, directDebitSettlements, directDebitAccount, primaryBank };
});
