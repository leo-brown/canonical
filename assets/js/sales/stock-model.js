/** Stock replenishment follows physical installations, independently of invoice timing. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalStockModels = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const pence = (value) => Math.round((value + Number.EPSILON) * 100),
    round = (value) => pence(value) / 100;
  // Prefer recorded installations for past months and the sales projection for future months.
  function connections(snapshot, projection, month) {
    const current = snapshot.as_of.slice(0, 7),
      cache = snapshot.plexus;
    if (month === current) {
      const explicit = cache?.installations?.find((row) => row.month === month);
      if (explicit && Number.isFinite(explicit.connections) && explicit.connections >= 0)
        return {
          connections: explicit.connections,
          source: explicit.basis || 'Known installations and bookings',
          complete: true,
        };
      // The billing report's current-month count includes live and progress services.
      // Progress-service listings alone omit installations already completed.
      const known = cache?.synced_at && cache.months?.find((row) => row.month === month);
      if (known && Number.isFinite(known.connections) && known.connections >= 0)
        return { connections: known.connections, source: 'Known installations and bookings', complete: true };
      return { connections: null, source: 'Current-month installation total unavailable', complete: false };
    }
    if (month < current) {
      const observed = cache?.synced_at && cache.history?.find((row) => row.month === month);
      if (observed && Number.isFinite(observed.installs) && observed.installs >= 0)
        return { connections: observed.installs, source: 'Recorded installations', complete: true };
      return { connections: null, source: 'Historical installation total unavailable', complete: false };
    }
    const stat = projection?.byMonth?.get(month) || projection?.months?.find((row) => row.month === month);
    if (stat && Number.isFinite(stat.connections) && stat.connections >= 0)
      return {
        connections: stat.connections,
        source: stat.source || 'Modelled installations',
        complete: true,
      };
    return { connections: null, source: 'Product installation model unavailable', complete: false };
  }
  // Match the pipeline's apply signature; stock changes forecast cash only.
  function apply(snapshot, plan, map, future, _actual, months, resolved, projection, R) {
    if (!plan.stock_models?.length) return null;
    const info = { models: [], embedded: [], reviews: [] },
      seen = new Set(),
      current = snapshot.as_of.slice(0, 7);
    for (const config of plan.stock_models) {
      if (seen.has(config.row_id)) throw Error('Give each stock model its own forecast row.');
      seen.add(config.row_id);
      const item = { config, payments: [], embedded: [], review: [], values: months.map(() => 0) };
      info.models.push(item);
      if (!config.enabled) continue;
      const node = map.get(config.row_id);
      if (!node || node.kind !== 'line') {
        const review = { model_id: config.id, reason: 'The stock forecast row is unavailable.' };
        item.review.push(review);
        info.reviews.push(review);
        continue;
      }
      if (R.ancestors(node, map).some((row) => plan.rules?.[row.id]?.frequency === 'excluded')) continue;
      const originalRule = resolved.get(config.row_id) || {},
        cash = future.get(config.row_id),
        firstMonth = config.first_payment.slice(0, 7),
        firstSource = R.monthAdd(firstMonth, -config.lag_months),
        day = Number(config.first_payment.slice(8, 10));
      const review = (month, source) => {
        const row = { model_id: config.id, month, reason: source };
        item.review.push(row);
        info.reviews.push(row);
      };
      for (let i = 0; i < months.length; i++) {
        const month = months[i],
          date = R.dayInMonth(month, day),
          sourceMonth = R.monthAdd(month, -config.lag_months);
        if (date < config.first_payment || date <= snapshot.as_of) {
          cash[i] = 0;
          continue;
        }
        const driver = connections(snapshot, projection, sourceMonth);
        if (!driver.complete) {
          item.values[i] = (cash[i] || 0) / 100;
          review(month, driver.source + '; the existing prediction was retained.');
          continue;
        }
        const units = driver.connections * config.units_per_connection,
          amount = round(units * config.unit_cost);
        cash[i] = -pence(amount);
        item.values[i] = -amount;
        item.payments.push({
          date,
          month,
          source_month: sourceMonth,
          connections: driver.connections,
          units,
          amount,
          source: driver.source,
        });
      }
      // Reserve the embedded allowance by installation month, including the last
      // projection month whose stock purchase falls outside the displayed window.
      // This keeps shared months identical when the selected period changes.
      if (config.included_in_connection_cost)
        for (const month of months) {
          if (month < current || month < firstSource) continue;
          const driver = connections(snapshot, projection, month);
          if (!driver.complete) continue;
          const entry = {
            model_id: config.id,
            row_id: config.row_id,
            month,
            connections: driver.connections,
            unit_cost: config.unit_cost * config.units_per_connection,
            amount: round(driver.connections * config.units_per_connection * config.unit_cost),
          };
          item.embedded.push(entry);
          info.embedded.push(entry);
        }
      map.set(node.id, { ...node, stock_model_id: config.id });
      resolved.set(node.id, {
        ...originalRule,
        frequency: 'monthly',
        sign: -1,
        base: 0,
        anchor: config.first_payment,
        stock_model_id: config.id,
        connection_cost_eligible: false,
        note: config.note || originalRule.note || '',
      });
    }
    return info;
  }
  return { connections, apply };
});
