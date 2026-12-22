/** Analysis UI only. The forecast, debt and analysis modules own the calculations. */
(function (root) {
  'use strict';
  root.CanonicalAnalysisView = {
    create(deps) {
      const { $, money, monthName, dateName, esc, getState, reviewLoanTerms } = deps;
      const baseBasis = $('analysis-panel').querySelector('.analysis-basis').textContent;
      const toggleable = new Set(['revenue', 'expenditure', 'cash', 'cash-total', 'cash-reserve', 'payments', 'financing']);
      const spendingId = id => typeof id === 'string' && id.startsWith('spend-');
      const canToggle = id => toggleable.has(id) || spendingId(id) || (typeof id === 'string' && id.startsWith('bank-'));
      const spendingColours = ['#26776a', '#5d8f32', '#be598c', '#535da5', '#00869c', '#6d7872', '#9b6a2d', '#c48720'];
      const componentColours = ['#7a458f', '#478c8a', '#9b6c25', '#b04f45', '#34865b', '#735dba', '#2a80b1', '#b25882'];
      const accountColours = ['#8455bb', '#007c83', '#c27a20', '#4d7c2d', '#b74887', '#52798b'];
      const preferenceKey = 'canonical.analysis.hidden-series.v2';
      const spendingPreferenceKey = 'canonical.analysis.visible-spending.v2';
      const eatingOutSeries = 'spend-category-monzo_3a_category_3a_eating_out';
      let hiddenSeries = new Set(['cash-total', 'cash-reserve']), shownSpending = null;
      let initialiseVisibility = true;
      // Visibility belongs to this browser session, never to the saved financial plan.
      try {
        const saved = JSON.parse(sessionStorage.getItem(preferenceKey) || 'null');
        if (Array.isArray(saved)) {
          hiddenSeries = new Set(saved.filter(id => canToggle(id) && !spendingId(id)));
          initialiseVisibility = false;
        } else {
          const previous = JSON.parse(sessionStorage.getItem('canonical.analysis.hidden-series.v1') || '[]');
          if (Array.isArray(previous)) for (const id of previous) {
            if (canToggle(id) && !spendingId(id)) hiddenSeries.add(id);
          }
        }
        const spending = JSON.parse(sessionStorage.getItem(spendingPreferenceKey) || 'null');
        if (Array.isArray(spending)) shownSpending = new Set(spending.filter(spendingId));
        else {
          const previous = JSON.parse(sessionStorage.getItem('canonical.analysis.visible-spending.v1') || 'null');
          if (Array.isArray(previous)) {
            shownSpending = new Set([...previous.filter(spendingId), eatingOutSeries]);
            sessionStorage.setItem(spendingPreferenceKey, JSON.stringify([...shownSpending]));
          }
        }
      } catch {}
      let balanceLineIds = [];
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

      function saveSeriesPreferences() {
        try {
          sessionStorage.setItem(preferenceKey, JSON.stringify([...hiddenSeries]));
          if (shownSpending) sessionStorage.setItem(spendingPreferenceKey, JSON.stringify([...shownSpending]));
        } catch {}
      }

      function visible(id) {
        return spendingId(id) ? shownSpending?.has(id) === true : !hiddenSeries.has(id);
      }

      function renderLegend(container, series) {
        container.innerHTML = series.map(s => {
          const classes = `analysis-key analysis-${s.id}${s.account ? ' analysis-account-key' : ''}`;
          const shown = visible(s.id);
          if (canToggle(s.id)) return `<button type="button" class="${classes}${shown ? '' : ' is-muted'}" data-analysis-series="${s.id}" aria-pressed="${shown}" title="${shown ? 'Hide' : 'Show'} ${esc(s.label)}">${esc(s.label)}</button>`;
          return `<span class="${classes}${s.model ? ' analysis-model-key' : ''}"${s.model ? ` title="${esc(s.label)} loan balance"` : ''}>${esc(s.label)}</span>`;
        }).join('');
        series.forEach((s, i) => {
          if (s.color) container.children[i].style.color = s.color;
        });
      }

      function spendingLines(financingPayments) {
        const controls = $('analysis-spending-controls');
        const personal = actuals.provider === 'monzo' && actuals.workspace_preset === 'personal';
        controls.hidden = !personal;
        if (!personal) return { primary: [], groups: [], components: [] };
        if (shownSpending === null) {
          shownSpending = new Set(['spend-without-property', 'spend-daily', 'spend-family', eatingOutSeries]);
          hiddenSeries.add('expenditure');
          hiddenSeries.add('financing');
          saveSeriesPreferences();
        }
        const breakdown = CanonicalHouseholdSpending.analysisSeries(model, financingPayments);
        const makeLine = (id, label, color, values) => ({ id, label, color, values: CanonicalAccountBalances.combined(actuals, model, values) });
        const safeKey = key => key.replace(/[^A-Za-z0-9_-]/g, character => '_' + character.codePointAt(0).toString(16) + '_');
        const primary = [makeLine('spend-without-property', 'Expenditure excl. property works', '#a24868', breakdown.withoutPropertyWorks)];
        const groups = [makeLine('spend-combined-household', 'Household (everyday + family)', '#7256a4', breakdown.household)];
        const components = [];
        const detail = $('analysis-spending-breakdown');
        detail.replaceChildren();
        breakdown.sections.forEach((section, index) => {
          groups.push(makeLine('spend-' + section.id, section.label, spendingColours[index], section.values));
          if (!section.components.length) return;
          const heading = document.createElement('div');
          heading.className = 'analysis-spending-category-group';
          const label = document.createElement('strong');
          label.textContent = section.label;
          const legend = document.createElement('div');
          legend.className = 'analysis-legend';
          const lines = section.components.map((component, i) => makeLine('spend-category-' + safeKey(component.key), component.label,
            componentColours[(i + index * 3) % componentColours.length], component.values));
          renderLegend(legend, lines);
          heading.append(label, legend);
          detail.append(heading);
          components.push(...lines);
        });
        renderLegend($('analysis-spending-legend'), [...groups, ...components.filter(s => visible(s.id))]);
        const active = components.filter(s => visible(s.id)).length;
        $('analysis-spending-detail-label').textContent = 'Individual categories' + (active ? ` (${active} shown)` : '');
        return { primary, groups, components };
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
        const accountBalances = CanonicalAccountBalances.closing(actuals, model);
        const combinedCash = CanonicalAccountBalances.combined(actuals, model);
        const reserves = actuals.reserved_cash || [];
        const hasReserves = reserves.length > 0;
        if (initialiseVisibility) {
          if (hasReserves) hiddenSeries.delete('cash');
          initialiseVisibility = false;
          saveSeriesPreferences();
        }
        const availableCash = hasReserves ? CanonicalAccountBalances.available(actuals, model) : combinedCash;
        const cashLabel = hasReserves ? 'Cash' : accountBalances.length === 1 ? accountBalances[0].name : accountBalances.length ? 'Total closing cash' : 'Closing cash';
        const known = model.months.map((month, i) => ({month, value: availableCash[i]})).filter(point => Number.isFinite(point.value));
        const reserveSummary = $('analysis-reserve-summary');
        reserveSummary.hidden = !hasReserves;
        if (hasReserves) {
          const total = reserves.reduce((sum, item) => sum + Math.round(item.balance * 100), 0) / 100;
          reserveSummary.replaceChildren();
          const currency = new Intl.NumberFormat('en-GB', {style:'currency', currency:'GBP'});
          const summary = document.createElement('strong');
          summary.textContent = reserves.map(item => item.label + ' · ' + item.pot_name + ' · ' + currency.format(item.balance)).join(' · ');
          const context = document.createElement('span');
          context.textContent = 'Reserved for separate use. Available household cash today: ' + currency.format(actuals.cash - total) + '.';
          reserveSummary.append(summary, context);
        }
        $('analysis-panel').querySelector('.analysis-basis').textContent =
          (accountBalances.length ? 'Account lines show recorded month-end balances and projected cash assigned to the main account. Combined cash is available from ' + dateName(actuals.monzo_history_from) + '. Click an account name to show or hide its line.' : baseBasis) +
          (hasReserves ? ' Cash is available household money after reserves. Cash including reserves shows the consolidated bank balance. Forecasts hold the reserved balance aside until the next bank refresh.' : '') +
          ' Expenditure covers net spending, bills, taxes, capital costs and financing payments.' +
          (actuals.provider === 'monzo' && actuals.workspace_preset === 'personal' ? ' Expenditure excluding property works removes capital costs. Household combines everyday and family spending. Energy & utilities includes gas, electricity, water and other utility payments. Linked loan reimbursements offset financing expenditure.' : '') +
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

        const financingPayments = CanonicalAnalysis.financingPayments(model).netValues;
        const reimbursed = [...model.map.values()].some(node => node.reimbursement_of);
        const spending = spendingLines(financingPayments);
        const series = [
          { id: 'revenue', label: accountBalances.length ? 'Income' : 'Revenue', values: CanonicalAccountBalances.combined(actuals, model, model.values.get('sales') || model.months.map(() => 0)) },
          { id: 'expenditure', label: 'Expenditure', values: CanonicalAccountBalances.combined(actuals, model, CanonicalAnalysis.expenditure(model, financingPayments)) },
          ...spending.primary,
          { id: 'cash', label: cashLabel, values: availableCash },
          ...(hasReserves ? [
            { id: 'cash-total', label: 'Cash including reserves', values: combinedCash },
            { id: 'cash-reserve', label: 'Reserved cash', values: CanonicalAccountBalances.reserved(actuals, model) },
          ] : []),
          {
            id: 'payments',
            label: reimbursed ? 'Financing payments (net)' : 'Financing payments',
            values: CanonicalAccountBalances.combined(actuals, model, financingPayments),
          },
          { id: 'financing', label: 'Total loans', values: debt.values },
        ];
        if (accountBalances.length > 1) accountBalances.forEach((account, i) => series.push({
          id: 'bank-' + account.id.replace(/[^A-Za-z0-9_-]/g, '-'),
          label: account.name, account: true, color: accountColours[i % accountColours.length], values: account.values,
        }));
        // Reuse the debt projector's principal balances: these are breakdown curves,
        // never additional funding, cash movements or a second amount in total loans.
        for (const info of model.financingModels || []) {
          if (!info.effective) continue;
          const loan = debt.loans.find((l) => l.id === info.payment_id && l.method === 'model');
          if (!loan) continue;
          const balances = new Map(debt.futureMonths.map((month, i) => [month, loan.future[i]]));
          const color = root.CanonicalModelColours?.forModel(info.id)?.stroke || '#8b66b2';
          series.push({
            id: 'loan-model-' + String(info.id).replace(/[^A-Za-z0-9_-]/g, '-'),
            label: info.config.name,
            model: true,
            color,
            values: model.months.map((month) =>
              month < info.config.drawdown.slice(0, 7) ? null : (balances.get(month) ?? null),
            ),
          });
        }
        balanceLineIds = series.filter(s => ['cash','cash-total','cash-reserve','financing'].includes(s.id) || s.account).map(s => s.id);
        $('analysis-spending-focus').textContent = balanceLineIds.every(id => hiddenSeries.has(id)) ? 'Show balances' : 'Focus on spending';
        renderLegend($('analysis-legend'), series);
        const visibleSeries = [...series, ...spending.groups, ...spending.components].filter(s => visible(s.id));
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
        const markers = renderEventMarkers(plot, visibleSeries);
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
      function renderEventMarkers(plot, series) {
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
          actuals.reserved_cash?.length ? { ...model, closing: CanonicalAccountBalances.available(actuals, model) } : model,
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
        if (!button || !canToggle(button.dataset.analysisSeries)) return;
        const id = button.dataset.analysisSeries;
        const focusContainer = button.closest('#analysis-spending-breakdown, #analysis-spending-legend, #analysis-legend');
        if (spendingId(id)) {
          if (shownSpending.has(id)) shownSpending.delete(id);
          else shownSpending.add(id);
        } else if (hiddenSeries.has(id)) hiddenSeries.delete(id);
        else hiddenSeries.add(id);
        saveSeriesPreferences();
        lastDraw = null;
        renderAnalysis();
        const next = focusContainer?.querySelector('[data-analysis-series="' + id + '"]') || $('analysis-spending-detail-label');
        next.focus({ preventScroll: true });
      }
      $('analysis-legend').addEventListener('click', toggleSeries);
      $('analysis-spending-controls').addEventListener('click', toggleSeries);
      $('analysis-spending-focus').addEventListener('click', () => {
        const restore = balanceLineIds.every(id => hiddenSeries.has(id));
        for (const id of balanceLineIds) {
          if (restore) hiddenSeries.delete(id);
          else hiddenSeries.add(id);
        }
        saveSeriesPreferences();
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
