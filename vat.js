/** Compute forecast VAT from the existing rules, tax periods and payment timing. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalVAT = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const defaults = {
      enabled: true,
      line_id: 'item:8d493f88ba20cf7c7561',
      sales_rate: 20,
      supplier_rate: 20,
      frequency: 'monthly',
      lag: 2,
      payment_day: 11,
      quarter_end: 3,
      input_overrides: {},
    },
    cents = (n) => Math.round(n * 100);
  // Calculate VAT movements from the eligible sales and expense projections for the configured periods.
  function apply(snapshot, plan, map, future, actual, months, R) {
    if (!snapshot.vat || !plan.vat_model?.enabled) return null;
    const config = { ...defaults, ...plan.vat_model },
      id = config.line_id;
    if (!map.has(id)) return null;
    const current = snapshot.as_of.slice(0, 7),
      tax = new Map(
        Object.entries(snapshot.vat.monthly || {}).map(([m, v]) => [
          m,
          { output: cents(v.output), input: cents(v.input), basis: 'Xero documents' },
        ]),
      ),
      ratio = (rate) => rate / (100 + rate),
      profiles = snapshot.vat.input_profiles || {};
    function inputRatio(node) {
      if (node.known_bill) return 0; // Issued invoice VAT is already in Xero's document periods.
      const path = R.ancestors(node, map).reverse();
      for (const n of path)
        if (config.input_overrides?.[n.id] !== undefined)
          return ratio(config.input_overrides[n.id]);
      if (!path.some((n) => ['cogs', 'operating', 'capex'].includes(n.id))) return 0;
      for (const n of path) if (profiles[n.id] !== undefined) return profiles[n.id];
      return ratio(config.supplier_rate);
    }
    const futureCredits = new Map();
    for (const adjustment of R.billsInfo?.vatAdjustments || []) {
      if (adjustment.future_document)
        futureCredits.set(
          adjustment.period,
          (futureCredits.get(adjustment.period) || 0) + cents(adjustment.input),
        );
      else if (tax.has(adjustment.period))
        tax.get(adjustment.period).input += cents(adjustment.input);
    }
    // Tax treatment is constant within this forecast; resolve it once per row.
    const eligible = [...map.values()]
      .filter((n) => n.kind === 'line' && n.id !== id)
      .map((node) => ({
        ratio: inputRatio(node),
        future: future.get(node.id),
        actual: actual.get(node.id),
      }))
      .filter((entry) => entry.ratio !== 0);
    // These series and issued-document amounts are fixed for this invocation.
    // Resolve them once, rather than scanning bills and maps for every month.
    const issuedTax = new Map();
    for (const bill of snapshot.bills?.bills || [])
      if (bill.date > snapshot.as_of) {
        const month = bill.date.slice(0, 7);
        issuedTax.set(month, (issuedTax.get(month) ?? 0) + cents(bill.tax));
      }
    for (let i = 0; i < months.length; i++) {
      const m = months[i],
        sales =
          (future.get('sales')?.[i] || 0) + (m === current ? actual.get('sales')?.[i] || 0 : 0);
      let input = 0;
      for (const entry of eligible) {
        const amount = (entry.future?.[i] || 0) + (m === current ? entry.actual?.[i] || 0 : 0);
        input += Math.round(-amount * entry.ratio);
      }
      const knownBills = (issuedTax.get(m) ?? 0) + (futureCredits.get(m) || 0);
      const output = Math.round(sales * ratio(config.sales_rate)),
        known = tax.get(m) || { output: 0, input: 0 };
      // Current-month issued invoices can already be included in forecast cash collections.
      // Use the greater whole-month budget or known issued VAT, rather than add both twice.
      tax.set(m, {
        output: m === current ? Math.max(known.output, output) : output,
        input: m === current ? Math.max(known.input, input) + knownBills : input + knownBills,
        basis:
          m === current
            ? 'Xero documents / remaining-month budget'
            : 'Forecast gross income and eligible costs',
      });
    }
    const payments = months.map(() => 0),
      details = [];
    for (const [period, t] of [...tax].sort(([a], [b]) => a.localeCompare(b))) {
      let end = period;
      if (config.frequency === 'quarterly')
        while ((Number(end.slice(5, 7)) - config.quarter_end + 12) % 3 !== 0)
          end = R.monthAdd(end, 1);
      const dueMonth = R.monthAdd(end, config.lag),
        due = R.dayInMonth(dueMonth, config.payment_day),
        i = months.indexOf(dueMonth);
      if (i < 0 || due <= snapshot.as_of) continue;
      const amount = t.output - t.input;
      payments[i] -= amount;
      details.push({
        period,
        due,
        output: t.output / 100,
        input: t.input / 100,
        net: amount / 100,
        basis: t.basis,
      });
    }
    future.set(id, payments);
    return {
      config,
      details,
      monthly: [...tax].map(([month, t]) => ({
        month,
        output: t.output / 100,
        input: t.input / 100,
        net: (t.output - t.input) / 100,
        basis: t.basis,
      })),
    };
  }
  return { defaults, apply };
});
