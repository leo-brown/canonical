/** Chart line selection. The graph shows selected lines; the picker owns discovery and controls. */
(function (root) {
  'use strict';
  root.CanonicalAnalysisLinePicker = {
    create({ $, esc, preferences, onChange }) {
      const dialog = $('analysis-lines-dialog');
      const legend = $('analysis-legend');
      const search = $('analysis-lines-search');
      const options = $('analysis-line-options');
      const tabs = $('analysis-line-tabs');
      const expanded = new Set();
      let chart, tab = 'overview';

      const swatch = s => `<span class="analysis-line-swatch analysis-${s.id}${s.account ? ' account-swatch' : ''}" data-line-swatch="${s.id}" aria-hidden="true"></span>`;
      const text = s => esc(s.label);
      function colourSwatches(container) {
        const colours = new Map(chart.all.filter(s => s.color).map(s => [s.id, s.color]));
        for (const swatch of container.querySelectorAll('[data-line-swatch]')) {
          const colour = colours.get(swatch.dataset.lineSwatch);
          if (colour) swatch.style.color = colour;
        }
      }
      function row(series, context = '') {
        const checked = preferences.visible(series.id);
        const toggleable = preferences.canToggle(series.id);
        return `<label class="analysis-picker-row${checked ? ' is-selected' : ''}"><input type="checkbox" data-analysis-series="${series.id}"${checked ? ' checked' : ''}${toggleable ? '' : ' disabled'}>${swatch(series)}<span>${text(series)}${context ? `<small>${esc(context)}</small>` : ''}</span></label>`;
      }
      function section(label, items) {
        return items.length ? `<section class="analysis-picker-section"><h3>${esc(label)}</h3>${items.map(item => row(item)).join('')}</section>` : '';
      }
      function spendingSections() {
        const details = new Map(chart.detail.map(section => [section.id, section.lines]));
        return chart.groups.map(group => {
          const lines = details.get(group.id) || [];
          const open = expanded.has(group.id);
          const selected = lines.filter(line => preferences.visible(line.id)).length;
          const children = lines.length ? `<button class="analysis-picker-expand" type="button" data-expand-series="${group.id}" aria-controls="analysis-picker-${group.id}" aria-expanded="${open}">${lines.length} categories${selected ? ` · ${selected} shown` : ''}<span aria-hidden="true">${open ? '▾' : '▸'}</span></button>` : '';
          return `<section class="analysis-picker-category"><div class="analysis-picker-category-heading">${row(group)}${children}</div>${lines.length ? `<div class="analysis-picker-children" id="analysis-picker-${group.id}"${open ? '' : ' hidden'}>${lines.map(line => row(line)).join('')}</div>` : ''}</section>`;
        }).join('');
      }
      function searchResults(query) {
        const entries = [
          ...chart.flow.map(series => ({series, context:'Monthly flows'})),
          ...chart.balances.map(series => ({series, context:'Balances'})),
          ...chart.accountLines.map(series => ({series, context:'Accounts'})),
          ...chart.groups.map(series => ({series, context:'Spending total'})),
          ...chart.detail.flatMap(group => group.lines.map(series => ({series, context:group.label}))),
        ];
        const matches = entries.filter(({series, context}) => (series.label + ' ' + context).toLowerCase().includes(query));
        return matches.length ? `<div class="analysis-picker-results">${matches.map(({series, context}) => row(series, context)).join('')}</div>`
          : '<p class="analysis-picker-empty">No matching chart lines.</p>';
      }
      function renderOptions(focus = null) {
        if (!dialog.open || !chart) return;
        const scroll = options.scrollTop;
        const query = search.value.trim().toLowerCase();
        tabs.hidden = !!query || (!chart.personal && !chart.accountLines.length);
        for (const button of tabs.querySelectorAll('[data-picker-tab]')) {
          button.hidden = (button.dataset.pickerTab === 'spending' && !chart.personal) || (button.dataset.pickerTab === 'accounts' && !chart.accountLines.length);
          button.setAttribute('aria-pressed', String(button.dataset.pickerTab === tab));
        }
        if (query) options.innerHTML = searchResults(query);
        else if (tab === 'spending') options.innerHTML = spendingSections();
        else if (tab === 'accounts') options.innerHTML = section('Bank accounts', chart.accountLines);
        else options.innerHTML = `<div class="analysis-picker-overview">${section('Balances', chart.balances)}${section('Monthly flows', chart.flow)}</div>`;
        colourSwatches(options);
        options.scrollTop = scroll;
        if (focus) options.querySelector(focus)?.focus({ preventScroll:true });
      }
      function render(data) {
        chart = data;
        if ((tab === 'spending' && !chart.personal) || (tab === 'accounts' && !chart.accountLines.length)) tab = 'overview';
        const active = chart.all.filter(s => preferences.visible(s.id));
        const count = active.length;
        $('analysis-lines-count').textContent = count;
        $('analysis-picker-count').textContent = count + (count === 1 ? ' line shown' : ' lines shown');
        legend.innerHTML = active.length ? active.map(s => preferences.canToggle(s.id)
          ? `<button type="button" class="analysis-active-line" data-analysis-series="${s.id}" aria-label="Remove ${text(s)} from chart" title="Hide ${text(s)}">${swatch(s)}<span>${text(s)}</span><span class="analysis-line-remove" aria-hidden="true">×</span></button>`
          : `<span class="analysis-active-line">${swatch(s)}<span>${text(s)}</span></span>`).join('')
          : '<span class="analysis-legend-empty">Select chart lines to compare.</span>';
        colourSwatches(legend);
        $('analysis-spending-focus').hidden = !chart.personal;
        $('analysis-spending-focus').textContent = preferences.focused(chart.balanceLineIds) ? 'Show balances' : 'Focus on spending';
        renderOptions();
      }
      $('analysis-lines-open').addEventListener('click', () => {
        if (!chart) return;
        search.value = '';
        dialog.showModal();
        $('analysis-lines-open').setAttribute('aria-expanded', 'true');
        renderOptions();
        options.scrollTop = 0;
        if (root.innerWidth <= 700 || root.matchMedia('(pointer: coarse)').matches) $('analysis-lines-done').focus();
        else search.focus();
      });
      $('analysis-lines-done').addEventListener('click', () => {
        dialog.close();
        $('analysis-lines-open').setAttribute('aria-expanded', 'false');
      });
      dialog.addEventListener('close', () => $('analysis-lines-open').setAttribute('aria-expanded', String(dialog.open)));
      search.addEventListener('input', () => { options.scrollTop = 0; renderOptions(); });
      tabs.addEventListener('click', event => {
        const button = event.target.closest('[data-picker-tab]');
        if (!button) return;
        tab = button.dataset.pickerTab;
        options.scrollTop = 0;
        renderOptions();
      });
      options.addEventListener('click', event => {
        const button = event.target.closest('[data-expand-series]');
        if (!button) return;
        const id = button.dataset.expandSeries;
        if (expanded.has(id)) expanded.delete(id);
        else expanded.add(id);
        renderOptions(`[data-expand-series="${id}"]`);
      });
      options.addEventListener('change', event => {
        const input = event.target.closest('input[data-analysis-series]');
        if (!input || !preferences.canToggle(input.dataset.analysisSeries)) return;
        const id = input.dataset.analysisSeries;
        preferences.toggle(id);
        onChange();
        options.querySelector(`[data-analysis-series="${id}"]`)?.focus({preventScroll:true});
      });
      legend.addEventListener('click', event => {
        const button = event.target.closest('[data-analysis-series]');
        if (!button || !preferences.canToggle(button.dataset.analysisSeries)) return;
        preferences.toggle(button.dataset.analysisSeries);
        onChange();
        $('analysis-lines-open').focus({preventScroll:true});
      });
      $('analysis-spending-focus').addEventListener('click', () => {
        if (!chart) return;
        preferences.toggleFocus(chart.balanceLineIds);
        onChange();
      });
      return { render };
    },
  };
})(globalThis);
