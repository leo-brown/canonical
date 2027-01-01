/** Reconcile approved supplier liabilities with the charge occurrences they replace. */
(function (root, factory) {
  'use strict';
  const api = factory(
    typeof module === 'object' && module.exports ? require('./cash-timing.js') : root.CanonicalCashTiming,
  );
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalPayables = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Timing) {
  'use strict';
  const cents = (n) => Math.round((Number(n) || 0) * 100);
  // Quantity prefixes change between stock orders; the product itself must match.
  const stockProduct = (text) =>
    (text || '')
      .trim()
      .replace(/^\d+(?:\.\d+)?\s*[x×]\s*/i, '')
      .replace(/\s+/g, ' ')
      .toLowerCase();
  function nextDay(date) {
    const day = new Date(date + 'T12:00:00Z');
    day.setUTCDate(day.getUTCDate() + 1);
    return day.toISOString().slice(0, 10);
  }
  function split(total, weights) {
    let left = total;
    const sum = weights.reduce((a, b) => a + b, 0);
    return weights.map((weight, i) => {
      const amount = i === weights.length - 1 ? left : Math.min(left, Math.round((total * weight) / sum));
      left -= amount;
      return amount;
    });
  }
  // Integrate the selected supplier payment occurrences into the forecast using the existing liability evidence.
  function apply(snapshot, plan, map, future, actual, months, resolved, R) {
    const source = snapshot.bills;
    if (!source) return null;
    const fallback = nextDay(snapshot.as_of),
      results = [],
      removals = [],
      cash = [],
      seen = new Set(),
      finals = [],
      vatAdjustments = [],
      slots = [],
      byId = new Map(),
      byParent = new Map(),
      byInvoice = new Map(),
      byStock = new Map();
    // Freeze the available predictions before adding any invoice rows. A bill can
    // never match another bill, a loan, or a forecast allowance/adjustment credit.
    for (const node of map.values()) {
      const rule = resolved.get(node.id);
      if (node.kind === 'line' && rule?.final_bill)
        finals.push({ id: node.id, rule, config: rule.final_bill });
      if (
        node.kind !== 'line' ||
        node.adjustment_for ||
        node.sales_model_component ||
        node.financing_model_id ||
        !rule ||
        !['monthly', 'quarterly', 'annual', 'one_off'].includes(rule.frequency) ||
        (rule.sign || -1) > 0 ||
        R.ancestors(node, map).some((n) => ['sales', 'financing', 'people_tax'].includes(n.id))
      )
        continue;
      const path = R.ancestors(node, map);
      const label = R.presentation(node, plan).name,
        fixed =
          !node.stock_model_id &&
          (rule.connection_cost_eligible === false ||
            rule.frequency === 'one_off' ||
            /rent|colocation|licen[cs]e|data services|subscription|rates|transit|insurance|monthly/i.test(
              label,
            ));
      for (let i = 0; i < months.length; i++) {
        const amount = Math.max(0, -(future.get(node.id)?.[i] || 0));
        if (!amount) continue; // Engine maps are already in pence.
        const slot = {
          id: node.id,
          node,
          rule,
          month: months[i],
          index: i,
          date:
            rule.frequency === 'one_off'
              ? rule.anchor
              : R.dayInMonth(months[i], Number((rule.anchor || snapshot.as_of).slice(8, 10))),
          capacity: amount,
          left: amount,
          fixed,
        };
        slots.push(slot);
        const index = (map, key) => {
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(slot);
        };
        index(byId, node.id);
        for (const parent of path) index(byParent, parent.id);
        if (node.source_invoice_id) index(byInvoice, node.source_invoice_id);
        if (node.stock_model_id && node.stock_source_parent && stockProduct(node.label))
          index(byStock, node.stock_source_parent + ':' + stockProduct(node.label));
      }
    }
    function remove(slot, amount, bill) {
      amount = Math.min(slot.left, Math.max(0, amount));
      if (!amount) return;
      future.get(slot.id)[slot.index] += amount;
      slot.left -= amount;
      removals.push({
        bill_id: bill.id,
        line_id: slot.id,
        month: slot.month,
        date: slot.date,
        amount: amount / 100,
      });
    }
    function add(bill, line, date, amount, result, target) {
      if (amount <= 0) return;
      const i = months.indexOf(date.slice(0, 7));
      const stock = map.get(target || line.line_id),
        id = 'bill:' + bill.id + ':' + line.id;
      let parent = stock?.stock_model_id
        ? stock.parent
        : map.has(line.parent_id)
          ? line.parent_id
          : map.has(line.root)
            ? line.root
            : 'other';
      if (!map.has(parent)) {
        map.set(parent, { id: parent, parent: null, kind: 'group', label: 'Other cash movements' });
        future.set(
          parent,
          months.map(() => 0),
        );
        actual.set(
          parent,
          months.map(() => 0),
        );
      }
      if (!map.has(id)) {
        map.set(id, {
          id,
          parent,
          kind: 'line',
          label: bill.supplier + ' · ' + bill.number + (bill.confirmed_draft ? ' · confirmed draft' : ''),
          known_bill: true,
          bill_id: bill.id,
          source_invoice_id: bill.id,
          history: {},
          account_code: line.account_code,
        });
        future.set(
          id,
          months.map(() => 0),
        );
        actual.set(
          id,
          months.map(() => 0),
        );
        resolved.set(id, {
          frequency: 'bill',
          base: 0,
          sign: -1,
          ...(result.final_bill || bill.planned || result.note || result.date_source === 'canonical'
            ? {
                note: [
                  result.note,
                  result.date_source === 'xero_planned'
                    ? 'Xero planned payment ' + bill.planned
                    : bill.planned
                      ? 'Canonical payment override; Xero planned ' + bill.planned
                      : '',
                ]
                  .filter(Boolean)
                  .join(' · '),
              }
            : {}),
        });
      }
      if (i >= 0) future.get(id)[i] -= amount;
      const item = {
        bill_id: bill.id,
        row_id: id,
        date,
        amount: amount / 100,
        planned_date: result.planned_date,
        overdue_planned: result.overdue_planned,
      };
      cash.push(item);
      result.payments.push(item);
    }
    function matches(bill, line, override) {
      if (override.target_id) return byId.get(override.target_id) || [];
      return [
        ...new Set([
          ...(byId.get(line.line_id) || []),
          ...(byInvoice.get(bill.id) || []),
          ...(byStock.get(line.parent_id + ':' + stockProduct(line.description || line.label)) || []),
          ...(byParent.get(line.parent_id) || []),
        ]),
      ];
    }
    for (const original of source.bills || []) {
      if (seen.has(original.id)) continue;
      seen.add(original.id);
      const explicit = plan.payables?.overrides?.[original.id],
        policy = plan.payables?.suppliers?.[original.contact_id] || {},
        text = (original.lines || [])
          .map((l) => l.description || l.label || '')
          .join(' ')
          .replace(/\s+/g, ' ')
          .toLowerCase();
      const final = finals.find(
        (f) =>
          f.config.contact_id === original.contact_id &&
          f.config.invoice_date === original.date &&
          text.includes(f.config.description_contains.trim().replace(/\s+/g, ' ').toLowerCase()),
      );
      let bill = original,
        override = explicit || {},
        settlement = null;
      // Keep the issued balance intact. Only the planned final settlement is capped;
      // posted payments/credits reduce it before any remaining cash is scheduled.
      if (final && override.mode !== 'exclude') {
        const month = final.config.forecast_month,
          cap =
            final.rule.frequency === 'excluded'
              ? 0
              : Math.abs(cents(final.rule.overrides?.[month]?.amount ?? final.rule.base)),
          paid = cents(original.paid ?? (original.payments || []).reduce((sum, p) => sum + p.amount, 0)),
          amount = Math.min(cents(original.amount), Math.max(0, cap - paid));
        const credited = Math.max(0, cents(original.total) - paid - cents(original.amount)),
          expectedCredit = Math.max(0, cents(original.total) - cap - credited),
          fullCredit = Math.max(0, cents(original.total) - cap),
          capTax = Math.round((cap * final.config.vat_rate) / (100 + final.config.vat_rate)),
          creditTax = fullCredit
            ? Math.round((Math.max(0, cents(original.tax) - capTax) * expectedCredit) / fullCredit)
            : 0;
        bill = { ...original, amount: amount / 100 };
        override = {
          ...override,
          mode: 'match',
          target_id: final.id,
          forecast_month: month,
          treatment: 'replace',
        };
        settlement = {
          target_id: final.id,
          planned_total: cap / 100,
          planned_outstanding: amount / 100,
          expected_credit: expectedCredit / 100,
          overpaid: Math.max(0, paid - cap) / 100,
        };
        if (creditTax)
          vatAdjustments.push({
            bill_id: bill.id,
            period: bill.date.slice(0, 7),
            input: -creditTax / 100,
            future_document: bill.date > snapshot.as_of,
          });
      }
      const mode =
          policy.excluded && (!explicit || explicit.mode === 'auto') ? 'exclude' : override.mode || 'auto',
        expected =
          Timing?.payment(bill, policy, source.supplier_terms?.[bill.contact_id]?.terms) ||
          bill.due ||
          bill.date ||
          fallback,
        due = override.payment_date || bill.planned || expected,
        date = due > snapshot.as_of ? due : policy.weekend_roll ? Timing.weekday(fallback) : fallback;
      const note =
        override.note || (mode === 'exclude' ? policy.note : '') || (final ? final.rule.note : '') || '';
      const result = {
        id: bill.id,
        bill: original,
        mode,
        date,
        cash_date: date,
        planned_date: due,
        overdue_planned:
          bill.amount > 0 && Boolean(override.payment_date || bill.planned) && due <= snapshot.as_of,
        expected,
        date_source: override.payment_date ? 'canonical' : bill.planned ? 'xero_planned' : 'estimated',
        payments: [],
        matches: [],
        review: false,
        note,
        outside: 0,
      };
      if (settlement) {
        result.final_bill = settlement;
        result.review = settlement.expected_credit > 0.005 || settlement.overpaid > 0.005;
        result.review_reason =
          settlement.overpaid > 0.005
            ? 'Paid above the planned final charge; any refund requires confirmation.'
            : settlement.expected_credit > 0.005
              ? 'Forecast uses the reduced final charge; the expected cancellation credit is not fully reflected in Xero yet.'
              : '';
      }
      results.push(result);
      if (mode === 'exclude') {
        result.status = 'covered';
        result.review = !note;
        continue;
      }
      if (
        (override.payment_date || bill.planned) &&
        (override.payment_date || bill.planned) <= snapshot.as_of
      ) {
        result.review = true;
        result.review_reason =
          result.review_reason ||
          'The planned date has passed and Xero still shows an unpaid balance. The original date is retained; outstanding cash is carried forward after the cached bank position.';
      }
      let lines = bill.lines || [];
      if (override.target_id && ['match', 'instalments'].includes(mode)) {
        const node = map.get(override.target_id);
        lines = [
          {
            id: 'matched',
            root: node ? R.ancestors(node, map)[0]?.id : 'other',
            parent_id: node?.parent,
            account_code: node?.account_code,
            gross: bill.total,
            amount: bill.amount,
            line_id: override.target_id,
          },
        ];
      }
      const paymentAmounts = split(
        cents(bill.amount),
        lines.map((line) => Math.max(1, cents(line.amount || line.gross))),
      );
      for (let part = 0; part < lines.length; part++) {
        const line = lines[part],
          amount = paymentAmounts[part],
          candidates = matches(bill, line, override),
          ids = [...new Set(candidates.map((slot) => slot.id))];
        // Exact source identity wins over a unique supplier/account fallback.
        const exact = ids.filter((id) => id === line.line_id || map.get(id)?.source_invoice_id === bill.id),
          target = override.target_id || (exact.length === 1 ? exact[0] : ids.length === 1 ? ids[0] : null);
        const own = candidates
          .filter((slot) => slot.id === target)
          .sort((a, b) => a.date.localeCompare(b.date));
        const monthly = own[0]?.rule.frequency === 'monthly',
          instalmentHint =
            bill.payments?.length >= 2 &&
            /\d+\s*[x×]\s*£?\s*\d/i.test((bill.lines || []).map((line) => line.description).join(' '));
        const instalments =
          mode === 'instalments' ||
          (mode === 'auto' &&
            (!override.payment_date || bill.planned) &&
            monthly &&
            instalmentHint &&
            cents(bill.total) > 2 * (own[0]?.capacity || Infinity));
        if (instalments && target && amount > 0) {
          let remaining = amount;
          for (const slot of own) {
            if (override.forecast_month && slot.month < override.forecast_month) continue;
            if (!remaining) break;
            if (!slot.left) continue;
            const payment = Math.min(remaining, slot.left);
            remove(slot, slot.left, bill);
            add(
              bill,
              line,
              override.payment_date || bill.planned ? date : slot.date,
              payment,
              result,
              target,
            );
            remaining -= payment;
            result.matches.push({
              line_id: target,
              month: slot.month,
              date: slot.date,
              amount: payment / 100,
              method: 'instalment',
            });
          }
          if ((override.payment_date || bill.planned) && remaining) {
            add(bill, line, date, remaining, result, target);
            remaining = 0;
          }
          result.outside += remaining / 100;
          result.status = override.payment_date || bill.planned ? 'matched' : 'instalments';
          if (remaining) result.review = true;
          if (
            bill.due &&
            result.payments.some((p) => new Date(p.date) - new Date(bill.due) > 31 * 86400000)
          ) {
            result.review = true;
            result.review_reason =
              'Instalments follow recorded cash timing but extend beyond the Xero due date.';
          }
          continue;
        }
        let available = own.filter(
          (slot) => slot.left > 0 && slot.month === (override.forecast_month || expected.slice(0, 7)),
        );
        // A forward-dated quarterly/annual invoice can arrive just before its charge
        // month. Do not use an overdue arrear to cancel the next quarter's expense.
        if (!available.length && bill.due > snapshot.as_of && target && mode === 'auto')
          available = own.filter(
            (slot) =>
              slot.left > 0 &&
              ['quarterly', 'annual'].includes(slot.rule.frequency) &&
              Math.abs(new Date(slot.date) - new Date(bill.due)) <= 45 * 86400000 &&
              Math.abs(slot.capacity - cents(line.gross)) <= Math.max(100, slot.capacity * 0.03),
          );
        if (mode === 'additional') available = [];
        const slot = available[0];
        if (slot && target) {
          const method = override.treatment || (slot.fixed ? 'replace' : 'budget'),
            removeAmount = method === 'replace' ? slot.left : Math.min(slot.left, cents(line.gross));
          remove(slot, removeAmount, bill);
          result.matches.push({
            line_id: target,
            month: slot.month,
            date: slot.date,
            amount: removeAmount / 100,
            method,
          });
        } else if (mode === 'match' || mode === 'instalments' || ids.length > 1) {
          result.review = true;
        }
        add(bill, line, date, amount, result, target);
      }
      if (!result.status)
        result.status = result.matches.length ? 'matched' : bill.amount > 0 ? 'additional' : 'paid';
      if (!bill.due && bill.amount > 0) result.review = true;
      if (bill.amount > 0 && bill.due && new Date(snapshot.as_of) - new Date(bill.due) > 90 * 86400000)
        result.review = true;
    }
    return {
      bills: results,
      removals,
      payments: cash,
      vatAdjustments,
      slots: slots.map((slot) => ({
        line_id: slot.id,
        date: slot.date,
        month: slot.month,
        original: slot.capacity / 100,
        remaining: slot.left / 100,
      })),
      outstanding: source.outstanding,
      unsupported_currency_count: source.unsupported_currency_count || 0,
    };
  }
  return { apply, nextDay };
});
