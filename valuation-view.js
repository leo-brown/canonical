/** Display and compare indicative enterprise and equity valuations using cached accounting data. */
(function (root) {
  'use strict';
  root.CanonicalValuationView = {
    create({ getState, api, $, esc, money, monthName }) {
      const key = 'canonical.valuation.view.v1';
      let data = null,
        loading = null,
        chosen = null,
        multiple = 8,
        discountRate = 20;
      try {
        const saved = JSON.parse(localStorage.getItem(key));
        if (/^20\d{2}-(0[1-9]|1[0-2])$/.test(saved?.month)) chosen = saved.month;
        if (Number.isInteger(saved?.multiple) && saved.multiple >= 3 && saved.multiple <= 12)
          multiple = saved.multiple;
        if (Number.isFinite(saved?.discountRate) && saved.discountRate >= 0 && saved.discountRate <= 100)
          discountRate = saved.discountRate;
      } catch {}
      const save = () => {
        try {
          localStorage.setItem(key, JSON.stringify({ month: chosen, multiple, discountRate }));
        } catch {}
      };
      // Recalculate the displayed valuation from the cached accounting evidence and current forecast inputs.
      function draw() {
        if (!data) return;
        const state = getState();
        chosen ??= CanonicalValuation.defaultMonth(data, state.actuals.as_of);
        $('valuation-month').value = chosen.slice(5);
        $('valuation-year').value = chosen.slice(0, 4);
        $('valuation-multiple').value = String(multiple);
        $('valuation-discount').value = String(discountRate);
        const rows = CanonicalValuation.project(
            state.actuals,
            state.plan,
            state.model,
            data,
            chosen,
            multiple,
            state.loanEvidence || {},
          ),
          base = rows[0],
          benchmark = CanonicalValuation.openingBenchmark(rows, state.model, multiple, discountRate);
        const percent = (value) =>
            value === null
              ? 'Unavailable'
              : value.toLocaleString('en-GB', { maximumFractionDigits: 1 }) + '%',
          amount = (value) => (value === null ? 'Unavailable' : money(value));
        $('valuation-opening-value').textContent = amount(benchmark.equity);
        $('valuation-opening-date').textContent =
          `Indicative pre-money equity benchmark at ${monthName(chosen)}`;
        $('valuation-opening-calculation').textContent =
          `${amount(benchmark.forwardEbitda)} forward EBITDA × ${multiple} ÷ ${1 + discountRate / 100} = ${amount(benchmark.enterprise)} enterprise value; + ${amount(benchmark.cash)} cash − ${amount(benchmark.debt)} borrowing.`;
        $('valuation-opening-growth').textContent =
          `Forward EBITDA growth ${percent(benchmark.earningsGrowth)} · next 12 months ending ${monthName(benchmark.forwardMonth)} · ${benchmark.forecastMonths} forecast months.`;
        $('valuation-opening-retention').textContent =
          benchmark.monthlyChurn === null
            ? 'Customer retention is not separately quantified in this sales model. The benchmark uses its existing net growth assumptions.'
            : `Current sales assumption: ${benchmark.referenceStops} ceases at ${Math.round(benchmark.referenceConnections).toLocaleString('en-GB')} connections · ${percent(benchmark.monthlyChurn)} monthly customer churn · ${percent(benchmark.annualRetention)} annual retention if that rate continues. This is a model assumption, not a measured retention claim.`;
        $('valuation-value-heading').textContent = `Enterprise value · ${multiple}×`;
        $('valuation-rows').innerHTML = rows
          .map(
            (row) =>
              `<tr${row.baseline ? ' class="valuation-baseline"' : ''}><th scope="row">${esc(monthName(row.month))}<small>${row.baseline ? 'Selected date · ' : ''}${esc(row.source)}${row.forecastMonths ? ` · ${row.forecastMonths} forecast months` : ''}</small></th><td>${row.ebitda === null ? 'Unavailable' : money(row.ebitda)}</td><td class="valuation-result">${row.value === null ? '—' : money(row.value)}${row.ebitda !== null && row.ebitda <= 0 ? '<small>EBITDA is not positive</small>' : ''}${row.missing.length ? `<small>Missing ${row.missing.length} month${row.missing.length === 1 ? '' : 's'}</small>` : ''}</td><td class="valuation-equity">${row.equity === null ? 'Unavailable' : money(row.equity)}<details class="valuation-equity-bridge"><summary>Cash / debt</summary><span>Cash ${row.cash === null ? 'unavailable' : money(row.cash)}</span><span>Borrowing ${row.debt === null ? 'unavailable' : money(row.debt)}</span><span>Includes cards ${row.creditCards === null ? 'unavailable' : money(row.creditCards)}</span></details></td></tr>`,
          )
          .join('');
        $('valuation-period').textContent =
          `Trailing 12 months ending ${monthName(chosen)}; then the same month in each of the next three years.`;
        $('valuation-source').textContent =
          `Xero P&L reports updated ${data.updated_at ? new Date(data.updated_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'not yet'}. Forecasts use the current sales, operating costs and director-pay plan, excluding VAT. They estimate earnings from cashflow assumptions; they are not future Xero accounts.`;
        const bridge = base.bridge;
        $('valuation-bridge').hidden = !bridge;
        if (bridge) {
          const parts = [
            ['Xero net profit', bridge.net_profit],
            ['Income taxes', bridge.tax],
            ['Interest expense', bridge.interest],
            ['Less interest income', -bridge.interest_income],
            ['Depreciation and amortisation', bridge.depreciation],
            ['Dividends posted as expenses', bridge.dividends],
            ['EBITDA', bridge.ebitda],
          ];
          $('valuation-bridge-rows').innerHTML = parts
            .map(([label, value]) => `<tr><th scope="row">${esc(label)}</th><td>${money(value)}</td></tr>`)
            .join('');
          $('valuation-addbacks').innerHTML = (bridge.items || [])
            .map((item) => `<li>${esc(item.name)} <strong>${money(item.amount)}</strong></li>`)
            .join('');
        }
        $('valuation-error').hidden = true;
        save();
      }
      function change() {
        const month = $('valuation-month').value,
          year = $('valuation-year').value;
        if (!/^20\d{2}$/.test(year)) return;
        chosen = year + '-' + month;
        multiple = Number($('valuation-multiple').value);
        discountRate = Number($('valuation-discount').value);
        try {
          draw();
        } catch (e) {
          $('valuation-error').textContent = e.message;
          $('valuation-error').hidden = false;
        }
      }
      $('valuation-month').onchange = change;
      $('valuation-year').onchange = change;
      $('valuation-multiple').onchange = change;
      $('valuation-discount').onchange = change;
      $('valuation-last-fy').onclick = () => {
        if (!data) return;
        chosen = CanonicalValuation.defaultMonth(data, getState().actuals.as_of);
        changeFromSelection();
      };
      function changeFromSelection() {
        try {
          draw();
        } catch (e) {
          $('valuation-error').textContent = e.message;
          $('valuation-error').hidden = false;
        }
      }
      async function render() {
        if (data) {
          changeFromSelection();
          return;
        }
        if (loading) return loading;
        $('valuation-status').textContent = 'Loading cached Xero earnings…';
        loading = (async () => {
          try {
            data = await api('valuation');
            draw();
            $('valuation-status').textContent = '';
          } catch (e) {
            $('valuation-status').textContent = e.message;
          } finally {
            loading = null;
          }
        })();
        return loading;
      }
      return { render };
    },
  };
})(globalThis);
