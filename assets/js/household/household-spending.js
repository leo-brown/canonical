/** Aggregate household spending from the reconciled ledger and model, with a shared category structure for Analysis and Spending. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalHouseholdSpending = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';
  const sections = [
    { id: 'daily', label: 'Everyday spending', chartLabel: 'Everyday' },
    { id: 'family', label: 'Family & children', chartLabel: 'Family' },
    { id: 'gifts', label: 'Gifts & charity', chartLabel: 'Gifts & charity' },
    { id: 'household', label: 'Household bills & maintenance', chartLabel: 'Household bills' },
    { id: 'insurance', label: 'Insurance', chartLabel: 'Insurance' },
    { id: 'utilities', label: 'Energy & utilities', chartLabel: 'Energy & utilities' },
    { id: 'other', label: 'Other & uncategorised', chartLabel: 'Other' },
    { id: 'mortgages', label: 'Mortgages', chartLabel: 'Mortgages' },
    { id: 'financing', label: 'Financing', chartLabel: 'Financing' },
    { id: 'tax', label: 'Tax', chartLabel: 'Tax' },
    { id: 'major', label: 'Property works & major purchases', chartLabel: 'Property works' },
  ];
  const categoryPrefix = 'monzo:category:';
  const allowancePrefix = 'manual:household-budget:';
  const shortMonthFormat = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' });
  const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const cents = value => Math.round((value || 0) * 100);
  const sum = values => values.reduce((a, b) => a + b, 0);
  const byMonth = (source, month) => source[month] || 0;
  const monthName = month => shortMonthFormat.format(new Date(month + '-01T00:00:00Z'));
  const monthLabel = month => monthFormat.format(new Date(month + '-01T00:00:00Z'));
  const lastDay = m => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();

  function sectionFor(root, category) {
    if (root === 'financing') return category === 'mortgages' ? 'mortgages' : 'financing';
    if (root === 'people_tax') return 'tax';
    if (root === 'capex') return 'major';
    if (root !== 'cogs' && root !== 'operating') return null;
    if (['family', 'childcare', 'education'].includes(category)) return 'family';
    if (['gifts', 'charity'].includes(category)) return 'gifts';
    if (['insurance', 'home_insurance', 'life_assurance', 'preset:personal:7'].includes(category)) return 'insurance';
    if (['gas', 'electricity', 'utilities'].includes(category)) return 'utilities';
    if (['general', 'expenses'].includes(category)) return 'other';
    return root === 'operating' ? 'household' : 'daily';
  }

  function ancestry(node, map) {
    let parent = node;
    const path = [];
    while (parent.parent && map.has(parent.parent)) {
      path.unshift(parent);
      parent = map.get(parent.parent);
    }
    return { root: parent.id, path };
  }

  function spendingCategory(node, source, catalog = source) {
    const { root, path } = ancestry(node, source);
    // An allowance is a forecast of its original category, even when the
    // cashflow model puts the manual line under a separate budget heading.
    const allowance = node.id.startsWith(allowancePrefix) ? node.id.slice(allowancePrefix.length) : null;
    let groups = path.filter(entry => entry.kind === 'group');
    if (allowance) {
      const key = categoryPrefix + allowance;
      const lookup = catalog.has(key) ? catalog : source;
      const category = lookup.get(key);
      const ancestors = category && ancestry(category, lookup);
      groups = ancestors?.root === root ? ancestors.path : [{ id: key, label: category?.label || node.label.replace(/ — variable allowance$/, '') }];
    }
    if (!groups.length) groups = [node];
    const section = sectionFor(root, groups[0].id.replace(/^monzo:category:/, ''));
    if (!section) return null;
    const categories = groups.map((group, i) => ({ key: group.id, label: group.label, section, root,
      parentKey: i ? groups[i - 1].id : null, pathLabel: groups.slice(0, i + 1).map(entry => entry.label).join(' / ') }));
    return { ...categories.at(-1), path: categories };
  }

  // A linked repayment receipt belongs to the same financing group as the loan it reimburses.
  function isMortgage(node, map) {
    const lender = map.get(node.reimbursement_of) || node;
    return spendingCategory(lender, map)?.section === 'mortgages';
  }

  // The Analysis graph uses the same category assignments as the Spending
  // report, with the actual-plus-forecast values from the current cash model.
  function analysisSeries(model, financingPayments, mortgagePayments = model.months.map(() => 0)) {
    const length = model.months.length;
    const totals = new Map(sections.map(section => [section.id, Array(length).fill(0)]));
    const components = new Map();
    function add(category, amounts) {
      const members = (category.path || [category]).map(member => {
        if (!components.has(member.key)) components.set(member.key, { ...member, label: member.pathLabel || member.label, values: Array(length).fill(0) });
        return components.get(member.key).values;
      });
      const total = totals.get(category.section);
      for (let i = 0; i < length; i++) {
        const value = amounts[i];
        for (const component of members) component[i] = component[i] === null || value === null ? null : component[i] + value;
        total[i] = total[i] === null || value === null ? null : total[i] + value;
      }
    }
    for (const node of model.map.values()) {
      if (node.kind !== 'line') continue;
      const category = spendingCategory(node, model.map);
      if (!category || category.root === 'financing') continue;
      const values = model.values.get(node.id);
      if (values) add(category, model.months.map((_, i) => -cents(values[i])));
    }
    // Borrowing proceeds cannot offset repayments. Reuse the net payment series
    // for mortgages and other financing, while taxes remain their own cash rows.
    add({ key: 'finance-payments', section: 'financing', label: 'Net loan repayments & fees' },
      financingPayments.map(value => Number.isFinite(value) ? cents(value) : null));
    add({ key: 'mortgage-payments', section: 'mortgages', label: 'Mortgage payments' },
      mortgagePayments.map(value => Number.isFinite(value) ? cents(value) : null));
    const pounds = values => values.map(value => value === null ? null : value / 100);
    const sumSections = ids => Array.from({ length }, (_, i) => {
      const values = ids.map(id => totals.get(id)[i]);
      return values.some(value => value === null) ? null : sum(values);
    });
    return {
      sections: sections.map(section => ({ ...section, values: pounds(totals.get(section.id)),
        components: [...components.values()].filter(component => component.section === section.id)
          .sort((a, b) => a.label.localeCompare(b.label))
          .map(component => ({ ...component, values: pounds(component.values) })),
      })),
      household: pounds(sumSections(['daily', 'family'])),
      withoutPropertyWorks: pounds(sumSections(sections.filter(section => section.id !== 'major').map(section => section.id))),
    };
  }

  // Identify complete months so a partial statement period cannot distort actual monthly averages.
  function coverage(snapshot, year) {
    const asOf = snapshot.as_of.slice(0, 7);
    const months = (snapshot.months || []).filter(m => m.startsWith(year) && m <= asOf);
    const start = snapshot.monzo_history_from || (months[0] ? months[0] + '-01' : '');
    const complete = months.filter(m => {
      const partialFirst = m === start.slice(0, 7) && start.slice(8, 10) !== '01';
      const partialLast = m === asOf && Number(snapshot.as_of.slice(8, 10)) < lastDay(m);
      return !partialFirst && !partialLast;
    });
    return { months, complete, partial: complete.length !== 12 };
  }

  // Use the same categories for calendar-year actuals and forecasting, keeping the periods distinct.
  function summarize(snapshot, forecast, selectedYear, selectedMonth = '') {
    const available = [...new Set((snapshot.months || []).map(m => m.slice(0, 4)))].sort();
    const year = available.includes(String(selectedYear)) ? String(selectedYear) : available.at(-1);
    const comparison = available.filter(y => y <= year).slice(-3);
    const periods = Object.fromEntries(comparison.map(y => [y, coverage(snapshot, y)]));
    const period = periods[year] || coverage(snapshot, year);
    const month = period.months.includes(selectedMonth) ? selectedMonth : '';
    const currentMonth = snapshot.as_of.slice(0, 7);
    const forecastMonths = (forecast?.months || []).map((m, i) => ({ month: m, index: i })).filter(m => m.month > currentMonth);
    const currentIndex = forecast?.months.indexOf(currentMonth) ?? -1;
    const projectedMonth = currentIndex >= 0 && forecast?.forecastValues && period.months.includes(currentMonth) && !period.complete.includes(currentMonth) ? currentMonth : '';
    const includesProjection = !!projectedMonth && (!month || month === projectedMonth);
    const detailMonths = new Set(month ? [month] : period.months);
    const comparisonMonths = new Set(comparison.flatMap(y => periods[y].months));
    const completeMonths = new Set(period.complete);
    const map = new Map((snapshot.nodes || []).map(n => [n.id, n]));
    const groups = new Map();

    function groupsFor(node, source) {
      const category = spendingCategory(node, source, map);
      if (!category) return [];
      return category.path.map(({ key, label, section, parentKey }) => {
        if (!groups.has(key)) groups.set(key, { id: key, label, section, parentKey, monthly: {}, forecast: 0, remaining: 0, payees: new Map(), forecastPayees: new Map() });
        return groups.get(key);
      });
    }

    for (const node of map.values()) {
      if (node.kind !== 'line') continue;
      const categories = groupsFor(node, map);
      for (const [m, amount] of Object.entries(node.history || {})) {
        if (!comparisonMonths.has(m)) continue;
        const value = -cents(amount);
        for (const group of categories) {
          group.monthly[m] = byMonth(group.monthly, m) + value;
          if (detailMonths.has(m)) group.payees.set(node.label, (group.payees.get(node.label) || 0) + value);
        }
      }
    }
    if (forecast) {
      for (const node of forecast.map.values()) {
        if (node.kind !== 'line') continue;
        const categories = groupsFor(node, forecast.map);
        if (!categories.length) continue;
        const values = forecast.values.get(node.id) || [];
        const future = sum(forecastMonths.map(m => -cents(values[m.index])));
        // Recorded spending is already in monthly history. Add only the modelled remainder.
        const remaining = projectedMonth ? -cents(forecast.forecastValues.get(node.id)?.[currentIndex]) : 0;
        for (const group of categories) {
          group.forecast += future;
          group.remaining += remaining;
          if (includesProjection && remaining) group.forecastPayees.set(node.label, (group.forecastPayees.get(node.label) || 0) + remaining);
        }
      }
    }

    const groupTotal = (group, months) => sum(months.map(m => byMonth(group.monthly, m)));
    const shownMonth = (group, m) => byMonth(group.monthly, m) + (m === projectedMonth ? group.remaining : 0);
    const payeeList = list => [...list.entries()].filter(([, v]) => v !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    const selectedGroups = [...groups.values()].map(group => ({
      ...group,
      yearly: Object.fromEntries(comparison.map(y => [y, groupTotal(group, periods[y].months) + (periods[y].months.includes(projectedMonth) ? group.remaining : 0)])),
      average: period.complete.length ? groupTotal(group, period.complete) / period.complete.length : null,
      actualSelected: month ? byMonth(group.monthly, month) : groupTotal(group, period.months),
      remainingSelected: includesProjection ? group.remaining : 0,
      selected: month ? shownMonth(group, month) : groupTotal(group, period.months) + (includesProjection ? group.remaining : 0),
      payees: payeeList(group.payees),
      forecastPayees: payeeList(group.forecastPayees),
    }));
    // A parent total already includes each descendant. Keep children for display, but never sum them again.
    const children = new Map(), sectionRoots = new Map();
    for (const group of selectedGroups) {
      const target = group.parentKey ? children : sectionRoots;
      const key = group.parentKey || group.section;
      if (!target.has(key)) target.set(key, []);
      target.get(key).push(group);
    }
    function categoryTree(items) {
      return items.map(group => ({ ...group, children: categoryTree(children.get(group.id) || []) }))
        .filter(group => group.children.length || Object.values(group.monthly).some(v => v !== 0) || group.forecast !== 0 || group.remaining !== 0 || group.payees.length)
        .sort((a, b) => Math.abs(b.selected) - Math.abs(a.selected) || a.label.localeCompare(b.label));
    }

    function aggregate(items) {
      return {
        yearly: Object.fromEntries(comparison.map(y => [y, sum(items.map(g => g.yearly[y]))])),
        selected: sum(items.map(g => g.selected)),
        actualSelected: sum(items.map(g => g.actualSelected)),
        remainingSelected: sum(items.map(g => g.remainingSelected)),
        average: period.complete.length ? sum(items.map(g => g.average)) : null,
        forecast: sum(items.map(g => g.forecast)),
      };
    }
    const breakdown = sections.map(section => {
      const items = categoryTree(sectionRoots.get(section.id) || []);
      return { ...section, ...aggregate(items), items };
    });
    const availableMonths = new Set(period.months);
    const months = Array.from({ length: 12 }, (_, i) => {
      const m = year + '-' + String(i + 1).padStart(2, '0');
      return {
        month: m, known: availableMonths.has(m), complete: completeMonths.has(m), projected: m === projectedMonth,
        amounts: Object.fromEntries(breakdown.map(section => [section.id, sum(section.items.map(g => shownMonth(g, m)))])),
      };
    });
    const total = aggregate(breakdown);
    return {
      year, month, available, comparison, periods, period, breakdown, months, total, projectedMonth, includesProjection,
      forecastMonths: forecastMonths.length,
      totals: total.yearly, average: total.average, forecast: total.forecast,
    };
  }

  // Only the chart uses the selected spending groups; month totals retain net refunds.
  function chartBreakdown(months, hidden = new Set()) {
    const visible = sections.filter(section => !hidden.has(section.id));
    const bars = months.map(month => {
      const amounts = visible.map(section => month.amounts[section.id]);
      return { ...month, total: sum(amounts), positive: sum(amounts.map(value => Math.max(0, value))) };
    });
    return { visible, bars, max: Math.max(1, ...bars.filter(month => month.known).map(month => month.positive)) };
  }

  function create({ $, esc, getState, forecast, money }) {
    let selection, selectedMonth = '', cachedSnapshot, cachedModel, nextYear, currentReport;
    const yearSelect = $('spending-year');
    const monthSelect = $('spending-month');
    const chart = $('spending-months');
    const legend = $('spending-legend');
    const chartStatus = $('spending-chart-status');
    const preferenceKey = 'canonical.spending.hidden-sections.v1';
    const hiddenSections = new Set();
    try {
      const saved = JSON.parse(root.sessionStorage.getItem(preferenceKey));
      if (Array.isArray(saved)) {
        const previous = saved.includes('debt') ? [...saved, 'mortgages', 'financing', 'tax'] : saved;
        for (const section of sections) if (previous.includes(section.id)) hiddenSections.add(section.id);
        if (saved.includes('debt')) root.sessionStorage.setItem(preferenceKey, JSON.stringify([...hiddenSections]));
      }
    } catch {}
    const format = value => value === null || value === undefined ? '—' : money(value / 100);

    function renderPeriod(data, actuals) {
      yearSelect.replaceChildren(...[...data.available].reverse().map(y => new Option(y, y, false, y === data.year)));
      monthSelect.replaceChildren(new Option('Whole year', ''), ...data.period.months.map(m =>
        new Option(monthName(m) + (m === data.projectedMonth ? ' (est.)' : data.period.complete.includes(m) ? '' : '*'), m, false, m === data.month)));
      const label = data.month
        ? monthLabel(data.month) + (data.month === data.projectedMonth ? ' · projected full month' : data.period.complete.includes(data.month) ? ' · complete month' : ' · partial coverage')
        : data.period.partial
          ? `${data.period.complete.length} complete months · ${data.projectedMonth ? monthName(data.projectedMonth) + ' projected' : data.period.months.length + ' months with recorded coverage'}`
          : 'Full calendar year';
      $('spending-coverage').textContent = label + (data.includesProjection || (!data.month && data.year === actuals.as_of.slice(0, 4)) ? ' · actuals through ' + actuals.as_of : '');
      const metrics = [...data.breakdown, { ...data.total, label: 'Total outgoings' }];
      $('spending-metrics').innerHTML = metrics.map(item =>
        `<article><span>${esc(item.label)}</span><strong>${format(item.selected)}</strong>${data.includesProjection && item.remainingSelected ? `<small>${format(item.actualSelected)} recorded · ${format(item.remainingSelected)} forecast</small>` : ''}<small>${format(item.average)} / complete month</small></article>`).join('');
    }

    function renderChart(data) {
      const { visible, bars, max } = chartBreakdown(data.months, hiddenSections);
      const scroll = chart.scrollLeft;
      chartStatus.hidden = visible.length === sections.length;
      chartStatus.textContent = visible.length ? `${visible.length} of ${sections.length} groups shown` : 'Select groups to show on the chart';
      chart.innerHTML = bars.map(m => {
        if (!m.known) return `<div class="spending-month missing"><span class="spending-month-value">—</span><div class="spending-bar-space"></div><span>${monthName(m.month)}</span></div>`;
        const total = visible.length ? format(m.total) : '—';
        const title = `${monthLabel(m.month)}: ${total}${hiddenSections.size && visible.length ? ' shown' : ''}${m.projected ? ' (projected full month)' : m.complete ? '' : ' (partial month)'}`;
        const segments = visible.map(s => `<span class="spending-segment spending-segment-${s.id}" data-weight="${Math.max(0, m.amounts[s.id])}" title="${esc(s.label + ': ' + format(m.amounts[s.id]))}"></span>`).join('');
        const stack = `<span class="spending-stack" data-height="${Math.min(100, m.positive / max * 100)}">${segments}</span>`;
        return `<button type="button" class="spending-month${m.projected ? ' projected' : m.complete ? '' : ' partial'}" data-spending-month="${m.month}" aria-pressed="${m.month === data.month}" title="${esc(title)}"><span class="spending-month-value">${total}</span><span class="spending-bar-space">${stack}</span><span>${monthName(m.month)}${m.projected ? ' est.' : m.complete ? '' : '*'}</span></button>`;
      }).join('');
      for (const stack of chart.querySelectorAll('[data-height]')) {
        stack.style.height = stack.dataset.height + '%';
        for (const segment of stack.querySelectorAll('[data-weight]')) segment.style.flexGrow = segment.dataset.weight;
      }
      chart.scrollLeft = scroll;
    }

    function renderTable(data) {
      const columns = data.month ? [monthLabel(data.month) + (data.month === data.projectedMonth ? ' (est.)' : data.period.complete.includes(data.month) ? '' : '*')]
        : data.comparison.map(y => y + (y === data.year && data.projectedMonth ? ` (to ${monthName(data.projectedMonth)} est.)` : data.periods[y].partial ? '*' : ''));
      $('spending-year-head').innerHTML = `<tr><th scope="col">Category</th>${columns.map(label => `<th scope="col">${esc(label)}</th>`).join('')}<th scope="col">${data.year} / month</th><th scope="col">Forecast / month</th></tr>`;
      const cells = g => {
        const actual = data.month ? [g.selected] : data.comparison.map(y => g.yearly[y]);
        return [...actual, g.average, data.forecastMonths ? g.forecast / data.forecastMonths : null]
          .map(v => `<td>${format(v)}</td>`).join('');
      };
      function categoryDetails(g) {
        const payeeRows = list => list.map(([name, value]) => `<div><span>${esc(name)}</span><b>${format(value)}</b></div>`).join('');
        const payees = g.payees.length ? payeeRows(g.payees)
          : `<p>No recorded payments in this ${data.month ? 'month' : 'year'}.</p>`;
        const remaining = g.forecastPayees.length ? `<p class="spending-payee-heading">Remaining ${monthName(data.projectedMonth)} forecast</p>${payeeRows(g.forecastPayees)}` : '';
        const category = g.id.startsWith(categoryPrefix) ? g.id.slice(categoryPrefix.length) : '';
        const link = data.month && category ? `<a class="spending-reconcile-link" href="?${esc(new URLSearchParams({ view: 'reconcile', month: data.month, category, status: 'all' }).toString())}">View transactions</a>` : '';
        return `<details data-transient><summary>${esc(g.label)}</summary>${link}<div class="spending-payees">${remaining ? '<p class="spending-payee-heading">Recorded payments</p>' : ''}${payees}${remaining}</div></details>`;
      }
      function categoryRows(group, depth = 0) {
        const nested = group.children.map(child => categoryRows(child, depth + 1)).join('');
        if (data.month && !group.selected && !group.payees.length && !group.forecast && !group.average && !nested) return '';
        return `<tr class="spending-category${depth ? ' spending-subcategory' : ''}" data-category-depth="${depth}"><th scope="row">${categoryDetails(group)}</th>${cells(group)}</tr>${nested}`;
      }
      $('spending-year-body').innerHTML = data.breakdown.map(section => {
        const heading = `<tr class="spending-group-total"><th scope="row">${esc(section.label)}</th>${cells(section)}</tr>`;
        return heading + section.items.map(group => categoryRows(group)).join('');
      }).join('') + `<tr class="spending-grand-total"><th scope="row">Total outgoings</th>${cells(data.total)}</tr>`;
    }

    function render() {
      const { actuals, plan, model } = getState();
      if (!actuals || actuals.provider !== 'monzo' || !actuals.months?.length) return;
      if (cachedSnapshot !== actuals || cachedModel !== model || !nextYear) {
        nextYear = forecast(actuals, plan);
        cachedSnapshot = actuals;
        cachedModel = model;
      }
      const data = summarize(actuals, nextYear, selection, selectedMonth);
      currentReport = data;
      selection = data.year;
      selectedMonth = data.month;
      renderPeriod(data, actuals);
      renderChart(data);
      renderTable(data);
    }

    legend.innerHTML = sections.map(s => `<label class="spending-legend-item"><input type="checkbox" data-spending-section="${s.id}"${hiddenSections.has(s.id) ? '' : ' checked'}><i class="spending-segment-${s.id}" aria-hidden="true"></i><span>${esc(s.chartLabel)}</span></label>`).join('');
    legend.addEventListener('change', event => {
      const checkbox = event.target.closest('input[data-spending-section]');
      if (!checkbox) return;
      const id = checkbox.dataset.spendingSection;
      if (checkbox.checked) hiddenSections.delete(id);
      else hiddenSections.add(id);
      try { root.sessionStorage.setItem(preferenceKey, JSON.stringify([...hiddenSections])); } catch {}
      if (currentReport) renderChart(currentReport);
    });
    $('spending-note').textContent = 'Amounts are net of refunds. The estimated current month includes recorded spending and the remaining forecast, including in the selected year total. Monthly actual averages use complete calendar months. * indicates partial statement coverage. Forecast monthly figures average the next 12 months, including scheduled annual bills. Wedding, inheritance, company funding and bank transfers have their own cashflow groups.';
    yearSelect.addEventListener('change', () => {
      selection = yearSelect.value;
      selectedMonth = '';
      render();
    });
    monthSelect.addEventListener('change', () => {
      selectedMonth = monthSelect.value;
      render();
    });
    chart.addEventListener('click', event => {
      const button = event.target.closest('[data-spending-month]');
      if (!button) return;
      const month = button.dataset.spendingMonth;
      selectedMonth = selectedMonth === month ? '' : month;
      render();
      chart.querySelector(`[data-spending-month="${month}"]`)?.focus({ preventScroll: true });
    });
    return { render };
  }
  return { summarize, coverage, create, sections, sectionFor, isMortgage, analysisSeries, chartBreakdown };
});
