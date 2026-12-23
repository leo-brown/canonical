/** Allocate recorded cash to documented agreements or explicitly confirmed budget payments. */
(function (root, factory) {
  'use strict';
  const common = typeof module === 'object' && module.exports;
  const utils = common ? require('./forecast-utils.js') : root.CanonicalForecastUtils;
  const api = factory(utils);
  if (common) module.exports = api;
  else root.CanonicalActualCashAllocation = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (utils) {
  'use strict';
  const { cents } = utils;

  const sourceKey = (event) => (event.source_feed || event.source || '') + ':' + (event.source_id || '');

  function sourceCounts(nodes) {
    const counts = new Map();
    for (const node of nodes) {
      for (const event of node.cash_events || []) {
        const key = sourceKey(event);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    return counts;
  }

  // Collapse dated evidence into integer pennies by month before comparing it with imported cash totals.
  function monthlyEvidence(events) {
    const evidence = new Map();
    for (const event of events || []) {
      if (!event.date || !Number.isFinite(event.amount)) continue;
      const month = event.date.slice(0, 7);
      evidence.set(month, (evidence.get(month) || 0) + cents(event.amount));
    }
    return evidence;
  }

  // Redistribution needs a unique recorded outflow and complete monthly evidence.
  // Contractual schedules can identify cash, but can never create historical cash.
  function isAllocatable(event, asOf, counts, evidence, history) {
    return (
      !!event.source_id &&
      ['BankTransactions', 'Payments'].includes(event.source_feed || event.source) &&
      counts.get(sourceKey(event)) === 1 &&
      !!event.date &&
      event.date <= asOf &&
      Number.isFinite(event.amount) &&
      event.amount < 0 &&
      evidence.get(event.date.slice(0, 7)) === cents(history?.[event.date.slice(0, 7)] || 0)
    );
  }

  // Validate the split against its source payment before assigning any principal to individual agreements.
  function validVehicleAllocations(allocations, eventAmount) {
    if (!Array.isArray(allocations) || !allocations.length) return false;
    const seen = new Set();
    let total = 0;
    for (const allocation of allocations) {
      if (
        !/^[A-Z]{2}\d{2}[A-Z]{3}$/.test(allocation.registration) ||
        seen.has(allocation.registration) ||
        !Number.isFinite(allocation.amount) ||
        allocation.amount >= 0
      )
        return false;
      seen.add(allocation.registration);
      total += cents(allocation.amount);
    }
    return total >= cents(eventAmount);
  }

  // Named vans share one HP ledger. Move only explicitly tagged cash to their
  // existing financing rows, retaining any unmatched residue on the pooled row.
  function vehicleHistory(map, plan, asOf, { ancestors }) {
    const targets = new Set(
      (plan.manuals || [])
        .filter((node) => /^manual:vehicle:[a-z]{2}\d{2}[a-z]{3}$/.test(node.id))
        .map((node) => node.id),
    );
    if (!targets.size) return;

    const sources = [...map.values()].filter(
      (node) => node.kind === 'line' && node.loan_family === 'Hire purchase',
    );
    // Vehicle uniqueness is checked across the pooled HP source rows.
    const counts = sourceCounts(sources);
    for (const original of sources) {
      const evidence = monthlyEvidence(original.cash_events);
      const source = { ...original, history: { ...original.history } };
      const remaining = [];
      let changed = false;
      for (const event of original.cash_events || []) {
        const month = event.date?.slice(0, 7);
        const allocations = event.vehicle_allocations;
        if (
          !isAllocatable(event, asOf, counts, evidence, original.history) ||
          !validVehicleAllocations(allocations, event.amount)
        ) {
          remaining.push(event);
          continue;
        }

        let moved = 0;
        for (const allocation of allocations) {
          const id = 'manual:vehicle:' + allocation.registration.toLowerCase();
          const target = map.get(id);
          if (!targets.has(id) || !target || !ancestors(target, map).some((node) => node.id === 'financing'))
            continue;
          target.history[month] = (cents(target.history[month] || 0) + cents(allocation.amount)) / 100;
          target.cash_events = [
            ...(target.cash_events || []),
            {
              date: event.date,
              amount: allocation.amount,
              source_feed: event.source_feed || event.source,
              source_id: event.source_id,
              source_invoice_id: event.source_invoice_id,
              is_reconciled: event.is_reconciled,
              source_row_id: source.id,
              vehicle_registration: allocation.registration,
            },
          ];
          moved += cents(allocation.amount);
        }
        if (moved) {
          const amount = cents(source.history[month] || 0) - moved;
          if (amount) source.history[month] = amount / 100;
          else delete source.history[month];
          changed = true;
        }
        const residue = cents(event.amount) - moved;
        if (residue) remaining.push(moved ? { ...event, amount: residue / 100 } : event);
      }
      if (changed) {
        source.cash_events = remaining;
        map.set(source.id, source);
      }
    }
  }

  // Prefix mappings identify documented agreements by amount. An exact target
  // additionally needs explicit transaction IDs: early budget payments must
  // never be inferred from a director's unrelated DLA movements.
  function agreementHistory(map, plan, asOf, { ancestors, ruleFor, scheduled }, mappings = []) {
    for (const mapping of mappings) {
      const exact = typeof mapping.target_id === 'string';
      if (exact && (!Array.isArray(mapping.event_ids) || !mapping.event_ids.length)) continue;
      const source = map.get(mapping.source_id);
      if (!source || (mapping.loan_family && source.loan_family !== mapping.loan_family) || !ancestors(source, map).some((node) => node.id === 'financing'))
        continue;
      const targets = (plan.manuals || [])
        .filter((node) =>
          exact
            ? node.id === mapping.target_id
            : typeof mapping.target_prefix === 'string' &&
              node.id.startsWith(mapping.target_prefix) &&
              /^\d+$/.test(node.id.slice(mapping.target_prefix.length)),
        )
        .map((node) => map.get(node.id))
        .filter((node) => node && ancestors(node, map).some((parent) => parent.id === 'financing'));
      if (!targets.length) continue;

      // Agreement matching requires uniqueness across every recorded source row.
      const counts = sourceCounts(map.values());
      const evidence = monthlyEvidence(source.cash_events);
      const copy = { ...source, history: { ...source.history }, cash_events: [] };
      let changed = false;
      for (const event of source.cash_events || []) {
        const month = event.date?.slice(0, 7);
        if (
          !isAllocatable(event, asOf, counts, evidence, source.history) ||
          (exact && !mapping.event_ids.includes(event.source_id))
        ) {
          copy.cash_events.push(event);
          continue;
        }
        const matches = targets.filter((target) => {
          // Confirmed cash stays allocated even if the budget is later edited;
          // the normal month-total override deducts it from remaining cash.
          if (exact) return true;
          const rule = ruleFor(target, map, plan, asOf);
          if (rule.frequency !== 'monthly' || (rule.sign || -1) > 0 || rule.growth || rule.increment)
            return false;
          const base = scheduled(rule, [month], month + '-00')[0];
          const override = rule.overrides?.[month];
          if (!base || override?.exclude) return false;
          return (
            cents(event.amount) === base ||
            (override?.amount === undefined &&
              override?.uplift < 0 &&
              cents(event.amount) === base + cents(override.uplift))
          );
        });
        if (matches.length !== 1) {
          copy.cash_events.push(event);
          continue;
        }
        const target = matches[0];
        const amount = cents(event.amount);
        target.history[month] = (cents(target.history[month] || 0) + amount) / 100;
        target.cash_events = [
          ...(target.cash_events || []),
          {
            ...event,
            source_row_id: source.id,
            agreement_reference: target.id.split('-').at(-1),
          },
        ];
        const left = cents(copy.history[month] || 0) - amount;
        if (left) copy.history[month] = left / 100;
        else delete copy.history[month];
        changed = true;
      }
      if (changed) map.set(source.id, copy);
    }
  }

  return { vehicleHistory, agreementHistory };
});
