/** Equal director remuneration with a company-wide dividend cap. Forecast-only:
 * Xero cash/history is immutable. A profit proxy is explicitly distinguished
 * from confirmed distributable accounts; borrowing is never treated as profit.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalDirectorPay = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100,
    index = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
  const monthAdd = (m, n) => {
    const i = index(m) + n;
    return Math.floor(i / 12) + '-' + String((i % 12) + 1).padStart(2, '0');
  };
  const fiscalYear = (month, endMonth) =>
    Number(month.slice(0, 4)) + (Number(month.slice(5, 7)) > endMonth ? 1 : 0);
  const yearEnd = (year, c) =>
    year +
    '-' +
    String(c.year_end_month).padStart(2, '0') +
    '-' +
    String(c.year_end_day).padStart(2, '0');
  const yearStart = (year, c) => monthAdd(yearEnd(year, c).slice(0, 7), -11) + '-01';
  const ids = (owner) => ({
    salary: 'manual:director:' + owner.toLowerCase() + ':paye',
    dividend: 'manual:director:' + owner.toLowerCase() + ':dividend',
    interim: 'manual:director:' + owner.toLowerCase() + ':interim',
  });
  // Director identities come from saved pay rows, never from a company-specific seed.
  function ownerNames(plan) {
    return [
      ...new Set(
        (plan.manuals || [])
          .map((row) => /^manual:director:([^:]+):paye$/.exec(row.id)?.[1])
          .filter(Boolean),
      ),
    ]
      .sort()
      .map((name) => name[0].toUpperCase() + name.slice(1));
  }
  const niId = 'manual:director:employer-ni';
  // A linked lender covenant follows the scenario toggle. The legacy manual
  // switch remains available only for plans without a linked funding model.
  function lockEnabled(plan) {
    const c = plan.director_pay;
    return c.lock_model_id
      ? (plan.financing_models || []).some((m) => m.id === c.lock_model_id && m.enabled)
      : c.lock_enabled;
  }
  function validate(c) {
    if (
      c.lock_model_id !== undefined &&
      (typeof c.lock_model_id !== 'string' ||
        !/^[A-Za-z0-9_-]{1,40}$/.test(c.lock_model_id) ||
        c.lock_model_id.trim() !== c.lock_model_id)
    )
      throw Error('Choose a valid funding model for the dividend lock.');
    if (
      typeof c.enabled !== 'boolean' ||
      typeof c.lock_enabled !== 'boolean' ||
      !/^20\d{2}-\d{2}-\d{2}$/.test(c.start) ||
      !Number.isInteger(c.year_end_month) ||
      c.year_end_month < 1 ||
      c.year_end_month > 12 ||
      (c.year_end_day !== new Date(Date.UTC(2024, c.year_end_month, 0)).getUTCDate() &&
        !(c.year_end_month === 2 && c.year_end_day === 28))
    )
      throw Error('Check the director-pay start and financial year end.');
    for (const [key, min, max] of [
      ['dividend_percent', 0, 100],
      ['employer_ni_rate', 0, 100],
      ['employer_ni_threshold', 0, 1e6],
      ['tax_rate', 0, 100],
      ['tax_losses', 0, 1e9],
      ['annual_depreciation', 0, 1e9],
      ['annual_other_interest', 0, 1e9],
    ])
      if (!Number.isFinite(c[key]) || c[key] < min || c[key] > max)
        throw Error('Check the director-pay ' + key.replaceAll('_', ' ') + '.');
    if (
      !Number.isInteger(c.lock_start_year) ||
      c.lock_start_year < 2000 ||
      c.lock_start_year > 2099 ||
      !Number.isInteger(c.payment_day) ||
      c.payment_day < 1 ||
      c.payment_day > 31 ||
      !Number.isInteger(c.ni_lag) ||
      c.ni_lag < 0 ||
      c.ni_lag > 3
    )
      throw Error('Check the dividend-lock year and payroll dates.');
    if (
      c.opening_reserves !== null &&
      (!Number.isFinite(c.opening_reserves) || Math.abs(c.opening_reserves) > 1e9)
    )
      throw Error('Check the opening distributable-reserves assumption.');
    if (!Array.isArray(c.stages) || !c.stages.length || c.stages.length > 20)
      throw Error('Keep at least one director-pay stage.');
    const dates = new Set();
    for (const s of c.stages) {
      if (
        !/^20\d{2}-(0[1-9]|1[0-2])$/.test(s.month) ||
        dates.has(s.month) ||
        !Number.isFinite(s.target) ||
        !Number.isFinite(s.salary) ||
        s.target < 0 ||
        s.salary < 0 ||
        s.target > 1e7 ||
        s.salary > s.target
      )
        throw Error(
          'Each pay stage needs a unique month and salary no larger than its gross pay target.',
        );
      dates.add(s.month);
    }
    if (
      !c.profit_overrides ||
      typeof c.profit_overrides !== 'object' ||
      Object.entries(c.profit_overrides).some(
        ([y, v]) => !/^20\d{2}$/.test(y) || !Number.isFinite(v) || Math.abs(v) > 1e9,
      )
    )
      throw Error('Check the financial-year profit assumptions.');
  }
  function stage(c, month, ordered = [...c.stages].sort((a, b) => a.month.localeCompare(b.month))) {
    for (let i = ordered.length - 1; i >= 0; i--) if (ordered[i].month <= month) return ordered[i];
    return null;
  }
  function makePlan(snapshot, plan, months, payments) {
    const c = plan.director_pay,
      owners = ownerNames(plan),
      p = {
        ...plan,
        _directorPrepared: true,
        rules: { ...plan.rules },
        groups: [...(plan.groups || [])],
        manuals: [...(plan.manuals || [])],
        director_commitments: (plan.director_commitments || []).map((row) => ({
          ...row,
          funding_mode: 'inside_dividends',
        })),
      };
    const rules = new Map(),
      orderedStages = [...c.stages].sort((a, b) => a.month.localeCompare(b.month)),
      manualIds = new Set(p.manuals.map((row) => row.id)),
      selectedMonths = new Set(months);
    for (const owner of owners)
      for (const id of Object.values(ids(owner)))
        rules.set(id, { ...p.rules[id], overrides: { ...p.rules[id]?.overrides } });
    rules.set(niId, { ...p.rules[niId], overrides: { ...p.rules[niId]?.overrides } });
    for (const month of months) {
      if (month < c.start.slice(0, 7)) continue;
      const s = stage(c, month, orderedStages);
      if (!s) continue;
      const payday =
        month +
        '-' +
        String(
          Math.min(
            c.payment_day,
            new Date(
              Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0),
            ).getUTCDate(),
          ),
        ).padStart(2, '0');
      if (payday <= snapshot.as_of) continue;
      for (const owner of owners) {
        const id = ids(owner);
        for (const key of ['salary', 'dividend', 'interim'])
          if (!manualIds.has(id[key]))
            throw Error('The ' + owner + ' director-pay row is missing.');
        rules.get(id.salary).overrides[month] = {
          amount: -round(s.salary / 12),
          note:
            owner +
            ' gross PAYE salary. Employee tax/NI is within this gross company budget; not added to staff PAYE again.',
        };
        rules.get(id.dividend).overrides[month] = {
          amount: -round(
            payments?.[month] ?? Math.max(0, round(s.target / 12) - round(s.salary / 12)),
          ),
          note:
            owner +
            ' equal dividend allocation. ' +
            (lockEnabled(plan)
              ? c.dividend_percent +
                '% lock and available-reserve limits applied by the Director pay model.'
              : 'Dividend lock disabled for this scenario.'),
        };
        rules.get(id.interim).overrides[month] = {
          amount: 0,
          note: 'Replaced by the Director pay model; no duplicate interim payment.',
        };
      }
      const due = monthAdd(month, c.ni_lag);
      if (selectedMonths.has(due))
        rules.get(niId).overrides[due] = {
          amount: -round(
            (owners.length * Math.max(0, s.salary - c.employer_ni_threshold) * c.employer_ni_rate) /
              100 /
              12,
          ),
          note:
            'Employer NI for equal director salaries; paid ' +
            c.ni_lag +
            ' month(s) after payroll.',
        };
    }
    // Zero the old reserve at the transition; replacement NI is scheduled above.
    if (c.ni_lag && months.includes(c.start.slice(0, 7)))
      rules.get(niId).overrides[c.start.slice(0, 7)] ??= {
        amount: 0,
        note: 'No additional director-NI reserve before the new payroll liability.',
      };
    for (const [id, r] of rules) p.rules[id] = r;
    return p;
  }
  function profitProjection(snapshot, plan, model, months, options = {}) {
    const c = plan.director_pay,
      owners = ownerNames(plan),
      usePayPlan = !options.ebitda || c.enabled !== false,
      basis = snapshot.director_pay_basis || {},
      rows = [],
      own = new Set([...owners.flatMap((o) => Object.values(ids(o))), niId]),
      monthLookup = new Map(model.months.map((m, i) => [m, i]));
    const orderedStages = [...c.stages].sort((a, b) => a.month.localeCompare(b.month));
    const accounts = basis.accounts || {},
      profiles = snapshot.vat?.input_profiles || {},
      config = plan.vat_model || {},
      ancestors = (n) => {
        const out = [];
        while (n) {
          out.push(n);
          n = model.map.get(n.parent);
        }
        return out;
      };
    function inputRatio(path) {
      for (const p of path)
        if (config.input_overrides?.[p.id] !== undefined) {
          const r = config.input_overrides[p.id];
          return r / (100 + r);
        }
      for (const p of path) if (profiles[p.id] !== undefined) return profiles[p.id];
      const r = config.supplier_rate ?? 20;
      return r / (100 + r);
    }
    // Classification, VAT treatment and source series do not change by month.
    const entries = [];
    for (const node of model.map.values()) {
      if (node.kind !== 'line' || (usePayPlan && own.has(node.id)) || node.director_commitment_id)
        continue;
      const path = ancestors(node),
        root = path.at(-1)?.id;
      let mode = 'other',
        factor = 1;
      if (root === 'sales') mode = 'sales';
      else if (basis.dividend_codes?.includes(node.account_code) || /dividend/i.test(node.label))
        mode = 'dividend';
      else if (
        /corporation tax/i.test(accounts[node.account_code]?.name || '') ||
        node.id === config.line_id
      )
        continue;
      else if (['cogs', 'operating'].includes(root)) {
        mode = 'cost';
        factor = 1 - inputRatio(path);
      } else if (
        root === 'people_tax' &&
        node.id !== config.line_id &&
        !/corporation tax|vat/i.test(node.label)
      )
        mode = 'people';
      entries.push({
        mode,
        factor,
        ebitdaAddback:
          options.ebitda &&
          /interest|depreciation|amortis|amortiz/.test(
            (accounts[node.account_code]?.name || node.label || '').toLowerCase(),
          ),
        values: model.values.get(node.id),
        interest: mode === 'other' ? model.schedules?.get(node.id) : null,
        facility:
          mode === 'other' &&
          node.financing_model_id &&
          /interest|facility fees|overdraft fees/i.test(node.label),
      });
    }
    for (const month of months) {
      const i = monthLookup.get(month),
        s = stage(c, month, orderedStages),
        year = fiscalYear(month, c.year_end_month);
      let profit = 0,
        otherDividends = 0,
        knownInterest = 0,
        ebitdaAddbacks = 0;
      for (const entry of entries) {
        const cash = entry.values?.[i] || 0;
        if (entry.ebitdaAddback)
          ebitdaAddbacks -=
            entry.mode === 'sales'
              ? cash / (1 + (config.sales_rate ?? 20) / 100)
              : entry.mode === 'cost'
                ? cash * entry.factor
                : entry.mode === 'people'
                  ? cash
                  : 0;
        if (entry.mode === 'sales') profit += cash / (1 + (config.sales_rate ?? 20) / 100);
        else if (entry.mode === 'dividend') otherDividends += Math.max(0, -cash);
        else if (entry.mode === 'cost') profit += cash * entry.factor;
        else if (entry.mode === 'people') profit += cash;
        else {
          if (entry.interest?.[i]?.interest > 0) knownInterest += entry.interest[i].interest;
          if (entry.facility) knownInterest += Math.max(0, -cash);
        }
      }
      const salary = usePayPlan && month >= c.start.slice(0, 7) && s ? round(s.salary / 12) : 0,
        ni =
          usePayPlan && month >= c.start.slice(0, 7) && s
            ? round(
                (Math.max(0, s.salary - c.employer_ni_threshold) * c.employer_ni_rate) / 100 / 12,
              )
            : 0;
      const beforePay = round(
        profit - knownInterest - (c.annual_depreciation + c.annual_other_interest) / 12,
      );
      rows.push({
        month,
        year,
        ...(options.ebitda
          ? { ebitda: round(profit + ebitdaAddbacks - owners.length * (salary + ni)) }
          : {}),
        before_pay: beforePay,
        salary_each: salary,
        ni_each: ni,
        profit_before_tax: round(beforePay - owners.length * (salary + ni)),
        other_dividends: round(otherDividends),
        desired_each: s ? round(Math.max(0, round(s.target / 12) - round(s.salary / 12))) : 0,
        target_each: s ? round(s.target / 12) : 0,
      });
    }
    const years = [];
    let losses = c.tax_losses;
    for (const year of [...new Set(rows.map((r) => r.year))].sort()) {
      const list = rows.filter((r) => r.year === year),
        historical = basis.reports?.[year],
        actual = historical?.through < months[0] + '-01' ? historical : null,
        prePay = Object.hasOwn(c.profit_overrides, String(year))
          ? c.profit_overrides[year]
          : round(
              (actual?.profit_before_tax || 0) + list.reduce((sum, r) => sum + r.before_pay, 0),
            ),
        payCost = round(
          list.reduce((sum, r) => sum + owners.length * (r.salary_each + r.ni_each), 0),
        ),
        profit = round(prePay - payCost),
        usedLoss = Math.min(losses, Math.max(0, profit)),
        tax = round((Math.max(0, profit - usedLoss) * c.tax_rate) / 100),
        afterTax = round(profit - tax);
      losses = round(Math.max(0, losses - usedLoss) + (profit < 0 ? -profit : 0));
      const totalProxy = list.reduce((sum, r) => sum + r.before_pay, 0),
        override = Object.hasOwn(c.profit_overrides, String(year)),
        extra = override
          ? (prePay - (actual?.profit_before_tax || 0) - totalProxy) / list.length
          : 0,
        taxRemaining = Math.max(0, tax - (actual?.corporation_tax || 0)),
        positive = list.reduce((sum, r) => sum + Math.max(0, r.profit_before_tax + extra), 0);
      for (const r of list) {
        r.profit_before_tax = round(r.profit_before_tax + extra);
        if (options.ebitda) r.ebitda = round(r.ebitda + extra);
        r.profit_after_tax = round(
          r.profit_before_tax -
            (positive > 0
              ? (taxRemaining * Math.max(0, r.profit_before_tax)) / positive
              : taxRemaining / list.length),
        );
      }
      years.push({
        year,
        start: yearStart(year, c),
        end: yearEnd(year, c),
        profit_before_pay: prePay,
        pay_cost: payCost,
        profit_before_tax: profit,
        tax,
        losses_used: usedLoss,
        profit_after_tax: afterTax,
        cap: round((Math.max(0, afterTax) * c.dividend_percent) / 100),
        historical_dividends: Math.max(0, basis.historical_dividends?.[year] || 0),
        override,
        actual_through: actual?.through || null,
      });
    }
    return { rows, years };
  }
  // Resolve the owner allocations against the company-wide profit and cash constraints.
  function allocate(snapshot, plan, model, months, paymentCaps = {}) {
    const c = plan.director_pay,
      applyLock = lockEnabled(plan),
      owners = ownerNames(plan),
      basis = snapshot.director_pay_basis || {},
      profit = profitProjection(snapshot, plan, model, months),
      payments = {},
      years = new Map(
        profit.years.map((y) => [
          y.year,
          { ...y, paid: y.historical_dividends, requested: 0, dividends: 0, shortfall: 0 },
        ]),
      );
    let reserves = c.opening_reserves ?? basis.reserves?.available ?? 0;
    const opening = reserves;
    for (const r of profit.rows) {
      const y = years.get(r.year),
        active = r.month >= c.start.slice(0, 7),
        locked = applyLock && r.year >= c.lock_start_year;
      reserves = round(reserves + r.profit_after_tax - r.other_dividends);
      y.paid = round(y.paid + r.other_dividends);
      const capLeft = locked ? Math.max(0, y.cap - y.paid) : Infinity,
        desired = active ? r.desired_each * owners.length : 0;
      // The statutory available-reserves gate remains in place even when testing
      // a scenario without the lender's percentage covenant.
      const feedbackLimit =
        paymentCaps[r.month] === undefined ? Infinity : round(paymentCaps[r.month] * owners.length);
      const permitted = Math.max(0, Math.min(desired, capLeft, reserves, feedbackLimit));
      const each = Math.floor(((permitted + 1e-8) * 100) / owners.length) / 100;
      const dividend = round(each * owners.length);
      reserves = round(reserves - dividend);
      if (active) payments[r.month] = each;
      Object.assign(r, {
        locked,
        dividend_each: each,
        total_dividends: dividend,
        shortfall_each: active ? round(Math.max(0, r.desired_each - each)) : 0,
        gross_each: round(r.salary_each + each),
        closing_reserves: reserves,
        cap_remaining: locked ? round(Math.max(0, y.cap - y.paid - dividend)) : null,
      });
      y.paid = round(y.paid + dividend);
      y.dividends = round(y.dividends + dividend);
      y.requested = round(y.requested + desired);
      y.shortfall = round(y.shortfall + Math.max(0, desired - dividend));
    }
    return {
      config: c,
      rows: profit.rows,
      years: [...years.values()],
      payments,
      opening_reserves: opening,
      reserves_source: c.opening_reserves === null ? basis.reserves?.date || null : 'Override',
      basis_available: !!basis.reserves,
      profit_basis:
        'Estimated ex-VAT trading cash less payroll, known financing interest and non-cash assumptions; cap applies to annual post-tax profit. Capital, loan advances/principal and dividends are excluded. The estimate is not signed distributable accounts.',
    };
  }
  // Apply the director-pay plan through the common forecast engine so its cash effect is included in the same model.
  function forecast(snapshot, plan, view, run) {
    const c = plan.director_pay;
    validate(c);
    const current = snapshot.as_of.slice(0, 7),
      end = (plan.financing_models || [])
        .filter((m) => m.enabled && m.type === 'sales_advance' && m.strategy === 'buffer')
        .reduce(
          (last, m) => {
            const cover = monthAdd(m.drawdown, m.cover_months - 1);
            return cover > last ? cover : last;
          },
          monthAdd(view.start || current, (view.horizon || plan.horizon || 12) - 1),
        ),
      lastYear = fiscalYear(end, c.year_end_month),
      final = yearEnd(lastYear, c).slice(0, 7),
      count = Math.max(12, index(final) - index(current) + 1),
      months = Array.from({ length: count }, (_, i) => monthAdd(current, i));
    let payments = null,
      info,
      result,
      prepared,
      stable = false;
    const paymentCaps = {},
      seen = new Map(),
      history = [];
    const cashSensitive = (plan.financing_models || []).some(
      (c) =>
        c.enabled &&
        (c.type === 'overdraft' ||
          (['revolving', 'sales_advance'].includes(c.type) && c.strategy === 'buffer')),
    );
    for (let pass = 0; pass < 24; pass++) {
      prepared = makePlan(snapshot, plan, months, payments);
      result = run(snapshot, prepared, { start: current, horizon: count });
      info = allocate(snapshot, plan, result, months, paymentCaps);
      // Term-loan interest cannot change when dividends change. Only as-used
      // borrowing and automatic facilities require the convergence loop.
      if (!cashSensitive) {
        prepared = makePlan(snapshot, plan, months, info.payments);
        stable = true;
        break;
      }
      const signature = JSON.stringify(info.payments);
      if (signature === JSON.stringify(payments)) {
        stable = true;
        break;
      }
      if (seen.has(signature)) {
        // Chunked borrowing can alternate between two valid allocations: more
        // dividends trigger a draw, whose interest then permits fewer dividends.
        // Keep the lower per-month allocation across that cycle, then recalculate
        // profit, reserves and borrowing together. Caps are local to this solve;
        // saved pay targets and funding assumptions remain untouched.
        const cycle = history.slice(seen.get(signature));
        for (const month of months) {
          const amounts = cycle.map((p) => p[month]).filter((n) => n !== undefined);
          if (amounts.length && Math.min(...amounts) !== Math.max(...amounts))
            paymentCaps[month] = Math.min(paymentCaps[month] ?? Infinity, ...amounts);
        }
        seen.clear();
        history.length = 0;
      } else {
        seen.set(signature, history.length);
        history.push(info.payments);
      }
      payments = info.payments;
    }
    if (!stable)
      throw Error(
        'Director dividends and borrowing interest did not settle. Review the profit assumptions.',
      );
    const out = run(snapshot, prepared, view);
    if (Object.keys(paymentCaps).length)
      info.cash_feedback = {
        payment_caps: paymentCaps,
        note: 'Some dividends use a conservative ceiling because higher dividends would trigger extra borrowing and reduce the available profit. The dividend lock and reserves limits still apply.',
      };
    out.directorPayInfo = info;
    return out;
  }
  return {
    validate,
    lockEnabled,
    stage,
    ids,
    fiscalYear,
    yearStart,
    yearEnd,
    profitProjection,
    allocate,
    forecast,
  };
});
