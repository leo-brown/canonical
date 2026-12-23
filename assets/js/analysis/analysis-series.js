/** Data and visibility for Analysis chart lines, independent of their DOM controls. */
(function (root, factory) {
  const common = typeof module === 'object' && module.exports;
  const api = factory(
    common ? require('./analysis.js') : root.CanonicalAnalysis,
    common ? require('../accounts/account-balances.js') : root.CanonicalAccountBalances,
    common ? require('../household/household-spending.js') : root.CanonicalHouseholdSpending,
    common ? require('../financing/model-colours.js') : root.CanonicalModelColours,
  );
  if (common) module.exports = api;
  else root.CanonicalAnalysisSeries = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Analysis, Accounts, Spending, ModelColours) {
  'use strict';
  const balanceIds = new Set(['cash', 'cash-total', 'cash-reserve', 'financing']);
  const overviewIds = new Set(['revenue', 'expenditure', 'payments', 'payroll', 'drawings', ...balanceIds]);
  const spendingId = id => typeof id === 'string' && id.startsWith('spend-');
  const accountId = id => typeof id === 'string' && id.startsWith('bank-');
  const canSmooth = id => ['revenue', 'expenditure', 'payments', 'payroll', 'drawings'].includes(id) || spendingId(id);
  const canToggle = id => overviewIds.has(id) || spendingId(id) || accountId(id) || (typeof id === 'string' && id.startsWith('loan-model-'));
  const categoryPrefix = 'spend-category-';
  const categoryId = key => categoryPrefix + key.replace(/[^A-Za-z0-9_-]/g, character => '_' + character.codePointAt(0).toString(16) + '_');
  const eatingOutId = categoryId('monzo:category:eating_out');
  const defaultSpending = ['spend-without-property', 'spend-daily', 'spend-family', eatingOutId];
  const spendingColours = {
    daily: '#26776a', family: '#5d8f32', gifts: '#be598c', household: '#535da5', utilities: '#00869c',
    other: '#6d7872', financing: '#9b6a2d', major: '#c48720', insurance: '#a65437', mortgages: '#6b579b', tax: '#60784c',
  };
  const componentColours = ['#7a458f', '#478c8a', '#9b6c25', '#b04f45', '#34865b', '#735dba', '#2a80b1', '#b25882'];
  const accountColours = ['#8455bb', '#007c83', '#c27a20', '#4d7c2d', '#b74887', '#52798b'];

  // Construct every available series from the same calculated model; money flows and closing balances have different meanings.
  function build(actuals, model, debt) {
    const personal = actuals.provider === 'monzo' && actuals.workspace_preset === 'personal';
    const cash = Accounts.cashPosition(actuals, model);
    const accounts = Accounts.closing(actuals, model);
    const dividendCodes = actuals.director_pay_basis?.dividend_codes || [];
    const mortgagePayments = personal ? Analysis.financingPayments(model, node => Spending.isMortgage(node, model.map)).netValues : null;
    const otherPayments = personal ? Analysis.financingPayments(model, node => !Spending.isMortgage(node, model.map)).netValues : null;
    const financingPayments = personal ? mortgagePayments.map((value, i) => Number.isFinite(value) && Number.isFinite(otherPayments[i]) ? Math.round((value + otherPayments[i]) * 100) / 100 : null)
      : Analysis.financingPayments(model, undefined, dividendCodes).netValues;
    const reimbursed = [...model.map.values()].some(node => node.reimbursement_of);
    const masked = values => Accounts.combined(actuals, model, values);
    const line = (id, label, values, color) => ({ id, label, values, ...(color ? { color } : {}) });
    const flow = [
      line('revenue', accounts.length ? 'Income' : 'Revenue', masked(model.values.get('sales') || model.months.map(() => 0))),
      line('expenditure', 'Expenditure', masked(Analysis.expenditure(model, financingPayments))),
      line('payments', reimbursed ? 'Financing payments (net)' : 'Financing payments', masked(financingPayments)),
    ];
    if (!personal) {
      const payroll = Analysis.cashPaid(model, node => Analysis.payrollCash(node, model.map, actuals.director_pay_basis?.accounts || {}));
      const drawings = Analysis.cashPaid(model, node => Analysis.directorDrawings(node, model.map, dividendCodes));
      if (payroll.present) flow.push(line('payroll', 'Payroll cash', masked(payroll.values), '#b76a28'));
      if (drawings.present) flow.push(line('drawings', 'Director drawings', masked(drawings.values), '#8750ad'));
    }
    const cashLabel = cash.hasReserves ? 'Cash' : accounts.length === 1 ? accounts[0].name : accounts.length ? 'Total closing cash' : 'Closing cash';
    const balances = [line('cash', cashLabel, cash.available)];
    if (cash.hasReserves) balances.push(
      line('cash-reserve', 'Reserves', cash.reserved),
      line('cash-total', 'Cash including reserves', cash.total),
    );
    balances.push(line('financing', 'Total loans', debt.values));
    const accountLines = accounts.length > 1 ? accounts.map((account, i) => ({
      ...line('bank-' + account.id.replace(/[^A-Za-z0-9_-]/g, '-'), account.name, account.values, accountColours[i % accountColours.length]),
      account: true,
    })) : [];
    // Modelled outstanding debt is a breakdown of borrowing, never extra cash.
    for (const info of model.financingModels || []) {
      if (!info.effective) continue;
      const loan = debt.loans.find(l => l.id === info.payment_id && l.method === 'model');
      if (!loan) continue;
      const series = new Map(debt.futureMonths.map((month, i) => [month, loan.future[i]]));
      balances.push({ ...line('loan-model-' + String(info.id).replace(/[^A-Za-z0-9_-]/g, '-'), info.config.name,
        model.months.map(month => month < info.config.drawdown.slice(0, 7) ? null : (series.get(month) ?? null)),
        ModelColours.forModel(info.id).stroke), model: true });
    }
    const groups = [], detail = [];
    if (personal) {
      const breakdown = Spending.analysisSeries(model, otherPayments, mortgagePayments);
      flow.splice(2, 0, line('spend-without-property', 'Expenditure excl. property works', masked(breakdown.withoutPropertyWorks), '#a24868'));
      groups.push(line('spend-combined-household', 'Household (everyday + family)', masked(breakdown.household), '#7256a4'));
      breakdown.sections.forEach(section => {
        const index = Object.keys(spendingColours).indexOf(section.id);
        groups.push(line('spend-' + section.id, section.label, masked(section.values), spendingColours[section.id]));
        if (section.components.length) detail.push({ id: 'spend-' + section.id, label: section.label, lines: section.components.map((component, i) =>
          line(categoryId(component.key), component.label, masked(component.values), componentColours[(i + index * 3) % componentColours.length])) });
      });
    }
    const components = detail.flatMap(section => section.lines);
    return {
      personal, cash, accounts, flow, balances, accountLines, groups, detail, components,
      all: [...flow, ...balances, ...accountLines, ...groups, ...components],
      balanceLineIds: [...balances, ...accountLines].filter(series => canToggle(series.id)).map(series => series.id),
    };
  }

  // A trailing average reveals spending trends without bridging missing history or altering balances.
  function smoothFlows(series, balanceLineIds, isSmoothed = () => true) {
    const balances = new Set(balanceLineIds);
    return series.map(line => {
      if (balances.has(line.id) || !isSmoothed(line.id)) return line;
      const samples = [];
      const values = line.values.map(value => {
        if (!Number.isFinite(value)) {
          samples.length = 0;
          return null;
        }
        samples.push(value);
        if (samples.length > 3) samples.shift();
        return Math.round(samples.reduce((sum, sample) => sum + sample, 0) * 100 / samples.length) / 100;
      });
      return { ...line, values, rawValues: line.values };
    });
  }

  // Reuse existing selection settings and persist temporary visibility independently of selected chart lines.
  function visibility(storage) {
    const hiddenKey = 'canonical.analysis.hidden-series.v2';
    const spendingKey = 'canonical.analysis.visible-spending.v2';
    const mutedKey = 'canonical.analysis.muted-series.v1';
    const smoothedKey = 'canonical.analysis.smoothed-series.v1';
    const focusKey = 'canonical.analysis.balance-focus.v1';
    let migratedDebt = false;
    const read = key => {
      try {
        const values = JSON.parse(storage?.getItem(key) || 'null');
        if (!Array.isArray(values)) return null;
        if (values.includes('spend-debt')) {
          migratedDebt = true;
          return values.flatMap(id => id === 'spend-debt' ? ['spend-mortgages', 'spend-financing', 'spend-tax'] : [id]);
        }
        return values;
      } catch { return null; }
    };
    const savedHidden = read(hiddenKey);
    const savedSpending = read(spendingKey);
    const savedMuted = read(mutedKey);
    const savedSmoothed = read(smoothedKey);
    const smoothed = new Set((savedSmoothed || []).filter(canSmooth));
    let migrateSmoothing = false;
    try { migrateSmoothing = savedSmoothed === null && storage?.getItem('canonical.analysis.smoothing.v1') === 'true'; } catch {}
    const previousSpending = savedSpending === null ? read('canonical.analysis.visible-spending.v1') : null;
    const unselected = new Set((savedHidden || ['cash-total', 'cash-reserve', ...(read('canonical.analysis.hidden-series.v1') || [])])
      .filter(id => canToggle(id) && !spendingId(id)));
    let spending = savedSpending ? new Set(savedSpending.filter(spendingId))
      : previousSpending ? new Set([...previousSpending.filter(spendingId), eatingOutId]) : null;
    let balanceRestore = read(focusKey);
    const muted = new Set((savedMuted || []).filter(canToggle));
    let migrateFocus = savedMuted === null && balanceRestore !== null;
    let initialised = savedHidden !== null;
    let migratedSpending = previousSpending !== null;

    function save() {
      try {
        storage?.setItem(hiddenKey, JSON.stringify([...unselected]));
        if (spending) storage?.setItem(spendingKey, JSON.stringify([...spending]));
        storage?.setItem(mutedKey, JSON.stringify([...muted]));
        storage?.setItem(smoothedKey, JSON.stringify([...smoothed]));
        if (balanceRestore) storage?.setItem(focusKey, JSON.stringify(balanceRestore));
        else storage?.removeItem(focusKey);
      } catch {}
    }
    function initialise({ personal, hasReserves, lineIds = [] }) {
      let changed = false;
      if (!initialised) {
        if (hasReserves) unselected.delete('cash');
        initialised = true;
        changed = true;
      }
      if (personal && spending === null) {
        spending = new Set(defaultSpending);
        unselected.add('expenditure');
        unselected.add('financing');
        changed = true;
      }
      // Older focused views stored the temporarily hidden balances as removed lines.
      if (migrateFocus && balanceRestore) {
        for (const id of balanceRestore.filter(canToggle)) {
          unselected.delete(id);
          muted.add(id);
        }
        changed = true;
      }
      if (migrateSmoothing) {
        for (const id of lineIds) if (selected(id) && canSmooth(id)) smoothed.add(id);
        changed = true;
      }
      if (changed || migratedSpending || migratedDebt) save();
      migrateFocus = false;
      migrateSmoothing = false;
      migratedSpending = false;
      migratedDebt = false;
    }
    function selected(id) {
      return spendingId(id) ? spending?.has(id) === true : !unselected.has(id);
    }
    function visible(id) {
      return selected(id) && !muted.has(id);
    }
    function toggleSelection(id) {
      if (!canToggle(id)) return;
      if (spendingId(id)) {
        if (!spending) spending = new Set();
        if (spending.has(id)) spending.delete(id);
        else spending.add(id);
      } else if (unselected.has(id)) unselected.delete(id);
      else unselected.add(id);
      muted.delete(id);
      smoothed.delete(id);
      save();
    }
    function toggleVisibility(id) {
      if (!canToggle(id) || !selected(id)) return;
      if (muted.has(id)) muted.delete(id);
      else muted.add(id);
      save();
    }
    function isSmoothed(id) {
      return smoothed.has(id);
    }
    function toggleSmoothing(id) {
      if (!canSmooth(id) || !selected(id)) return;
      if (smoothed.has(id)) smoothed.delete(id);
      else smoothed.add(id);
      save();
    }
    function smoothingState(ids) {
      const eligible = ids.filter(id => selected(id) && canSmooth(id));
      const count = eligible.filter(isSmoothed).length;
      return { eligible, pressed: !count ? 'false' : count === eligible.length ? 'true' : 'mixed' };
    }
    function toggleAllSmoothing(ids) {
      const { eligible, pressed } = smoothingState(ids);
      for (const id of eligible) {
        if (pressed === 'true') smoothed.delete(id);
        else smoothed.add(id);
      }
      save();
    }
    function focused(ids) {
      return ids.every(id => !visible(id));
    }
    function toggleFocus(ids) {
      if (focused(ids)) {
        // Restore the user's previous balance selection, including their choice
        // to keep reserve and consolidated cash curves hidden.
        const restore = balanceRestore?.filter(id => ids.includes(id) && selected(id)) || [];
        const available = restore.length ? restore : ids.filter(selected);
        if (available.length) {
          for (const id of available) muted.delete(id);
        } else if (ids.includes('cash')) {
          unselected.delete('cash');
          muted.delete('cash');
        }
        balanceRestore = null;
      } else {
        balanceRestore = ids.filter(visible);
        for (const id of balanceRestore) muted.add(id);
      }
      save();
    }
    return { initialise, selected, visible, toggleSelection, toggleVisibility, focused, toggleFocus, canToggle, canSmooth, isSmoothed, toggleSmoothing, smoothingState, toggleAllSmoothing };
  }
  return { build, visibility, categoryId, smoothFlows };
});
