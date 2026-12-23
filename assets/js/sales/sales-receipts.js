/** Allocate forecast income to dated receipt parts and link collection movements without duplicating cash. */
(function (root, factory) {
  'use strict';
  const common = typeof module === 'object' && module.exports;
  const utils = common ? require('../forecast/forecast-utils.js') : root.CanonicalForecastUtils;
  const tree = common ? require('../forecast/forecast-hierarchy.js') : root.CanonicalForecastHierarchy;
  const salesMath = common ? require('./sales-model.js') : root.CashflowSalesModel;
  const timingMath = common ? require('../forecast/cash-timing.js') : root.CanonicalCashTiming;
  const api = factory(utils, tree, salesMath, timingMath);
  if (common) module.exports = api;
  else root.CanonicalSalesReceipts = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (utils, tree, salesMath, timingMath) {
  'use strict';
  const { round, cents, monthAdd, dayInMonth, addDays } = utils;
  const { hierarchy, ancestors } = tree;

  function invoiceDue(date, template) {
    const type = template.due_type,
      days = template.due_days || 0;
    let due;
    if (type === 'OFCURRENTMONTH') due = dayInMonth(date.slice(0, 7), Math.max(1, days));
    else if (type === 'OFFOLLOWINGMONTH') due = dayInMonth(monthAdd(date, 1), Math.max(1, days));
    else if (['DAYSAFTERBILLMONTH', 'DAYSAFTERINVOICEMONTH'].includes(type))
      due = addDays(dayInMonth(date.slice(0, 7), 31), days);
    else due = addDays(date, days);
    return due < date ? date : due;
  }

  // A linked receipt schedules an existing invoice rather than another sale.
  // Allocate each outstanding balance once, in month then row order, across rules.
  function receiptAllocations(snapshot, plan) {
    const data = snapshot.recurring_sales || {},
      rows = data.outstanding_invoices ?? data.all_open_invoices ?? data.open_invoices ?? [],
      available = new Map(rows.map((r) => [r.id, cents(r.amount)])),
      used = new Map(),
      overrides = new Map(),
      requests = [];
    const map = hierarchy(snapshot, plan),
      current = snapshot.as_of.slice(0, 7);
    for (const [id, rule] of Object.entries(plan.rules || {})) {
      const node = map.get(id);
      if (!node || !ancestors(node, map).some((n) => n.id === 'sales')) continue;
      for (const [month, override] of Object.entries(rule.overrides || {}))
        if (month >= current && override.invoice_id && override.uplift > 0 && !override.exclude)
          requests.push({ id, month, invoice: override.invoice_id, amount: cents(override.uplift) });
    }
    requests.sort((a, b) => a.month.localeCompare(b.month) || a.id.localeCompare(b.id));
    for (const row of requests) {
      const remaining = Math.max(0, (available.get(row.invoice) || 0) - (used.get(row.invoice) || 0)),
        amount = Math.min(row.amount, remaining);
      used.set(row.invoice, (used.get(row.invoice) || 0) + amount);
      if (!overrides.has(row.id)) overrides.set(row.id, new Map());
      overrides.get(row.id).set(row.month, amount / 100);
    }
    return { used, overrides };
  }

  // Invoice/template dates supply current cash timing; future monthly planning
  // income is built separately so arrears do not inflate the recurring run rate.
  // Schedule recurring sales cash receipts from the underlying dates and assumptions.
  function recurringSchedule(snapshot, months, plan = {}, allocation = receiptAllocations(snapshot, plan)) {
    const result = {
      recurring: months.map(() => 0),
      non_recurring: months.map(() => 0),
      scheduled: months.map(() => 0),
      known_invoices: months.map(() => 0),
      parts: [],
    };
    const data = snapshot.recurring_sales;
    if (!data?.complete) return result;
    const index = new Map(months.map((m, i) => [m, i])),
      last = dayInMonth(months.at(-1), 31),
      observed = snapshot.direct_debit_settlements?.as_of === snapshot.as_of
        ? snapshot.direct_debit_settlements.collections || [] : [],
      collections = new Map();
    for (const row of observed) {
      if (!['Pending submission', 'Submitted', 'Confirmed'].includes(row.status) ||
          !/^20\d{2}-\d{2}-\d{2}$/.test(row.date || '') ||
          !/^20\d{2}-\d{2}-\d{2}$/.test(row.payout_date || '') ||
          row.payout_date < row.date || !Number.isFinite(row.amount) || row.amount <= 0) continue;
      if (!collections.has(row.invoice_id)) collections.set(row.invoice_id, []);
      collections.get(row.invoice_id).push(row);
    }
    const place = (series, timing, amount, details) => {
      const date = timing.date,
        i = index.get(date.slice(0, 7));
      if (date <= snapshot.as_of || !amount) return;
      if (i !== undefined) series[i] += cents(amount);
      result.parts.push({ ...details, ...timing, amount });
    };
    for (const template of data.templates || []) {
      if (!template.next || !['MONTHLY', 'WEEKLY'].includes(template.unit) || !(template.period >= 1))
        continue;
      const nextDay = Number(template.next.slice(8, 10)),
        startDay = Number((template.start || template.next).slice(8, 10));
      const day =
        template.next === dayInMonth(template.next.slice(0, 7), 31) ? Math.max(nextDay, startDay) : nextDay;
      for (let i = 0; i < 40000; i++) {
        const date =
          template.unit === 'MONTHLY'
            ? dayInMonth(monthAdd(template.next, i * template.period), day)
            : addDays(template.next, i * template.period * 7);
        if (date > last || (template.end && date > template.end)) break;
        if (date <= snapshot.as_of || (template.start && date < template.start)) continue;
        const timing = timingMath.receipt(date, invoiceDue(date, template), plan.cash_timing);
        place(result.scheduled, timing, template.amount, {
          sales_kind: 'recurring',
          invoice_date: date,
          template_id: template.id,
          customer: template.customer,
          projected: true,
        });
      }
    }
    for (const invoice of (plan.cash_timing
      ? data.all_open_invoices || data.open_invoices
      : data.open_invoices) || []) {
      if (invoice.forecast_excluded) continue;
      const timing = timingMath.receipt(invoice.date || invoice.due, invoice.due, plan.cash_timing),
        series = invoice.recurring ? result.known_invoices : result.non_recurring,
        details = {sales_kind: invoice.recurring ? 'recurring' : 'non_recurring',
          invoice_date: invoice.date || invoice.due, invoice_id: invoice.id,
          customer: invoice.customer, reference: invoice.reference};
      let remaining = Math.max(0, cents(invoice.amount) - (allocation.used.get(invoice.id) || 0));
      // Captured GoCardless dates replace estimates only within Xero's unpaid
      // balance. Recorded/paid invoices and cancelled attempts cannot add cash.
      const seen = new Set();
      for (const collection of (collections.get(invoice.id) || []).slice().sort((a, b) => a.date.localeCompare(b.date))) {
        if (seen.has(collection.payment_id) || collection.date <= snapshot.as_of) continue;
        seen.add(collection.payment_id);
        const amount = Math.min(remaining, cents(collection.amount));
        place(series, {date: collection.date, payout_date: collection.payout_date}, amount / 100, details);
        remaining -= amount;
      }
      place(series, timing, remaining / 100, details);
    }
    result.recurring = result.scheduled.map((v, i) => v + result.known_invoices[i]);
    return result;
  }

  function monthlyAmount(template) {
    return template.unit === 'WEEKLY'
      ? (template.amount * 52) / (12 * template.period)
      : template.amount / template.period;
  }

  function recurringRunRate(snapshot, month = snapshot.as_of.slice(0, 7)) {
    return round(
      (snapshot.recurring_sales?.templates || [])
        .filter((template) => !template.end || template.end >= month + '-01')
        .reduce((sum, template) => sum + monthlyAmount(template), 0) +
        (snapshot.recurring_sales?.external_billing?.run_rate || 0),
    );
  }

  // Reconcile dated receipt details to the final row target without changing it.
  // Preserve source order and trim from the end when a rule lowers the target.
  function fitReceiptParts(parts, target, fallback) {
    parts = parts.map((part) => ({ ...part }));
    let difference = target - parts.reduce((s, part) => s + cents(part.amount), 0);
    if (target < 0) return [{ ...fallback, amount: target / 100 }];
    if (difference > 0) parts.push({ ...fallback, amount: difference / 100 });
    else
      for (let i = parts.length - 1; i >= 0 && difference < 0; i--) {
        const reduction = Math.min(cents(parts[i].amount), -difference);
        parts[i].amount = (cents(parts[i].amount) - reduction) / 100;
        difference += reduction;
      }
    return parts.filter((part) => part.amount);
  }

  function monthlyIncome(snapshot, plan, months, allocation = receiptAllocations(snapshot, plan)) {
    const current = snapshot.as_of.slice(0, 7),
      recurringRule = plan.rules?.['sales:recurring'] || {},
      installationRule = plan.rules?.['sales:non_recurring'] || {};
    const baseMonth = (recurringRule.anchor || recurringRule.growth_anchor || snapshot.as_of).slice(0, 7),
      base = recurringRule.base ?? recurringRunRate(snapshot, baseMonth),
      installs = (installationRule.units ?? 0) * (installationRule.unit_price ?? 0);
    const known = recurringSchedule(snapshot, [current], plan, allocation);
    // A dated unpaid external invoice replaces that customer's average receipt
    // in its expected payment month. This keeps the regular bill counted once.
    const externalAdjustments = new Map();
    if (recurringRule.base == null) {
      const external = snapshot.recurring_sales?.external_billing;
      for (const customer of external?.customers || []) {
        if (!Number.isInteger(customer.payment_days)) continue;
        const byMonth = new Map();
        for (const invoice of snapshot.recurring_sales?.open_invoices || []) {
          if (invoice.contact_id !== customer.contact_id || invoice.forecast_excluded || !invoice.due) continue;
          const month = invoice.due.slice(0, 7);
          const amount = Math.max(0, cents(invoice.amount) - (allocation.used.get(invoice.id) || 0));
          byMonth.set(month, (byMonth.get(month) || 0) + amount);
        }
        for (const [month, amount] of byMonth)
          externalAdjustments.set(month, (externalAdjustments.get(month) || 0) + amount - cents(customer.amount));
      }
    }
    const nonActual = snapshot.nodes
      .filter((node) => node.sales_kind === 'non_recurring')
      .reduce((sum, node) => sum + (node.history?.[current] || 0), 0);
    const product = plan.sales_model?.enabled ? salesMath.project(snapshot, plan, months) : null;
    const recurring = [],
      non_recurring = [];
    for (let i = 0; i < months.length; i++) {
      const month = months[i];
      if (product) {
        const stat = product.months[i];
        recurring.push(month === current ? known.recurring[0] : month < current ? 0 : cents(stat.recurring));
        const fees = stat.started ? stat.fees : 0;
        non_recurring.push(
          month < current ? 0 : cents(month === current ? Math.max(known.non_recurring[0] / 100, fees - nonActual, 0) : fees),
        );
        continue;
      }
      // Full future months use a planning run rate, independent of invoice payment dates.
      const stopped = (snapshot.recurring_sales?.templates || [])
        .filter(
          (template) => template.end && template.end >= baseMonth + '-01' && template.end < month + '-01',
        )
        .reduce((sum, template) => sum + monthlyAmount(template), 0);
      recurring.push(
        month <= current
          ? month === current
            ? known.recurring[0]
            : 0
          : cents(
              Math.max(
                0,
                base -
                  stopped +
                  (externalAdjustments.get(month) || 0) / 100 +
                  salesMath.tariffAdjustment(snapshot, plan.sales_model?.vat_rate ?? 20, baseMonth, month),
              ),
            ),
      );
      non_recurring.push(
        month < current ? 0 : cents(month === current ? Math.max(known.non_recurring[0] / 100, installs - nonActual, 0) : installs),
      );
    }
    if (plan.cash_timing && timingMath) {
      const config = plan.cash_timing,
        parts = known.parts.filter((part) => part.sales_kind === 'recurring'),
        lateTemplates = (snapshot.recurring_sales?.templates || []).filter(
          (template) =>
            Number((template.start || template.next || '2000-01-01').slice(8, 10)) !== 1 ||
            !['DAYSAFTERBILLDATE', 'DAYSAFTERINVOICEDATE', undefined, null].includes(template.due_type) ||
            (template.due_days || 0) > (config.notice_days || 0),
        ),
        normal = (month, kind) => ({
          ...timingMath.receipt(month + '-01', month + '-01', config),
          sales_kind: kind,
          invoice_date: month + '-01',
          projected: true,
        });
      if (normal(current, 'non_recurring').date <= snapshot.as_of) {
        const i = months.indexOf(current);
        if (i >= 0) non_recurring[i] = known.non_recurring[0] || 0;
      }
      const currentFees = known.parts.filter(
          (part) => part.sales_kind === 'non_recurring' && part.date.slice(0, 7) === current,
        ),
        currentIndex = months.indexOf(current);
      parts.push(
        ...fitReceiptParts(currentFees, non_recurring[currentIndex] || 0, normal(current, 'non_recurring')),
        ...known.parts.filter(
          (part) => part.sales_kind === 'non_recurring' && part.date.slice(0, 7) !== current,
        ),
      );
      for (let i = 0; i < months.length; i++) {
        const month = months[i];
        if (month <= current) continue;
        for (const kind of ['recurring', 'non_recurring']) {
          const regular = normal(month, kind),
            issued = known.parts.filter(
              (part) =>
                !part.projected && part.sales_kind === kind && part.invoice_date.slice(0, 7) === month,
            );
          let budget = Math.max(
            0,
            (kind === 'recurring' ? recurring[i] : non_recurring[i]) -
              issued.reduce((s, part) => s + cents(part.amount), 0),
          );
          if (kind === 'recurring')
            for (const template of lateTemplates) {
              if (
                (template.start && template.start > dayInMonth(month, 31)) ||
                (template.end && template.end < month + '-01') ||
                issued.some((part) => part.customer === template.customer)
              )
                continue;
              const invoiceDate = dayInMonth(
                  month,
                  Number((template.start || template.next || month + '-01').slice(8, 10)),
                ),
                timing = timingMath.receipt(invoiceDate, invoiceDue(invoiceDate, template), config);
              if (timing.date <= regular.date) continue;
              const amount = Math.min(budget, cents(monthlyAmount(template)));
              budget -= amount;
              if (amount)
                parts.push({
                  ...timing,
                  amount: amount / 100,
                  sales_kind: kind,
                  invoice_date: invoiceDate,
                  template_id: template.id,
                  customer: template.customer,
                  projected: true,
                });
            }
          if (budget) parts.push({ ...regular, amount: budget / 100 });
        }
      }
      const collected = months.map(() => 0),
        fees = months.map(() => 0);
      for (const part of parts) {
        const index = months.indexOf(part.date.slice(0, 7));
        if (index >= 0 && part.date > snapshot.as_of)
          (part.sales_kind === 'recurring' ? collected : fees)[index] += cents(part.amount);
      }
      return {
        recurring: collected,
        non_recurring: fees,
        parts: parts.filter((part) => part.date > snapshot.as_of),
        base,
        baseMonth,
        units: installationRule.units ?? 0,
        unit_price: installationRule.unit_price ?? 0,
        product,
      };
    }
    return {
      recurring,
      non_recurring,
      base,
      baseMonth,
      units: installationRule.units ?? 0,
      unit_price: installationRule.unit_price ?? 0,
      product,
    };
  }

  function effectiveIncomeRule(snapshot, rule, id, allocation) {
    const outstanding = snapshot.recurring_sales?.outstanding_invoices;
    if (!rule.overrides || (!outstanding && !allocation?.overrides.has(id))) return rule;
    const balances = new Map((outstanding || []).map((i) => [i.id, i.amount]));
    const overrides = { ...rule.overrides };
    for (const [month, override] of Object.entries(overrides))
      if (override.invoice_id && override.uplift !== undefined)
        overrides[month] = {
          ...override,
          uplift:
            allocation?.overrides.get(id)?.get(month) ??
            Math.sign(override.uplift) *
              Math.min(Math.abs(override.uplift), balances.get(override.invoice_id) || 0),
        };
    return { ...rule, overrides };
  }

  // For externally billed customers, date the same monthly cash forecast using
  // the observed receiving account and collection day, or configured invoice terms.
  function externalBillingReceiptParts(snapshot, plan, map, future, months) {
    const customers = snapshot.recurring_sales.external_billing.customers,
      byCustomer = new Map(customers.map(c => [c.contact_id, c])),
      invoices = snapshot.recurring_sales.open_invoices || [],
      allOpen = snapshot.recurring_sales.all_open_invoices || invoices,
      allocation = receiptAllocations(snapshot, plan),
      current = snapshot.as_of.slice(0, 7),
      receiptParts = new Map();
    const timing = (customer, date) => {
      const bank = customer?.payment_bank_id || snapshot.primary_bank_id || null;
      const dd = bank && bank === snapshot.direct_debit_settlements?.bank_id;
      return { date, payout_date: dd ? timingMath.businessDays(date, 2) : date, bank_id: bank,
        ...(customer ? { customer: customer.customer } : {}) };
    };
    const inMonth = (date, month) => {
      const onBusinessDay = timingMath.businessRoll(date);
      return onBusinessDay.slice(0, 7) === month ? onBusinessDay : timingMath.businessDays(onBusinessDay, -1);
    };
    function expectedDate(customer, month) {
      if (Number.isInteger(customer.payment_days)) {
        const maxOffset = Math.ceil(customer.payment_days / 28) + 1;
        for (let offset = 0; offset <= maxOffset; offset++) {
          const invoiceMonth = monthAdd(month, -offset);
          const invoiceDate = dayInMonth(invoiceMonth, customer.billing_day || 31);
          const date = timingMath.businessRoll(addDays(invoiceDate, customer.payment_days));
          if (date.slice(0, 7) === month) return date;
        }
      }
      return inMonth(dayInMonth(month, customer.payment_day || 10), month);
    }
    function invoicePart(invoice, customer) {
      const amount = Math.max(0, cents(invoice.amount) - (allocation.used.get(invoice.id) || 0)) / 100;
      return { ...timing(customer, inMonth(invoice.due, invoice.due.slice(0, 7))), invoice_id: invoice.id, amount };
    }
    for (const node of map.values()) {
      const kind = node.forecast_source === 'recurring_sales' ? node.sales_kind
        : node.adjustment_for === 'sales:recurring' ? 'recurring'
        : node.adjustment_for === 'sales:non_recurring' ? 'non_recurring' : null;
      if (!['recurring', 'non_recurring'].includes(kind)) continue;
      const dated = [];
      for (let i = 0; i < months.length; i++) {
        const month = months[i], target = future.get(node.id)?.[i] || 0;
        if (!target) continue;
        const start = month === current ? addDays(snapshot.as_of, 1) : month + '-01';
        const fallbackDate = start.slice(0, 7) === month ? inMonth(start, month) : snapshot.as_of;
        let fallback = timing(null, fallbackDate), source = [];
        if (node.forecast_source === 'recurring_sales') {
          if (month === current || kind === 'non_recurring') {
            source = invoices.filter(inv => !inv.forecast_excluded && inv.due?.slice(0, 7) === month &&
              (inv.recurring ? 'recurring' : 'non_recurring') === kind)
              .map(inv => invoicePart(inv, byCustomer.get(inv.contact_id)));
          } else {
            for (const customer of customers) {
              // A specifically dated invoice replaces the average receipt in this month.
              const known = Number.isInteger(customer.payment_days) ? invoices.filter(inv =>
                inv.contact_id === customer.contact_id && !inv.forecast_excluded && inv.due?.slice(0, 7) === month) : [];
              if (known.length) source.push(...known.map(inv => invoicePart(inv, customer)));
              else if (customer.amount > 0)
                source.push({ ...timing(customer, expectedDate(customer, month)), amount: customer.amount });
            }
          }
        } else {
          const override = plan.rules?.[node.adjustment_for]?.overrides?.[month];
          const invoice = allOpen.find(inv => inv.id === override?.invoice_id);
          if (invoice) {
            const date = invoice.due > snapshot.as_of && invoice.due.slice(0, 7) === month
              ? inMonth(invoice.due, month) : fallbackDate;
            fallback = timing(byCustomer.get(invoice.contact_id), date);
          }
        }
        dated.push(...fitReceiptParts(source, target, fallback));
      }
      receiptParts.set(node.id, dated);
    }
    return receiptParts;
  }

  // Ledger details describe the final forecast rows, including group adjustments.
  // These receipt parts never add cash to the forecast a second time.
  function buildReceiptParts(snapshot, plan, map, future, futureMonths, recurring) {
    if (!plan.cash_timing && snapshot.recurring_sales?.external_billing?.customers.some(c => c.payment_bank_id))
      return externalBillingReceiptParts(snapshot, plan, map, future, futureMonths);
    const receiptParts = new Map();
    if (plan.cash_timing && recurring.parts)
      for (const node of map.values()) {
        const kind =
          node.forecast_source === 'recurring_sales'
            ? node.sales_kind
            : node.adjustment_for === 'sales:recurring'
              ? 'recurring'
              : node.adjustment_for === 'sales:non_recurring'
                ? 'non_recurring'
                : null;
        if (!['recurring', 'non_recurring'].includes(kind)) continue;
        const dated = [];
        for (let i = 0; i < futureMonths.length; i++) {
          const month = futureMonths[i],
            target = future.get(node.id)?.[i] || 0;
          if (!target) continue;
          let fallback = timingMath.receipt(month + '-01', month + '-01', plan.cash_timing);
          if (fallback.date.slice(0, 7) !== month)
            fallback = {
              date: timingMath.businessRoll(month + '-01'),
              payout_date: timingMath.businessDays(timingMath.businessRoll(month + '-01'), 2),
            };
          if (fallback.date <= snapshot.as_of)
            fallback = {
              date: timingMath.businessRoll(addDays(snapshot.as_of, 1)),
              payout_date: timingMath.businessDays(timingMath.businessRoll(addDays(snapshot.as_of, 1)), 2),
            };
          const source =
              node.forecast_source === 'recurring_sales'
                ? recurring.parts.filter(
                    (part) => part.sales_kind === kind && part.date.slice(0, 7) === month,
                  )
                : [],
            parts = fitReceiptParts(source, target, fallback),
            grouped = new Map();
          for (const part of parts) {
            const key = part.date + ':' + part.payout_date,
              old = grouped.get(key);
            if (old) {
              old.amount = round(old.amount + part.amount);
              old.invoice_count += part.invoice_id ? 1 : 0;
            } else
              grouped.set(key, {
                date: part.date,
                payout_date: part.payout_date,
                amount: part.amount,
                invoice_count: part.invoice_id ? 1 : 0,
              });
          }
          dated.push(...grouped.values());
        }
        receiptParts.set(node.id, dated);
      }
    return receiptParts;
  }

  /** Existing revenue-share borrowing is paid after settlement, not when Xero
   * marks an invoice paid into its holding account. This changes the repayment
   * basis only: recorded receipts never become new forecast income.
   */
  function capitalCollections(snapshot, plan, map, future, months, parts, node, rule, allocation) {
    const pack = snapshot.direct_debit_settlements, config = pack?.capital;
    if (config?.line_id !== node.id || config.basis !== rule.share.basis ||
        ![config.collection_lag_business_days, config.bank_lag_business_days].every((n) => Number.isInteger(n) && n >= 0 && n <= 10)) return null;
    const bankDate = (payout) => timingMath.businessDays(payout,
      config.collection_lag_business_days + config.bank_lag_business_days);
    const eligible = [], basis = map.get(rule.share.basis), source = [];
    for (const n of map.values())
      if (n.kind === 'line' && ancestors(n, map).some((p) => p.id === basis.id)) source.push(...(parts.get(n.id) || []));
    months.forEach((month, i) => {
      const fallback = timingMath.receipt(month + '-01', month + '-01', plan.cash_timing);
      for (const part of fitReceiptParts(source.filter((p) => p.date.slice(0,7) === month), future.get(basis.id)[i] || 0, fallback))
        if (part.amount > 0) eligible.push({date: bankDate(part.payout_date || timingMath.businessDays(part.date, 2)), amount: part.amount});
    });
    // These daily amounts have already entered Xero cash. Collections initiated
    // by the lender at the captured balance date are covered by share.pending.
    const recorded = new Set();
    for (const charge of pack.charges || []) {
      const payout = timingMath.businessDays(charge.date, 2),
        collection = timingMath.businessDays(payout, config.collection_lag_business_days);
      if (collection <= rule.share.as_of || charge.date > snapshot.as_of) continue;
      let when = bankDate(payout);
      const expected = cents(charge.amount * rule.share.rate / 100);
      if (when <= snapshot.as_of) {
        const match = (node.cash_events || []).findIndex((e,i) => !recorded.has(i) && e.date >= collection && e.date <= snapshot.as_of && cents(-e.amount) === expected);
        if (match >= 0) {recorded.add(match); continue;}
        when = timingMath.businessRoll(addDays(snapshot.as_of, 1));
      }
      eligible.push({date: when, amount: charge.amount});
    }
    // Known non-recurring DDs also incur the lender's deduction. Events and
    // unlinked arbitrary income remain outside the forward repayment assumption.
    const open = new Map((snapshot.recurring_sales?.all_open_invoices || []).map((i) => [i.id, i])), used = new Map();
    if (pack.as_of === snapshot.as_of)
      for (const c of pack.collections || []) {
        const invoice = open.get(c.invoice_id);
        if (!invoice || invoice.recurring || c.date <= snapshot.as_of || !['Submitted','Confirmed','Pending submission'].includes(c.status)) continue;
        const remaining = Math.max(0, cents(invoice.amount) - (allocation.used.get(invoice.id) || 0) - (used.get(invoice.id) || 0)), amount = Math.min(remaining, cents(c.amount));
        used.set(invoice.id, (used.get(invoice.id) || 0) + amount);
        if (amount) eligible.push({date: bankDate(c.payout_date), amount: amount / 100});
      }
    return eligible.filter((p) => p.date > snapshot.as_of && p.amount > 0).sort((a,b) => a.date.localeCompare(b.date));
  }

  function capitalCash(snapshot, node, rule, result, months, eligible) {
    const pending = [], matched = new Set();
    for (const p of rule.share.pending || []) {
      const found = (node.cash_events || []).findIndex((e,i) => !matched.has(i) && e.date >= p.collection && e.date <= dayInMonth(monthAdd(p.collection, 1), Number(p.collection.slice(8,10))) && cents(-e.amount) === cents(p.amount));
      if (found >= 0) matched.add(found);
      else pending.push({date: [timingMath.businessDays(p.collection, 2), timingMath.businessRoll(addDays(snapshot.as_of,1))].sort().at(-1), amount:p.amount});
    }
    const cash = [];
    months.forEach((month,i) => {
      const row = result.schedule[i], fallback = {date: timingMath.businessRoll(addDays(snapshot.as_of,1))};
      for (const [entries, amount] of [[eligible.filter(p=>p.date.slice(0,7)===month).map(p=>({...p,amount:round(p.amount*rule.share.rate/100)})), row.remittance], [pending, row.pending]])
        for (const p of fitReceiptParts(entries, cents(amount), fallback)) cash.push({date:p.date,amount:-p.amount});
    });
    return cash.sort((a,b)=>a.date.localeCompare(b.date));
  }

  return {
    capitalCollections,
    capitalCash,
    buildReceiptParts,
    invoiceDue,
    receiptAllocations,
    recurringSchedule,
    recurringRunRate,
    fitReceiptParts,
    monthlyIncome,
    effectiveIncomeRule,
  };
});
