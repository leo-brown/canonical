/** Presentation only: a row disclosure never runs a financial projection. */
(function (root) {
  'use strict';
  root.CanonicalForecastTable = {
    create({
      $,
      R,
      esc,
      money,
      precise,
      monthName,
      dateName,
      ruleLabel,
      chevron,
      noteIcon,
      getState,
      getColumnWidth,
      setColumnWidth,
    }) {
      let current = null,
        actuals,
        plan,
        model,
        children = new Map(),
        ordinal = new Map(),
        visible = new Set(),
        noteCache = new Map(),
        cells = new Map(),
        rendered = null;
      const body = () => $('forecast-table').tBodies[0];
      // A calculated model is immutable. Build its display index once; any financial
      // edit creates a new model and discards every cached note and cell immediately.
      function state() {
        const s = getState();
        ({ actuals, plan, model } = s);
        if (model !== current) {
          current = model;
          children = new Map();
          ordinal = new Map();
          visible = new Set();
          noteCache = new Map();
          cells = new Map();
          for (const n of model.map.values()) {
            ordinal.set(n.id, ordinal.size);
            if (!children.has(n.parent)) children.set(n.parent, []);
            children.get(n.parent).push(n);
            if (model.values.get(n.id).some((v) => Math.abs(v) >= 0.005)) visible.add(n.id);
          }
          // Explicit zero budgets remain inspectable; unrelated empty rows stay hidden.
          for (const n of model.map.values())
            if (plan.rules[n.id]?.show_zero)
              for (const parent of R.ancestors(n, model.map)) visible.add(parent.id);
        }
        return s;
      }
      function notes(node) {
        state();
        if (noteCache.has(node.id)) return noteCache.get(node.id);
        const candidates =
            node.kind === 'group'
              ? [node, ...(children.get(node.id) || [])].sort((a, b) => ordinal.get(a.id) - ordinal.get(b.id))
              : [node],
          out = [];
        for (const item of candidates) {
          const rule = { ...model.resolved.get(item.id), ...plan.rules[item.id] };
          for (const p of rule.model_principal_payments || [])
            out.push({
              id: item.id,
              label: item.label,
              date: p.date,
              text:
                (plan.financing_models.find((m) => m.id === p.model_id)?.name || 'Loan model') +
                ' pays ' +
                precise.format(p.amount) +
                ' of principal on this lender row, in addition to any regular instalment. This cash is counted once.',
            });
          if (rule.note)
            out.push({ id: item.id, label: item.label, date: rule.anchor || actuals.as_of, text: rule.note });
          for (const change of rule.reductions || [])
            if (change.note)
              out.push({
                id: item.id,
                label: item.label,
                date: change.start,
                amount: change.amount,
                text: change.note,
                source: item.source_invoice_id,
                reference: item.source_invoice_number,
              });
          for (const change of rule.uplifts || [])
            out.push({
              id: item.id,
              label: item.label,
              date: change.start,
              text:
                change.name +
                ': ' +
                (change.percent > 0 ? '+' : '') +
                change.percent +
                '%. ' +
                (change.note || ''),
            });
          for (const [month, change] of Object.entries(rule.overrides || {}))
            if (change.note)
              out.push({ id: item.id, label: item.label, date: month + '-01', text: change.note });
        }
        noteCache.set(node.id, out);
        return out;
      }
      const columnClass = (month) =>
        month < actuals.as_of.slice(0, 7)
          ? 'actual-column'
          : month === actuals.as_of.slice(0, 7)
            ? 'mixed-column'
            : 'forecast-column';
      function rowCells(node, display) {
        if (cells.has(node.id)) return cells.get(node.id);
        const rule = model.resolved.get(node.id) || plan.rules[node.id] || {},
          actual = model.actualValues.get(node.id),
          future = model.forecastValues.get(node.id),
          payments = new Map();
        for (const p of rule.model_principal_payments || []) {
          const month = p.date.slice(0, 7);
          payments.set(month, (payments.get(month) || 0) + p.amount);
        }
        const html = model.values
          .get(node.id)
          .map((value, i) => {
            const month = model.months[i],
              note = rule.overrides?.[month]?.note || rule.note || '',
              showZero = plan.rules[node.id]?.show_zero === true,
              hasNote = (value !== 0 || showZero) && !!note,
              extra = payments.get(month) || 0,
              title = `${note ? note + ' ' : ''}${monthName(month)}: ${precise.format(actual[i])} actual; ${precise.format(future[i])} forecast.${extra ? ' Includes ' + precise.format(extra) + ' modelled principal repayment.' : ''}`;
            return `<td class="${value < 0 ? 'negative' : ''} ${columnClass(month)}${hasNote ? ' has-cell-note' : ''}" title="${esc(title)}">${value === 0 && !showZero ? '—' : hasNote ? `<button class="cell-note-value" type="button" data-cell-rule="${esc(node.id)}" aria-label="${esc('Edit ' + display.name + ' for ' + monthName(month))}">${money(value)}</button>` : money(value)}</td>`;
          })
          .join('');
        // Bound memory even when a large 60-month tree is explored in full.
        if (cells.size >= 256) cells.delete(cells.keys().next().value);
        cells.set(node.id, html);
        return html;
      }
      function row(node, depth) {
        const { expanded } = getState(),
          hasChildren = children.has(node.id),
          open = expanded.has(node.id),
          display = R.presentation(node, plan),
          list = notes(node),
          label = ruleLabel(node),
          noteButton = list.length
            ? `<button type="button" class="row-note-icon" data-row-note="${esc(node.id)}" title="${esc(list.map((n) => n.text).join(' '))}" aria-label="View forecast notes for ${esc(display.name)}">${noteIcon}</button>`
            : '';
        const text = `<span class="row-label depth-${Math.min(depth, 5)}">${hasChildren ? `<button class="disclosure ${open ? 'is-open' : ''}" data-expand="${esc(node.id)}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(display.name)}">${chevron}</button>` : '<span class="disclosure-spacer"></span>'}<span class="row-title"><span>${esc(display.name)}</span>${display.subtitle ? `<small class="row-payee">${esc(display.subtitle)}</small>` : ''}</span>${noteButton}</span>`;
        const action = node.director_commitment_id
          ? `data-commitment="${esc(node.director_commitment_id)}"`
          : node.known_bill
            ? `data-bill="${esc(node.bill_id)}"`
            : node.financing_model_id
              ? `data-financing-model="${esc(node.financing_model_id)}"`
              : node.sales_model_component
                ? 'data-sales-model="1"'
                : node.forecast_source
                  ? 'data-recurring="1"'
                  : `data-rule="${esc(node.adjustment_for || node.id)}"`;
        return `<tr data-row-id="${esc(node.id)}" data-depth="${depth}" class="${node.kind === 'group' ? 'group-row' : 'item-row'} level-${Math.min(depth, 5)}"><th scope="row" ${hasChildren ? `data-row-expand="${esc(node.id)}" title="Expand or collapse ${esc(display.name)}"` : ''}>${text}<button class="rule-chip" ${action} title="${esc(label)}" aria-label="Edit rule for ${esc(display.name)}">${esc(label)}</button></th>${rowCells(node, display)}</tr>`;
      }
      function visit(node, depth, out) {
        if (!visible.has(node.id)) return;
        out.push(row(node, depth));
        if (getState().expanded.has(node.id))
          for (const child of children.get(node.id) || []) visit(child, depth + 1, out);
      }
      function fit(column) {
        const sc = $('forecast-scroll'),
          table = $('forecast-table');
        if (!model || $('forecast-panel').hidden || sc.clientWidth < 100) return;
        const probe = document.createElement('span');
        probe.style.cssText =
          'position:absolute;visibility:hidden;width:var(--forecast-month-target);height:0;pointer-events:none';
        sc.append(probe);
        const target = probe.getBoundingClientRect().width || (innerWidth <= 700 ? 122 : 132);
        probe.remove();
        const label = Math.min(innerWidth <= 700 ? 210 : 300, Math.max(150, sc.clientWidth - target)),
          count = Math.min(model.months.length, Math.max(1, Math.round((sc.clientWidth - label) / target))),
          width =
            count === model.months.length
              ? Math.min(target, (sc.clientWidth - label) / count)
              : (sc.clientWidth - label) / count,
          index = Number.isFinite(column) ? column : Math.round(sc.scrollLeft / (getColumnWidth() || width));
        setColumnWidth(width);
        table.style.setProperty('--forecast-label-width', label + 'px');
        table.style.setProperty('--forecast-month-width', width + 'px');
        table.style.width = label + model.months.length * width + 'px';
        sc.style.scrollPaddingInlineStart = label + 'px';
        sc.scrollLeft = index * width;
      }
      // Render the current forecast values and persisted presentation state without recalculating the financial model.
      function render() {
        const s = state();
        if (rendered === model) return;
        const rows = [];
        for (const n of children.get(null) || []) visit(n, 0, rows);
        const sc = $('forecast-scroll'),
          position = $('forecast-panel').hidden ? s.position : { left: sc.scrollLeft, top: sc.scrollTop },
          totals = (label, series, klass = '') =>
            `<tr class="total-row ${klass}"><th scope="row">${esc(label)}</th>${series.map((v) => `<td class="${v < 0 ? 'negative' : ''}">${Number.isFinite(v) ? money(v) : '—'}</td>`).join('')}</tr>`;
        $('forecast-table').innerHTML =
          `<caption>Whole-month cashflow, including VAT. Past months are actuals; ${monthName(actuals.as_of.slice(0, 7))} combines recorded bank transactions and scheduled forecast movements after ${dateName(actuals.as_of)}. Hover a figure for the split.</caption><colgroup><col class="label-column">${model.months.map(() => '<col class="month-column">').join('')}</colgroup><thead><tr><th scope="col">Cashflow item</th>${model.months.map((m) => `<th scope="col" class="${columnClass(m)}">${monthName(m)}<small>${m < actuals.as_of.slice(0, 7) ? 'Actual' : m === actuals.as_of.slice(0, 7) ? 'Actual + forecast' : 'Forecast'}</small></th>`).join('')}</tr></thead><tbody>${totals('Opening cash', CanonicalAccountBalances.combined(actuals, model, model.opening))}${rows.join('')}${totals('Net cash movement', CanonicalAccountBalances.combined(actuals, model, model.net))}${model.positionAdjustments.some((v) => v !== 0) ? totals('Bank reconciliation / opening adjustment', model.positionAdjustments) : ''}${CanonicalAccountBalances.closingRows(actuals, model).map(row => totals(row.name, row.values, 'closing-row')).join('')}</tbody>`;
        rendered = model;
        fit(
          Number.isFinite(position.column)
            ? position.column
            : Math.round(position.left / (getColumnWidth() || (innerWidth <= 700 ? 122 : 142))),
        );
        sc.scrollTop = position.top;
      }
      // Disclosure is a DOM operation only. Keep the header, totals, unrelated rows,
      // nested open states, keyboard focus and horizontal viewport intact.
      function toggle(id) {
        const s = state();
        render();
        const node = model.map.get(id),
          parent = [...body().rows].find((row) => row.dataset.rowId === id);
        if (!node || !parent || !children.has(id)) return false;
        const sc = $('forecast-scroll'),
          position = { left: sc.scrollLeft, top: sc.scrollTop },
          depth = Number(parent.dataset.depth),
          open = !s.expanded.has(id);
        if (open) {
          s.expanded.add(id);
          const out = [];
          for (const child of children.get(id)) visit(child, depth + 1, out);
          if (out.length) parent.insertAdjacentHTML('afterend', out.join(''));
        } else {
          s.expanded.delete(id);
          let next = parent.nextElementSibling;
          while (next?.dataset.rowId && Number(next.dataset.depth) > depth) {
            const remove = next;
            next = next.nextElementSibling;
            remove.remove();
          }
        }
        const button = parent.querySelector('[data-expand]');
        button.classList.toggle('is-open', open);
        button.setAttribute('aria-expanded', String(open));
        button.setAttribute('aria-label', (open ? 'Collapse ' : 'Expand ') + R.presentation(node, plan).name);
        sc.scrollLeft = position.left;
        sc.scrollTop = position.top;
        return true;
      }
      // Build the export from the visible forecast columns and row hierarchy.
      function exportSnapshot() {
        const s = state();
        const rows = [], total = (id, label, kind, values) =>
          rows.push({ id, label, kind, parent: null, depth: 0, values: [...values] });
        total('export:opening', 'Opening cash', 'opening', CanonicalAccountBalances.combined(actuals, model, model.opening));
        function append(node, depth) {
          if (!visible.has(node.id)) return;
          const display = R.presentation(node, plan);
          rows.push({
            id: node.id, parent: node.parent, kind: node.kind, depth,
            label: display.name, subtitle: display.subtitle || '',
            expanded: s.expanded.has(node.id), values: [...model.values.get(node.id)],
          });
          // Include collapsed descendants as native Excel outline groups. Use
          // the table's existing visibility/order index, never recalculate cash.
          for (const child of children.get(node.id) || []) append(child, depth + 1);
        }
        for (const node of children.get(null) || []) append(node, 0);
        total('export:net', 'Net cash movement', 'total', CanonicalAccountBalances.combined(actuals, model, model.net));
        if (model.positionAdjustments.some((v) => v !== 0))
          total('export:adjustment', 'Bank reconciliation / opening adjustment', 'total', model.positionAdjustments);
        for (const row of CanonicalAccountBalances.closingRows(actuals, model))
          total(row.id === 'total' ? 'export:closing' : 'export:closing:' + row.id, row.name, 'closing', row.values);
        return {
          version: 1, months: [...model.months], as_of: actuals.as_of,
          year_end_month: plan.director_pay?.year_end_month || 12,
          xero_updated: actuals.import_completed_at || actuals.data_updated_at || '',
          ...(actuals.provider === 'monzo' ? { bank_provider: 'monzo' } : {}),
          funding_models: (plan.financing_models || []).filter((m) => m.enabled).map((m) => m.name),
          rows,
        };
      }
      return { render, toggle, fit, notes, exportSnapshot };
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
