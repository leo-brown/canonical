/** Saved forecast outputs are compared directly, without recalculating old data with new code. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalForecastHistory = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b),
    round = (n) => Math.round(n * 100) / 100;
  // Capture totals and stable row identifiers together with their actual-plus-forecast and forecast-only values.
  function report(model, debt, plan) {
    return {
      months: model.months,
      opening: model.opening,
      closing: model.closing,
      net: model.net,
      total_loans: debt?.values || model.months.map(() => null),
      rows: [...model.map.values()].map((n) => ({
        id: n.id,
        label: plan.rules?.[n.id]?.name?.trim() || n.label || n.id,
        parent: n.parent || null,
        kind: n.kind,
        values: model.values.get(n.id),
        forecast: model.forecastValues.get(n.id),
      })),
    };
  }
  function changes(before, after) {
    const out = [],
      labels = new Map(
        [...(before.report?.rows || []), ...(after.report?.rows || [])].map((r) => [r.id, r.label]),
      );
    function walk(a, b, path, label) {
      if (same(a, b)) return;
      if (
        a &&
        b &&
        typeof a === 'object' &&
        typeof b === 'object' &&
        !Array.isArray(a) &&
        !Array.isArray(b)
      ) {
        for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
          walk(a[key], b[key], path ? path + '.' + key : key, label);
        return;
      }
      out.push({ label, field: path, before: a, after: b });
    }
    for (const id of new Set([
      ...Object.keys(before.plan.rules || {}),
      ...Object.keys(after.plan.rules || {}),
    ]))
      walk(before.plan.rules?.[id], after.plan.rules?.[id], '', labels.get(id) || id);
    for (const key of new Set([...Object.keys(before.plan), ...Object.keys(after.plan)]))
      if (!['rules', 'revision', 'updated_at', 'schema_version', 'horizon'].includes(key))
        walk(before.plan[key], after.plan[key], key, key.replaceAll('_', ' '));
    return out;
  }
  function diff(before, after) {
    const a = before.report,
      b = after.report;
    if (!a || !b) throw Error('Choose two snapshots with calculated forecasts.');
    const ai = new Map(a.months.map((m, i) => [m, i])),
      bi = new Map(b.months.map((m, i) => [m, i])),
      months = b.months.filter((m) => ai.has(m));
    const low = Math.min(...b.closing),
      target = b.months[b.closing.indexOf(low)],
      ar = new Map(a.rows.map((r) => [r.id, r])),
      br = new Map(b.rows.map((r) => [r.id, r]));
    const rows = months.map((month) => ({
      month,
      before: a.closing[ai.get(month)],
      after: b.closing[bi.get(month)],
      change: round(b.closing[bi.get(month)] - a.closing[ai.get(month)]),
    }));
    const sum = (r, index, series) => (r ? index.reduce((s, i) => s + r[series][i], 0) : 0),
      common = months.filter((m) => m <= target),
      aix = common.map((m) => ai.get(m)),
      bix = common.map((m) => bi.get(m));
    const label = (id) => {
      const row = br.get(id) || ar.get(id),
        parent = br.get(row.parent) || ar.get(row.parent);
      return id.startsWith('adjustment:')
        ? (parent?.label || row.label) + ' · planned adjustments'
        : row.label;
    };
    const contributions = [...new Set([...ar.keys(), ...br.keys()])]
      .filter((id) => (br.get(id) || ar.get(id)).kind === 'line')
      .map((id) => ({
        id,
        label: label(id),
        change: round(sum(br.get(id), bix, 'forecast') - sum(ar.get(id), aix, 'forecast')),
      }))
      .filter((r) => Math.abs(r.change) >= 0.005)
      .sort((a, b) => a.change - b.change);
    const point = rows.find((r) => r.month === target),
      cashChange = round(after.summary.cash - before.summary.cash),
      forecastChange = round(contributions.reduce((s, r) => s + r.change, 0)),
      firstCashMonth = [before.summary.as_of, after.summary.as_of].filter(Boolean).sort()[0]?.slice(0, 7),
      covered = !!point && !!firstCashMonth && common.includes(firstCashMonth) && common[0] <= firstCashMonth;
    const bridge = {
      cashChange,
      forecastChange,
      explainedChange: round(cashChange + forecastChange),
      residual: point ? round(point.change - cashChange - forecastChange) : null,
      complete: covered,
    };
    return {
      rows,
      target,
      point,
      contributions,
      changes: changes(before, after),
      cashChange,
      bridge,
      sameView: same(a.months, b.months),
      sameAsOf: before.summary.as_of === after.summary.as_of,
      sourceChanged: !same(before.sources, after.sources),
      inputChanges: Object.keys({ ...before.inputs, ...after.inputs }).filter(
        (k) => before.inputs[k] !== after.inputs[k],
      ),
    };
  }
  function latestDataChange(records) {
    const rows = records
      .filter((r) => r.has_forecast && r.inputs?.['actuals.json'])
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    for (const after of rows) {
      const time = Date.parse(after.summary.xero_updated || after.summary.as_of),
        before = rows
          .filter(
            (r) =>
              r.id !== after.id &&
              r.inputs['rules.json'] === after.inputs['rules.json'] &&
              r.inputs['actuals.json'] !== after.inputs['actuals.json'] &&
              r.summary.start === after.summary.start &&
              r.summary.months === after.summary.months &&
              r.source_hash === after.source_hash &&
              Date.parse(r.summary.xero_updated || r.summary.as_of) < time,
          )
          .sort(
            (a, b) =>
              Date.parse(b.summary.xero_updated || b.summary.as_of) -
                Date.parse(a.summary.xero_updated || a.summary.as_of) ||
              b.created_at.localeCompare(a.created_at),
          )[0];
      if (before) return { before: before.id, after: after.id };
    }
    return null;
  }
  return { report, diff, changes, latestDataChange };
});
