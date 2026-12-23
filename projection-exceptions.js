/** Reversible loan-stock exceptions; cached balances and all cash stay intact. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalProjectionExceptions = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const cents = (value) => Math.sign(value) * Math.round((Math.abs(value) + Number.EPSILON) * 100);
  // Assess exclusions against the existing cached loans and return their projection effect.
  function evaluate(snapshot, plan, forecast) {
    const original = snapshot.loans || [],
      configs = plan.projection_exceptions || [],
      statuses = [],
      active = [],
      issues = [],
      ignored = new Set();
    let excluded = 0;
    function review(status, reason) {
      status.status = 'review';
      status.reason = reason;
      issues.push({
        id: status.config?.id || 'projection-exceptions',
        name: status.config?.name || 'Projection exception',
        balance: status.balance,
        reason,
        kind: 'projection_exception',
      });
    }
    if (!Array.isArray(configs))
      return {
        loans: original.slice(),
        statuses,
        active,
        excludedBalance: 0,
        issues: [
          {
            id: 'projection-exceptions',
            name: 'Projection exceptions',
            balance: null,
            reason: 'The projection-exception settings are invalid.',
            kind: 'projection_exception',
          },
        ],
      };
    const ids = new Map(),
      targets = new Map();
    for (const config of configs) {
      ids.set(config?.id, (ids.get(config?.id) || 0) + 1);
      targets.set(config?.loan_id, (targets.get(config?.loan_id) || 0) + 1);
    }
    for (const config of configs) {
      const matches = original.filter((loan) => loan.line_id === config?.loan_id),
        loan = matches[0],
        status = {
          config,
          status: 'disabled',
          active: false,
          balance: Number.isFinite(loan?.balance) ? loan.balance : null,
          reason: 'Exception switched off; the recorded balance remains in the projection.',
        };
      statuses.push(status);
      if (
        !config ||
        config.type !== 'loan_residual' ||
        typeof config.id !== 'string' ||
        typeof config.loan_id !== 'string' ||
        typeof config.enabled !== 'boolean' ||
        !Number.isFinite(config.max_amount) ||
        config.max_amount < 0 ||
        config.max_amount > 1e9 ||
        ids.get(config.id) !== 1 ||
        targets.get(config.loan_id) !== 1
      ) {
        review(status, 'The residual exception is invalid or duplicates another exception.');
        continue;
      }
      if (!config.enabled) continue;
      if (matches.length !== 1 || !Number.isFinite(loan?.balance)) {
        review(
          status,
          'The recorded loan balance is missing or ambiguous; this exception has not been applied.',
        );
        continue;
      }
      if (cents(loan.balance) <= 0) {
        status.status = 'resolved';
        status.reason = 'There is no positive recorded balance left to exclude.';
        continue;
      }
      if (cents(loan.balance) > cents(config.max_amount)) {
        review(status, 'The balance exceeds the saved residual limit and is included in borrowing again.');
        continue;
      }
      if (typeof forecast?.forecastValues?.get !== 'function') {
        review(status, 'Forecast payment data is unavailable; the loan remains included.');
        continue;
      }
      const rowIds = new Set([loan.line_id]);
      for (const node of forecast.map?.values?.() || [])
        if (node.kind === 'line' && node.loan_family === loan.name) rowIds.add(node.id);
      let payment = false,
        invalid = false;
      for (const id of rowIds) {
        const values = forecast.forecastValues.get(id);
        if (values === undefined) continue;
        if (!Array.isArray(values) || values.some((value) => !Number.isFinite(value))) {
          invalid = true;
          break;
        }
        if (values.some((value) => cents(value) < 0)) payment = true;
      }
      if (invalid) {
        review(status, 'Forecast payments could not be verified; the loan remains included.');
        continue;
      }
      if (payment) {
        review(status, 'Future repayments are planned for this loan, so its balance remains included.');
        continue;
      }
      ignored.add(loan.line_id);
      excluded += cents(loan.balance);
      status.status = 'ignored';
      status.active = true;
      status.reason =
        'Excluded from projected loan stock only. The recorded balance is retained and no cash or Xero entry is changed.';
      active.push(status);
    }
    return {
      loans: original.filter((loan) => !ignored.has(loan.line_id)),
      statuses,
      active,
      excludedBalance: excluded / 100,
      issues,
    };
  }
  return { evaluate };
});
