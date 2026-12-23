/** Private dividend allocations; these are never company loan principal. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalDirectorCommitments = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const cents = (n) => Math.round(n * 100);
  function dateAt(date, offset) {
    const [year, month, day] = date.split('-').map(Number),
      d = new Date(Date.UTC(year, month - 1 + offset, 1, 12)),
      last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
    return d.toISOString().slice(0, 10);
  }
  // Turn a director commitment into dated cash movements for the forecast horizon.
  function schedule(config) {
    if (
      config.settlement_date &&
      config.settlement_date > dateAt(config.next_payment, config.remaining_payments - 1)
    )
      throw Error('Choose an early-settlement date before the final scheduled payment.');
    const rows = [];
    for (let i = 0; i < config.remaining_payments; i++) {
      const date = dateAt(config.next_payment, i);
      if (config.settlement_date && date >= config.settlement_date) break;
      rows.push({
        date,
        amount:
          (i === config.remaining_payments - 1
            ? cents(config.final_payment ?? config.monthly_payment)
            : cents(config.monthly_payment)) / 100,
        kind: 'instalment',
      });
    }
    if (config.settlement_date)
      rows.push({ date: config.settlement_date, amount: config.settlement_amount, kind: 'settlement' });
    return rows;
  }
  function apply(snapshot, plan, map, future, actual, months, resolved) {
    if (!plan.director_commitments?.length) return null;
    const commitments = [];
    for (const config of plan.director_commitments) {
      const rows = schedule(config),
        remaining = rows.filter((row) => row.date > snapshot.as_of),
        values = months.map((month) =>
          config.enabled
            ? remaining
                .filter((row) => row.date.slice(0, 7) === month)
                .reduce((sum, row) => sum + cents(row.amount), 0) / 100
            : 0,
        );
      const info = {
        config,
        rows,
        remaining,
        values,
        months,
        end: rows.at(-1)?.date || null,
        total: remaining.reduce((sum, row) => sum + cents(row.amount), 0) / 100,
      };
      commitments.push(info);
      if (!config.enabled || config.funding_mode !== 'top_up') continue;
      const group = 'financing:director-commitment-topups',
        id = 'commitment:' + config.id;
      if (map.has(id)) throw Error('A director-commitment row ID conflicts with another forecast item.');
      if (!map.has('financing')) continue;
      if (!map.has(group)) {
        map.set(group, {
          id: group,
          parent: 'financing',
          kind: 'group',
          label: 'Additional dividends · director commitments',
        });
        future.set(
          group,
          months.map(() => 0),
        );
        actual.set(
          group,
          months.map(() => 0),
        );
      }
      map.set(id, {
        id,
        parent: group,
        kind: 'line',
        label: config.name + ' · extra dividend',
        director_commitment_id: config.id,
        history: {},
      });
      future.set(
        id,
        values.map((value) => -cents(value)),
      );
      actual.set(
        id,
        months.map(() => 0),
      );
      resolved.set(id, {
        frequency: 'commitment',
        note: 'Optional additional dividend to fund this director commitment. This is a distribution, not company borrowing.',
      });
    }
    return { commitments };
  }
  // Identities are deployment data. Include owners with pay rows or commitments.
  function owners(plan) {
    const names = (plan.manuals || [])
      .map((row) => /^manual:director:([^:]+):paye$/.exec(row.id)?.[1])
      .filter(Boolean)
      .map((name) => name[0].toUpperCase() + name.slice(1));
    return [...new Set([...names, ...(plan.director_commitments || []).map((row) => row.owner)])].sort();
  }
  function allocations(plan, model) {
    return owners(plan).map((owner) => {
      const key = 'manual:director:' + owner.toLowerCase() + ':',
        rows = (plan.manuals || []).filter((row) => row.director_pay && row.id.startsWith(key));
      const personal = (model.directorCommitmentsInfo?.commitments || []).filter(
        (info) => info.config.owner === owner && info.config.enabled,
      );
      const pay = model.months.map(
        (_, i) => -rows.reduce((sum, row) => sum + (model.forecastValues.get(row.id)?.[i] || 0), 0),
      );
      const repayment = (info, month) => info.values[info.months.indexOf(month)] || 0;
      const repayments = model.months.map((month) =>
          personal.reduce((sum, info) => sum + repayment(info, month), 0),
        ),
        extra = model.months.map((month) =>
          personal
            .filter((info) => info.config.funding_mode === 'top_up')
            .reduce((sum, info) => sum + repayment(info, month), 0),
        );
      return {
        owner,
        pay,
        repayments,
        extra,
        available: pay.map((value, i) => Math.round((value + extra[i] - repayments[i]) * 100) / 100),
      };
    });
  }
  return { schedule, apply, allocations, owners };
});
