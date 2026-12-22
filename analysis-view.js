/** Analysis UI only. The forecast, debt and analysis modules own the calculations. */
(function (root) {
  'use strict';
  root.CanonicalAnalysisView = {
    create(deps) {
      const { $, money, monthName, dateName, esc, getState, reviewLoanTerms } = deps;
      const baseBasis = $('analysis-panel').querySelector('.analysis-basis').textContent;
      let storage;
      try { storage = root.sessionStorage; } catch {}
      const preferences = root.CanonicalAnalysisSeries.visibility(storage);
      let seriesCache = null;
      let analysisPlot = null,
        analysisHover = 0,
        actuals,
        plan,
        model,
        loanEvidence,
        debt,
        eventGroups = [],
        lastDraw = null;

      /** Compact scale labels; hover values retain whole-pound detail. */
      function axisMoney(value) {
        const magnitude = Math.abs(value),
          unit = magnitude >= 1000000 ? 1000000 : magnitude >= 1000 ? 1000 : 1;
        return (
          (value < 0 ? '-' : '') +
          '£' +
          (magnitude / unit).toLocaleString('en-GB', { maximumFractionDigits: 1 }) +
          (unit === 1000000 ? 'mil' : unit === 1000 ? 'k' : '')
        );
      }

      function readState() {
        ({ actuals, plan, model, loanEvidence } = getState());
      }

      function renderDebtMilestone() {
        if (debt.debtFreeMonth) {
          const outside = !model.months.includes(debt.debtFreeMonth);
          return {
            value: monthName(debt.debtFreeMonth),
            detail: debt.exceptionInfo?.active?.length
              ? 'Projected payoff · excludes ' +
                debt.exceptionInfo.active.length +
                ' exception' +
                (debt.exceptionInfo.active.length === 1 ? '' : 's')
              : debt.status === 'already_zero'
                ? 'No outstanding loan debt'
                : 'Projected month-end with all loans cleared' + (outside ? ' · beyond this view' : ''),
            message: false,
          };
        }
        const projected = CanonicalAnalysis.loanMilestone(debt);
        if (projected.kind === 'residual')
          return {
            value: money(projected.balance) + ' to reconcile',
            detail:
              (projected.scheduledEndMonth
                ? 'Recorded loan schedules end ' + monthName(projected.scheduledEndMonth) + '. '
                : '') + 'See the remaining balance and agreement-mapping notes below.',
            message: true,
          };
        if (projected.kind === 'provisional' && projected.date)
          return {
            value: monthName(projected.date),
            detail:
              'Projected payoff' +
              (debt.exceptionInfo?.active?.length
                ? ' · excludes ' +
                  debt.exceptionInfo.active.length +
                  ' exception' +
                  (debt.exceptionInfo.active.length === 1 ? '' : 's')
                : ' · reconciliation assumptions below'),
            message: false,
          };
        if (debt.status === 'needs_terms')
          return {
            value: 'Not established',
            detail: 'Review the remaining balances and reconciliation notes below',
            message: true,
          };
        return {
          value: 'Not in forecast',
          detail: 'Loans remain outstanding in the available projection',
          message: true,
        };
      }

      function renderLegend(container, series) {
        container.innerHTML = series.map(s => {
          const classes = `analysis-key analysis-${s.id}${s.account ? ' analysis-account-key' : ''}`;
          const shown = preferences.visible(s.id);
          if (preferences.canToggle(s.id)) return `<button type="button" class="${classes}${shown ? '' : ' is-muted'}" data-analysis-series="${s.id}" aria-pressed="${shown}" title="${shown ? 'Hide' : 'Show'} ${esc(s.label)}">${esc(s.label)}</button>`;
          return `<span class="${classes}${s.model ? ' analysis-model-key' : ''}"${s.model ? ` title="${esc(s.label)} loan balance"` : ''}>${esc(s.label)}</span>`;
        }).join('');
        series.forEach((s, i) => {
          if (s.color) container.children[i].style.color = s.color;
        });
      }

      function renderSeriesControls(chart) {
        renderLegend($('analysis-flow-legend'), chart.flow);
        renderLegend($('analysis-balance-legend'), [...chart.balances, ...chart.accountLines.filter(s => preferences.visible(s.id))]);
        const accountDetails = $('analysis-account-details');
        accountDetails.hidden = !chart.accountLines.length;
        renderLegend($('analysis-account-legend'), chart.accountLines);
        const activeAccounts = chart.accountLines.filter(s => preferences.visible(s.id)).length;
        $('analysis-account-detail-label').textContent = 'Individual accounts' + (activeAccounts ? ` (${activeAccounts} shown)` : '');
        $('analysis-spending-controls').hidden = !chart.personal;
        if (!chart.personal) return;
        const detail = $('analysis-spending-breakdown');
        detail.replaceChildren();
        for (const section of chart.detail) {
          const group = document.createElement('div');
          group.className = 'analysis-spending-category-group';
          const label = document.createElement('strong');
          label.textContent = section.label;
          const legend = document.createElement('div');
          legend.className = 'analysis-legend';
          renderLegend(legend, section.lines);
          group.append(label, legend);
          detail.append(group);
        }
        const active = chart.components.filter(s => preferences.visible(s.id));
        renderLegend($('analysis-spending-legend'), [...chart.groups, ...active]);
        $('analysis-spending-detail-label').textContent = 'Individual categories' + (active.length ? ` (${active.length} shown)` : '');
        $('analysis-spending-focus').textContent = preferences.focused(chart.balanceLineIds) ? 'Show balances' : 'Focus on spending';
      }

      function renderSummary(chart) {
        const { cash, accounts: accountBalances } = chart;
        const { reserves, hasReserves, available: availableCash } = cash;
        const known = model.months.map((month, i) => ({month, value: availableCash[i]})).filter(point => Number.isFinite(point.value));
        const reserveSummary = $('analysis-reserve-summary');
        reserveSummary.hidden = !hasReserves;
        if (hasReserves) {
          reserveSummary.replaceChildren();
          const currency = new Intl.NumberFormat('en-GB', {style:'currency', currency:'GBP'});
          const summary = document.createElement('strong');
          summary.textContent = reserves.map(item => item.label + ' · ' + item.pot_name + ' · ' + currency.format(item.balance)).join(' · ');
          const context = document.createElement('span');
          context.textContent = 'Reserved for separate use. Available household cash today: ' + currency.format(cash.availableNow) + '.';
          reserveSummary.append(summary, context);
        }
        $('analysis-panel').querySelector('.analysis-basis').textContent =
          (accountBalances.length ? 'Account lines show recorded month-end balances and projected cash assigned to the main account. Combined cash is available from ' + dateName(actuals.monzo_history_from) + '. Click an account name to show or hide its line.' : baseBasis) +
          (hasReserves ? ' Cash is available household money after reserves. Cash including reserves shows the consolidated bank balance. Forecasts hold the reserved balance aside until the next bank refresh.' : '') +
          ' Expenditure covers net spending, bills, taxes, capital costs and financing payments.' +
          (chart.personal ? ' Expenditure excluding property works removes capital costs. Household combines everyday and family spending. Energy & utilities includes gas, electricity, water and other utility payments. Linked loan reimbursements offset financing expenditure.' : '') +
          (model.equityInfo
            ? ' Closing cash includes the full equity receipt; growth-budget allocations are tracked separately in the equity editor.'
            : '');
        const household = getState().modules?.household;
        let bufferNote = $('household-buffer-summary');
        if (!bufferNote) {
          bufferNote = document.createElement('p'); bufferNote.id = 'household-buffer-summary';
          $('analysis-summary').after(bufferNote);
        }
        bufferNote.hidden = !household?.active;
        if (household?.active) {
          const protection = CanonicalHousehold.summarize(known.map(point => point.month), known.map(point => point.value), household.buffer);
          bufferNote.textContent = !known.length ? 'Combined cash history is unavailable in this period.' : protection.buffer > 0
            ? 'Protected household buffer: ' + money(protection.buffer) + ' · First month below buffer: ' + (protection.firstBelow ? monthName(protection.firstBelow) : 'None') + ' · Lowest cash above buffer: ' + money(protection.minimumAbove)
            : 'Set a protected household cash buffer in Settings to track the family safety margin.';
        }
        const stats = known.length ? CanonicalAnalysis.summarize(known.map(point => point.month), known.map(point => point.value)) : null;
        const milestone = renderDebtMilestone();
        $('analysis-summary').innerHTML = stats
          ? `<article class="analysis-metric"><span>${hasReserves ? 'Lowest available cash point' : 'Lowest cash point'}</span><strong><time class="analysis-date" datetime="${known[stats.lowIndex].month}">${monthName(known[stats.lowIndex].month)}</time></strong><small><span class="analysis-metric-amount ${stats.minimum < 0 ? 'negative' : ''}">${money(stats.minimum)}</span> · month-end balance</small></article><article class="analysis-metric"><span>${hasReserves ? 'First available cash-positive date' : 'First cash-positive date'}</span><strong class="${stats.recoveryIndex < 0 ? 'analysis-metric-message' : ''}">${stats.recoveryIndex < 0 ? 'None' : monthName(known[stats.recoveryIndex].month)}</strong><small>${stats.minimum >= 0 ? 'Cash stays above zero in this view' : 'First positive month-end after the lowest point'}</small></article>`
          : '<article class="analysis-metric"><span>Combined cash</span><strong class="analysis-metric-message">History unavailable</strong><small>Individual account balances are shown where available.</small></article>';
        $('analysis-summary').insertAdjacentHTML('beforeend', `<article class="analysis-metric analysis-debt-milestone"><span>Debt-free date</span><strong class="${milestone.message ? 'analysis-metric-message' : ''}">${milestone.value}</strong><small>${esc(milestone.detail)}</small></article>`);
        const endMonth = model.months.at(-1), endCash = availableCash.at(-1);
        $('analysis-summary').insertAdjacentHTML('beforeend',
          `<article class="analysis-metric"><span>${hasReserves ? 'Available cash at end of projection' : 'Cash on hand at end of projection'}</span><strong class="${endCash < 0 ? 'negative' : ''}">${Number.isFinite(endCash) ? money(endCash) : 'Unavailable'}</strong><small><time class="analysis-date" datetime="${endMonth}">${monthName(endMonth)}</time> · closing balance in this view</small></article>`);
        renderFinancingStatus();
      }

      function renderAnalysis() {
        readState();
        if (!model) return;
        const width = $('analysis-chart').clientWidth || Math.min(innerWidth - 36, 1300),
          events = $('analysis-financing-events')?.checked === true;
        if (
          lastDraw?.model === model &&
          lastDraw.width === width &&
          lastDraw.events === events &&
          lastDraw.evidence === loanEvidence
        )
          return;
        debt = CanonicalProjections.debt(actuals, plan, model, loanEvidence);
        const changed = !seriesCache || seriesCache.model !== model || seriesCache.actuals !== actuals || seriesCache.debt !== debt;
        if (changed) {
          const chart = root.CanonicalAnalysisSeries.build(actuals, model, debt);
          seriesCache = { model, actuals, debt, chart };
          preferences.initialise({ personal: chart.personal, hasReserves: chart.cash.hasReserves });
          renderSummary(chart);
        }
        const chart = seriesCache.chart;
        renderSeriesControls(chart);
        const visibleSeries = chart.all.filter(s => preferences.visible(s.id));
        const plot = CanonicalAnalysis.chart(model.months, visibleSeries, width);
        analysisPlot = plot;
        const stride = Math.max(1, Math.ceil(model.months.length / (width < 500 ? 3 : 7)));
        const labels = model.months
          .map((m, i) =>
            i === 0 || i === model.months.length - 1 || i % stride === 0
              ? `<text class="analysis-date-label" x="${plot.x[i]}" y="${plot.height - 15}" text-anchor="${i === 0 ? 'start' : i === model.months.length - 1 ? 'end' : 'middle'}">${monthName(m)}</text>`
              : '',
          )
          .join('');
        const lines = plot.series
          .map((s) =>
            s.segments
              .map((points) =>
                points.length === 1
                  ? `<circle class="analysis-dot analysis-${s.id}${s.model || s.account ? ' analysis-model-dot' : ''}"${s.color ? ` stroke="${s.color}"` : ''} cx="${points[0][0]}" cy="${points[0][1]}" r="3"/>`
                  : `<polyline class="analysis-line analysis-${s.id}${s.model || s.account ? ' analysis-model-line' : ''}"${s.color ? ` stroke="${s.color}"` : ''} points="${points.map((p) => p.join(',')).join(' ')}"/>`,
              )
              .join(''),
          )
          .join('');
        const plotRight = plot.width - plot.right,
          plotBottom = plot.height - plot.bottom;
        const negativeHeight = plot.min < 0 ? Math.max(0, plotBottom - plot.zero) : 0;
        const negativeZone = negativeHeight
          ? `<rect class="analysis-negative-zone" x="${plot.left}" y="${plot.zero}" width="${plotRight - plot.left}" height="${negativeHeight}"/>${negativeHeight >= 22 ? `<text class="analysis-negative-zone-label" x="${plotRight - 8}" y="${plot.zero + 17}" text-anchor="end">BELOW £0</text>` : ''}`
          : '';
        const grid = plot.ticks
          .filter((v) => v !== 0)
          .map((v) => {
            const y =
              plot.height -
              plot.bottom -
              ((v - plot.min) * (plot.height - plot.top - plot.bottom)) / (plot.max - plot.min);
            return `<line class="analysis-grid" x1="${plot.left}" x2="${plotRight}" y1="${y}" y2="${y}"/><text class="analysis-money-label ${v < 0 ? 'analysis-negative-tick' : ''}" x="${plot.left - 9}" y="${y + 4}" text-anchor="end"><title>${money(v)}</title>${axisMoney(v)}</text>`;
          })
          .join('');
        const zero = `<line class="analysis-zero" x1="${plot.left}" x2="${plotRight}" y1="${plot.zero}" y2="${plot.zero}"/><rect class="analysis-zero-badge" x="${plot.left - 61}" y="${plot.zero - 12}" width="52" height="24" rx="6"/><text class="analysis-zero-label" x="${plot.left - 35}" y="${plot.zero + 4}" text-anchor="middle">£0</text>`;
        const markers = renderEventMarkers(plot, visibleSeries, chart.cash);
        $('analysis-chart').innerHTML =
          `<svg viewBox="0 0 ${plot.width} ${plot.height}" aria-hidden="true">${negativeZone}${grid}${zero}${markers.guides}${lines}${markers.points}${labels}<g id="analysis-hover" hidden><line id="analysis-guide" class="analysis-guide" y1="${plot.top}" y2="${plotBottom}"/>${plot.series.map((s) => `<circle id="analysis-dot-${s.id}" class="analysis-dot analysis-${s.id}${s.model || s.account ? ' analysis-model-dot' : ''}"${s.color ? ` stroke="${s.color}"` : ''} r="4"/>`).join('')}</g></svg><div id="analysis-tooltip" class="analysis-tooltip" hidden></div>`;
        $('analysis-chart').onpointermove = (event) => {
          const rect = $('analysis-chart').getBoundingClientRect(),
            x = event.clientX - rect.left;
          const marker = event.target.closest('[data-analysis-event-index]');
          const index = marker
            ? Number(marker.dataset.analysisEventIndex)
            : plot.x.reduce((best, v, i) => (Math.abs(v - x) < Math.abs(plot.x[best] - x) ? i : best), 0);
          showAnalysisMonth(index);
        };
        $('analysis-chart').onpointerleave = () => {
          $('analysis-hover').setAttribute('hidden', '');
          $('analysis-tooltip').hidden = true;
        };
        $('analysis-chart').onkeydown = (event) => {
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const i =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? model.months.length - 1
                  : Math.max(
                      0,
                      Math.min(model.months.length - 1, analysisHover + (event.key === 'ArrowLeft' ? -1 : 1)),
                    );
            showAnalysisMonth(i);
          }
        };
        lastDraw = { model, width, events, evidence: loanEvidence };
      }

      /** Keep the coverage basis next to the chart, including balances that cannot yet be amortised. */
      function renderFinancingStatus() {
        const issues = debt.issues || [],
          assumptions = debt.assumptions || [],
          wasOpen = $('debt-projection-assumptions')?.open;
        const count = issues.length,
          summary =
            `${money(debt.currentBalance)} ${actuals.borrowingAdjustmentInfo?.active || model.borrowingAdjustmentInfo?.active ? 'in Canonical-adjusted loans' : 'in recorded loans'} at ${dateName(actuals.as_of)}` +
            (count ? ' · ' + count + ' reconciliation notes' : '');
        const issueList = issues.length
          ? `<ul class="debt-coverage-list">${issues.map((issue) => `<li><strong>${esc(issue.name)}${Number.isFinite(issue.balance) && issue.balance > 0 ? ' · ' + money(issue.balance) : ''}</strong><span>${esc(issue.reason)}</span></li>`).join('')}</ul>`
          : '';
        const assumptionList = assumptions.length
          ? `<details id="debt-projection-assumptions"><summary>Projection assumptions</summary><ul class="debt-coverage-list">${assumptions.map((assumption) => `<li><strong>${esc(assumption.name)}</strong><span>${esc(assumption.text)}</span></li>`).join('')}</ul></details>`
          : '';
        const historyNote = debt.values.some((v) => !Number.isFinite(v))
          ? '<p>Gaps in the red line mean a historical loan balance is unavailable for that month.</p>'
          : '';
        $('financing-status').innerHTML =
          `<summary>${summary}</summary><p>The red line tracks recorded loan balances, explicit Canonical classification adjustments and enabled borrowing models. Director loans are included; credit cards remain under short-term borrowing. Unresolved balances stay outstanding. Finance agreements awaiting a Xero balance match are listed below.</p>${historyNote}${issueList}${assumptionList}<p><button type="button" data-review-loan-terms>Review agreements and end dates</button> <button type="button" data-open-projection-exceptions>Exceptions${debt.exceptionInfo?.active?.length ? ' · ' + debt.exceptionInfo.active.length + ' active' : ''}</button></p>`;
        if (wasOpen !== undefined && $('debt-projection-assumptions'))
          $('debt-projection-assumptions').open = wasOpen;
      }

      document.addEventListener('click', (event) => {
        if (event.target.closest('[data-review-loan-terms]')) reviewLoanTerms();
      });

      function showAnalysisMonth(index) {
        if (!analysisPlot) return;
        if (index === analysisHover && !$('analysis-tooltip').hidden) return;
        analysisHover = index;
        const plot = analysisPlot,
          x = plot.x[index];
        $('analysis-hover').removeAttribute('hidden');
        $('analysis-guide').setAttribute('x1', x);
        $('analysis-guide').setAttribute('x2', x);
        for (const series of plot.series) {
          const dot = $('analysis-dot-' + series.id),
            point = series.points[index];
          dot.toggleAttribute('hidden', !point);
          if (point) {
            dot.setAttribute('cx', point[0]);
            dot.setAttribute('cy', point[1]);
          }
        }
        const tooltip = $('analysis-tooltip');
        const hasModels = plot.series.some((series) => series.model);
        tooltip.classList.toggle('has-models', hasModels);
        tooltip.innerHTML = `<strong>${monthName(model.months[index])}</strong>${plot.series.map((series) => `<div><span class="analysis-key analysis-${series.id}${series.model ? ' analysis-model-key' : ''}">${esc(series.label)}</span><b class="${series.values[index] < 0 ? 'analysis-negative-value' : ''}">${Number.isFinite(series.values[index]) ? money(series.values[index]) : series.model ? 'Not drawn' : 'Not available'}</b></div>`).join('')}`;
        const keys = tooltip.querySelectorAll('.analysis-key');
        plot.series.forEach((s, i) => {
          if (s.color) keys[i].style.color = s.color;
        });
        const group = eventGroups.find((g) => g.index === index);
        if (group)
          tooltip.insertAdjacentHTML(
            'beforeend',
            hasModels
              ? `<div class="analysis-tooltip-events"><span>${group.events.length} ${group.events.length === 1 ? 'event' : 'events'} · details below</span></div>`
              : `<div class="analysis-tooltip-events">${group.events
                  .slice(0, 2)
                  .map((e) => `<span>${esc(e.label)}</span>`)
                  .join(
                    '',
                  )}${group.events.length > 2 ? `<span>+${group.events.length - 2} more · select marker below</span>` : ''}</div>`,
          );
        for (const button of $('analysis-events').querySelectorAll('[data-analysis-event-index]'))
          button.classList.toggle('is-active', Number(button.dataset.analysisEventIndex) === index);
        // Keep the active month's guide and all of its points clear of the info box.
        // Narrow charts use the roomier side, stacking values instead of covering it.
        const padding = 8,
          gap = 18,
          preferredWidth = 232;
        const right = plot.width - x - gap - padding,
          left = x - gap - padding;
        const onRight = right >= preferredWidth || (left < preferredWidth && right >= left);
        const width = Math.min(preferredWidth, Math.max(120, onRight ? right : left));
        tooltip.classList.toggle('is-narrow', width < 195);
        tooltip.style.width = width + 'px';
        tooltip.style.left =
          Math.max(padding, Math.min(onRight ? x + gap : x - gap - width, plot.width - padding - width)) +
          'px';
        tooltip.style.top = '12px';
        tooltip.hidden = false;
      }

      /** Monthly marker groups keep coincident funding and payoff labels readable on phones. */
      function renderEventMarkers(plot, series, cash) {
        const visible = new Set(series.map((s) => s.id)),
          groups = new Map(),
          showFinancing = $('analysis-financing-events')?.checked === true;
        const milestones = new Set([
          'lowest_cash',
          'cash_positive',
          'cash_negative',
          'cash_exceeds_borrowing',
          'debt_free',
        ]);
        for (const event of root.CanonicalAnalysisEvents?.collect(
          cash.hasReserves ? { ...model, closing: cash.available } : model,
          debt,
          loanEvidence?.agreements || [],
        ) || []) {
          if (!visible.has(event.series) || !Number.isFinite(series.find(s => s.id === event.series)?.values[event.index]) || (!showFinancing && !milestones.has(event.type))) continue;
          if (!groups.has(event.index)) groups.set(event.index, []);
          groups.get(event.index).push(event);
        }
        eventGroups = [...groups]
          .sort(([a], [b]) => a - b)
          .map(([index, events], i) => ({
            index,
            events: events.sort((a, b) => a.priority - b.priority || a.date.localeCompare(b.date)),
            number: i + 1,
          }));
        $('analysis-events').innerHTML = eventGroups
          .map(
            (g) =>
              `<button type="button" class="analysis-event-chip" data-analysis-event-index="${g.index}" aria-label="${esc(g.events.map((e) => e.label + ' · ' + dateName(e.date)).join('; '))}"><span class="analysis-event-number">${g.number}</span><span>${esc(g.events.map((e) => e.label).join(' · '))}<small><time class="analysis-date" datetime="${model.months[g.index]}">${monthName(model.months[g.index])}</time>${g.events.length > 1 ? ' · ' + g.events.length + ' events' : ''}</small></span></button>`,
          )
          .join('');
        $('analysis-event-details').hidden = true;
        // Nudge crowded badge numbers apart while their leaders retain the exact month.
        // Dense views keep all data points and accessible chips, with fewer SVG badges.
        const right = plot.width - plot.right,
          spacing = 20,
          capacity = Math.floor((right - plot.left) / spacing) + 1;
        let labelled = eventGroups;
        if (labelled.length > capacity) {
          labelled = [];
          for (const group of [...eventGroups].sort(
            (a, b) => a.events[0].priority - b.events[0].priority || a.index - b.index,
          )) {
            if (labelled.every((g) => Math.abs(plot.x[g.index] - plot.x[group.index]) >= spacing))
              labelled.push(group);
          }
          labelled.sort((a, b) => a.index - b.index);
        }
        const positions = labelled.map((g) => plot.x[g.index]);
        for (let i = 1; i < positions.length; i++)
          positions[i] = Math.max(positions[i], positions[i - 1] + spacing);
        if (positions.at(-1) > right) {
          positions[positions.length - 1] = right;
          for (let i = positions.length - 2; i >= 0; i--)
            positions[i] = Math.min(positions[i], positions[i + 1] - spacing);
        }
        const badgeX = new Map(labelled.map((g, i) => [g.index, positions[i]]));
        const guides = eventGroups
          .map(
            (g) =>
              `<line class="analysis-event-stem" x1="${plot.x[g.index]}" x2="${plot.x[g.index]}" y1="${plot.top}" y2="${plot.height - plot.bottom}"/>`,
          )
          .join('');
        const points = eventGroups
          .map((g) => {
            const x = plot.x[g.index],
              badge = badgeX.get(g.index),
              points = new Map();
            for (const event of g.events) {
              const source = plot.series.find((s) => s.id === event.series),
                point = source?.points[g.index];
              if (point) points.set(event.series, point);
            }
            const number =
              badge === undefined
                ? ''
                : `${Math.abs(badge - x) > 0.1 ? `<line class="analysis-event-leader" x1="${badge}" x2="${x}" y1="18" y2="${plot.top + 7}"/>` : ''}<circle class="analysis-event-badge" cx="${badge}" cy="10" r="8"/><text class="analysis-event-number-label" x="${badge}" y="13" text-anchor="middle">${g.number}</text>`;
            return `<g class="analysis-event-marker" data-analysis-event-index="${g.index}">${number}${[...points].map(([id, p]) => `<circle class="analysis-event-point analysis-${id}" cx="${p[0]}" cy="${p[1]}" r="5"/>`).join('')}</g>`;
          })
          .join('');
        return { guides, points };
      }

      function showEventGroup(index) {
        const group = eventGroups.find((g) => g.index === index);
        if (!group) return;
        showAnalysisMonth(index);
        $('analysis-event-details').innerHTML = group.events
          .map((e) => {
            const loan = e.loan_id && deps.getLoanRecords?.().find((l) => l.line_id === e.loan_id);
            return `<article><strong>${esc(e.label)}</strong><span><time class="analysis-date" datetime="${e.date}">${dateName(e.date)}</time>${e.type === 'cash_exceeds_borrowing' ? ' · cash ' + money(e.value) + ' · loans ' + money(e.borrowing) : Number.isFinite(e.amount) ? ' · ' + money(e.amount) : e.series === 'cash' ? ' · cash ' + money(e.value) : e.type === 'debt_free' ? ' · total loans ' + money(e.value) : ''}</span><small>${esc(e.detail || 'Projected against the month-end balance.')}${e.type === 'cash_exceeds_borrowing' ? ' Cash above borrowing: ' + money(e.surplus) + '.' : ''}</small>${loan ? `<button type="button" data-open-loan="${esc(loan.name)}">View agreement</button>` : ''}</article>`;
          })
          .join('');
        $('analysis-event-details').hidden = false;
      }
      $('analysis-events').addEventListener('click', (event) => {
        const button = event.target.closest('[data-analysis-event-index]');
        if (button) showEventGroup(Number(button.dataset.analysisEventIndex));
      });
      $('analysis-chart').addEventListener('click', (event) => {
        const marker = event.target.closest('[data-analysis-event-index]');
        if (marker) showEventGroup(Number(marker.dataset.analysisEventIndex));
      });

      function toggleSeries(event) {
        const button = event.target.closest('[data-analysis-series]');
        if (!button || !preferences.canToggle(button.dataset.analysisSeries)) return;
        const id = button.dataset.analysisSeries;
        const scope = button.closest('#analysis-flow-legend, #analysis-balance-legend, #analysis-account-legend, #analysis-spending-breakdown, #analysis-spending-legend');
        preferences.toggle(id);
        lastDraw = null;
        renderAnalysis();
        const next = scope?.querySelector('[data-analysis-series="' + id + '"]');
        const fallback = id.startsWith('bank-') ? $('analysis-account-detail-label') : $('analysis-spending-detail-label');
        (next || fallback).focus({ preventScroll: true });
      }
      $('analysis-legend').addEventListener('click', toggleSeries);
      $('analysis-spending-controls').addEventListener('click', toggleSeries);
      $('analysis-spending-focus').addEventListener('click', () => {
        if (!seriesCache) return;
        preferences.toggleFocus(seriesCache.chart.balanceLineIds);
        lastDraw = null;
        renderAnalysis();
      });

      $('analysis-financing-events')?.addEventListener('change', renderAnalysis);
      CanonicalViewRendering.observeWidth($('analysis-chart'), () => {
        if (!$('analysis-panel').hidden) renderAnalysis();
      });
      return {
        render: renderAnalysis,
        getDebt: () => {
          readState();
          return CanonicalProjections.debt(actuals, plan, model, loanEvidence);
        },
      };
    },
  };
})(globalThis);
