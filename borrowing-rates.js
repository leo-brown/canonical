/** Quoted nominal rates share one basis. Legacy models retain their original
 * annual (term loan) or monthly (revolving facility) interpretation.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalBorrowingRates = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const clean = (n) => Number(n.toPrecision(15));
  const periods = ['annual', 'monthly', 'effective_annual'];
  function period(c) {
    const p =
      c.rate_period === undefined ? (c.type === 'revolving' ? 'monthly' : 'annual') : c.rate_period;
    if (!periods.includes(p))
      throw Error('Choose annual or monthly interest (nominal or effective annual).');
    return p;
  }
  function monthly(c) {
    const p = period(c);
    return p === 'annual'
      ? clean(c.rate / 12)
      : p === 'effective_annual'
        ? clean(Math.expm1(Math.log1p(c.rate / 100) / 12) * 100)
        : c.rate;
  }
  function annual(c) {
    return period(c) === 'annual' ? c.rate : clean(monthly(c) * 12);
  }
  function effectiveAnnual(c) {
    if (c.interest_basis === 'flat')
      throw Error('Use the advance repayment schedule to calculate its effective annual rate.');
    return period(c) === 'effective_annual'
      ? c.rate
      : clean(Math.expm1(12 * Math.log1p(monthly(c) / 100)) * 100);
  }
  // Convert a displayed quote through the shared nominal rate basis before changing its period.
  function convert(rate, from, to) {
    if (!Number.isFinite(rate) || !periods.includes(from) || !periods.includes(to))
      throw Error('Enter a valid interest rate and period.');
    if (from === to) return rate;
    const c = { rate, rate_period: from };
    return to === 'annual' ? annual(c) : to === 'monthly' ? monthly(c) : effectiveAnnual(c);
  }
  function maximum(c, p = period(c)) {
    const m = c.type === 'revolving' ? 100 : 100 / 12;
    return p === 'monthly'
      ? m
      : p === 'annual'
        ? m * 12
        : Math.expm1(12 * Math.log1p(m / 100)) * 100;
  }
  function validate(c) {
    if (c.interest_basis !== undefined && !['balance', 'flat'].includes(c.interest_basis))
      throw Error('Choose drawn-balance interest or flat fees per advance.');
    if (c.interest_basis === 'flat' && period(c) === 'effective_annual')
      throw Error('Flat fees need a monthly or annual flat quote, not EAR.');
    if (!Number.isFinite(c.rate) || c.rate < 0 || c.rate > maximum(c))
      throw Error('Check the interest rate and its monthly or annual basis.');
    return true;
  }
  const format = (n) =>
    Number(n.toPrecision(10)).toLocaleString('en-GB', { maximumSignificantDigits: 10 });
  function label(c) {
    return (
      format(c.rate) +
      '% ' +
      (period(c) === 'monthly'
        ? 'monthly'
        : period(c) === 'effective_annual'
          ? 'EAR'
          : c.interest_basis === 'flat'
            ? 'annual'
            : 'nominal annual') +
      (c.interest_basis === 'flat' ? ' flat' : '')
    );
  }
  function equivalent(c) {
    if (c.interest_basis === 'flat')
      return (
        format(monthly(c)) +
        '% monthly flat · ' +
        format(annual(c)) +
        '% annual flat. Each advance is charged on its original amount; this is not an effective annual rate'
      );
    return (
      format(monthly(c)) +
      '% monthly · ' +
      format(annual(c)) +
      '% nominal annual' +
      (period(c) === 'effective_annual' ? ' · ' + format(c.rate) + '% EAR' : '')
    );
  }
  return {
    period,
    monthly,
    annual,
    effectiveAnnual,
    convert,
    maximum,
    validate,
    label,
    equivalent,
  };
});
