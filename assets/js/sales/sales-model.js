/** Project business revenue from recurring sales, product assumptions, churn and pipeline evidence. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CashflowSalesModel = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
  const cents = (n) => {
    if (!Number.isFinite(n) || Math.abs(n) > 9e12)
      throw Error('The sales assumptions exceed the forecast limits. Check sales volumes and trends.');
    return Math.sign(n) * Math.round((Math.abs(n) + Number.EPSILON) * 100);
  };
  const index = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
  function monthAdd(m, n) {
    const i = index(m) + n;
    return String(Math.floor(i / 12)).padStart(4, '0') + '-' + String((i % 12) + 1).padStart(2, '0');
  }
  function cash(price, inclusive, vat) {
    return inclusive ? price : price * (1 + vat / 100);
  }
  function validateGrowthRules(model) {
    const rules = model.growth_rules || [],
      ids = new Set(),
      starts = new Set();
    if (!Array.isArray(rules) || rules.length > 100) throw Error('Keep up to 100 growth rules.');
    for (const r of rules) {
      if (
        !r ||
        typeof r.id !== 'string' ||
        !/^[A-Za-z0-9:._-]{1,100}$/.test(r.id) ||
        ids.has(r.id) ||
        typeof r.name !== 'string' ||
        !r.name.trim() ||
        r.name.length > 100
      )
        throw Error('Give each growth rule a unique ID and a name.');
      if (
        typeof r.enabled !== 'boolean' ||
        !/^20\d{2}-(0[1-9]|1[0-2])-01$/.test(r.start) ||
        !Number.isFinite(r.net_growth) ||
        Math.abs(r.net_growth) > 1e9
      )
        throw Error('Check the growth rule start month and monthly amount.');
      if (r.enabled && starts.has(r.start)) throw Error('Enabled growth rules need different start months.');
      ids.add(r.id);
      if (r.enabled) starts.add(r.start);
    }
    return rules;
  }
  function growthRule(model, invoiceMonth) {
    return validateGrowthRules(model)
      .filter((r) => r.enabled && r.start.slice(0, 7) <= invoiceMonth)
      .reduce((latest, r) => (!latest || r.start > latest.start ? r : latest), null);
  }
  // Growth dates describe invoice income. With Plexus, the corresponding installs,
  // their fees and their connection costs occur in the preceding service month.
  function stats(model, month, invoiceMonth = month, churnCash) {
    const steps = Math.max(0, index(month) - index(model.start));
    const override = model.overrides?.[month] || {};
    const phase = growthRule(model, invoiceMonth),
      baseCalibration = cash(model.calibration || 0, model.calibration_includes_vat ?? true, model.vat_rate),
      baseChurn = churnCash ?? cash(model.churn, model.churn_includes_vat ?? true, model.vat_rate);
    const volumes = model.products.map(
      (p) => (p.sales_count / p.sales_period) * Math.pow(1 + (p.sales_growth || 0) / 100, steps),
    );
    const baseNew =
      volumes.reduce(
        (sum, n, i) =>
          sum +
          n * cash(model.products[i].monthly_price, model.products[i].price_includes_vat, model.vat_rate),
        0,
      ) + baseCalibration;
    let factor = 1;
    if (phase) {
      const target = phase.net_growth + baseChurn;
      if (target < 0)
        throw Error('The growth target cannot be below the assumed churn without changing churn.');
      if (baseNew <= 0 && target > 0)
        throw Error('Add a positive base sales mix before setting a growth target.');
      factor = baseNew > 0 ? target / baseNew : 0;
    }
    let connections = 0,
      business = 0,
      recurring = 0,
      fees = 0;
    const products = [];
    for (const [i, p] of model.products.entries()) {
      const count = override.sales?.[p.id] ?? volumes[i] * factor;
      if (!Number.isFinite(count) || count < 0) throw Error('Enter a valid sales volume for ' + p.name + '.');
      const price = cash(p.monthly_price, p.price_includes_vat, model.vat_rate),
        fee = cash(p.install_fee, p.fee_includes_vat, model.vat_rate);
      connections += count;
      if (p.segment === 'business') business += count;
      recurring += count * price;
      fees += count * fee;
      products.push({
        id: p.id,
        name: p.name,
        count,
        monthly_cash: round(price),
        fee_cash: round(fee),
        new_recurring: round(count * price),
        fees: round(count * fee),
      });
    }
    const calibration =
      override.calibration !== undefined
        ? cash(override.calibration, model.calibration_includes_vat ?? true, model.vat_rate)
        : baseCalibration * factor;
    const churn =
      override.churn === undefined
        ? baseChurn
        : cash(override.churn, model.churn_includes_vat ?? true, model.vat_rate);
    const unitCost = model.unit_cost * Math.pow(1 + (model.cost_growth || 0) / 100, steps);
    const cost = cents(connections * unitCost) / 100,
      referenceCost = cents(model.reference_connections * model.reference_unit_cost) / 100;
    if (recurring + calibration < 0)
      throw Error('The recurring growth calibration exceeds the new product income.');
    return {
      month,
      connections,
      business,
      products,
      product_recurring: cents(recurring) / 100,
      calibration: cents(calibration) / 100,
      new_recurring: cents(recurring + calibration) / 100,
      fees: cents(fees) / 100,
      churn,
      net: cents(recurring + calibration - churn) / 100,
      unit_cost: round(unitCost),
      connection_cost: cost,
      reference_cost: referenceCost,
      cost_delta: round(cost - referenceCost),
      growth_rule: phase ? { ...phase } : null,
      volume_factor: factor,
      invoice_month: invoiceMonth,
    };
  }
  function monthlyTemplate(t) {
    return t.unit === 'WEEKLY' ? (t.amount * 52) / (12 * t.period) : t.amount / t.period;
  }
  function tariffAdjustment(snapshot, vat, after, through) {
    return round(
      (snapshot.plexus?.tariff_changes || [])
        .filter((c) => c.invoice_month > after && c.invoice_month <= through)
        .reduce((sum, c) => sum + Number(c.delta_mrc_net || 0), 0) *
        (1 + vat / 100),
    );
  }
  function tariffMovement(snapshot, vat, month) {
    return tariffAdjustment(snapshot, vat, monthAdd(month, -1), month);
  }
  function pipelineStats(snapshot, m, period, churnCash) {
    const cache = snapshot.plexus,
      mode = m.pipeline_mode || 'assumptions',
      estimate = stats(
        m,
        period,
        cache?.synced_at && mode !== 'assumptions' ? monthAdd(period, 1) : period,
        churnCash,
      );
    if (!cache?.synced_at || mode === 'assumptions')
      return { ...estimate, source: 'assumptions', booked_connections: 0, booked_mrc: 0, known_stops: 0 };
    const booked = cache.services.filter(
        (s) => s.install_date && s.install_date > snapshot.as_of && s.install_date.slice(0, 7) === period,
      ),
      report = cache.months.find((r) => r.month === period),
      factor = 1 + m.vat_rate / 100;
    const knownMRR = round(booked.reduce((sum, s) => sum + s.mrc_net, 0) * factor),
      knownNRC = round(booked.reduce((sum, s) => sum + s.nrc_net, 0) * factor);
    const knownLoss = period > cache.current_month ? round((report?.lost_mrc_net || 0) * factor) : 0;
    const assumed = mode === 'hybrid' && period >= (m.assumptions_from || m.start).slice(0, 7);
    const connections = assumed ? Math.max(booked.length, estimate.connections) : booked.length,
      newMRR = assumed ? Math.max(knownMRR, estimate.new_recurring) : knownMRR;
    const churn = period <= snapshot.as_of.slice(0, 7) ? 0 : Math.max(knownLoss, estimate.churn),
      cost = round(connections * estimate.unit_cost);
    return {
      ...estimate,
      connections,
      new_recurring: newMRR,
      fees: assumed ? Math.max(knownNRC, estimate.fees) : knownNRC,
      churn,
      net: round(newMRR - churn),
      connection_cost: cost,
      cost_delta: round(cost - estimate.reference_cost),
      growth_rule: assumed ? estimate.growth_rule : null,
      source: assumed ? 'booked + assumptions' : 'booked installs',
      booked_connections: booked.length,
      booked_mrc: knownMRR,
      known_stops: knownLoss,
    };
  }
  function validateChurn(model) {
    if (model.churn_mode !== undefined && !['fixed', 'connections'].includes(model.churn_mode))
      throw Error('Choose fixed churn or churn scaled by connections.');
    if (
      model.churn_reference_connections !== undefined &&
      (!Number.isFinite(model.churn_reference_connections) ||
        model.churn_reference_connections <= 0 ||
        model.churn_reference_connections > 1e7)
    )
      throw Error('Enter a positive reference connection count.');
    if (
      model.churn_reference_stops !== undefined &&
      (!Number.isFinite(model.churn_reference_stops) ||
        model.churn_reference_stops < 0 ||
        model.churn_reference_stops > 1e6)
    )
      throw Error('Enter a valid reference monthly service-stop count.');
    if (
      model.churn_reference_connections !== undefined &&
      model.churn_reference_stops > model.churn_reference_connections
    )
      throw Error('Monthly service stops cannot exceed the reference connection base.');
  }
  // Resolve whether the sales projection uses fixed assumptions or suitable cached service-stop evidence.
  function churnAssumptions(snapshot, model, recurring) {
    validateChurn(model);
    const requested = model.churn_mode || 'fixed',
      cache = snapshot.plexus || {},
      review = cache.churn_review,
      live =
        Number.isFinite(cache.active_connections) && cache.active_connections > 0
          ? cache.active_connections
          : null;
    if (requested === 'fixed')
      return { requested, mode: 'fixed', basis: 'Fixed monthly lost recurring income.' };
    const reference = model.churn_reference_connections ?? live;
    if (!reference)
      return {
        requested,
        mode: 'fixed',
        basis:
          'Connection scaling is unavailable: add a reference active-connection count. Recurring invoice counts are not treated as connections.',
        fallback: true,
      };
    const budget = cash(model.churn, model.churn_includes_vat ?? true, model.vat_rate);
    let stops = model.churn_reference_stops,
      stopSource = 'Saved reference service stops';
    if (stops === undefined && Number.isFinite(review?.average_services)) {
      stops = review.average_services;
      stopSource = 'Cached completed live-to-stopped service history';
    }
    if ((stops === undefined || stops === 0) && budget > 0) {
      if (recurring > 0) {
        stops = (budget * reference) / recurring;
        stopSource = 'Estimated from lost recurring income and average income per connection';
      } else
        return {
          requested,
          mode: 'fixed',
          basis:
            'Connection scaling is unavailable: add a reference service-stop count or recurring-income baseline.',
          fallback: true,
        };
    }
    stops = Math.min(reference, Math.max(0, stops || 0));
    return {
      requested,
      mode: 'connections',
      reference_connections: reference,
      current_connections: live ?? reference,
      reference_stops: stops,
      monthly_rate: (stops / reference) * 100,
      reference_churn: budget,
      stop_source: stopSource,
      current_source: live ? 'Cached live services' : 'Saved reference active connections',
      basis:
        'Lost recurring income and stopped-service counts scale with the opening active-connection base. ' +
        stopSource +
        '.',
      estimated_stops: stopSource.startsWith('Estimated'),
    };
  }
  // Model the recurring and pipeline sales assumptions for the requested calendar months.
  function project(snapshot, plan, months) {
    const m = plan.sales_model;
    if (!m?.enabled) return null;
    const rule = plan.rules?.['sales:recurring'] || {},
      baseMonth = (rule.anchor || rule.growth_anchor || snapshot.as_of).slice(0, 7),
      hasPipeline = snapshot.plexus?.synced_at && m.pipeline_mode && m.pipeline_mode !== 'assumptions';
    let balance = cents(
      rule.base ?? ((snapshot.recurring_sales?.templates || []).reduce((s, t) => s + monthlyTemplate(t), 0) +
        (snapshot.recurring_sales?.external_billing?.run_rate || 0)),
    );
    // Progress services already represented by an active Xero template are deferred until
    // their actual billing month, instead of being counted once in the base and again at install.
    if (hasPipeline) {
      const pending = new Set(
        snapshot.plexus.services
          .filter((s) => s.install_date && s.install_date > snapshot.as_of)
          .map((s) => s.id),
      );
      for (const t of snapshot.recurring_sales?.templates || []) {
        const ids = [...(t.reference + ' ' + t.description).matchAll(/#(\d+)\b/g)].map((v) => v[1]);
        if (ids.some((id) => pending.has(id))) balance -= cents(monthlyTemplate(t));
      }
    }
    const baseline = Math.max(0, balance) / 100,
      byMonth = new Map(),
      last = months.at(-1),
      churnModel = churnAssumptions(snapshot, m, baseline),
      serviceMonths = new Map();
    // Calculate the physical connection base once in chronological order. Invoice
    // income can lag installs, but asking for another view length must not move it.
    let through = hasPipeline ? monthAdd(baseMonth, -1) : baseMonth,
      active = churnModel.current_connections;
    function serviceStat(period) {
      const ordinary = () => (hasPipeline ? pipelineStats(snapshot, m, period) : stats(m, period));
      if (churnModel.mode !== 'connections') return ordinary();
      const first = hasPipeline ? baseMonth : monthAdd(baseMonth, 1);
      if (period < first) return ordinary();
      while (through < period) {
        const month = monthAdd(through, 1),
          current = snapshot.as_of.slice(0, 7);
        // A newly synchronised actual live count resets the physical projection at
        // its as-of month, instead of applying already-completed installs twice.
        if (month === current && snapshot.plexus?.active_connections > 0)
          active = snapshot.plexus.active_connections;
        const opening = active,
          normal = (churnModel.reference_churn * opening) / churnModel.reference_connections;
        const row = hasPipeline ? pipelineStats(snapshot, m, month, normal) : stats(m, month, month, normal);
        const started = month >= m.start.slice(0, 7),
          currentRemainder = hasPipeline && month <= current;
        const known =
          hasPipeline && !currentRemainder
            ? new Set(
                (snapshot.plexus.months.find((r) => r.month === month)?.stop_services || []).map((s) =>
                  String(s.id),
                ),
              ).size
            : 0;
        const override = m.overrides?.[month]?.churn,
          adjustment =
            override !== undefined && normal > 0
              ? cash(override, m.churn_includes_vat ?? true, m.vat_rate) / normal
              : 1;
        const estimated =
          currentRemainder || !started ? 0 : ((opening * churnModel.monthly_rate) / 100) * adjustment;
        const countDate = snapshot.plexus?.active_connections_as_of?.slice(0, 10),
          alreadyLive =
            hasPipeline && countDate && countDate > snapshot.as_of
              ? (snapshot.plexus.services || []).filter(
                  (s) =>
                    s.install_date &&
                    s.install_date > snapshot.as_of &&
                    s.install_date <= countDate &&
                    s.install_date.slice(0, 7) === month,
                ).length
              : 0;
        const additions = Math.max(0, row.connections - alreadyLive),
          lost = Math.min(opening, Math.max(known, estimated));
        active = Math.max(0, opening + additions - lost);
        serviceMonths.set(month, {
          ...row,
          opening_connections: round(opening),
          closing_connections: round(active),
          lost_connections: round(lost),
          projected_connection_additions: round(additions),
          churn_rate: churnModel.monthly_rate,
          churn_basis: churnModel.basis,
          churn_reference_connections: churnModel.reference_connections,
        });
        through = month;
      }
      return serviceMonths.get(period);
    }
    for (let month = monthAdd(baseMonth, 1); month <= last; month = monthAdd(month, 1)) {
      const physical = serviceStat(month),
        period = hasPipeline ? monthAdd(month, -1) : month;
      const income = hasPipeline ? serviceStat(period) : physical,
        started = month >= m.start.slice(0, 7);
      const knownEnds = cents(
        (snapshot.recurring_sales?.templates || [])
          .filter((t) => t.end && t.end.slice(0, 7) === monthAdd(month, -1) && t.end >= baseMonth + '-01')
          .reduce((sum, t) => sum + monthlyTemplate(t), 0),
      );
      // Known cancellations and Xero schedule endings sit inside the churn allowance.
      const loss = started ? Math.max(cents(income.churn), knownEnds) : knownEnds;
      const tariff = tariffMovement(snapshot, m.vat_rate, month);
      balance = Math.max(
        0,
        balance +
          (rule.overrides?.[month]?.skip_growth ? 0 : (started ? cents(income.new_recurring) : 0) - loss) +
          cents(tariff),
      );
      const feeLag = plan.cash_timing?.installation_lag || 0,
        feeMonth = monthAdd(month, -feeLag),
        feeStat = feeLag ? serviceStat(feeMonth) : physical;
      byMonth.set(month, {
        ...physical,
        fees: feeStat.fees,
        fee_service_period: feeMonth,
        new_recurring: income.new_recurring,
        churn: income.churn,
        net: round(income.new_recurring - loss / 100 + tariff),
        growth_rule: income.growth_rule,
        install_growth_rule: physical.growth_rule,
        tariff_change: tariff,
        mrr_service_period: period,
        known_ends: knownEnds / 100,
        effective_churn: loss / 100,
        churn_opening_connections: income.opening_connections,
        churn_lost_connections: income.lost_connections,
        recurring: balance / 100,
        started,
        income_source: income.source || 'assumptions',
      });
    }
    return {
      months: months.map(
        (month) =>
          byMonth.get(month) || {
            ...stats(m, month),
            recurring: baseline,
            known_ends: 0,
            effective_churn: 0,
            started: false,
          },
      ),
      byMonth,
      churnModel,
    };
  }

  function trend(model, lookback = model.lookback || 6) {
    const rows = [...(model.history || [])].sort((a, b) => a.month.localeCompare(b.month)).slice(-lookback);
    const avg = (key) => (rows.length ? rows.reduce((sum, r) => sum + r[key], 0) / rows.length : 0);
    return {
      rows,
      count: rows.length,
      growth: avg('growth'),
      churn: avg('churn'),
      net: avg('net'),
      installs: avg('installs'),
      new_customers: avg('new_customers'),
      lost_customers: avg('lost_customers'),
    };
  }
  function fitHistory(model) {
    const copy = JSON.parse(JSON.stringify(model)),
      t = trend(copy);
    if (!t.count) throw Error('No sales history is available for calibration.');
    const low = copy.products.find((p) => p.id === 'res150');
    if (low) {
      const other = copy.products
        .filter((p) => p.id !== low.id)
        .reduce((sum, p) => sum + p.sales_count / p.sales_period, 0);
      low.sales_count = Math.max(0, Math.round(t.installs - other));
      low.sales_period = 1;
    }
    copy.churn = t.churn;
    copy.churn_includes_vat = copy.history_includes_vat;
    copy.calibration = 0;
    copy.calibration_includes_vat = copy.history_includes_vat;
    const raw = stats({ ...copy, growth_rules: [] }, copy.start.slice(0, 7)).product_recurring;
    const target = cash(t.growth, copy.history_includes_vat, copy.vat_rate);
    copy.calibration = round((target - raw) / (copy.history_includes_vat ? 1 : 1 + copy.vat_rate / 100));
    copy.reference_connections = t.installs;
    return copy;
  }
  return {
    round,
    monthAdd,
    cash,
    validateGrowthRules,
    growthRule,
    validateChurn,
    churnAssumptions,
    stats,
    tariffAdjustment,
    tariffMovement,
    pipelineStats,
    project,
    trend,
    fitHistory,
  };
});
