/** V1 growth equity: one raise, existing growth costs, no debt service or returns.
 * Growth allocation is metadata; every pound received remains part of bank cash.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalEquity = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const index = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1,
    cents = (n) => Math.round(n * 100),
    add = (m, n) => {
      const i = index(m) + n;
      return Math.floor(i / 12) + '-' + String((i % 12) + 1).padStart(2, '0');
    };
  function validate(c) {
    if (
      c.type !== 'equity' ||
      !Number.isFinite(c.amount) ||
      c.amount <= 0 ||
      c.amount > 1e9 ||
      !/^20\d{2}-(0[1-9]|1[0-2])-\d{2}$/.test(c.drawdown) ||
      new Date(c.drawdown + 'T12:00:00Z').toISOString().slice(0, 10) !== c.drawdown ||
      !/^20\d{2}-(0[1-9]|1[0-2])$/.test(c.growth_start) ||
      c.growth_start < c.drawdown.slice(0, 7) ||
      !Number.isFinite(c.cash_buffer) ||
      c.cash_buffer < 0 ||
      c.cash_buffer > 1e9
    )
      throw Error('Check the equity amount, completion date, growth start and cash buffer.');
    if (
      c.ownership_percent !== null &&
      (!Number.isFinite(c.ownership_percent) || c.ownership_percent < 0.01 || c.ownership_percent > 99.99)
    )
      throw Error('Enter an investor ownership percentage between 0 and 100, or leave it unagreed.');
    if (
      !Array.isArray(c.growth_rows) ||
      c.growth_rows.length > 100 ||
      new Set(c.growth_rows).size !== c.growth_rows.length ||
      c.growth_rows.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9:._-]{1,100}$/.test(id))
    )
      throw Error('Choose distinct existing growth-cost rows.');
  }
  function eligible(model) {
    return [...model.map.values()].filter((n) => {
      if (n.kind !== 'line') return false;
      let root = n;
      while (root.parent) root = model.map.get(root.parent);
      return ['cogs', 'capex'].includes(root.id) && model.forecastValues.get(n.id)?.some((v) => v < 0);
    });
  }
  function valuation(c) {
    const post = c.ownership_percent === null ? null : c.amount / (c.ownership_percent / 100);
    return {
      post_money: post,
      pre_money: post === null ? null : post - c.amount,
      existing_holders_percent: c.ownership_percent === null ? null : 100 - c.ownership_percent,
    };
  }
  // Return the scenario through the normal forecast engine with the proposed equity funding applied.
  function forecast(snapshot, plan, view, run) {
    const configs = plan.financing_models.filter((c) => c.type === 'equity');
    configs.forEach(validate);
    const active = configs.filter((c) => c.enabled);
    if (active.length > 1) throw Error('V1 supports one enabled equity raise at a time.');
    const current = snapshot.as_of.slice(0, 7),
      end = configs.reduce(
        (m, c) => {
          const stop = add(c.growth_start, 23);
          return stop > m ? stop : m;
        },
        add(view.start || current, (view.horizon || plan.horizon || 12) - 1),
      ),
      count = Math.max(plan.horizon || 12, index(end) - index(current) + 1);
    const base = {
      ...plan,
      financing_models: plan.financing_models.filter((c) => c.type !== 'equity'),
      rules: { ...plan.rules },
      groups: [...(plan.groups || [])],
      manuals: [...(plan.manuals || [])],
    };
    if (!active.length) {
      const out = run(snapshot, base, view),
        lookup = new Map((out.financingModels || []).map((i) => [i.id, i]));
      for (const config of configs)
        lookup.set(config.id, {
          id: config.id,
          config,
          effective: false,
          error: null,
          settlements: [],
          schedule: [],
          principal: 0,
          payment: 0,
          total_interest: 0,
          total_payment: 0,
          total_fees: 0,
          ...valuation(config),
        });
      out.financingModels = plan.financing_models.map((c) => lookup.get(c.id));
      return out;
    }
    const baseline = run(snapshot, base, { start: current, horizon: count }),
      allowed = new Set(eligible(baseline).map((n) => n.id)),
      infos = [];
    for (const c of configs) {
      const info = {
          id: c.id,
          config: c,
          effective: false,
          error: null,
          settlements: [],
          schedule: [],
          principal: 0,
          payment: 0,
          total_interest: 0,
          total_payment: 0,
          total_fees: 0,
          ...valuation(c),
        },
        release = {},
        balances = {};
      let remaining = 0,
        spent = 0;
      if (c.drawdown <= snapshot.as_of)
        info.error =
          'Completion must follow the latest Xero cash position; received funds must be reconciled before modelling them again.';
      for (const id of c.growth_rows)
        if (!allowed.has(id) && baseline.map.has(id))
          info.error =
            'Only future Cost of sales or Capital expenditure leaf rows can receive growth equity.';
      if (!info.error) {
        for (const [i, month] of baseline.months.entries()) {
          if (month === c.drawdown.slice(0, 7)) remaining = cents(c.amount);
          const budget =
            month >= c.growth_start && month < add(c.growth_start, 24)
              ? c.growth_rows
                  .filter((id) => allowed.has(id))
                  .reduce((sum, id) => sum + Math.max(0, cents(-baseline.forecastValues.get(id)[i])), 0)
              : 0;
          const use = Math.min(remaining, budget);
          remaining -= use;
          spent += use;
          release[month] = use / 100;
          balances[month] = remaining / 100;
        }
      }
      Object.assign(info, {
        unallocated_by_month: balances,
        releases: release,
        total_growth_funded: spent / 100,
        unspent: remaining / 100,
        missing_rows: c.growth_rows.filter((id) => !baseline.map.has(id)),
      });
      if (c.enabled && !info.error) {
        const group = 'scenario:' + c.id;
        if (baseline.map.has(group)) throw Error('Equity model row conflicts with an existing item.');
        base.groups.push({
          id: group,
          parent: 'financing',
          label: c.name + ' · growth equity',
          financing_model_id: c.id,
        });
        const rows = [
          [
            'receipt',
            'New equity received',
            { frequency: 'one_off', base: c.amount, sign: 1, anchor: c.drawdown, growth: 0 },
          ],
        ];
        for (const [suffix, label, rule] of rows) {
          const id = group + ':' + suffix;
          base.manuals.push({ id, parent: group, label, financing_model_id: c.id });
          base.rules[id] = rule;
        }
        info.effective = true;
        info.drawdown_id = group + ':receipt';
        info.group_id = group;
      }
      infos.push(info);
    }
    const out = run(snapshot, base, view),
      lookup = new Map((out.financingModels || []).map((i) => [i.id, i]));
    for (const info of infos) lookup.set(info.id, info);
    out.financingModels = plan.financing_models.map((c) => lookup.get(c.id));
    const selected = infos.find((i) => i.effective);
    if (selected) {
      const unallocated_growth = out.months.map((m) => selected.unallocated_by_month[m] || 0);
      out.equityInfo = {
        id: selected.id,
        unallocated_growth,
        bank_cash: out.closing,
        minimum_buffer: selected.config.cash_buffer,
        growth_funded: selected.total_growth_funded,
      };
    }
    return out;
  }
  return { validate, valuation, eligible, forecast };
});
