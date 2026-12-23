/** Reuse read-only debt analysis within one calculated forecast. Financial
 * forecasts themselves are never cached: each new model gets a fresh analysis.
 */
(function (root, factory) {
  const node = typeof module === 'object' && module.exports,
    api = factory(node ? require('./debt.js') : root.CanonicalDebt);
  if (node) module.exports = api;
  else root.CanonicalProjections = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Debt) {
  'use strict';
  const cache = new WeakMap();
  function match(actuals, plan, model, evidence) {
    const planKey = JSON.stringify({ ...plan, revision: undefined, updated_at: undefined }),
      evidenceKey = JSON.stringify(evidence || {}),
      saved = cache.get(model);
    return {
      planKey,
      evidenceKey,
      value:
        saved &&
        saved.actuals === actuals &&
        saved.plexus === actuals.plexus &&
        saved.planKey === planKey &&
        saved.evidenceKey === evidenceKey
          ? saved.value
          : null,
    };
  }
  function peekDebt(actuals, plan, model, evidence) {
    return model ? match(actuals, plan, model, evidence).value : null;
  }
  // Cache a debt calculation only while its input references still match the current forecast.
  function debt(actuals, plan, model, evidence) {
    if (!model) return null;
    const saved = match(actuals, plan, model, evidence);
    if (saved.value) return saved.value;
    const value = Debt.project(actuals, plan, model, evidence);
    cache.set(model, {
      actuals,
      plexus: actuals.plexus,
      planKey: saved.planKey,
      evidenceKey: saved.evidenceKey,
      value,
    });
    return value;
  }
  return { debt, peekDebt };
});
