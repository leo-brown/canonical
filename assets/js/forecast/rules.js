/** Core cashflow forecast engine: combine imported history with dated assumptions and aggregate the results. */
(function (root, factory) {
  'use strict';
  const common = typeof module === 'object' && module.exports;
  const utils = common ? require('./forecast-utils.js') : root.CanonicalForecastUtils;
  const tree = common ? require('./forecast-hierarchy.js') : root.CanonicalForecastHierarchy;
  const schedulesMath = common
    ? require('./forecast-schedules.js')
    : root.CanonicalForecastSchedules;
  const receipts = common ? require('../sales/sales-receipts.js') : root.CanonicalSalesReceipts;
  const financingMath = common ? require('../financing/financing-models.js') : root.CanonicalFinancingModels;
  const vatMath = common ? require('./vat.js') : root.CanonicalVAT;
  const billsMath = common ? require('./payables.js') : root.CanonicalPayables;
  const timingMath = common ? require('./cash-timing.js') : root.CanonicalCashTiming;
  const equityMath = common ? require('../financing/equity.js') : root.CanonicalEquity;
  const directorPayMath = common ? require('../business/director-pay.js') : root.CanonicalDirectorPay;
  const directorMath = common
    ? require('../business/director-commitments.js')
    : root.CanonicalDirectorCommitments;
  const stockMath = common ? require('../sales/stock-model.js') : root.CanonicalStockModels;
  const borrowingMath = common
    ? require('../financing/borrowing-adjustments.js')
    : root.CanonicalBorrowingAdjustments;
  const overdraftMath = common ? require('../financing/overdraft.js') : root.CanonicalOverdraft;
  const pipeMath = common ? require('../financing/pipe-advance.js') : root.CanonicalPipeAdvance;
  const api = factory(
    utils,
    tree,
    schedulesMath,
    receipts,
    financingMath,
    vatMath,
    billsMath,
    timingMath,
    equityMath,
    directorPayMath,
    directorMath,
    stockMath,
    borrowingMath,
    overdraftMath,
    pipeMath,
  );
  if (common) module.exports = api;
  else root.CashflowRules = api;
})(
  typeof globalThis !== 'undefined' ? globalThis : this,
  function (
    utils,
    tree,
    schedulesMath,
    receipts,
    financingMath,
    vatMath,
    billsMath,
    timingMath,
    equityMath,
    directorPayMath,
    directorMath,
    stockMath,
    borrowingMath,
    overdraftMath,
    pipeMath,
  ) {
    'use strict';
    const { round, cents, monthIndex, monthAdd, dayInMonth } = utils;
    const { hierarchy, ancestors, presentation, ruleFor, sumGroups } = tree;
    const { recurringRepayment, scheduled, loanSchedule, growthSteps, applyOverrides, salesShare } =
      schedulesMath;
    const {
      buildReceiptParts,
      invoiceDue,
      receiptAllocations,
      recurringSchedule,
      recurringRunRate,
      monthlyIncome,
      effectiveIncomeRule,
    } = receipts;

    function addProductCosts(
      snapshot,
      plan,
      map,
      future,
      actual,
      months,
      projection,
      resolved,
      stockInfo,
    ) {
      if (!plan.sales_model?.enabled || !projection) return;
      if (!map.has('cogs'))
        throw Error('The cost-of-sales group is required for the product model.');
      const model = plan.sales_model,
        current = snapshot.as_of.slice(0, 7),
        credit = months.map(() => 0),
        cost = months.map(() => 0);
      const selected = new Set(model.replace_ids || []);
      // Fixed supplier contracts cannot be removed as an embedded installation allowance.
      const eligible = [...map.values()].filter(
        (row) =>
          row.kind === 'line' &&
          !row.sales_model_component &&
          ancestors(row, map).some((a) => a.id === 'cogs') &&
          resolved.get(row.id)?.connection_cost_eligible !== false,
      );
      if (model.cost_mode === 'replace') {
        if (!selected.size)
          throw Error('Select the included connection-cost rows before using replacement mode.');
        for (const id of selected) {
          const node = map.get(id);
          if (
            !node ||
            !ancestors(node, map).some((row) => row.id === 'cogs') ||
            node.sales_model_component
          )
            throw Error('Select existing cost-of-sales rows to replace.');
        }
      }
      for (let i = 0; i < months.length; i++) {
        const stat = projection.months[i];
        if (months[i] <= current || !stat.started || plan.rules?.cogs?.frequency === 'excluded')
          continue;
        const stock = (stockInfo?.embedded || [])
          .filter((entry) => entry.month === months[i])
          .reduce((sum, entry) => sum + entry.amount, 0);
        cost[i] = -cents(Math.max(0, stat.connection_cost - stock));
        credit[i] =
          model.cost_mode === 'delta'
            ? Math.min(
                cents(stat.reference_cost),
                eligible.reduce((sum, row) => sum + Math.max(0, -future.get(row.id)[i]), 0),
              )
            : eligible
                .filter((row) => ancestors(row, map).some((a) => selected.has(a.id)))
                .reduce((sum, row) => sum + Math.max(0, -future.get(row.id)[i]), 0);
      }
      const group = {
        id: 'cogs:product-model',
        parent: 'cogs',
        kind: 'group',
        label: 'Connection costs · sales model',
        sales_model_component: true,
      };
      const rows = [
        group,
        {
          id: 'cogs:product-model:included',
          parent: group.id,
          kind: 'line',
          label:
            model.cost_mode === 'delta'
              ? 'Reference connection allowance removed'
              : 'Selected forecast costs replaced',
          sales_model_component: true,
        },
        {
          id: 'cogs:product-model:forecast',
          parent: group.id,
          kind: 'line',
          label: 'Forecast connections × cost per connection',
          sales_model_component: true,
        },
      ];
      for (const row of rows) {
        if (map.has(row.id)) throw Error('A product model row ID conflicts with an existing item.');
        map.set(row.id, row);
        actual.set(
          row.id,
          months.map(() => 0),
        );
        future.set(
          row.id,
          row === group ? months.map(() => 0) : row.id.endsWith('included') ? credit : cost,
        );
        resolved.set(row.id, { frequency: 'product', base: 0 });
      }
      sumGroups(map, future);
    }

    function adjustedSnapshot(snapshot, plan) {
      return borrowingMath?.apply(snapshot, plan) || snapshot;
    }

    // Apply the validated borrowing-derived overrides on a working plan rather than mutating the saved rules.
    function adjustedPlan(snapshot, plan) {
      const info = snapshot.borrowingAdjustmentInfo;
      if (plan._borrowingPrepared || !info) return plan;
      const overrides = { ...info.rule_overrides };
      for (const config of plan.borrowing_adjustments || [])
        if (!info.adjustments.some((row) => row.id === config.id && row.status === 'applied'))
          overrides[config.target_loan_id] = {
            ...plan.rules?.[config.target_loan_id],
            frequency: 'excluded',
          };
      return { ...plan, _borrowingPrepared: true, rules: { ...plan.rules, ...overrides } };
    }

    // Apply inherited group-level adjustments after the individual forecast rows have been prepared.
    function applyGroupAdjustments(
      snapshot,
      plan,
      map,
      future,
      actual,
      months,
      resolved,
      allocation,
    ) {
      // A fixed pound increase on a group is applied once to the group total.
      // Explicit adjustment rows keep every displayed total equal to its children.
      const groups = [...map.values()]
        .filter((row) => row.kind === 'group')
        .sort((a, b) => ancestors(b, map).length - ancestors(a, map).length);
      for (const node of groups) {
        const saved = plan.rules?.[node.id];
        if (!saved) continue;
        const rule = effectiveIncomeRule(snapshot, saved, node.id, allocation);
        const direction =
          rule.sign ||
          (ancestors(node, map).some((row) => row.id === 'sales')
            ? 1
            : Math.sign(future.get(node.id).find((value) => value !== 0)) || -1);
        let timedGrowth = null;
        if (
          node.id === 'sales:recurring' &&
          rule.increment &&
          plan.cash_timing &&
          timingMath &&
          !plan.sales_model?.enabled
        ) {
          timedGrowth = months.map(() => 0);
          for (let i = 0; i < months.length; i++) {
            const month = months[i],
              date = timingMath.receipt(month + '-01', month + '-01', plan.cash_timing).date;
            if (date <= snapshot.as_of) continue;
            const target = months.indexOf(date.slice(0, 7));
            if (target >= 0)
              timedGrowth[target] += cents(direction * rule.increment * growthSteps(rule, month));
          }
        }
        const adjustment = months.map((m, i) => {
          let total = future.get(node.id)[i];
          if (
            rule.increment &&
            rule.frequency !== 'excluded' &&
            !(
              plan.sales_model?.enabled &&
              ['sales:recurring', 'sales:non_recurring'].includes(node.id)
            )
          )
            total += timedGrowth
              ? timedGrowth[i]
              : cents(direction * rule.increment * growthSteps(rule, m));
          const one = [total];
          applyOverrides(
            one,
            { overrides: { [m]: rule.overrides?.[m] } },
            [m],
            [actual.get(node.id)[i]],
            direction,
          );
          return one[0] - future.get(node.id)[i];
        });
        if (
          (rule.increment &&
            !(
              plan.sales_model?.enabled &&
              ['sales:recurring', 'sales:non_recurring'].includes(node.id)
            )) ||
          rule.overrides
        ) {
          const id = 'adjustment:' + node.id;
          map.set(id, {
            id,
            parent: node.id,
            kind: 'line',
            label: 'Planned growth / month adjustments',
            adjustment_for: node.id,
            history: {},
          });
          future.set(id, adjustment);
          actual.set(
            id,
            months.map(() => 0),
          );
          resolved.set(id, { frequency: 'adjustment', base: 0 });
          for (const parent of ancestors(node, map)) {
            const total = future.get(parent.id);
            adjustment.forEach((value, i) => (total[i] += value));
          }
        }
      }
    }

    // Model wrappers prepare one overlay at a time, then re-enter this same pipeline.
    // Keep this ordering: equity, director pay, borrowing allocation, overdraft, debt.
    function forecast(snapshot, plan, view = {}) {
      if (plan.financing_models?.some((c) => c.type === 'equity'))
        return equityMath.forecast(snapshot, plan, view, forecast);
      if (plan.director_pay?.enabled && !plan._directorPrepared)
        return directorPayMath.forecast(snapshot, plan, view, forecast);
      snapshot = adjustedSnapshot(snapshot, plan);
      plan = adjustedPlan(snapshot, plan);
      if (plan.financing_models?.some((c) => c.type === 'overdraft'))
        return overdraftMath.forecast(snapshot, plan, view, forecast);
      if (plan.financing_models?.length) {
        const prepared = financingMath.prepare(snapshot, plan, {
            hierarchy,
            ruleFor,
            loanSchedule,
            monthAdd,
            dayInMonth,
            ancestors,
            fitReceiptParts: receipts.fitReceiptParts,
            adjustedSnapshot,
            adjustedPlan,
            forecast,
          }),
          result = forecast(snapshot, prepared.plan, view);
        for (const info of prepared.models)
          if (info.config.type === 'sales_advance')
            Object.assign(info, result.pipeInfo?.find((p) => p.id === info.id) || {});
        result.financingModels = prepared.models;
        return result;
      }
      // Work in integer pennies until the display result is assembled.
      const map = hierarchy(snapshot, plan),
        current = snapshot.as_of.slice(0, 7),
        currentIndex = monthIndex(current),
        start = view.start || current,
        horizon = view.horizon || plan.horizon || 12;
      const end = monthAdd(start, horizon - 1),
        count = Math.max(plan.horizon || 12, monthIndex(end) - currentIndex + 1);
      if (count > 600) throw Error('Choose a forecast within the next 50 years.');
      const futureMonths = Array.from({ length: count }, (_, i) => monthAdd(current, i));
      const future = new Map([...map.keys()].map((id) => [id, Array(count).fill(0)]));
      const actual = new Map(
        [...map.values()].map((node) => {
          const history = node.history || {};
          // Most historic rows have no cash in these future months. Preserve
          // zero/falsy semantics without repeatedly converting zero to pennies.
          return [node.id, futureMonths.map((m) => (history[m] ? cents(history[m]) : 0))];
        }),
      );
      const resolved = new Map(),
        schedules = new Map(),
        shareInfo = new Map(),
        warnings = [],
        allocation = receiptAllocations(snapshot, plan);
      const recurring = monthlyIncome(snapshot, plan, futureMonths, allocation);
      // Resolve each leaf before any derived group/model cash is applied.
      for (const node of map.values()) {
        if (node.kind !== 'line') continue;
        const rawRule = ruleFor(node, map, plan, snapshot.as_of),
          rule = allocation.overrides.has(node.id)
            ? effectiveIncomeRule(snapshot, rawRule, node.id, allocation)
            : rawRule;
        resolved.set(node.id, rule);
        let line;
        if (rule.frequency === 'sales_share' || node.reimbursement_of) continue;
        if (node.forecast_source === 'recurring_sales') {
          line = recurring[node.sales_kind] || futureMonths.map(() => 0);
          if (rule.growth && !plan.sales_model?.enabled)
            line = line.map((value, i) =>
              i === 0
                ? value
                : Math.round(
                    value *
                      Math.pow(
                        1 + Number(rule.growth) / 100,
                        rule.growth_period === 'monthly' ? i : i / 12,
                      ),
                  ),
            );
          if (ancestors(node, map).some((row) => plan.rules?.[row.id]?.frequency === 'excluded'))
            line = futureMonths.map(() => 0);
        } else if (rule.frequency === 'loan' && rule.loan) {
          const result = loanSchedule(rule, futureMonths, snapshot.as_of, node.history || {});
          line = result.values;
          // The schedule remains regular instalments only. In the main cashflow, dated
          // modelled principal is paid on this lender row; loan details display it separately.
          if (view.includePrincipalCash !== false)
            for (const payment of rule.model_principal_payments || []) {
              const i = futureMonths.indexOf(payment.date.slice(0, 7));
              if (i >= 0 && payment.date > snapshot.as_of) line[i] -= cents(payment.amount);
            }
          schedules.set(node.id, result.schedule);
          warnings.push(...result.warnings.map((text) => node.label + ': ' + text));
        } else {
          line = scheduled(rule, futureMonths, snapshot.as_of, recurringRepayment(node, rule));
          if (rule.increment)
            line = line.map((value, i) =>
              value
                ? cents(
                    value / 100 +
                      rule.increment * growthSteps(rule, futureMonths[i]) * (rule.sign || -1),
                  )
                : 0,
            );
        }
        applyOverrides(line, rule, futureMonths, actual.get(node.id), rule.sign || -1);
        // A recurring loan due earlier this month is still payable until cash is
        // recorded. Reconcile the whole monthly target, including dated fees, once.
        // Explicit month totals already deduct actuals in applyOverrides.
        if (
          recurringRepayment(node, rule) &&
          !rule.overrides?.[current]?.exclude &&
          rule.overrides?.[current]?.amount === undefined
        )
          line[0] = Math.min(0, line[0] - Math.min(0, actual.get(node.id)[0]));
        future.set(node.id, line);
      }
      sumGroups(map, actual);
      sumGroups(map, future);
      // Physical stock costs precede the sales-model allowance replacement.
      const stockInfo = stockMath?.apply(
        snapshot,
        plan,
        map,
        future,
        actual,
        futureMonths,
        resolved,
        recurring.product,
        { ancestors, monthAdd, dayInMonth },
      );
      addProductCosts(
        snapshot,
        plan,
        map,
        future,
        actual,
        futureMonths,
        recurring.product,
        resolved,
        stockInfo,
      );
      // Group targets and growth precede sales-linked repayments.
      applyGroupAdjustments(
        snapshot,
        plan,
        map,
        future,
        actual,
        futureMonths,
        resolved,
        allocation,
      );
      // Sales are final at this point. Later borrowing, cost and tax stages
      // do not reschedule income, so consumers can share these dated receipts.
      const receiptParts = buildReceiptParts(snapshot, plan, map, future, futureMonths, recurring);
      for (const node of map.values()) {
        const rule = resolved.get(node.id);
        if (rule?.frequency !== 'sales_share') continue;
        const basis = map.get(rule.share?.basis);
        if (
          !basis ||
          basis.kind !== 'group' ||
          !ancestors(basis, map).some((row) => row.id === 'sales') ||
          ancestors(node, map).some((row) => row.id === basis.id)
        )
          throw Error('Choose a sales group outside the loan repayments as the repayment basis.');
        const eligible = receipts.capitalCollections(
          snapshot,
          plan,
          map,
          future,
          futureMonths,
          receiptParts,
          node,
          rule,
          allocation,
        );
        const sales = eligible
          ? futureMonths.map((m) =>
              eligible
                .filter((p) => p.date.slice(0, 7) === m)
                .reduce((sum, p) => sum + cents(p.amount), 0),
            )
          : future.get(basis.id);
        const result = salesShare(
          rule,
          futureMonths,
          snapshot.as_of,
          sales,
          node.cash_events || [],
          actual.get(node.id),
        );
        if (eligible) {
          result.eligible = eligible;
          result.lender_date = rule.share.as_of;
          result.cash = receipts.capitalCash(snapshot, node, rule, result, futureMonths, eligible);
        }
        future.set(node.id, result.values);
        schedules.set(node.id, result.schedule);
        shareInfo.set(node.id, result);
      }
      const pipeInfo = pipeMath.apply(
        snapshot,
        plan,
        map,
        future,
        futureMonths,
        resolved,
        schedules,
        shareInfo,
        receiptParts,
        { ancestors, dayInMonth, fitReceiptParts: receipts.fitReceiptParts },
      );
      sumGroups(map, future);
      // Apply obligations against the completed operating/financing forecast.
      const directorCommitmentsInfo = directorMath?.apply(
        snapshot,
        plan,
        map,
        future,
        actual,
        futureMonths,
        resolved,
      );
      if (directorCommitmentsInfo) sumGroups(map, future);
      const billsInfo = billsMath?.apply(
        snapshot,
        plan,
        map,
        future,
        actual,
        futureMonths,
        resolved,
        {
          ancestors,
          dayInMonth,
          presentation,
        },
      );
      if (billsInfo) sumGroups(map, future);
      const vatInfo = vatMath.apply(snapshot, plan, map, future, actual, futureMonths, {
        ancestors,
        monthAdd,
        dayInMonth,
        billsInfo,
      });
      if (vatInfo) sumGroups(map, future);
      // A loan receivable reimburses the actual and scheduled lender payment.
      // Derive it after all lender adjustments so renegotiated terms and the
      // capped final payment are automatically mirrored, without a second loan.
      let mirrored = false;
      for (const node of map.values()) {
        if (!node.reimbursement_of) continue;
        const lender = map.get(node.reimbursement_of);
        if (!lender || lender.kind !== 'line' || lender.reimbursement_of) throw Error('A linked loan reimbursement is missing its lender payment.');
        const payments = future.get(lender.id), recorded = actual.get(lender.id), receipts = actual.get(node.id);
        future.set(node.id, payments.map((amount, i) => Math.max(0, -amount - recorded[i] - Math.max(0, receipts[i]))));
        mirrored = true;
      }
      if (mirrored) sumGroups(map, future);
      // Roll forward from actual bank cash; historical rows are display evidence.
      const roots = [...map.values()].filter((row) => !row.parent),
        futureNet = futureMonths.map((_, i) =>
          roots.reduce((sum, row) => sum + future.get(row.id)[i], 0),
        );
      let cash = cents(snapshot.cash);
      const futureOpening = [],
        futureClosing = [];
      for (let i = 0; i < futureMonths.length; i++) {
        futureOpening.push(cash);
        cash += futureNet[i];
        cents(cash / 100);
        futureClosing.push(cash);
      }
      // Project the requested window only after calculating the full cash path.
      const months = Array.from({ length: horizon }, (_, i) => monthAdd(start, i)),
        // Month offsets are identical for every row. Parse them once per view.
        viewOffsets = months.map((month) => monthIndex(month) - currentIndex);
      const actualValues = new Map(),
        forecastValues = new Map(),
        values = new Map();
      for (const node of map.values()) {
        const a = Array(months.length).fill(0);
        for (let i = 0; i < months.length && viewOffsets[i] <= 0; i++)
          a[i] = cents(node.history?.[months[i]] || 0);
        const series = future.get(node.id),
          f = months.map((m, i) => (m < current ? 0 : series[viewOffsets[i]] || 0));
        actualValues.set(node.id, a);
        forecastValues.set(node.id, f);
        values.set(
          node.id,
          a.map((value, i) => value + f[i]),
        );
      }
      sumGroups(map, actualValues);
      sumGroups(map, values);
      const net = months.map((_, i) => roots.reduce((sum, row) => sum + values.get(row.id)[i], 0));
      const positionAdjustments = months.map((m) =>
        m === current ? cents(snapshot.cash_history?.[m]?.adjustment || 0) + 0 : 0,
      );
      const opening = months.map((m, i) =>
        m <= current
          ? snapshot.cash_history?.[m]?.opening !== undefined
            ? cents(snapshot.cash_history[m].opening)
            : m === current
              ? cents(snapshot.cash) -
                roots.reduce((sum, row) => sum + actualValues.get(row.id)[i], 0)
              : 0
          : futureOpening[viewOffsets[i]],
      );
      const closing = months.map((m, i) =>
        m < current ? opening[i] + net[i] : futureClosing[viewOffsets[i]],
      );
      // Convert output series to pounds only at the public API boundary.
      for (const source of [values, actualValues, forecastValues])
        for (const [id, series] of source)
          source.set(
            id,
            series.map((value) => value / 100),
          );
      return {
        receiptParts,
        ...(pipeInfo.length ? { pipeInfo } : {}),
        stockInfo,
        borrowingAdjustmentInfo: snapshot.borrowingAdjustmentInfo,
        directorCommitmentsInfo,
        billsInfo,
        vatInfo,
        productProjection: recurring.product,
        map,
        months,
        values,
        actualValues,
        forecastValues,
        resolved,
        schedules,
        shareInfo,
        warnings,
        futureMonths,
        net: net.map((value) => value / 100),
        positionAdjustments: positionAdjustments.map((value) => value / 100),
        opening: opening.map((value) => value / 100),
        closing: closing.map((value) => value / 100),
      };
    }

    return {
      adjustedSnapshot,
      adjustedPlan,
      round,
      monthAdd,
      dayInMonth,
      hierarchy,
      ancestors,
      presentation,
      ruleFor,
      recurringRepayment,
      scheduled,
      loanSchedule,
      salesShare,
      invoiceDue,
      recurringSchedule,
      monthlyIncome,
      recurringRunRate,
      forecast,
    };
  },
);
