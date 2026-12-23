/** Prepare financing scenarios and generated cashflow rules for the forecast engine. */
(function (root, factory) {
  'use strict';
  const common = typeof module === 'object' && module.exports;
  const math = common ? require('./loan-math.js') : root.CanonicalLoanMath,
    revolving = common ? require('./revolving-credit.js') : root.CanonicalRevolvingCredit,
    rates = common ? require('./borrowing-rates.js') : root.CanonicalBorrowingRates,
    pipe = common ? require('./pipe-advance.js') : root.CanonicalPipeAdvance;
  const api = factory(math, revolving, rates, pipe);
  if (common) module.exports = api;
  else root.CanonicalFinancingModels = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (math, revolving, rates, pipe) {
  'use strict';
  const cents = (n) => Math.round((Math.abs(n) + Number.EPSILON) * 100) * Math.sign(n),
    index = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
  function repaymentTiming(config) {
    if (!config.drawdown || !config.first_payment || config.first_payment <= config.drawdown)
      throw Error('The first payment must follow the drawdown.');
    if (!Number.isInteger(config.term) || config.term < 1 || config.term > 600)
      throw Error('Enter a repayment term between 1 and 600 months.');
    const basis = config.term_basis === undefined ? 'total' : config.term_basis;
    if (!['total', 'repayments'].includes(basis)) throw Error('Unknown loan term basis.');
    const deferred_months = Math.max(0, index(config.first_payment) - index(config.drawdown) - 1);
    if (config.repayment_style === 'interest_then_amortising') {
      const date = config.capital_start;
      if (
        basis !== 'repayments' ||
        typeof date !== 'string' ||
        !/^20\d{2}-\d{2}-\d{2}$/.test(date) ||
        Number.isNaN(Date.parse(date)) ||
        new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date
      )
        throw Error('Enter the capital repayment start date and capital repayment term.');
      const interest_only_months = index(date) - index(config.first_payment);
      if (interest_only_months < 1 || interest_only_months + config.term > 600)
        throw Error(
          'Capital repayments must start in a later month; keep the whole schedule within 600 months.',
        );
      return {
        deferred_months,
        interest_only_months,
        capital_months: config.term,
        repayment_months: interest_only_months + config.term,
      };
    }
    // Old plans used a total term including deferral. Keep their saved schedules
    // intact; new editor saves count repayments from the first payment instead.
    const repayment_months = basis === 'repayments' ? config.term : config.term - deferred_months;
    if (!Number.isInteger(repayment_months) || repayment_months < 1)
      throw Error('The first payment must fall within the total loan term.');
    return { deferred_months, repayment_months };
  }
  // Resolve the existing loan and its rule to estimate a refinance target from the shared evidence.
  function quoteTarget(snapshot, plan, config, R, map, ledger, target) {
    const node = map.get(target),
      loan = snapshot.loans?.find(
        (l) => l.line_id === target || (node?.loan_family && l.name === node.loan_family),
      );
    if (!node || !loan)
      throw Error(
        'A selected loan is no longer available in Xero. Review the refinance selections.',
      );
    if (!Number.isFinite(loan.balance))
      throw Error('The latest Xero balance for ' + loan.name + ' is unavailable.');
    const original = R.ruleFor(node, map, plan, snapshot.as_of);
    if (original.frequency !== 'loan' || !original.loan)
      throw Error(
        'Enter fixed repayment terms for ' + loan.name + ' before modelling its settlement.',
      );
    const partial = config.partial_repayments || {},
      previous = ledger.get(target) || [],
      timing = {
        ...original,
        loan: { ...original.loan, balance: Math.max(0, loan.balance) },
        model_principal_payments: previous,
      },
      last = index(config.drawdown) - index(snapshot.as_of),
      until = Array.from({ length: Math.max(1, last + 1) }, (_, i) =>
        R.monthAdd(snapshot.as_of, i),
      );
    const prior = R.loanSchedule(timing, until, snapshot.as_of, node.history || {}).schedule;
    let balance = cents(Math.max(0, loan.balance));
    for (let i = 0; i < until.length; i++)
      if (prior[i].cash) {
        for (const p of prior[i].cash) if (p.date < config.drawdown) balance -= cents(p.principal);
      } else if (
        R.dayInMonth(until[i], Number((original.anchor || snapshot.as_of).slice(8, 10))) <
        config.drawdown
      )
        balance -= cents(prior[i].principal);
    for (const p of previous) if (p.date <= config.drawdown) balance -= cents(p.amount);
    balance = Math.max(0, balance);
    const requested = Object.prototype.hasOwnProperty.call(partial, target)
      ? cents(partial[target])
      : balance;
    if (requested < 0 || !Number.isFinite(requested))
      throw Error('Enter a valid repayment for ' + loan.name + '.');
    const amount = Math.min(balance, requested);
    return {
      loan_id: target,
      name: loan.name,
      amount: amount / 100,
      balance_before: balance / 100,
      remaining: (balance - amount) / 100,
      fully_repaid: amount === balance,
      already_repaid: balance === 0,
      monthly_payment:
        original.loan.payment || math.payment(loan.balance, original.loan.rate, original.loan.term),
      rate: original.loan.rate,
      date: config.drawdown,
    };
  }
  // Prepare enabled financing assumptions on a working plan before the final forecast pass.
  function prepare(snapshot, plan, R, preview = null) {
    snapshot = R.adjustedSnapshot?.(snapshot, plan) || snapshot;
    plan = R.adjustedPlan?.(snapshot, plan) || plan;
    const effective = {
        ...plan,
        financing_models: [],
        _pipe_models: [],
        _pipe_results: {},
        rules: { ...plan.rules },
        manuals: [...(plan.manuals || [])],
        groups: [...(plan.groups || [])],
      },
      map = R.hierarchy(snapshot, plan),
      ledger = new Map(),
      lookup = new Map();
    const configs = plan.financing_models || [],
      ordered = configs
        .map((config, order) => ({ config, order }))
        .sort((a, b) => a.config.drawdown.localeCompare(b.config.drawdown) || a.order - b.order);
    const isAutomatic = (c) =>
      ['revolving', 'sales_advance'].includes(c.type) &&
      (c.strategy === 'buffer' ||
        (c.interest_basis === 'flat' && c.redraw_capital && c.redraw_policy === 'cash_buffer'));
    const automatic = ordered.filter(
        ({ config: c }) =>
          c.enabled &&
          isAutomatic(c) &&
          (c.type === 'sales_advance' || c.drawdown > snapshot.as_of),
      ),
      bufferResults = new Map();
    if (automatic.length) {
      const end = automatic.reduce((latest, { config: c }) => {
          const date = revolving.addMonths(
            c.drawdown,
            c.type === 'sales_advance' ? c.cover_months + 24 : c.term,
          );
          return date > latest ? date : latest;
        }, snapshot.as_of),
        count = index(end) - index(snapshot.as_of) + 1;
      // Remove all automatic facilities from the baseline to avoid recursion. If
      // several are selected, earlier facilities get first use of the cash buffer.
      const baseline = R.forecast(
        snapshot,
        {
          ...plan,
          financing_models: configs.filter((c) => !isAutomatic(c)),
        },
        { start: snapshot.as_of.slice(0, 7), horizon: count },
      );
      for (const { config: c } of automatic) {
        const facility =
          c.type === 'sales_advance'
            ? pipe.buildBuffer(c, baseline, snapshot, R)
            : revolving.calculate(c, c.strategy, baseline);
        bufferResults.set(c.id, facility);
        baseline.closing = baseline.months.map(
          (month, i) =>
            baseline.closing[i] +
            facility.cash
              .filter((t) => t.date.slice(0, 7) <= month)
              .reduce((sum, t) => sum + cents(t.amount), 0) /
              100,
        );
      }
    }
    for (const { config } of ordered) {
      const group = 'scenario:' + config.id,
        repayment = group + ':repayments',
        drawdown = group + ':advance';
      const info = {
        id: config.id,
        config,
        group_id: group,
        payment_id: repayment,
        drawdown_id: drawdown,
        effective: false,
        error: null,
        settlements: [],
        schedule: [],
        payment: 0,
        total_payment: 0,
        total_interest: 0,
        surplus: config.amount - config.fees,
        funding_shortfall: 0,
      };
      lookup.set(config.id, info);
      // Editor previews share the exact settlement calculation, but stop before
      // applying the draft offer or reserving any of its candidate repayments.
      if (preview?.id === config.id)
        return {
          error: null,
          quotes: preview.targets.map((target) => {
            try {
              return {
                ...quoteTarget(snapshot, plan, config, R, map, ledger, target),
                error: null,
              };
            } catch (e) {
              return {
                loan_id: target,
                date: config.drawdown,
                balance_before: null,
                amount: null,
                remaining: null,
                error: e.message,
              };
            }
          }),
        };
      try {
        if (config.type === 'sales_advance') {
          pipe.validate(config);
          effective._pipe_models.push(config);
          if (config.strategy === 'buffer' && config.enabled) {
            effective._pipe_results[config.id] = bufferResults.get(config.id);
          }
          if (config.enabled) {
            if (map.has(group) || effective.groups.some((g) => g.id === group))
              throw Error('A model ID conflicts with an existing cashflow row.');
            effective.groups.push({
              id: group,
              parent: 'financing',
              label: config.name + ' · receivables advance',
              financing_model_id: config.id,
            });
            for (const [id, label] of [
              [drawdown, config.drawdowns ? 'Staged advances received' : 'Net advance received'],
              [repayment, 'Recurring Direct Debit repayments'],
            ]) {
              if (map.has(id)) throw Error('A model row conflicts with an existing cashflow item.');
              effective.manuals.push({ id, parent: group, label, financing_model_id: config.id });
              effective.rules[id] = {
                frequency: 'excluded',
                base: 0,
                sign: id === drawdown ? 1 : -1,
                anchor: config.drawdown,
                note:
                  (config.drawdowns
                    ? 'Staged future advances assume repeat funding at the captured pricing. '
                    : '') +
                  'Pipe: fixed fee added to the repayment cap. Only monthly recurring Direct Debit receipts drive repayments; annual events and installation fees are excluded.',
              };
            }
          }
          continue;
        }
        if (config.type === 'revolving') {
          // Dormant automatic policies are previewed explicitly in their editor.
          if (!config.enabled && isAutomatic(config) && !preview) {
            info.pending_preview = true;
            continue;
          }
          if (config.drawdown <= snapshot.as_of) {
            info.error =
              'Move the facility start after the latest Xero snapshot to include this model.';
            continue;
          }
          const facility =
            isAutomatic(config) && config.enabled
              ? bufferResults.get(config.id)
              : revolving.calculate(config);
          Object.assign(info, {
            facility,
            schedule: facility.schedule,
            principal: facility.peak_balance,
            repayment_principal: facility.total_drawn,
            total_interest: facility.total_interest,
            payment_interest: facility.total_interest,
            total_fees: facility.total_fees,
            total_payment: facility.schedule.reduce((sum, p) => sum + cents(p.payment), 0) / 100,
            payment: facility.periods[0]?.interest || 0,
          });
          if (!config.enabled) continue;
          if (map.has(group) || effective.groups.some((g) => g.id === group))
            throw Error('A model ID conflicts with an existing cashflow row.');
          effective.groups.push({
            id: group,
            parent: 'financing',
            label: config.name + ' · revolving facility',
            financing_model_id: config.id,
          });
          for (const row of revolving.forecastRows(config, facility)) {
            const id = group + ':' + row.suffix;
            if (map.has(id))
              throw Error('A facility row conflicts with an existing cashflow item.');
            effective.manuals.push({
              id,
              parent: group,
              label: row.label,
              financing_model_id: config.id,
            });
            effective.rules[id] = row.rule;
          }
          info.effective = true;
          continue;
        }
        if (config.amount === 0 && !config.enabled) {
          info.pending_amount = true;
          throw Error('Enter the loan amount to calculate this offer.');
        }
        rates.validate(config);
        if (
          config.repayment_style !== undefined &&
          !['amortising', 'interest_only', 'interest_then_amortising'].includes(
            config.repayment_style,
          )
        )
          throw Error(
            'Choose monthly capital and interest, or interest only with principal at the end.',
          );
        if (
          !(config.amount > 0) ||
          !Number.isInteger(config.term) ||
          config.term < 1 ||
          config.term > 600 ||
          config.fees < 0 ||
          config.fees > config.amount
        )
          throw Error('Check the loan amount, rate, term and fees.');
        const grantPercent = config.grant_percent ?? 0;
        if (!(grantPercent >= 0 && grantPercent < 100))
          throw Error('The grant percentage must be between 0 and 99.99.');
        info.grant = cents((config.amount * grantPercent) / 100) / 100;
        info.principal = (cents(config.amount) - cents(info.grant)) / 100;
        if (info.principal < 0.01)
          throw Error('The repayable loan portion must be at least £0.01.');
        // The first payment date owns the deferral and the remaining payment count.
        // Legacy holiday fields are ignored; no interest is added before repayments.
        Object.assign(info, repaymentTiming(config));
        info.deferred_interest = 0;
        info.repayment_principal = info.principal;
        const count = index(config.first_payment) - index(snapshot.as_of) + info.repayment_months,
          months = Array.from({ length: Math.max(1, count) }, (_, i) =>
            R.monthAdd(snapshot.as_of, i),
          );
        const rule = {
          frequency: 'loan',
          anchor: config.first_payment,
          base: 0,
          sign: -1,
          growth: 0,
          loan: {
            balance: info.repayment_principal,
            rate: rates.annual(config),
            term: info.repayment_months,
            payment: 0,
            ...(config.repayment_style === 'interest_only'
              ? { repayment_style: 'interest_only' }
              : {}),
            ...(config.repayment_style === 'interest_then_amortising'
              ? {
                  repayment_style: 'interest_then_amortising',
                  interest_only_months: info.interest_only_months,
                  capital_start: config.capital_start,
                }
              : {}),
          },
        };
        const schedule = R.loanSchedule(rule, months, snapshot.as_of).schedule;
        info.schedule = schedule
          .map((p, i) => ({
            ...p,
            month: months[i],
            date: R.dayInMonth(
              months[i],
              Number(
                (config.repayment_style === 'interest_then_amortising' &&
                months[i] >= config.capital_start.slice(0, 7)
                  ? config.capital_start
                  : config.first_payment
                ).slice(8, 10),
              ),
            ),
          }))
          .filter(
            (p) =>
              p.payment > 0 ||
              (['interest_only', 'interest_then_amortising'].includes(config.repayment_style) &&
                p.month >= config.first_payment.slice(0, 7) &&
                p.month <= R.monthAdd(config.first_payment, info.repayment_months - 1)),
          );
        info.payment =
          config.repayment_style === 'interest_only'
            ? info.schedule[0]?.interest || 0
            : info.schedule[0]?.payment || 0;
        if (config.repayment_style === 'interest_then_amortising')
          info.capital_payment =
            info.schedule.find((p) => p.month === config.capital_start.slice(0, 7))?.payment || 0;
        info.total_payment = info.schedule.reduce((v, p) => v + cents(p.payment), 0) / 100;
        info.payment_interest = info.schedule.reduce((v, p) => v + cents(p.interest), 0) / 100;
        info.total_interest = info.payment_interest;
        const partial = config.partial_repayments || {},
          targets = [...config.replace_ids, ...Object.keys(partial)];
        if (new Set(targets).size !== targets.length)
          throw Error('Choose either a full or partial repayment for each loan.');
        for (const target of targets) {
          info.settlements.push(quoteTarget(snapshot, plan, config, R, map, ledger, target));
        }
        const paid = info.settlements.reduce((sum, s) => sum + cents(s.amount), 0);
        info.surplus = (cents(config.amount) - cents(config.fees) - paid) / 100;
        // Keep repayment choices on a switched-off proposal. The same targets may be
        // affordable once an earlier offer is enabled; its settlements are already
        // deducted above. Only an enabled offer must fund the remaining repayments.
        info.funding_shortfall = Math.max(0, -info.surplus);
        if (config.enabled && info.funding_shortfall)
          throw Error(
            'The planned repayments exceed the advance after fees. Reduce repayments or increase the amount.',
          );
        if (config.drawdown <= snapshot.as_of) {
          info.error =
            'Move the funding date after the latest Xero snapshot to include this model.';
          continue;
        }
        if (!config.enabled) continue;
        if (map.has(group) || effective.groups.some((g) => g.id === group))
          throw Error('A model ID conflicts with an existing cashflow row.');
        const add = (suffix, label, r) => {
          const id = group + suffix;
          if (map.has(id)) throw Error('A model row conflicts with an existing cashflow item.');
          effective.manuals.push({ id, parent: group, label, financing_model_id: config.id });
          effective.rules[id] = r;
        };
        effective.groups.push({
          id: group,
          parent: 'financing',
          label: config.name + ' · loan model',
          financing_model_id: config.id,
        });
        add(':advance', 'Loan advance', {
          frequency: 'one_off',
          base: info.principal,
          sign: 1,
          anchor: config.drawdown,
          growth: 0,
        });
        if (info.grant)
          add(':grant', 'Grant funding · ' + grantPercent + '%', {
            frequency: 'one_off',
            base: info.grant,
            sign: 1,
            anchor: config.drawdown,
            growth: 0,
          });
        if (config.fees)
          add(':fees', 'Upfront loan fees', {
            frequency: 'one_off',
            base: config.fees,
            sign: -1,
            anchor: config.drawdown,
            growth: 0,
          });
        add(':repayments', 'New loan repayments', rule);
        for (const settlement of info.settlements) {
          const payments = ledger.get(settlement.loan_id) || [];
          if (settlement.amount)
            payments.push({
              date: config.drawdown,
              amount: settlement.amount,
              model_id: config.id,
              fully_repaid: settlement.fully_repaid,
            });
          // A zero Xero balance still needs the effective balance overlay, otherwise
          // old saved terms could keep charging instalments for a cleared target.
          ledger.set(settlement.loan_id, payments);
          // Settlement cash belongs on the original lender row, beside its regular payments.
          // rules.forecast adds these principal events once; no second model cash row is created.
        }
        info.effective = true;
      } catch (e) {
        info.error = e.message;
        if (config.enabled) throw Error(config.name + ': ' + e.message);
      }
    }
    // Apply all enabled repayments once to each original principal schedule. Chronological
    // allocations cap later settlements at the debt still outstanding, including same-day models.
    for (const [id, payments] of ledger) {
      const original = R.ruleFor(map.get(id), map, plan, snapshot.as_of),
        balance = snapshot.loans.find((l) => l.line_id === id)?.balance ?? original.loan.balance,
        full =
          payments.find((p) => p.fully_repaid) || (balance <= 0 ? { date: snapshot.as_of } : null),
        overrides = {};
      for (const [month, value] of Object.entries(original.overrides || {}))
        if (
          !full ||
          R.dayInMonth(month, Number((original.anchor || snapshot.as_of).slice(8, 10))) < full.date
        )
          overrides[month] = value;
      effective.rules[id] = {
        ...original,
        overrides,
        loan: { ...original.loan, balance: Math.max(0, balance) },
        model_principal_payments: payments,
      };
    }
    return { plan: effective, models: configs.map((c) => lookup.get(c.id)) };
  }
  function quoteTargets(snapshot, plan, config, R, targets) {
    if (!/^20\d{2}-\d{2}-\d{2}$/.test(config.drawdown || '') || config.drawdown <= snapshot.as_of)
      return { quotes: [], error: 'Choose a funding date after the latest Xero snapshot.' };
    if (!(plan.financing_models || []).some((c) => c.id === config.id))
      return { quotes: [], error: 'The loan offer is no longer available.' };
    const draft = {
      ...plan,
      financing_models: plan.financing_models.map((c) => (c.id === config.id ? config : c)),
    };
    try {
      return prepare(snapshot, draft, R, { id: config.id, targets: [...new Set(targets)] });
    } catch (e) {
      return { quotes: [], error: e.message };
    }
  }
  return { prepare, repaymentTiming, quoteTargets };
});
