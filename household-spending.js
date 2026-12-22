(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalHouseholdSpending = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const sections = [
    { id: 'daily', label: 'Everyday spending', chartLabel: 'Everyday' },
    { id: 'family', label: 'Family & children', chartLabel: 'Family' },
    { id: 'gifts', label: 'Gifts & charity', chartLabel: 'Gifts & charity' },
    { id: 'household', label: 'Household bills & maintenance', chartLabel: 'Household bills' },
    { id: 'utilities', label: 'Energy & utilities', chartLabel: 'Energy & utilities' },
    { id: 'other', label: 'Other & uncategorised', chartLabel: 'Other' },
    { id: 'debt', label: 'Debt payments & taxes', chartLabel: 'Debt & taxes' },
    { id: 'major', label: 'Property works & major purchases', chartLabel: 'Property works' },
  ];
  const cents = value => Math.round((value || 0) * 100);
  const sum = values => values.reduce((a, b) => a + b, 0);
  const byMonth = (source, month) => source[month] || 0;
  function sectionFor(root, category) {
    if (root === 'financing' || root === 'people_tax') return 'debt';
    if (root === 'capex') return 'major';
    if (root !== 'cogs' && root !== 'operating') return null;
    if (['family', 'childcare', 'education'].includes(category)) return 'family';
    if (['gifts', 'charity'].includes(category)) return 'gifts';
    if (['gas', 'electricity', 'utilities'].includes(category)) return 'utilities';
    if (['general', 'expenses'].includes(category)) return 'other';
    return root === 'operating' ? 'household' : 'daily';
  }
  const monthName = month => new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' }).format(new Date(month + '-01T00:00:00Z'));
  const lastDay = m => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
  function ancestry(node, map) {
    let parent = node, topGroup = node;
    while (parent.parent && map.has(parent.parent)) {
      topGroup = parent;
      parent = map.get(parent.parent);
    }
    return { root: parent.id, group: topGroup };
  }
  function years(snapshot) {
    return [...new Set((snapshot.months || []).map(m => m.slice(0, 4)))].sort();
  }
  function coverage(snapshot, year) {
    const months = (snapshot.months || []).filter(m => m.startsWith(year) && m <= snapshot.as_of.slice(0, 7));
    const start = snapshot.monzo_history_from || months[0] + '-01';
    const complete = months.filter(m => !(m === start.slice(0, 7) && start.slice(8, 10) !== '01') &&
      !(m === snapshot.as_of.slice(0, 7) && Number(snapshot.as_of.slice(8, 10)) < lastDay(m)));
    return { months, complete, partial: complete.length !== 12 };
  }
  function summarize(snapshot, forecast, selectedYear) {
    const available = years(snapshot), year = available.includes(String(selectedYear)) ? String(selectedYear) : available.at(-1);
    const comparison = available.filter(y => y <= year).slice(-3);
    const period = coverage(snapshot, year), map = new Map((snapshot.nodes || []).map(n => [n.id, n]));
    const groups = new Map();
    function groupFor(node, source) {
      const { root, group } = ancestry(node, source);
      // The existing household allowance IDs refer to actual category keys. Place
      // their future spend beside that category even if the manual row is grouped separately.
      const allowance = node.id.startsWith('manual:household-budget:') ? node.id.slice('manual:household-budget:'.length) : null;
      const category = allowance && map.get('monzo:category:' + allowance);
      const key = allowance ? 'monzo:category:' + allowance : group.id;
      const section = sectionFor(root, allowance || key.replace(/^monzo:category:/, ''));
      if (!section) return null;
      const label = category?.label || (allowance ? node.label.replace(/ — variable allowance$/, '') : group.label);
      if (!groups.has(key)) groups.set(key, { id: key, label, section, monthly: {}, forecast: 0, payees: new Map() });
      return groups.get(key);
    }
    for (const node of map.values()) {
      if (node.kind !== 'line') continue;
      const group = groupFor(node, map);
      if (!group) continue;
      for (const [month, amount] of Object.entries(node.history || {})) {
        const value = -cents(amount);
        group.monthly[month] = (group.monthly[month] || 0) + value;
        if (period.months.includes(month)) group.payees.set(node.label, (group.payees.get(node.label) || 0) + value);
      }
    }
    if (forecast) for (const node of forecast.map.values()) {
      if (node.kind !== 'line') continue;
      const group = groupFor(node, forecast.map);
      if (group) group.forecast += sum((forecast.values.get(node.id) || []).map(v => -cents(v)));
    }
    const totalsFor = (list, months) => sum(list.map(g => sum(months.map(m => byMonth(g.monthly, m)))));
    const selectedGroups = [...groups.values()].map(group => ({ ...group,
      yearly: Object.fromEntries(comparison.map(y => [y, totalsFor([group], coverage(snapshot, y).months)])),
      average: period.complete.length ? totalsFor([group], period.complete) / period.complete.length : null,
      payees: [...group.payees.entries()].filter(([, v]) => v !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])),
    })).filter(g => Object.values(g.yearly).some(v => v !== 0) || g.forecast !== 0);
    const breakdown = sections.map(section => {
      const items = selectedGroups.filter(g => g.section === section.id).sort((a, b) => Math.abs(b.yearly[year]) - Math.abs(a.yearly[year]) || a.label.localeCompare(b.label));
      return { ...section, items, yearly: Object.fromEntries(comparison.map(y => [y, sum(items.map(g => g.yearly[y]))])),
        average: period.complete.length ? totalsFor(items, period.complete) / period.complete.length : null,
        forecast: sum(items.map(g => g.forecast)) };
    });
    const months = Array.from({length:12}, (_, i) => {
      const month = year + '-' + String(i + 1).padStart(2, '0');
      return { month, known: period.months.includes(month), complete: period.complete.includes(month),
        amounts: Object.fromEntries(breakdown.map(section => [section.id, totalsFor(section.items, [month])])) };
    });
    return { year, available, comparison, period, breakdown, months, forecastMonths: forecast?.months.length || 0,
      totals: Object.fromEntries(comparison.map(y => [y, sum(breakdown.map(s => s.yearly[y]))])),
      average: period.complete.length ? totalsFor(selectedGroups, period.complete) / period.complete.length : null,
      forecast: sum(breakdown.map(s => s.forecast)) };
  }
  function create({ $, esc, getState, forecast, money }) {
    let selection, cachedSnapshot, cachedModel, nextYear;
    const selected = $('spending-year');
    const format = value => value === null || value === undefined ? '—' : money(value / 100);
    function render() {
      const { actuals, plan, model } = getState();
      if (!actuals || actuals.provider !== 'monzo') return;
      if (cachedSnapshot !== actuals || cachedModel !== model || !nextYear) {
        nextYear = forecast(actuals, plan);
        cachedSnapshot = actuals; cachedModel = model;
      }
      const data = summarize(actuals, nextYear, selection);
      selection = data.year;
      selected.replaceChildren(...[...data.available].reverse().map(y => new Option(y, y, false, y === selection)));
      const label = data.period.partial ? `${data.period.complete.length} complete months · ${data.period.months.length} months with recorded coverage` : 'Full calendar year';
      $('spending-coverage').textContent = label + (selection === actuals.as_of.slice(0, 4) ? ' through ' + actuals.as_of : '');
      $('spending-metrics').innerHTML = [
        ...data.breakdown.map(section => [section.label, format(section.yearly[selection]), format(section.average) + ' / complete month']),
        ['Total outgoings', format(data.totals[selection]), format(data.average) + ' / complete month'],
      ].map(([title, value, sub]) => `<article><span>${esc(title)}</span><strong>${esc(value)}</strong><small>${esc(sub)}</small></article>`).join('');
      $('spending-legend').innerHTML = sections.map(s => `<span><i class="spending-segment-${s.id}"></i>${esc(s.chartLabel)}</span>`).join('');
      const positive = m => sum(Object.values(m.amounts).map(v => Math.max(0,v)));
      const max = Math.max(1, ...data.months.filter(m => m.known).map(positive));
      $('spending-months').innerHTML = data.months.map(m => {
        if (!m.known) return `<div class="spending-month missing"><span class="spending-month-value">—</span><div class="spending-bar-space"></div><span>${monthName(m.month)}</span></div>`;
        const total = sum(Object.values(m.amounts)), title = `${m.month}: ${format(total)}${m.complete ? '' : ' (partial month)'}`;
        return `<div class="spending-month${m.complete?'':' partial'}" title="${esc(title)}"><span class="spending-month-value">${format(total)}</span><div class="spending-bar-space"><div class="spending-stack" data-height="${Math.min(100, positive(m)/max*100)}">${sections.map(s => `<span class="spending-segment spending-segment-${s.id}" data-weight="${Math.max(0,m.amounts[s.id])}" title="${esc(s.label+': '+format(m.amounts[s.id]))}"></span>`).join('')}</div></div><span>${monthName(m.month)}${m.complete?'':'*'}</span></div>`;
      }).join('');
      for (const stack of $('spending-months').querySelectorAll('[data-height]')) {
        stack.style.height = stack.dataset.height + '%';
        for (const segment of stack.querySelectorAll('[data-weight]')) segment.style.flexGrow = segment.dataset.weight;
      }
      $('spending-year-head').innerHTML = '<tr><th scope="col">Category</th>' + data.comparison.map(y => `<th scope="col">${y}${coverage(actuals,y).partial?'*':''}</th>`).join('') + `<th scope="col">${selection} / month</th><th scope="col">Forecast / month</th></tr>`;
      const cells = values => values.map(v=>`<td>${format(v)}</td>`).join('');
      const valuesFor = g => [...data.comparison.map(y => g.yearly[y]),g.average,data.forecastMonths?g.forecast/data.forecastMonths:null];
      $('spending-year-body').innerHTML = data.breakdown.map(s => `<tr class="spending-group-total"><th scope="row">${esc(s.label)}</th>${cells(valuesFor(s))}</tr>` + s.items.map(g=>`<tr class="spending-category"><th scope="row"><details data-transient><summary>${esc(g.label)}</summary><div class="spending-payees">${g.payees.length?g.payees.map(([name,value])=>`<div><span>${esc(name)}</span><b>${format(value)}</b></div>`).join(''):'<p>No recorded payments in this year.</p>'}</div></details></th>${cells(valuesFor(g))}</tr>`).join('')).join('') + `<tr class="spending-grand-total"><th scope="row">Total outgoings</th>${cells([...data.comparison.map(y=>data.totals[y]),data.average,data.forecastMonths?data.forecast/data.forecastMonths:null])}</tr>`;
      $('spending-note').textContent = 'Amounts are net of refunds. Monthly actual averages use complete calendar months; * indicates partial statement coverage. Forecast monthly figures are the next 12 months averaged, including scheduled annual bills. Wedding, inheritance, company funding and bank transfers are in their own cashflow groups.';
    }
    selected.addEventListener('change', () => {selection=selected.value;render()});
    return { render };
  }
  return { summarize, coverage, create };
});
