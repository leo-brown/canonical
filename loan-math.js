/** Shared level-payment mortgage and loan arithmetic. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalLoanMath = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // Compute the level instalment over the remaining term, including a zero-interest calculation.
  function payment(amount, rate, months) {
    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !Number.isFinite(rate) ||
      rate < 0 ||
      rate > 100 ||
      !Number.isInteger(months) ||
      months < 1 ||
      months > 600
    )
      return 0;
    const r = rate / 1200;
    return r ? (amount * r) / (1 - Math.pow(1 + r, -months)) : amount / months;
  }
  return { payment };
});
