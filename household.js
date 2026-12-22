/** Planning thresholds never alter the underlying ledger or forecast. */
(function(root) {
  'use strict';
  root.CanonicalHousehold = { summarize(months, balances, buffer) {
    const target = Math.max(0, Number(buffer) || 0);
    const index = balances.findIndex(value => Number.isFinite(value) && value < target);
    const finite = balances.filter(Number.isFinite);
    return {buffer: target, firstBelow: index < 0 ? null : months[index], minimumAbove: finite.length ? Math.min(...finite) - target : null};
  }};
})(globalThis);
