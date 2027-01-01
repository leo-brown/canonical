/** Manage group hierarchy, inherited forecast rules and aggregation order. */
(function (root, factory) {
  'use strict';
  const common = typeof module === 'object' && module.exports;
  const cashAllocation = common
    ? require('./actual-cash-allocation.js')
    : root.CanonicalActualCashAllocation;
  const schedules = common ? require('./forecast-schedules.js') : root.CanonicalForecastSchedules;
  const api = factory(cashAllocation, schedules);
  if (common) module.exports = api;
  else root.CanonicalForecastHierarchy = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (cashAllocation, schedules) {
  'use strict';
  // Build an isolated working hierarchy. Source histories are retained until an
  // evidence-backed allocation explicitly copies and redistributes their cash.
  function hierarchy(snapshot, plan) {
    const map = new Map();
    for (const entry of snapshot.nodes || []) map.set(entry.id, { ...entry });
    for (const entry of plan.groups || []) {
      if (map.has(entry.id)) throw Error('A custom group ID conflicts with an existing row.');
      map.set(entry.id, { ...entry, kind: 'group' });
    }
    for (const entry of plan.manuals || []) {
      if (map.has(entry.id)) throw Error('A forecast item ID conflicts with an existing row.');
      map.set(entry.id, {
        ...entry,
        kind: 'line',
        history: {},
        suggestion: {
          frequency: 'one_off',
          base: 0,
          sign: -1,
          anchor: snapshot.as_of,
          growth: 0,
          growth_period: 'annual',
        },
      });
    }
    for (const entry of map.values()) {
      const seen = new Set([entry.id]);
      let parent = entry.parent;
      while (parent) {
        const p = map.get(parent);
        if (!p || p.kind !== 'group' || seen.has(parent))
          throw Error('A forecast group is missing or contains a loop.');
        seen.add(parent);
        parent = p.parent;
      }
    }
    // Keep stock and its matched bills together without changing Xero row IDs.
    // Moving within the same cashflow category preserves historical cash totals.
    for (const config of plan.stock_models || [])
      if (config.parent_id) {
        const node = map.get(config.row_id),
          parent = map.get(config.parent_id);
        if (
          !node ||
          node.kind !== 'line' ||
          !parent ||
          parent.kind !== 'group' ||
          ancestors(node, map)[0].id !== ancestors(parent, map)[0].id
        )
          throw Error('Choose a stock group in the same cashflow category.');
        map.set(node.id, { ...node, parent: parent.id, stock_source_parent: node.parent });
      }
    cashAllocation.vehicleHistory(map, plan, snapshot.as_of, { ancestors });
    cashAllocation.agreementHistory(map, plan, snapshot.as_of, {
      ancestors, ruleFor, scheduled: schedules.scheduled,
    }, snapshot.agreement_history_allocations || []);
    return map;
  }

  function ancestors(node, map) {
    const result = [];
    let entry = node;
    while (entry) {
      result.push(entry);
      entry = map.get(entry.parent);
    }
    return result.reverse();
  }

  // Presentation overrides do not participate in financial rule inheritance.
  function presentation(node, plan, fallback = node.label) {
    const own = plan.rules?.[node.id] || {},
      name = typeof own.name === 'string' ? own.name.trim() : '';
    return {
      name: name || fallback,
      subtitle: name && name !== node.label ? node.label : '',
      note: own.note || '',
    };
  }

  // Only these group fields inherit; amounts, dates and loan terms belong to leaves.
  function ruleFor(node, map, plan, asOf) {
    const rule = {
      frequency: 'review',
      base: 0,
      sign: -1,
      anchor: asOf,
      growth: 0,
      growth_period: 'annual',
      ...node.suggestion,
      ...node.forecast_baseline,
    };
    let inherited = null;
    for (const parent of ancestors(node, map)) {
      const own = (plan.rules || {})[parent.id];
      if (!own) continue;
      const fields =
        parent.kind === 'group'
          ? ['frequency', 'growth', 'growth_period', 'connection_cost_eligible']
          : [
              'frequency',
              'base',
              'sign',
              'anchor',
              'growth',
              'growth_period',
              'increment',
              'growth_anchor',
              'end',
              'loan',
              'share',
              'overrides',
              'reductions',
              'uplifts',
              'note',
              'model_principal_payments',
              'connection_cost_eligible',
              'final_bill',
            ];
      for (const key of fields)
        if (own[key] !== undefined && own[key] !== null) rule[key] = own[key];
      if (parent.id !== node.id) inherited = parent.label;
    }
    if (node.mortgage_id) for (const field of ['frequency','base','sign','anchor','loan']) rule[field] = node.suggestion[field];
    rule.inherited = inherited;
    rule.confirmed = Object.prototype.hasOwnProperty.call(plan.rules || {}, node.id);
    rule.suggestion_changed = !!node.forecast_baseline && !rule.confirmed &&
      ['frequency', 'base', 'sign'].some((key) => node.forecast_baseline[key] !== node.suggestion?.[key]);
    return rule;
  }

  // Only hierarchy structure is cached, never cash values. The same working
  // Map is summed repeatedly during one forecast; model stages can add rows.
  const topologyCache = new WeakMap();
  // Cache the child-first ordering only while the model hierarchy entries still match.
  function groupTopology(map) {
    const saved = topologyCache.get(map);
    if (saved && saved.entries.length === map.size) {
      let i = 0,
        unchanged = true;
      for (const [key, entry] of map) {
        const old = saved.entries[i++];
        if (
          old.key !== key ||
          old.id !== entry.id ||
          old.parent !== entry.parent ||
          old.kind !== entry.kind
        ) {
          unchanged = false;
          break;
        }
      }
      if (unchanged) return saved;
    }
    const entries = [],
      children = new Map(),
      groups = [];
    for (const [key, entry] of map) {
      entries.push({ key, id: entry.id, parent: entry.parent, kind: entry.kind });
      if (!children.has(entry.parent)) children.set(entry.parent, []);
      children.get(entry.parent).push(entry.id);
      if (entry.kind === 'group')
        groups.push({ id: entry.id, depth: ancestors(entry, map).length });
    }
    groups.sort((a, b) => b.depth - a.depth);
    const topology = { entries, children, groups };
    topologyCache.set(map, topology);
    return topology;
  }
  function sumGroups(map, values) {
    const { children, groups } = groupTopology(map);
    // Keep child order and arithmetic order identical to the financial pipeline.
    for (const group of groups) {
      const sum = values.get(group.id);
      sum.fill(0);
      for (const id of children.get(group.id) || []) {
        const series = values.get(id);
        for (let i = 0; i < series.length; i++) if (i in series) sum[i] += series[i];
      }
    }
  }

  return { hierarchy, ancestors, presentation, ruleFor, sumGroups };
});
