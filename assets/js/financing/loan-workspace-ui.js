/** Existing loan lists, agreement evidence and repayment dialogs. Shared loan detail builders supply all schedules. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalLoanWorkspaceUI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function create({
    state,
    $,
    R,
    esc,
    money,
    precise,
    monthName,
    dateName,
    dateTimeName,
    render,
    alertError,
    openEditor,
    renderBorrowing,
    clearFinancingDetails,
    editFinancingDetails,
    editMortgage,
  }) {
    function loanRowId(loan) {
      return state.model.map.has(loan.line_id)
        ? loan.line_id
        : state.plan.manuals.find((n) => n.loan_family === loan.name)?.id;
    }
    function loanDateLabel(value) {
      return value ? (value.length === 7 ? monthName(value) : dateName(value)) : 'Not recorded';
    }
    function loanTable(rows, caption, recordedTotal = null) {
      if (!rows.length) return `<p class="loan-table-empty">No ${caption.toLowerCase()}.</p>`;
      const hasTotal = recordedTotal !== null;
      const heading = hasTotal ? `<div class="loan-table-heading" id="existing-loans-heading"><span>${caption}</span><strong>Total ${money(recordedTotal)}</strong></div>` : '';
      return `${heading}<div class="table-scroll loans-table-scroll"><table class="loans-table"${hasTotal ? ' aria-labelledby="existing-loans-heading"' : ''}>${hasTotal ? '' : `<caption>${caption}</caption>`}<thead><tr><th>Account / lender</th><th>Balance / basis</th><th>Repayment</th><th>Saved end date</th><th>Projected payoff</th><th></th></tr></thead><tbody>${rows
        .map((l) => {
          const id = loanRowId(l),
            rule = id && state.model.resolved.get(id),
            agreement = agreementForLoan(l),
            terms = rule?.loan,
            share = rule?.share,
            saved = l.mortgage?.payment_plan_end || l.mortgage?.rate_until || state.plan.rules[id]?.end || state.loanEvidence.loan_dates?.[id]?.end_date,
            settlement = (state.model.financingModels || [])
              .filter((m) => m.effective)
              .flatMap((m) => m.settlements.map((s) => ({ ...s, model_name: m.config.name })))
              .find((s) => s.loan_id === id);
          let payoff = 'Not established';
          if (agreement)
            payoff = rule.end
              ? loanDateLabel(rule.end) + (agreement.end_date ? '' : ' (provisional)')
              : 'Not recorded';
          else if (terms) {
            const data = CanonicalLoanDetails.build(state.actuals, state.plan, l, state.model);
            payoff = data.payoff ? monthName(data.payoff) : terms.open_ended ? 'Open-ended' : 'Not established';
            if (settlement)
              payoff += `<small>${esc(settlement.model_name)} model${settlement.fully_repaid ? ' · full repayment' : ' · partial repayment'}</small>`;
          } else if (share) payoff = 'Depends on sales';
          const amount =
              l.balance === null || l.balance === undefined
                ? agreement?.xero_balance_group
                  ? '—'
                  : 'Not matched'
                : money(l.balance),
            payment = agreement
              ? money(agreement.instalment_cash) +
                (agreement.frequency === 'quarterly' ? ' quarterly' : ' monthly')
              : terms
                ? terms.suspend_payments
                  ? 'No company instalments planned'
                  : money((terms.payment || CanonicalLoanMath.payment(terms.balance, terms.rate, terms.term)) + (terms.funding_extra || 0)) +
                    ' monthly'
                : share
                  ? share.rate + '% of sales'
                  : rule?.base
                    ? money(rule.base) + ' / ' + (rule.frequency || 'occurrence')
                    : 'Not entered';
          const balanceBasis =
            l.mortgage ? `<small>${l.mortgage.kind === 'tax_arrears' ? 'Estimated instalment balance' : l.mortgage.balance_estimated ? 'Estimated from later payments' : 'Entered statement balance'}</small>` : l.balance == null
              ? agreement?.xero_balance_group
                ? '<small>Included in total borrowing</small>'
                : '<small>Agreement only</small>'
              : l.adjusted
                ? `<small>Canonical adjusted · Xero ${money(l.xero_balance)}</small>`
                : '<small>Xero book balance</small>';
          const display = R.presentation({ id, label: l.name }, state.plan);
          return `<tr><th>${esc(display.name)}${display.subtitle ? `<small class="loan-payee">${esc(display.subtitle)}</small>` : ''}${agreement ? `<small>Agreement ${esc(agreement.reference)}</small>` : ''}${l.mortgage ? `<small>${esc(l.mortgage.lender)}${l.mortgage.account_last4 ? ' · ••••'+esc(l.mortgage.account_last4) : ''}</small>` : ''}</th><td>${amount}${balanceBasis}${l.reimbursement ? `<small>Matching receivable from ${esc(l.reimbursement.name)}: ${precise.format(l.reimbursement.balance)}</small>` : ''}</td><td>${esc(payment)}${l.reimbursement ? `<small>Reimbursed monthly by ${esc(l.reimbursement.name)}</small>` : ''}${terms ? `<small>${l.mortgage?.kind === 'tax_arrears' ? 'Instalment plan' : l.mortgage?.repayment_style === 'contractual_balance' ? l.mortgage.rate + '% APR' : terms.rate + '% annual'}${terms.funding_extra ? ' · lender ' + money(terms.payment) : ''}</small>` : ''}</td><td>${agreement ? loanDateLabel(rule.end) + (agreement.end_date ? '<small>Documented term</small>' : '<small>Provisional start date</small>') : (l.mortgage?.open_ended ? 'Open-ended' : loanDateLabel(saved) + (l.mortgage?.kind === 'tax_arrears' ? '<small>Estimated plan end</small>' : ['personal_loan','utility_arrears'].includes(l.mortgage?.kind) ? '<small>Fixed instalments</small>' : l.mortgage ? '<small>Rate expiry</small>' : ''))}${l.mortgage?.planned_renewal ? `<small>Planned renewal ${l.mortgage.planned_renewal.rate}%</small>` : ''}</td><td>${payoff}</td><td><button type="button" data-open-loan="${esc(l.name)}">View / edit</button></td></tr>`;
        })
        .join('')}</tbody></table></div>`;
    }
    function renderLoans() {
      if (!state.model) return;
      renderBorrowing();
      // Show individual agreements instead of their superseded Xero control account.
      // Keep the raw account in getLoanRecords() for reconciliation and debt totals.
      const groups = new Map();
      for (const agreement of state.loanEvidence.agreements || []) {
        if (agreement.evidence_only || !agreement.xero_balance_group) continue;
        const id = agreement.xero_balance_group;
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(agreement.loan_id);
      }
      const replaced = new Set(
        [...groups]
          .filter(
            ([id, children]) =>
              state.model.resolved.get(id)?.frequency === 'excluded' &&
              children.every((child) => state.model.map.has(child)),
          )
          .map(([id]) => id),
      );
      const records = getLoanRecords(),
        rows = records.filter((loan) => !replaced.has(loan.line_id)),
        isCreditCard = (loan) => /credit card/i.test(loan.name),
        isDirectorLoan = (loan) => /director.s loan/i.test(loan.name),
        completed = rows.filter(
          (l) =>
            !isCreditCard(l) &&
            l.balance !== null &&
            l.balance !== undefined &&
            Math.abs(l.balance) < 0.005,
        ),
        active = rows.filter(
          (l) => l.balance === null || l.balance === undefined || Math.abs(l.balance) >= 0.005,
        ),
        short = rows.filter(isCreditCard),
        directors = active.filter(isDirectorLoan),
        loans = active.filter((l) => !isCreditCard(l) && !isDirectorLoan(l));
      // Include recorded control balances for grouped agreements once, even when their rows are hidden.
      const recordedTotal = records.filter((loan) => !isCreditCard(loan) && !isDirectorLoan(loan) && loan.balance > 0.005)
        .reduce((total, loan) => total + Math.round(loan.balance * 100), 0) / 100;
      $('loan-items').innerHTML = loanTable(loans, 'Existing loans', recordedTotal);
      $('director-accounts').innerHTML = loanTable(directors, 'Director accounts · signed balances');
      $('short-term-borrowing').innerHTML = loanTable(short, 'Short-term borrowing · credit cards');
      $('completed-loan-items').innerHTML = loanTable(completed, state.actuals.provider === 'monzo' ? 'Completed loans · zero balance' : 'Completed loans · zero Xero balance');
      for (const tab of ['offers', 'existing', 'completed'])
        $('loan-' + tab + '-panel').hidden = tab !== state.activeLoanTab;
      for (const button of document.querySelectorAll('[data-loan-tab]')) {
        if (button.dataset.loanTab === state.activeLoanTab) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
      }
    }
    // Resolve the documented agreement attached to the displayed loan before showing its evidence.
    function agreementForLoan(loan) {
      return (
        (state.loanEvidence.agreements || []).find((a) => a.loan_id === loan.line_id && !a.evidence_only) ||
        null
      );
    }
    function getLoanRecords() {
      const rows = [...R.adjustedSnapshot(state.actuals, state.plan).loans];
      for (const a of state.loanEvidence.agreements || [])
        if (state.model?.map.has(a.loan_id) && !rows.some((l) => l.line_id === a.loan_id))
          rows.unshift({
            name: a.name,
            line_id: a.loan_id,
            balance: null,
            evidence_id: a.id,
          });
      return rows;
    }
    function renderResearchEvidence(loan) {
      const records = (state.loanEvidence.agreements || []).filter(
        (a) =>
          a.evidence_only &&
          (a.loan_id === loan.line_id || (a.related_cashflow_rows || []).includes(loan.line_id)),
      );
      return records
        .map(
          (a) =>
            `<section class="loan-evidence"><h3>Documents &amp; evidence</h3>${(a.notes || []).map((n) => `<p class="loan-detail-basis">${esc(n)}</p>`).join('')}${a.facilities?.length ? `<div class="table-scroll"><table><thead><tr><th>Facility</th><th>End date</th><th>Payment / source</th></tr></thead><tbody>${a.facilities.map((f) => `<tr><th>${esc(f.name)}</th><td>${loanDateLabel(f.end)}</td><td>${f.payment ? money(f.payment) + ' ' + esc(f.frequency) : esc(f.source || '')}</td></tr>`).join('')}</tbody></table></div>` : ''}<div class="loan-document-list">${a.documents.map((d) => `<a href="${esc(d.url)}" target="_blank" rel="noopener"><span>${esc(d.title || d.name)}</span><small>${esc(d.source || 'Xero attachment')} · PDF</small><span class="document-open">Open PDF</span></a>`).join('')}</div></section>`,
        )
        .join('');
    }
    function agreementDocumentUrl(a, key) {
      const [id, page] = key.split(':');
      const doc = a.documents.find((d) => d.id === id);
      return doc ? doc.url + (page ? '#page=' + page : '') : '#';
    }
    function setLoanTitle(id, source, fallback = source) {
      const display = R.presentation({ id, label: source }, state.plan, fallback),
        title = $('loan-detail-title');
      title.textContent = display.name;
      if (display.subtitle) {
        const subtitle = document.createElement('small');
        subtitle.className = 'loan-payee';
        subtitle.textContent = display.subtitle;
        title.append(subtitle);
      }
    }
    function loanForecastNote(id) {
      const note = state.plan.rules[id]?.note;
      return note ? `<p class="loan-forecast-note">${esc(note)}</p>` : '';
    }
    function renderAgreementDetails(data, a) {
      $('loan-detail-kind').textContent =
        (a.kind === 'hire_purchase'
          ? 'Documented hire purchase'
          : a.kind === 'fixed_instalments'
            ? 'Documented finance facility'
            : 'Documented technology lease') +
        ' · ' +
        a.reference;
      setLoanTitle(data.id, data.name, a.name);
      const first = agreementDocumentUrl(a, a.source_pages.financial),
        equipment = agreementDocumentUrl(a, a.source_pages.equipment),
        fmt = (v) => (v === null || v === undefined ? 'Not stated' : precise.format(v)),
        progress = CanonicalLoanDetails.repaymentProgress(
          state.actuals,
          state.model,
          a,
          state.loanEvidence.agreements || [],
        );
      const metrics = [
        loanMetric(
          a.principal === null ? 'Scheduled instalments' : 'Amount financed',
          a.principal === null ? fmt(progress.contract) : fmt(a.principal),
          'Original agreement',
        ),
        loanMetric(
          'Next forecast cash payment',
          data.next ? fmt(data.next.forecast_cash) : 'Not scheduled',
          data.next ? dateName(data.next.date) : '',
        ),
        loanMetric(
          'Total paid so far',
          progress.transactions ? fmt(progress.paid) : 'No matched payments',
          progress.transactions ? progress.instalments + ' recorded instalments' : 'Available Xero history',
        ),
        loanMetric('Total forecast cash', fmt(data.total_forecast_cash), 'Instalments and scheduled fees'),
      ];
      const progressView = `<section class="loan-repayment-progress" aria-label="Repayment progress"><div class="loan-progress-heading"><strong>${progress.percent === null ? 'Repayment history' : Math.round(progress.percent) + '% of scheduled instalments paid'}</strong><span>${data.payment_count} forecast payments still scheduled</span></div>${progress.contract > 0 ? `<progress max="${progress.contract}" value="${Math.min(progress.paid, progress.contract)}" aria-label="Recorded repayments against contractual instalments" aria-valuetext="${progress.transactions ? esc(fmt(progress.paid) + ' paid of ' + fmt(progress.contract)) : 'No repayments matched in the available Xero history'}"></progress>` : ''}<p>${progress.transactions ? `${fmt(progress.paid)} recorded paid${progress.contract === null ? '' : ' of ' + fmt(progress.contract) + ' contractual instalments'}. Latest payment ${dateName(progress.latest)}.` : 'No instalment payments have been matched to this facility in the available Xero history.'}</p><p class="basis">${esc(progress.basis)}</p>${progress.transactions ? `<details><summary>Matched payments · ${progress.transactions}</summary><div class="table-scroll"><table class="loan-schedule-table"><thead><tr><th>Payment date</th><th>Instalment paid</th><th>Source</th></tr></thead><tbody>${progress.matched.map((row) => `<tr><th scope="row">${dateName(row.date)}</th><td>${fmt(row.instalment_amount)}</td><td>${paymentSourceLink(row)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}</section>`;
      const facts = [
        ['Lender', a.lender],
        ['Agreement', a.reference],
        [
          a.frequency === 'quarterly' ? 'Quarterly instalment' : 'Monthly instalment',
          fmt(a.instalment_cash) + (a.kind === 'technology_lease' ? ' including VAT' : ''),
        ],
        ['Original payment count', String(a.instalments)],
        ['Agreed finance charges', fmt(a.finance_charges)],
        [
          'Quoted flat annual rate',
          a.flat_rate === null ? 'Not stated' : a.flat_rate + '% · not a reducing-balance rate',
        ],
        ['Acceptance / documentation fee', fmt(a.documentation_fee)],
        ['Annual administration fee', fmt(a.annual_fee)],
        ['Purchase option', fmt(a.purchase_option)],
        ['VAT / initial reduction', fmt(a.vat_initial)],
        ['Current forecast starts', dateName(data.rule.anchor)],
        ['Current forecast ends', data.rule.end ? dateName(data.rule.end) : 'No end date entered'],
        [
          'Xero loan balance',
          data.book_balance === null ? 'Not individually matched' : fmt(data.book_balance),
        ],
      ];
      const notes = `<div class="loan-schedule-notes">${a.notes.map((n) => `<p>${esc(n)}</p>`).join('')}</div>`;
      const table = `<div class="table-scroll loan-schedule-scroll" tabindex="0" aria-label="${esc(a.name)} repayment schedule"><table class="loan-schedule-table"><thead><tr><th scope="col">Payment date</th><th scope="col">Instalment</th><th scope="col">Fees / adjustment</th><th scope="col">Total cash</th><th scope="col">Remaining instalments</th></tr></thead><tbody>${data.rows.map((r) => `<tr><th scope="row">${dateName(r.date)}</th><td>${fmt(r.payment)}</td><td>${fmt(r.fees)}${r.note ? `<small>${esc(r.note)}</small>` : ''}</td><td>${fmt(r.forecast_cash)}</td><td>${fmt(r.closing)}</td></tr>`).join('')}</tbody><tfoot><tr><th scope="row">Total future</th><td>${fmt(data.total_payment)}</td><td>${fmt(data.total_forecast_cash - data.total_payment)}</td><td>${fmt(data.total_forecast_cash)}</td><td>${fmt(data.ending_balance)}</td></tr></tfoot></table></div>`;
      const docs = `<section class="loan-evidence" id="loan-evidence-${esc(a.id)}"><h3>Documents &amp; evidence</h3><p class="loan-detail-basis">Original supplied PDFs. Open a document to verify the figures and signatures.</p><div class="loan-document-list">${a.documents.map((d) => `<a href="${esc(d.url)}" target="_blank" rel="noopener"><span>${esc(d.title || d.name)}</span><small>PDF${d.pages ? ' · ' + d.pages + ' ' + (d.pages === 1 ? 'page' : 'pages') : ''}${d.xero_attachment ? ' · also attached in Xero' : ''}</small><span class="document-open">Open PDF</span></a>`).join('')}</div></section>`;
      const records = `<section class="loan-linked-records"><h3>Linked Xero records</h3><p class="loan-detail-basis">${esc(a.payment_match_status)} Checked against the cache updated ${dateTimeName(a.xero_checked_at)}.</p>${a.xero_entities.map((e) => `<a href="${esc(e.url)}" target="_blank" rel="noopener"><span>${esc(e.label)}</span><small>${esc(e.status || 'Xero contact')} · ${esc(e.match)}</small></a>`).join('')}</section>`;
      $('loan-detail-content').innerHTML =
        `${loanForecastNote(data.id)}<p class="agreement-status">${esc(a.schedule_status)}</p><div class="loan-detail-metrics">${metrics.join('')}</div>${progressView}<details class="loan-particulars-disclosure"><summary>Agreement particulars</summary><dl class="loan-particulars">${facts.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl></details><p class="loan-detail-basis"><a href="${esc(first)}" target="_blank" rel="noopener">Open the original agreement and financial schedule</a></p><p class="loan-detail-basis"><a href="${esc(equipment)}" target="_blank" rel="noopener">${esc(a.equipment)}</a></p><details class="agreement-review-notes"><summary>Matching and forecast assumptions</summary>${notes}</details><div class="loan-schedule-heading"><h3>Contract cash schedule</h3><span>${data.rows.length ? monthName(data.rows[0].month) + ' – ' + monthName(data.rows.at(-1).month) : ''}</span></div><p class="loan-detail-basis">Instalments follow the agreed payment amount; charges are separate. The remaining-instalment figure includes future finance charges and is not a Xero principal or settlement balance. No bank drawdown or second VAT deposit is added.</p>${table}${docs}${records}`;
      $('edit-loan-detail').textContent = 'Edit cashflow dates / payments';
      if (!$('loan-detail-dialog').open) $('loan-detail-dialog').showModal();
    }
    let displayedLoan = null,
      loanEditorReturn = null,
      temporaryLoan = null;
    function paymentSourceLink(row) {
      if (!/^[a-f0-9-]{36}$/i.test(row.source_id || '')) return '';
      let url;
      if (row.source_feed === 'BankTransactions')
        url = 'https://go.xero.com/Bank/ViewTransaction.aspx?bankTransactionID=' + row.source_id;
      else if (/^[a-f0-9-]{36}$/i.test(row.source_invoice_id || ''))
        url = 'https://go.xero.com/AccountsPayable/View.aspx?InvoiceID=' + row.source_invoice_id;
      return url ? `<a href="${url}" target="_blank" rel="noopener">Xero entry</a>` : '';
    }
    function loanMetric(label, value, detail = '') {
      return `<div><span>${esc(label)}</span><strong>${esc(value)}</strong>${detail ? `<small>${esc(detail)}</small>` : ''}</div>`;
    }
    // Measure progress against the original amount using the current recorded or estimated balance.
    function trackedLoanProgress(loan, balance) {
      const mortgage = loan.mortgage;
      if (!mortgage || !Number.isFinite(balance) || balance < 0) return '';
      const contractual = mortgage.repayment_style === 'contractual_balance';
      const principal = contractual ? mortgage.statement_balance + mortgage.settled : mortgage.principal;
      if (!Number.isFinite(principal) || principal <= 0) return '';
      const paid = Math.max(0, R.round(principal - balance)),
        remaining = balance,
        paidLabel = money(paid),
        remainingLabel = money(remaining),
        basis = contractual ? 'Contractual repayment progress' : 'Principal repayment progress';
      return `<div class="tracked-loan-progress"><progress max="${paid + remaining}" value="${paid}" aria-label="${basis}" aria-valuetext="${paidLabel} paid, ${remainingLabel} remaining"></progress><div class="tracked-loan-progress-labels" aria-hidden="true"><span><strong>${paidLabel}</strong>Paid</span><span><strong>${remainingLabel}</strong>Remaining</span></div></div>`;
    }
    // Build the loan detail view from the same repayment model used in the forecast.
    function openLoanDetails(name) {
      clearFinancingDetails();
      $('loan-heading-payoff').hidden = true;
      const loan = getLoanRecords().find((l) => l.name === name);
      if (!loan) return;
      try {
        const agreement = agreementForLoan(loan),
          data = CanonicalLoanDetails.build(state.actuals, state.plan, loan, state.model, agreement);
        displayedLoan = data;
        if (agreement) {
          renderAgreementDetails(data, agreement);
          return;
        }
        setLoanTitle(data.id, name);
        const kind =
          data.kind === 'fixed'
            ? 'Fixed repayment plan'
            : data.kind === 'sales_share'
              ? 'Repayments linked to sales'
              : 'Cashflow pattern · terms not entered';
        const contractual = loan.mortgage?.repayment_style === 'contractual_balance';
        const taxArrears = loan.mortgage?.kind === 'tax_arrears';
        const paymentBank = data.history.find(row => row.source)?.source || 'Monzo';
        $('loan-detail-kind').textContent =
          (loan.mortgage ? (taxArrears ? 'Tax arrears plan · ' : loan.mortgage.kind === 'family_loan' ? 'Interest-only loan · ' : loan.mortgage.kind === 'personal_loan' ? 'Personal loan · ' : loan.mortgage.kind === 'utility_arrears' ? 'Utility arrears · ' : 'Tracked mortgage · ') + loan.mortgage.lender : kind) +
          (data.kind === 'fixed' && !taxArrears
            ? ' · ' + (contractual ? loan.mortgage.rate + '% APR' : data.terms.rate + '% annual')
            : data.kind === 'sales_share'
              ? ' · ' + data.share.rate + '% of sales'
              : '');
        $('loan-heading-payoff-label').textContent = data.has_cash_exceptions ? 'Payoff under terms' : 'Projected payoff';
        $('loan-heading-payoff-value').textContent = data.payoff ? monthName(data.payoff) : data.terms?.open_ended ? 'Open-ended' : 'Not established';
        $('loan-heading-payoff').hidden = false;
        const bookWarning = data.model_settlement
          ? `<p class="financing-settlement-note">${esc(data.model_settlement.model_name)} model repays ${precise.format(data.model_settlement.amount)} on ${dateName(data.model_settlement.date)}. ${data.model_settlement.fully_repaid ? 'This settles the loan in full.' : precise.format(data.model_settlement.remaining) + ' remains; the ' + precise.format(data.model_settlement.monthly_payment) + ' monthly payment continues.'} The extra payment is included once on this lender’s cashflow row.</p>`
          : '';
        const totals = [
          loanMetric(
            taxArrears ? 'Estimated remaining instalment balance' : loan.mortgage ? (loan.mortgage.balance_estimated ? 'Estimated loan balance' : 'Entered loan balance') : data.adjusted ? 'Canonical adjusted balance' : 'Xero book balance',
            precise.format(data.book_balance),
            (taxArrears ? 'Based on recorded payments and the estimated term' : loan.mortgage ? 'Statement dated ' + dateName(loan.mortgage.balance_as_of) : 'Report dated ' + dateName(data.as_of)),
          ),
          loanMetric(
            'Next forecast cash payment',
            data.next ? precise.format(data.next.forecast_cash) : 'Not scheduled',
            data.next
              ? (data.next.month === data.as_of.slice(0, 7) ? 'Remaining in ' : '') +
                  monthName(data.next.month)
              : '',
          ),
        ];
        if ((contractual && !taxArrears) || data.kind !== 'fixed') totals.push(loanMetric(
          contractual ? 'Remaining contractual payments' : data.kind === 'sales_share' ? 'Future cash collections' : 'Forecast cash payments',
          precise.format(contractual ? data.total_payment : data.total_forecast_cash),
          contractual ? 'Includes contractual interest' : data.kind === 'sales_share' ? 'Includes payments still in transit' : 'Next ' + data.rows.length + ' months',
        ));
        if (loan.mortgage && data.history.length) totals.push(loanMetric(loan.mortgage.funding_account ? 'Recorded funding transfers' : 'Recorded bank payments', precise.format(-data.history.reduce((total, row) => total + row.amount, 0)), 'Available ' + paymentBank + ' history, net of returned payments'));
        const particulars = [['Repayment model', kind]];
        if (loan.reimbursement) particulars.push(
          ['Loan receivable from', loan.reimbursement.name],
          ['Remaining contractual receivable', precise.format(loan.reimbursement.balance)],
          ['Matched monthly reimbursement', precise.format(loan.reimbursement.monthly_payment)],
          ['Net scheduled household payment', precise.format(0)],
        );
        if (taxArrears) {
          const m = loan.mortgage;
          particulars.push(['Tax authority', m.lender], ['Opening instalment estimate', precise.format(m.principal)],
            ['First instalment', loanDateLabel(m.payment_plan_start)], ['Estimated plan end', loanDateLabel(m.payment_plan_end)]);
          if (m.provisional) data.warnings.push(m.provisional_reason || 'The remaining instalment total is estimated; confirm the amount and term with the HMRC agreement.');
        } else if (loan.mortgage) {
          const m = loan.mortgage;
          particulars.push(['Lender', m.lender], ['Account', m.account_last4 ? m.sort_code + ' · ••••' + m.account_last4 : 'Private lending'], ['Original principal', precise.format(m.principal)], [contractual ? 'Instalments paid (entered)' : 'Principal repaid (entered)', precise.format(m.settled)], ['Statement balance', precise.format(m.statement_balance)], ['Statement date', dateName(m.balance_as_of)], ['Fixed/current rate until', m.rate_until ? dateName(m.rate_until) : 'Not entered'], ['Follow-on rate', m.follow_on_rate == null ? 'Awaiting new terms' : m.follow_on_rate + '%'], ['Early repayment charge', m.early_repayment_charge == null ? 'Not entered' : m.early_repayment_charge + '%' + (m.early_repayment_charge ? ' · approx. ' + precise.format(loan.balance * m.early_repayment_charge / 100) + ' on current balance' : '')]);
          if (m.planned_renewal) {
            const renewal = m.planned_renewal;
            particulars.push(['Forecast renewal rate', renewal.rate + '%'], ['Forecast fixed-rate period', dateName(renewal.starts_on) + ' – ' + dateName(renewal.ends_on)]);
            if (Number.isFinite(renewal.max_ltv)) particulars.push(['Renewal product maximum LTV', renewal.max_ltv + '%']);
            if (renewal.product_fee === 0) particulars.push(['Renewal product fee', money(renewal.product_fee)]);
            data.warnings.push('The forecast includes a planned rate switch. Update the lender terms when the rate is confirmed.');
          }
          if (m.lender_term) {
            particulars.push(['Lender-confirmed term', m.lender_term.months + ' months as at ' + dateName(m.lender_term.as_of)]);
            if (Number.isFinite(m.lender_term.initial_months)) particulars.push(['Original mortgage term', m.lender_term.initial_months + ' months']);
          }
          if (m.early_repayment_quote) {
            const quote = m.early_repayment_quote;
            particulars.push(['Statement early repayment charge', precise.format(quote.amount) + ' on ' + dateName(quote.as_of)], ['Charge ends', dateName(quote.ends_on)]);
            if (Number.isFinite(quote.exit_fee)) particulars.push(['Mortgage exit fee (statement)', precise.format(quote.exit_fee)]);
          }
          if (m.lender_payment_after_balance) data.warnings.push('A payment of ' + precise.format(m.lender_payment_after_balance.amount) + ' was reported after the lender balance was viewed. The displayed balance is estimated until the next lender balance is available.');
          if (m.provisional) data.warnings.push('Principal is provisional. It is inferred from the recorded interest payment and the supplied rate.');
          if (m.property_value != null) particulars.push(['Property value (entered)', money(m.property_value)]);
          if (Number.isFinite(m.estimated_payment) && Math.abs(m.estimated_payment - m.payment) > 0.005) particulars.push(['Supplied monthly estimate', precise.format(m.estimated_payment)]);
          if (m.funding_account) particulars.push(['Funding to external mortgage account', precise.format(m.cash_payment) + ' monthly'], ['Estimated lender instalment', precise.format(m.payment) + ' monthly']);
          if (m.rate_until && m.follow_on_rate == null) data.warnings.push('The supplied rate is held as a planning assumption after ' + dateName(m.rate_until) + '. Update the terms once the replacement rate is agreed.');
          if (m.kind === 'utility_arrears') data.warnings.push(m.provisional_reason || 'Matched energy payments allocate the agreed monthly amount toward arrears; future instalments are included in the household forecast.');
          else if (contractual) data.warnings.push('Payments are made from ' + loan.mortgage.lender + '. Recorded instalments are shown here and future instalments are included in the household forecast. The outstanding statement balance includes contractual interest and may differ from the settlement figure.');
          if (m.funding_account) data.warnings.push('External account funding is recorded in Monzo. For months without lender statement interest, the interest and capital splits are estimated from the entered terms.');
        }
        if (data.kind === 'fixed')
          particulars.push(
            ['Plan starting balance', precise.format(data.opening_balance)],
            ...(taxArrears ? [] : [[contractual ? 'Contractual APR' : 'Annual interest rate', (contractual ? loan.mortgage.rate : data.terms.rate) + '%']]),
            [
              'Regular monthly payment',
              precise.format(
                data.terms.payment ||
                  CanonicalLoanMath.payment(data.terms.balance, data.terms.rate, data.terms.term),
              ),
            ],
            ['First scheduled payment', data.rows[0] ? dateName(data.rows[0].date) : 'Not scheduled'],
            [loan.mortgage && !contractual ? (loan.mortgage.lender_term ? 'Remaining term' : 'Estimated remaining term') : 'Remaining term entered', data.terms.open_ended ? 'Open-ended interest-only' : data.terms.term + ' months'],
            ['Scheduled payments remaining', data.terms.open_ended ? 'Ongoing' : String(data.payment_count)],
            ['Total scheduled payments', precise.format(data.total_payment)],
            ['Interest calculation', taxArrears ? 'Any HMRC interest is not separately quantified in this instalment estimate' : contractual ? 'Interest is included in the outstanding contractual instalment balance' : 'Monthly on the reducing balance'],
          );
        else if (data.kind === 'sales_share')
          particulars.push(
            ['Statement balance', precise.format(data.share.balance)],
            ['Statement date', dateName(data.share.as_of)],
            ['Remaining lender balance', precise.format(data.opening_balance)],
            ['Collection rate', data.share.rate + '% of eligible sales'],
            ['Sales basis', state.model.map.get(data.share.basis)?.label || data.share.basis],
            ['Collections in transit', precise.format(data.pending)],
            ['New collections to lender', precise.format(data.total_remittance)],
            ['Interest and fees', 'No additional interest is added to the statement balance'],
          );
        else {
          const labels = {
            monthly: 'Monthly',
            quarterly: 'Quarterly',
            annual: 'Yearly',
            one_off: 'One off',
            excluded: 'Excluded from the forecast',
            review: 'Not confirmed',
          };
          particulars.push(
            ['Current rule', labels[data.rule?.frequency] || 'No cashflow rule'],
            ['Amount per occurrence', data.rule ? precise.format(data.rule.base) : 'Not entered'],
            ['Interest and capital split', 'Not entered'],
            ['Rule end', data.rule?.end ? dateName(data.rule.end) : 'No end date entered'],
          );
        }
        const warning = data.warnings.length
          ? `<div class="loan-schedule-notes">${data.warnings.map((w) => `<p>${esc(w)}</p>`).join('')}</div>`
          : '';
        let table = '';
        if (data.kind === 'fixed') {
          const extra = data.has_cash_exceptions || !!data.terms?.funding_extra;
          const estimates = CanonicalLoanDetails.recentMortgageRepayments(loan, data.history, data.terms);
          const past = estimates || data.history.filter((r) => r.date && r.amount < 0).slice(0, 3).reverse();
          const split = (amount) => Number.isFinite(amount) ? precise.format(amount) : '—';
          const historyRows = past.map((r) => {
            const recorded = r.lender_evidence ? esc(r.source || 'Lender statement') : 'Recorded in ' + (loan.mortgage ? esc(r.source || paymentBank) : 'Xero');
            const basis = r.returned ? (loan.mortgage.funding_account ? 'Funding returned' : 'Payment returned') : r.estimated ? 'Estimated interest and capital' : '';
            const payment = r.payment ?? -r.amount;
            const cash = r.cash ?? -r.amount;
            return `<tr class="loan-recorded-payment"><th scope="row">${dateName(r.date)}<small>${recorded}${r.is_reconciled === true ? ' · reconciled' : ''}${paymentSourceLink(r) ? ' · ' + paymentSourceLink(r) : ''}${basis ? ' · ' + basis : ''}</small></th><td>${precise.format(payment)}</td><td>${split(r.interest)}</td><td>${split(r.principal)}</td><td>${split(r.closing)}</td>${extra ? `<td>${precise.format(cash)}</td>` : ''}</tr>`;
          }).join('');
          table = `<thead><tr><th scope="col">Payment date</th><th scope="col">${extra ? 'Scheduled payment' : 'Payment'}</th><th scope="col">${contractual ? 'Interest split' : 'Interest'}</th><th scope="col">${contractual ? 'Balance reduction' : 'Capital'}</th><th scope="col">Closing balance</th>${extra ? '<th scope="col">Cashflow payment</th>' : ''}</tr></thead><tbody>${historyRows}${data.rows.map((r) => `<tr class="${r.model_principal ? 'loan-extra-principal' : ''}"><th scope="row">${dateName(r.date)}${r.model_principal ? `<small>${esc(r.note)}</small>` : loan.mortgage && Number.isFinite(r.rate) && r.rate !== data.terms.rate ? `<small>${r.rate}% annual</small>` : ''}</th><td>${precise.format(r.payment)}</td><td>${taxArrears ? '—' : contractual ? 'Included' : precise.format(r.interest)}</td><td>${precise.format(r.principal)}</td><td>${precise.format(r.closing)}</td>${extra ? `<td class="${Math.abs(r.forecast_cash - (r.expected_cash ?? r.payment)) > 0.005 ? 'schedule-exception' : ''}">${precise.format(r.forecast_cash)}${r.note ? `<small>${esc(r.note)}</small>` : ''}</td>` : ''}</tr>`).join('')}</tbody><tfoot><tr><th scope="row">Future total</th><td>${precise.format(data.total_payment)}</td><td>${taxArrears ? '—' : contractual ? 'Included' : precise.format(data.total_interest)}</td><td>${precise.format(data.total_principal)}</td><td>${precise.format(data.ending_balance)}</td>${extra ? `<td>${precise.format(data.total_forecast_cash)}</td>` : ''}</tr></tfoot>`;
        } else if (data.kind === 'sales_share') {
          table = `<thead><tr><th scope="col">Month</th><th scope="col">Eligible sales forecast</th><th scope="col">New collection</th><th scope="col">In transit</th><th scope="col">Total cash payment</th><th scope="col">Closing lender balance</th></tr></thead><tbody>${data.rows.map((r) => `<tr><th scope="row">${monthName(r.month)}</th><td>${precise.format(r.sales)}</td><td>${precise.format(r.remittance)}</td><td>${precise.format(r.pending)}</td><td>${precise.format(r.payment)}</td><td>${precise.format(r.closing)}</td></tr>`).join('')}</tbody><tfoot><tr><th scope="row" colspan="2">Total remaining</th><td>${precise.format(data.total_remittance)}</td><td>${precise.format(data.total_pending)}</td><td>${precise.format(data.total_forecast_cash)}</td><td>${precise.format(data.ending_balance)}</td></tr></tfoot>`;
        } else {
          table = `<thead><tr><th scope="col">Month</th><th scope="col">Forecast cash payment</th></tr></thead><tbody>${data.rows
            .filter((r) => Math.abs(r.forecast_cash) > 0.005)
            .map(
              (r) =>
                `<tr><th scope="row">${monthName(r.month)}</th><td>${precise.format(r.forecast_cash)}</td></tr>`,
            )
            .join(
              '',
            )}</tbody><tfoot><tr><th scope="row">Total in this forecast</th><td>${precise.format(data.total_forecast_cash)}</td></tr></tfoot>`;
        }
        const hasPayments = data.rows.some(
          (r) => Math.abs(r.forecast_cash) > 0.005 || Math.abs(r.payment) > 0.005,
        );
        const scheduleNote =
          data.kind === 'fixed'
            ? taxArrears ? 'The schedule estimates the remaining instalments using the assumed plan length and recorded repayments.' : loan.mortgage?.kind === 'utility_arrears' ? 'The remaining balance reduces by each planned repayment. Current energy costs are forecast separately.' : contractual ? 'Each repayment reduces the contractual instalment balance. The lender reports an interest-inclusive balance and the remaining instalment count.' : data.terms.open_ended ? 'Interest-only payments continue indefinitely. The entered principal remains outstanding.' : 'Payments, interest and capital follow the saved repayment terms. The final payment is capped at the remaining balance.' + (loan.mortgage ? ' Recent recorded repayment splits are estimated using the current balance and entered rates.' : '')
            : data.kind === 'sales_share'
              ? 'Collections change with forecast sales and stop when the lender balance is repaid. In-transit collections have already reduced the statement balance; they leave bank cash once.'
              : 'These payments follow the existing cashflow rule. Enter repayment terms to model interest, capital and a payoff date.';
        const history = data.history.length
          ? `<details class="loan-payment-history"><summary>${loan.mortgage ? 'All payments recorded in ' + esc(paymentBank) : 'Recent payments recorded in Xero'}</summary><div class="table-scroll"><table><thead><tr><th scope="col">${data.history[0].date ? 'Payment date' : 'Month'}</th><th scope="col">Cash movement</th></tr></thead><tbody>${data.history.map((h) => `<tr><th scope="row">${h.date ? dateName(h.date) : monthName(h.month)}</th><td>${precise.format(h.amount)}${paymentSourceLink(h) ? `<small>${paymentSourceLink(h)}</small>` : ''}</td></tr>`).join('')}</tbody></table></div></details>`
          : '';
        $('loan-detail-content').innerHTML =
          `${loanForecastNote(data.id)}${data.adjusted ? `<p class="loan-detail-basis">Canonical classification adjustment. Raw Xero balance for this separate loan: ${precise.format(data.raw_book_balance)}. The original signed director account remains visible in Loans.</p>` : ''}${bookWarning}${trackedLoanProgress(loan, data.book_balance)}<div class="loan-detail-metrics">${totals.join('')}</div><details class="loan-particulars-disclosure" ${matchMedia('(min-width:601px)').matches ? 'open' : ''}><summary>Loan particulars</summary><dl class="loan-particulars">${particulars.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl></details><div class="loan-schedule-heading"><h3>${data.kind === 'pattern' ? 'Forecast payments' : 'Repayment schedule'}</h3><span>${data.kind === 'pattern' ? (data.rule?.end ? 'Payments end ' + dateName(data.rule.end) : 'Forecast window only · end date not recorded') : data.rows.length ? monthName(data.rows[0].month) + ' – ' + monthName(data.rows.at(-1).month) : ''}</span></div><p class="loan-detail-basis">${esc(scheduleNote)}</p>${warning}${hasPayments ? `<div class="table-scroll loan-schedule-scroll" tabindex="0" aria-label="${esc(name)} repayment schedule"><table class="loan-schedule-table">${table}</table></div>` : '<p class="loan-schedule-empty">No future repayments are included for this account. Enter repayment terms or update its cashflow rule.</p>'}${history}`;
        if (loan.mortgage?.lender_history?.length) {
          const rows = [...loan.mortgage.lender_history].sort((a, b) => b.date.localeCompare(a.date));
          const statement = loan.mortgage.annual_statement;
          const amount = value => Number.isFinite(value) ? precise.format(value) : '—';
          const certificate = statement?.tax_year_certificate;
          const summary = statement ? `<p class="loan-detail-basis">${dateName(statement.from)} – ${dateName(statement.to)} · ${precise.format(statement.interest)} interest charged · ${precise.format(statement.closing_balance)} statement closing balance.</p>${certificate ? `<p class="loan-detail-basis">Interest certificate · ${dateName(certificate.from)} – ${dateName(certificate.to)} · ${precise.format(certificate.interest)} interest paid.</p>` : ''}` : '';
          const body = rows.map(row => `<tr><th scope="row">${dateName(row.date)}<small>${esc(row.source || 'Lender statement')}</small></th><td>${amount(row.payment)}</td><td>${amount(row.interest)}</td><td>${amount(Number.isFinite(row.interest) ? R.round(row.payment - row.interest) : null)}</td><td>${amount(row.closing)}</td></tr>`).join('');
          $('loan-detail-content').insertAdjacentHTML('beforeend', `<details class="loan-payment-history"><summary>Lender repayment history · ${rows.length} months</summary>${summary}<div class="table-scroll"><table class="loan-schedule-table"><thead><tr><th>Payment date</th><th>Paid to lender</th><th>Interest charged</th><th>Capital</th><th>Month-end balance</th></tr></thead><tbody>${body}</tbody></table></div></details>`);
        }
        $('loan-detail-content').insertAdjacentHTML('beforeend', renderResearchEvidence(loan));
        $('edit-loan-detail').textContent = loan.mortgage ? (['family_loan','personal_loan','utility_arrears','tax_arrears'].includes(loan.mortgage.kind) ? 'Edit loan terms' : 'Edit mortgage terms') :
          data.kind === 'pattern' ? 'Set repayment terms' : 'Edit repayment terms';
        if (!$('loan-detail-dialog').open) $('loan-detail-dialog').showModal();
      } catch (e) {
        alertError(e);
      }
    }
    function editOpenedLoan() {
      if (!displayedLoan) return;
      const name = displayedLoan.name,
        loan = getLoanRecords().find((l) => l.name === name);
      if (loan?.mortgage) { $('loan-detail-dialog').close(); editMortgage?.(loan.mortgage.id); return; }
      let id = loanRowId(loan);
      if (!id) {
        id = 'manual:loan:' + crypto.randomUUID();
        state.plan.manuals.push({
          id,
          parent: 'financing',
          label: name,
          loan_family: name,
        });
        temporaryLoan = id;
        state.model = R.forecast(state.actuals, state.plan);
      }
      loanEditorReturn = name;
      $('loan-detail-dialog').close();
      const frequency = state.model.resolved.get(id)?.frequency;
      openEditor(id, displayedLoan.kind !== 'agreement' && !['loan', 'sales_share'].includes(frequency));
    }
    $('close-loan-detail').onclick = () => $('loan-detail-dialog').close();
    $('edit-loan-detail').onclick = () => {
      if (!editFinancingDetails()) editOpenedLoan();
    };
    // Unmatched lenders gain a temporary forecast row while editing. Cancel removes
    // it; ruleSaved clears this marker before a successful dialog close.
    $('rule-dialog').addEventListener('close', () => {
      if (temporaryLoan) {
        const id = temporaryLoan;
        temporaryLoan = null;
        state.plan.manuals = state.plan.manuals.filter((n) => n.id !== id);
        delete state.plan.rules[id];
        render();
      }
      if (loanEditorReturn) {
        const name = loanEditorReturn;
        loanEditorReturn = null;
        openLoanDetails(name);
      }
    });
    function clearOpenedDetails() {
      displayedLoan = null;
      $('loan-heading-payoff').hidden = true;
    }
    function ruleSaved(id) {
      if (temporaryLoan === id) temporaryLoan = null;
    }
    return {
      renderLoans,
      getLoanRecords,
      renderResearchEvidence,
      openLoanDetails,
      loanMetric,
      clearOpenedDetails,
      ruleSaved,
    };
  }
  return { create };
});
