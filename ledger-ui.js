/** Bank statement UI; cached actuals load only when Ledger is opened. */
(function (root) {
  'use strict';
  root.CanonicalLedgerUI = {
    create({ $, api, esc, money, precise, dateName, getState, remember, saved = {} }) {
      let bank = ['xero-v1', 'monzo-v1'].includes(saved.cashBasis) ? saved.bank || 'all' : 'all',
        includeActual = saved.includeActual === true,
        allHistory = saved.allHistory === true,
        monzoDefaultPending = saved.cashBasis !== 'monzo-v1',
        limit = 200,
        key = '',
        search = '',
        data = null,
        token = 0,
        statement = null;
      const preferences = () => ({ bank, includeActual, allHistory, cashBasis: monzoDefaultPending ? 'xero-v1' : 'monzo-v1' });
      // Render the current ledger request with the selected account, period and search state.
      function draw() {
        const { actuals, plan, model } = getState();
        const monzo = actuals.provider === 'monzo';
        if (!data) return;
        statement = CanonicalLedger.statement(actuals, plan, model, data, { includeActual, allHistory });
        const current = data.accounts.find((a) => a.id === data.bank),
          all = data.bank === 'all',
          main = CanonicalLedger.primaryBank(actuals, data.accounts),
          dd = data.accounts.find((a) => a.name === 'Direct Debit - GBP'),
          past = statement.last <= actuals.as_of,
          projected = statement.projectedBookClosing,
          projectedOpening = !statement.history && model.months[0] + '-01' > actuals.as_of,
          scope = all ? 'all cash accounts' : current.name,
          openingLabel = (projectedOpening ? 'Projected opening' : 'Opening balance') + ' · ' + scope,
          openingBreakdown = all && !statement.history && !projectedOpening
            ? data.accounts.filter((a) => a.current).map((a) =>
                (a.name === 'Direct Debit - GBP' ? 'Direct Debit holding account' : a.name) + ': ' + money(a.balance),
              ).join(' · ')
            : '';
        const settlement = CanonicalLedger.directDebitSettlements(actuals, dd),
          pack = actuals.direct_debit_settlements,
          validPack = pack?.as_of === actuals.as_of;
        $('ledger-dd-source').hidden =
          !validPack || !(all || current.id === main.id || current.id === dd?.id);
        if (validPack) {
          const invoices = (actuals.recurring_sales?.all_open_invoices || [])
            .filter((x) => x.recurring && x.date?.slice(0, 7) === actuals.as_of.slice(0, 7))
            .reduce((sum, x) => sum + x.amount, 0);
          $('ledger-dd-detail').textContent =
            'Xero invoice terms determine collection timing; the normal saved payout day remains an estimate. Payouts follow collection by two England and Wales business days. ' +
            (Number.isFinite(settlement.reported_pending)
              ? 'GoCardless pending, reported ' +
                dateName(pack.as_of) +
                ': ' +
                money(settlement.reported_pending) +
                '. Open recurring Xero invoices: ' +
                money(invoices) +
                '. Pending GoCardless payments can already be recorded in the Xero holding account, so these totals are not directly comparable. '
              : '') +
            (Number.isFinite(settlement.reported_confirmed) ? 'GoCardless confirmed funds: ' + money(settlement.reported_confirmed) + '. ' : '') +
            (pack.basis ? pack.basis + ' ' : '') +
            'Payouts from recorded holding-account cash are transfers, not additional income. ' +
            money(settlement.unassigned) +
            ' of the holding balance remains unassigned.';
        }
        $('ledger-bank').innerHTML =
          '<option value="all">All cash accounts · matches graph</option>' +
          data.accounts
            .map(
              (a) =>
                `<option value="${esc(a.id)}" ${a.id === bank ? 'selected' : ''}>${esc(a.name)}${a.current ? '' : ' · historical'}</option>`,
            )
            .join('');
        $('ledger-bank').value = bank;
        $('ledger-actuals').checked = includeActual || past;
        $('ledger-actuals').disabled = past;
        $('ledger-basis').textContent =
          (all ? 'All cash accounts' : current.name) +
          ' · Recorded balance ' +
          precise.format(data.balance) +
          ' at ' +
          dateName(data.as_of) +
          '. ' +
          (statement.observed
            ? 'Reported balance ' +
              precise.format(statement.reportedOpening) +
              '; the ' +
              precise.format(statement.reconciliation) +
              ' difference is for comparison only; projections use recorded bank cash. '
            : '') +
          (monzo ? 'All cash accounts matches the graph. Select an individual bank account to view its own transactions and balance. Forecast cash is assigned to the main account selected in Settings.' : 'All cash accounts matches the Analysis graph and Cashflow table. Individual bank selections show that account only. Future spending and expected Direct Debit settlements are assigned to the main cash account selected in Settings. Past planned bill dates stay visible; unpaid amounts use the projected cash date shown. Other forecast dates are estimates unless a bill or payment schedule gives a date. Within a day, money in is listed first because Xero does not supply bank timestamps.') +
          (monzo && data.from && data.from > model.months[0] + '-01' && statement.history ? ' Recorded history begins ' + dateName(data.from) + '.' : '') +
          (allHistory ? ' Showing all currently imported history for this selection.' : '') +
          (data.filtered ? ' Search shows matching recorded transactions. Summary totals and balances reflect the full statement period.' : '') +
          (model.equityInfo
            ? ' The full equity receipt is included in bank cash; growth allocations are tracked separately.'
            : '');
        $('ledger-summary').innerHTML = [
          [projectedOpening ? 'Projected opening · ' + scope : 'Opening · ' + scope, statement.opening],
          ['Money in', statement.income],
          ['Money out', -statement.paid],
          ...(statement.reconciliation ? [['Difference to Xero', statement.reconciliation]] : []),
          [
            (past ? 'Closing' : 'Projected closing') + ' · ' + scope + ' · ' + dateName(statement.last),
            projected,
          ],
          ...(statement.observed ? [['Reported balance · comparison only', statement.reportedOpening]] : []),
        ]
          .map(
            ([label, value]) =>
              `<div><span>${esc(label)}</span><strong class="${value < 0 ? 'negative' : ''}">${money(value)}</strong></div>`,
          )
          .join('');
        const shown = statement.rows.slice(0, limit),
          cells = shown
            .map((r) => {
              const action = r.bill_id
                ? `data-bill="${esc(r.bill_id)}"`
                : r.model_id
                  ? `data-financing-model="${esc(r.model_id)}"`
                  : r.rule_id
                    ? `data-rule="${esc(r.rule_id)}"`
                    : '';
              const description = action
                ? `<button type="button" class="ledger-description" ${action}>${esc(r.description)}</button>`
                : esc(r.description);
              const note =
                r.note ||
                (r.forecast
                  ? 'Expected cash movement from the saved forecast.'
                  : r.reconciled === false
                    ? (monzo ? 'Monzo transaction not yet settled.' : 'Recorded in Xero; not marked reconciled.')
                    : (monzo ? 'Recorded in Monzo.' : 'Recorded in Xero.'));
              const source = r.invoice_id
                ? `<a href="https://go.xero.com/${r.invoice_type === 'ACCREC' ? 'AccountsReceivable' : 'AccountsPayable'}/View.aspx?InvoiceID=${encodeURIComponent(r.invoice_id)}" target="_blank" rel="noopener">${esc(r.reference || 'Xero invoice')}</a>`
                : esc(r.reference || (monzo && !r.category_label && r.category ? r.category.replaceAll('_', ' ') : ''));
              return `<tr class="${r.reconciliation ? 'ledger-reconciliation' : r.forecast ? 'ledger-forecast' : ''}" title="${esc(note + ' Amount ' + precise.format(r.amount))}"><td>${dateName(r.overdue_planned ? r.planned_date : r.date)}${r.overdue_planned ? `<small>Unpaid · projected ${dateName(r.date)}</small>` : r.planned_date && r.planned_date !== r.date ? `<small>Planned ${dateName(r.planned_date)}</small>` : ''}</td><th scope="row">${description}${source ? `<small>${source}</small>` : ''}${monzo && r.category_label ? `<small>${esc(r.category_label)}${r.reconciliation_status === 'pending' ? ' · To review' : r.reconciliation_status ? ' · Reconciled' : ''}</small>` : ''}${all && r.bank_name ? `<small>${esc(r.bank_name)}</small>` : ''}${r.reconciliation ? `<small>Difference to Xero ${(r.adjustment > 0 ? '+' : '') + precise.format(r.adjustment)} · comparison only.</small>` : ''}</th><td><span class="ledger-kind">${esc(r.kind)}</span></td><td class="ledger-in">${r.amount > 0 && !r.reconciliation ? money(r.amount) : '—'}</td><td class="negative">${r.amount < 0 && !r.reconciliation ? money(-r.amount) : '—'}</td><td class="${r.balance < 0 ? 'negative' : ''}"><strong>${money(r.balance)}</strong></td></tr>`;
            })
            .join('');
        $('ledger-table').innerHTML =
          `<caption>${esc(all ? 'All cash accounts' : current.name)} · ${dateName(statement.from)} – ${dateName(statement.last)}${monzo ? '' : ' · VAT included'}</caption><thead><tr><th>Date</th><th>Transaction</th><th>Source</th><th>Money in</th><th>Money out</th><th>Balance</th></tr></thead><tbody><tr class="ledger-opening"><td>${dateName(statement.observed ? actuals.as_of : statement.from)}</td><th scope="row">${esc(openingLabel)}${openingBreakdown ? `<small>${esc(openingBreakdown)}</small>${monzo ? '' : '<small>Direct Debit holdings are customer receipts already recorded in Xero. Payout to the main account transfers this cash; it does not add it again.</small>'}` : ''}</th><td></td><td></td><td></td><td><strong>${money(statement.opening)}</strong></td></tr>${cells || `<tr><td colspan="6">${data.filtered ? 'No recorded transactions match your search.' : 'No movements in this period.'}</td></tr>`}</tbody>`;
        const more = data.has_more || statement.rows.length > limit;
        $('ledger-more').hidden = !more;
        $('ledger-more').textContent =
          data.has_more && shown.length >= statement.rows.length
            ? 'Load next recorded transactions'
            : 'Show more transactions';
        $('ledger-count').textContent = data.filtered
          ? `${shown.length.toLocaleString('en-GB')} of ${data.match_count.toLocaleString('en-GB')} matching recorded transactions (${data.count.toLocaleString('en-GB')} in period)`
          : shown.length.toLocaleString('en-GB') +
          ' statement lines shown' +
          (data.has_more
            ? ' · more recorded transactions available'
            : statement.rows.length > limit
              ? ' of ' + statement.rows.length.toLocaleString('en-GB')
              : '');
        $('ledger-retry').hidden = true;
        $('ledger-status').textContent = '';
        $('ledger-status').classList.remove('error');
      }
      async function render(more = false) {
        const s = getState();
        if (!s.model) return;
        if (s.actuals.provider === 'monzo' && monzoDefaultPending) {
          includeActual = true;
          monzoDefaultPending = false;
          if (bank !== 'all' && !s.actuals.cash_accounts.some(account => account.id === bank)) bank = 'all';
        }
        const monzo = s.actuals.provider === 'monzo';
        $('ledger-history-control').hidden = !monzo;
        if (!monzo) allHistory = false;
        $('ledger-all-history').checked = allHistory;
        const run = ++token,
          coverage = monzo
            ? (bank === 'all' ? s.actuals.monzo_history_from : s.actuals.account_cash_history?.[bank]?.from)
            : null,
          first = allHistory ? (coverage || s.actuals.months[0] + '-01') : s.model.months[0] + '-01',
          to = allHistory ? s.actuals.as_of : CashflowRules.dayInMonth(s.model.months.at(-1), 31),
          past = to <= s.actuals.as_of,
          history = (includeActual && first <= s.actuals.as_of) || past;
        $('ledger-search-form').hidden = !history;
        if (!history) {
          search = '';
          $('ledger-search').value = '';
        }
        $('ledger-clear-search').hidden = !search;
        if (coverage && (includeActual || past) && to < coverage) {
          const selector = $('ledger-bank');
          selector.replaceChildren(new Option('All cash accounts', 'all'));
          for (const account of s.actuals.cash_accounts || []) selector.add(new Option(account.name, account.id));
          selector.value = bank;
          $('ledger-status').textContent = 'Recorded history for this selection begins ' + dateName(coverage) + '. Choose another account or a later date.';
          $('ledger-basis').textContent = '';
          $('ledger-summary').replaceChildren();
          $('ledger-table').replaceChildren();
          $('ledger-more').hidden = true;
          $('ledger-count').textContent = '';
          data = null;
          key = '';
          return;
        }
        const from = includeActual || past
          ? (coverage && coverage > first ? coverage : first)
          : first > s.actuals.as_of ? first : CanonicalCashTiming.add(s.actuals.as_of, 1);
        const nextKey = [bank, from, to, s.actuals.import_completed_at || s.actuals.as_of, s.actuals.reconciliation_revision ?? '', search].join('|');
        try {
          if (nextKey !== key || !data || more) {
            $('ledger-status').textContent = 'Loading cached bank transactions…';
            const offset = more ? data.transactions.length : 0,
              response = search ? await api('ledger', { bank, from, to, offset, limit: 200, search }) : await api(
                'ledger&bank=' +
                  encodeURIComponent(bank) +
                  '&from=' +
                  from +
                  '&to=' +
                  to +
                  '&offset=' +
                  offset +
                  '&limit=200',
              );
            if (run !== token || getState().model !== s.model) return;
            if (
              response.as_of !== s.actuals.as_of ||
              response.xero_updated !== (s.actuals.import_completed_at || s.actuals.data_updated_at)
            )
              throw Error(
                'The ledger cache is catching up with the bank snapshot. Try Ledger again shortly.',
              );
            if (more)
              data = {
                ...response,
                offset: 0,
                opening: data.opening,
                transactions: [...data.transactions, ...response.transactions],
              };
            else data = response;
            bank = response.bank;
            key = [bank, from, to, s.actuals.import_completed_at || s.actuals.as_of, s.actuals.reconciliation_revision ?? '', search].join('|');
          }
          draw();
          remember();
        } catch (e) {
          if (run !== token) return;
          if (!more && bank !== 'all' && e.message === 'Unknown cash account.') {
            bank = 'all';
            key = '';
            data = null;
            return render();
          }
          $('ledger-retry').hidden = false;
          $('ledger-status').textContent = e.message;
          $('ledger-status').classList.add('error');
        }
      }
      $('ledger-retry').onclick = () => render();
      $('ledger-bank').onchange = () => {
        bank = $('ledger-bank').value;
        limit = 200;
        render();
      };
      $('ledger-actuals').onchange = () => {
        includeActual = $('ledger-actuals').checked;
        limit = 200;
        render();
      };
      $('ledger-all-history').onchange = () => {
        allHistory = $('ledger-all-history').checked;
        limit = 200;
        render();
      };
      $('ledger-search-form').onsubmit = (event) => {
        event.preventDefault();
        search = $('ledger-search').value.trim();
        limit = 200;
        render();
      };
      $('ledger-clear-search').onclick = () => {
        $('ledger-search').value = '';
        search = '';
        limit = 200;
        render();
      };
      $('ledger-more').onclick = () => {
        if (data?.has_more && limit >= statement.rows.length) {
          limit += 200;
          render(true);
        } else {
          limit += 200;
          draw();
        }
      };
      return { render, preferences };
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
