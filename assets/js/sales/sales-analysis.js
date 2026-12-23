/** Read-only sales projections for the business analysis display. */
(function (root, factory) {
  'use strict';
  const node = typeof module === 'object' && module.exports,
    api = factory(node ? require('../forecast/rules.js') : root.CashflowRules);
  if (node) module.exports = api;
  else root.CanonicalSalesAnalysis = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (R) {
  'use strict';
  // Derive the sales analysis from the current plan and forecast for the selected months.
  function project(snapshot, plan, model) {
    const current = snapshot.as_of.slice(0, 7),
      m = plan.sales_model || {},
      history = snapshot.plexus?.synced_at ? snapshot.plexus.history || [] : m.history || [],
      factor = snapshot.plexus?.synced_at || !m.history_includes_vat ? 1 + (m.vat_rate ?? 20) / 100 : 1;
    const observed = new Map(history.map((row) => [row.month, row]));
    let clean;
    if (!m.enabled) {
      // Specific cash collection uplifts/deferrals do not create recurring revenue.
      const income = plan.rules?.['sales:recurring'] || {},
        overrides = Object.fromEntries(
          Object.entries(income.overrides || {})
            .filter(([, value]) => value.skip_growth)
            .map(([month]) => [month, { skip_growth: true }]),
        );
      clean = R.forecast(
        snapshot,
        {
          ...plan,
          cash_timing: undefined,
          financing_models: [],
          vat_model: { ...plan.vat_model, enabled: false },
          rules: { ...plan.rules, 'sales:recurring': { ...income, overrides } },
        },
        { start: model.months[0], horizon: model.months.length },
      );
    }
    const rows = model.months.map((month, i) => {
      if (month < current) {
        const row = observed.get(month);
        return {
          month,
          mrr: row && Number.isFinite(row.total) ? R.round(row.total * factor) : null,
          new_sales: row && Number.isFinite(row.growth) ? R.round(row.growth * factor) : null,
          churn: row ? R.round(row.churn * factor) : null,
          net: row ? R.round(row.net * factor) : null,
          source: 'Observed invoice movements',
        };
      }
      const index = model.futureMonths.indexOf(month),
        stat = model.productProjection?.months[index];
      if (m.enabled && stat) {
        const pipeline =
          snapshot.plexus?.synced_at && m.pipeline_mode !== 'assumptions' && stat.mrr_service_period > current
            ? (snapshot.plexus.months || []).find((r) => r.month === stat.mrr_service_period)
            : null;
        const known_churn = R.round(
          Math.max(stat.known_ends || 0, (pipeline?.lost_mrc_net || 0) * (1 + (m.vat_rate ?? 20) / 100)),
        );
        return {
          month,
          mrr: stat.recurring,
          new_sales: stat.started ? stat.new_recurring : null,
          churn: stat.effective_churn,
          known_churn,
          net: stat.net,
          tariff_change: stat.tariff_change || 0,
          opening_connections: stat.churn_opening_connections ?? stat.opening_connections,
          closing_connections: stat.closing_connections,
          lost_connections: stat.churn_lost_connections ?? stat.lost_connections,
          churn_rate: stat.churn_rate,
          source: 'Modelled',
          rule: stat.growth_rule?.name || m.name,
        };
      }
      return {
        month,
        mrr:
          month === current
            ? (plan.rules?.['sales:recurring']?.base ?? R.recurringRunRate(snapshot))
            : (clean.values.get('sales:recurring')?.[i] ?? 0),
        new_sales: null,
        churn: null,
        net: null,
        source: 'Fixed net growth',
      };
    });
    return {
      months: model.months,
      rows,
      mrr: rows.map((row) => row.mrr),
      new_sales: rows.map((row) => row.new_sales),
      churn: rows.map((row) => row.churn),
      rules: (m.growth_rules || []).filter(
        (rule) => rule.enabled && model.months.includes(rule.start.slice(0, 7)),
      ),
    };
  }
  return { project };
});
