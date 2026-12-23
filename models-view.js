/** Render the sales model charts and their shared monthly hover details. */
(function (root) {
  'use strict';
  function create({ getState, $, esc, money, monthName }) {
    let data,
      plot,
      mrrPlot,
      hover = 0,
      lastDraw = null;
    const short = (value) => {
      const n = Math.abs(value),
        sign = value < 0 ? '−' : '';
      return n >= 1000000
        ? sign + '£' + Number((n / 1000000).toFixed(1)) + 'mil'
        : n >= 1000
          ? sign + '£' + Number((n / 1000).toFixed(1)) + 'k'
          : money(value);
    };
    function show(index) {
      const next = Math.max(0, Math.min(data.months.length - 1, index)),
        tip = $('sales-model-tooltip');
      if (next === hover && !tip.hidden) return;
      hover = next;
      const row = data.rows[hover];
      tip.innerHTML = `<strong>${monthName(row.month)}</strong><div><span>New recurring sales</span><b>${Number.isFinite(row.new_sales) ? money(row.new_sales) : 'Not modelled'}</b></div><div><span>Lost to churn</span><b>${Number.isFinite(row.churn) ? money(-row.churn) : 'Not modelled'}</b></div>${row.known_churn ? `<div><span>Known dated ceases / endings</span><b>${money(-row.known_churn)}</b></div>` : ''}<div><span>Net growth</span><b>${Number.isFinite(row.net) ? money(row.net) : 'Not available'}</b></div>${row.tariff_change ? `<div><span>Tariff changes</span><b>${money(row.tariff_change)}</b></div>` : ''}<div class="tooltip-mrr"><span>Recurring revenue · right axis</span><b>${Number.isFinite(row.mrr) ? money(row.mrr) : 'Not available'}</b></div>${Number.isFinite(row.opening_connections) ? `<div><span>Opening connections</span><b>${Math.round(row.opening_connections).toLocaleString('en-GB')}</b></div><div><span>Services leaving</span><b>${Math.round(row.lost_connections || 0)}</b></div>` : ''}<small>${esc(row.rule || row.source)}</small>`;
      const x = plot.x[hover],
        width = Math.min(245, plot.width - 20);
      tip.style.width = width + 'px';
      tip.style.left =
        Math.max(10, Math.min(x > plot.width / 2 ? x - width - 25 : x + 25, plot.width - width - 10)) + 'px';
      tip.hidden = false;
      const guide = $('sales-model-guide');
      guide.setAttribute('x1', x);
      guide.setAttribute('x2', x);
      guide.removeAttribute('hidden');
    }
    // Draw sales additions, losses and recurring revenue from the same calculated sales projection.
    function render() {
      const s = getState(),
        element = $('sales-model-chart'),
        width = Math.max(320, element.clientWidth || 900),
        drawingWidth = width - 64;
      if (lastDraw?.model === s.model && lastDraw.width === width) return;
      data = CanonicalSalesAnalysis.project(s.actuals, s.plan, s.model);
      // Sales additions and losses share one £ scale. The quieter revenue line has
      // its own right-hand scale, with exactly the same month positions.
      plot = CanonicalAnalysis.chart(
        data.months,
        [
          { id: 'new-sales', values: data.new_sales },
          { id: 'churn', values: data.churn.map((v) => (Number.isFinite(v) ? -v : null)) },
        ],
        drawingWidth,
      );
      mrrPlot = CanonicalAnalysis.chart(data.months, [{ id: 'mrr', values: data.mrr }], drawingWidth);
      const paths = (chart, series, color, quiet = false) =>
        chart.series[series].segments
          .map(
            (points) =>
              `<path data-sales-series="${chart.series[series].id}" d="${points.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2)).join(' ')}" stroke="${color}" opacity="${quiet ? 0.45 : 1}" fill="none" stroke-width="${quiet ? 2 : 3}" vector-effect="non-scaling-stroke"/>`,
          )
          .join('');
      const grid = plot.ticks
        .map((value) => {
          const y =
            plot.height -
            plot.bottom -
            ((value - plot.min) * (plot.height - plot.top - plot.bottom)) / (plot.max - plot.min);
          return `<line x1="${plot.left}" x2="${drawingWidth - plot.right}" y1="${y}" y2="${y}" class="${value === 0 ? 'sales-chart-zero' : 'sales-chart-grid'}"/><text x="${plot.left - 10}" y="${y + 4}" text-anchor="end">${short(value)}</text>`;
        })
        .join('');
      const right = mrrPlot.ticks
        .map((value) => {
          const y =
            mrrPlot.height -
            mrrPlot.bottom -
            ((value - mrrPlot.min) * (mrrPlot.height - mrrPlot.top - mrrPlot.bottom)) /
              (mrrPlot.max - mrrPlot.min);
          return `<text x="${drawingWidth + 2}" y="${y + 4}" fill="#8094a9">${short(value)}</text>`;
        })
        .join('');
      const stride = Math.max(1, Math.ceil(data.months.length / (width < 550 ? 4 : 9))),
        last = data.months.length - 1,
        labels = data.months
          .map((month, i) =>
            i === last || (i % stride === 0 && plot.x[last] - plot.x[i] > 80)
              ? `<text x="${plot.x[i]}" y="${plot.height - 12}" text-anchor="${i === last ? 'end' : i === 0 ? 'start' : 'middle'}">${monthName(month)}</text>`
              : '',
          )
          .join('');
      const rules = data.rules
        .map((rule) => {
          const i = data.months.indexOf(rule.start.slice(0, 7));
          return `<line x1="${plot.x[i]}" x2="${plot.x[i]}" y1="${plot.top}" y2="${plot.height - plot.bottom}" class="sales-rule-marker"><title>${esc(rule.name)} · ${monthName(rule.start.slice(0, 7))}</title></line>`;
        })
        .join('');
      element.innerHTML = `<svg viewBox="0 0 ${width} ${plot.height}" aria-hidden="true">${grid}${right}${rules}${paths(mrrPlot, 0, '#8094a9', true)}${paths(plot, 0, '#168054')}${paths(plot, 1, '#c36980')}${labels}<line id="sales-model-guide" y1="${plot.top}" y2="${plot.height - plot.bottom}" class="sales-chart-guide" hidden/></svg><div id="sales-model-tooltip" class="sales-model-tooltip" hidden></div>`;
      element.onpointermove = (event) => {
        const box = element.getBoundingClientRect(),
          x = ((event.clientX - box.left) * width) / box.width;
        show(
          plot.x.reduce((best, value, i) => (Math.abs(value - x) < Math.abs(plot.x[best] - x) ? i : best), 0),
        );
      };
      element.onpointerleave = () => {
        $('sales-model-tooltip').hidden = true;
        $('sales-model-guide').setAttribute('hidden', '');
      };
      element.onkeydown = (event) => {
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          show(
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? data.months.length - 1
                : hover + (event.key === 'ArrowLeft' ? -1 : 1),
          );
        }
      };
      lastDraw = { model: s.model, width };
    }
    CanonicalViewRendering.observeWidth($('sales-model-chart'), () => {
      if (!$('models-panel').hidden && getState().model) render();
    });
    return { render };
  }
  root.CanonicalModelsView = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
