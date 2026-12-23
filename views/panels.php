<?php
/** Rendered only through the authenticated Canonical entry point. */
if (!defined('CASHFLOW_ROOT')) {
    http_response_code(404);
    exit();
} ?>
<section id="analysis-panel" hidden
  ><div id="analysis-summary" class="analysis-summary"></div
  ><div id="analysis-reserve-summary" class="analysis-reserve-summary" hidden></div
  ><section class="analysis-chart-card" aria-label="Cashflow chart">
    <div class="analysis-chart-heading">
      <h3>Cashflow chart</h3>
      <div class="analysis-chart-actions">
        <button id="analysis-spending-focus" type="button" hidden>Focus on spending</button>
        <button id="analysis-smoothing" type="button" aria-pressed="false" title="Toggle the three-month moving average for all selected monthly flows. Set individual lines in Chart lines.">Smooth all</button>
        <label class="model-switch analysis-financing-events-toggle" title="Show funding, repayments and agreement end dates"><input id="analysis-financing-events" type="checkbox" role="switch" aria-controls="analysis-chart analysis-events analysis-event-details">Financing events</label>
        <button id="analysis-lines-open" type="button" class="button button-dark" aria-haspopup="dialog" aria-controls="analysis-lines-dialog" aria-expanded="false">Chart lines <span id="analysis-lines-count" class="analysis-lines-count"></span></button>
      </div>
    </div>
    <div id="analysis-legend" class="analysis-active-legend" role="group" aria-label="Selected chart lines"></div>
    <div
    id="analysis-chart"
    class="analysis-chart"
    tabindex="0"
    role="group"
    aria-label="Monthly revenue, expenditure, cash, reserves, financing payments and outstanding loan balances. Move over a month or use the left and right arrow keys to see figures."
    ></div>
  </section><dialog id="analysis-lines-dialog" class="analysis-lines-dialog" aria-labelledby="analysis-lines-title">
    <header class="analysis-picker-header"><div><h2 id="analysis-lines-title">Chart lines</h2><p id="analysis-picker-count" aria-live="polite"></p></div><button id="analysis-lines-done" type="button" class="button button-dark">Done</button></header>
    <div class="analysis-picker-tools"><input type="search" id="analysis-lines-search" aria-label="Find a chart line" placeholder="Find a chart line…"><div id="analysis-line-tabs" class="analysis-picker-tabs" role="group" aria-label="Chart line groups"><button type="button" data-picker-tab="overview" aria-pressed="true">Overview</button><button type="button" data-picker-tab="spending" aria-pressed="false">Spending</button><button type="button" data-picker-tab="accounts" aria-pressed="false">Accounts</button></div></div>
    <div id="analysis-line-options" class="analysis-line-options"></div>
  </dialog><div id="analysis-events" class="analysis-event-list" aria-label="Chart milestones and loan events"></div
  ><div id="analysis-event-details" class="analysis-event-details" role="status" hidden></div
  ><p class="analysis-basis"
    >Revenue is cash received including VAT. Closing cash covers all managed cash accounts, matching the default Ledger view. Closing cash and total loans are month-end balances; credit cards
    are separate. Financing payments show monthly cash outflows for repayments, interest and fees, excluding
    drawdowns and director dividends. Select a numbered marker for its event details.</p
  ><details id="financing-status" class="financing-status"></details>
</section>
<section id="strategy-panel" hidden aria-label="Funding strategy"><div class="toolbar"><div><h2>Strategy.</h2><p class="muted">Funding approaches, conversations and next steps.</p></div><div class="strategy-toolbar-actions"><button type="button" id="strategy-add-approach" disabled>Add approach</button><button type="button" id="strategy-add-category" disabled>Add category</button><button type="button" id="strategy-save" class="button button-dark" disabled>Save changes</button></div></div><p id="strategy-status" role="status"></p><div id="strategy-categories"></div></section>
<section id="valuation-panel" hidden aria-label="Company valuation">
 <div class="valuation-heading"><h2>Valuation.</h2><p class="muted">Projected enterprise value from the earnings of the business.</p></div>
 <div class="valuation-controls">
  <label>Valuation month<span class="valuation-date-fields"><select id="valuation-month" aria-label="Valuation month"><option value="01">Jan</option><option value="02">Feb</option><option value="03">Mar</option><option value="04">Apr</option><option value="05">May</option><option value="06">Jun</option><option value="07">Jul</option><option value="08">Aug</option><option value="09">Sep</option><option value="10">Oct</option><option value="11">Nov</option><option value="12">Dec</option></select><input id="valuation-year" type="number" min="2000" max="2099" step="1" aria-label="Valuation year"></span></label>
  <label>EBITDA multiple<select id="valuation-multiple"><option value="3">3×</option><option value="4">4×</option><option value="5">5×</option><option value="6">6×</option><option value="7">7×</option><option value="8" selected>8× · target</option><option value="9">9×</option><option value="10">10×</option><option value="11">11×</option><option value="12">12×</option></select></label>
  <button id="valuation-last-fy" type="button">Last financial year</button>
 </div>
 <p id="valuation-status" role="status"></p><p id="valuation-error" class="error" hidden></p><p id="valuation-period" class="basis"></p>
 <section class="valuation-opening" aria-labelledby="valuation-opening-title">
  <div class="valuation-opening-heading"><div><h3 id="valuation-opening-title">Opening valuation benchmark</h3><p id="valuation-opening-date" class="muted"></p></div><label>Annual discount rate (%)<input id="valuation-discount" type="number" min="0" max="100" step="0.5" value="20"></label></div>
  <strong id="valuation-opening-value" class="valuation-opening-value"></strong>
  <p id="valuation-opening-calculation"></p><p id="valuation-opening-growth" class="basis"></p><p id="valuation-opening-retention" class="basis"></p>
  <details><summary>Pricing basis and assumptions</summary><p class="valuation-notes">A forward EBITDA multiple provides a growth-aware starting point for your asking price. We discount the next 12 months’ earnings valuation back one year, then add cash and subtract debt at the selected valuation date, before any new investment. Growth, customer churn and the cost of serving new connections are already reflected in the forecast; no separate retention premium is added.</p><p class="valuation-notes">The 8× target multiple and 20% initial discount rate are editable planning assumptions, not verified market comparables or a standard rate. Low churn supports recurring earnings, but capital expenditure, execution risk and funding requirements still affect what investors will agree. This benchmark is separate from the undiscounted year-end values below.</p><p class="valuation-notes">Method references: <a href="https://www.british-business-bank.co.uk/business-guidance/guidance-articles/business-essentials/how-to-value-a-business" target="_blank" rel="noopener">British Business Bank</a> · <a href="https://pages.stern.nyu.edu/~adamodar/New_Home_Page/lectures/vebitnote.html" target="_blank" rel="noopener">NYU: growth, risk and EBITDA multiples</a>.</p></details>
 </section>
 <div class="table-scroll valuation-scroll"><table class="valuation-table valuation-main-table"><thead><tr><th scope="col">12 months ending</th><th scope="col">EBITDA</th><th id="valuation-value-heading" scope="col">Enterprise value · 8×</th><th scope="col">Indicative equity value</th></tr></thead><tbody id="valuation-rows"></tbody></table></div>
 <p class="valuation-notes">Enterprise value is EBITDA multiplied by the selected multiple, before any adjustment for cash and borrowing. A multiple-based value is not shown where EBITDA is zero or negative.</p>
 <p id="valuation-source" class="valuation-notes"></p><details class="valuation-bridge"><summary>How cash and borrowing affect the share value</summary><p class="valuation-notes">Indicative equity value adds cash and deducts borrowing from enterprise value. Network and other operating assets are already reflected in the earnings valuation, so their book value is not added again.</p><p class="valuation-notes">Uses Xero book balances and the current cash/loan forecast, including credit cards and residual balances. Cards without a repayment model stay at their latest recorded balance. Settlement values and agreements not yet matched to a Xero principal can differ; this is an indicative value for all shares, not a quoted sale price.</p></details>
 <details id="valuation-bridge" class="valuation-bridge" hidden><summary>How the selected Xero EBITDA is calculated</summary><table class="valuation-table"><tbody id="valuation-bridge-rows"></tbody></table><p class="valuation-notes">Includes signed depreciation reversals and adds back dividends coded as expenses. Grants, one-offs and owner remuneration otherwise retain their Xero treatment.</p><ul id="valuation-addbacks"></ul></details>
</section>
<section id="spending-panel" aria-label="Household spending by calendar year" hidden>
  <div class="spending-heading"><div><h2>Household spending.</h2><p id="spending-coverage"></p></div><div class="spending-period"><label>Calendar year<select id="spending-year"></select></label><label>Month<select id="spending-month"></select></label></div></div>
  <section class="spending-section spending-chart-section"><div class="spending-section-heading"><div><h3>Monthly outgoings</h3><small id="spending-chart-status" role="status" hidden></small></div><div id="spending-legend" class="spending-legend" role="group" aria-label="Spending groups shown on chart"></div></div><div id="spending-months" class="spending-months"></div></section>
  <div class="spending-metrics" id="spending-metrics"></div>
  <section class="spending-section"><div class="spending-section-heading"><h3>Spending by category</h3><span class="muted">Choose a month or chart bar, then expand a category to see payees.</span></div><div class="table-scroll" tabindex="0" aria-label="Calendar year spending comparison"><table class="spending-table"><thead id="spending-year-head"></thead><tbody id="spending-year-body"></tbody></table></div><p class="spending-note" id="spending-note"></p></section>
  <details id="retirement-assets" class="spending-section" hidden><summary>Retirement assets</summary><div id="retirement-assets-list"></div></details>
</section>
<section id="forecast-panel" aria-label="Cashflow forecast"
  ><div class="forecast-export-toolbar"><p class="table-cash-basis"
    >Cash paid and received · <strong>VAT included</strong>. Net VAT is modelled separately.</p
  ><button type="button" id="export-forecast" title="Download the selected forecast with expandable Excel groups">Export .xlsx</button></div
  ><p id="forecast-export-status" class="forecast-export-status" role="status" hidden></p
  ><div id="forecast-scroll" class="table-scroll" tabindex="0" aria-label="Scrollable monthly cashflow"
    ><table id="forecast-table"></table
  ></div>
  <details class="forecast-assumptions" data-view-key="forecast-assumptions"
    ><summary>Forecast assumptions</summary><p id="forecast-note" class="forecast-note"></p
    ><p id="basis" class="basis"></p
  ></details>
</section>
<section id="ledger-panel" hidden aria-label="Bank ledger"
  ><div class="ledger-heading"
    ><div><h2>Ledger.</h2><p>Dated money in, money out and a running bank balance.</p></div
    ><div class="ledger-controls"
      ><label
        >Bank<select id="ledger-bank"
          ><option value="all">All cash accounts</option></select
        ></label
      ><label class="model-switch"
        ><input id="ledger-actuals" type="checkbox" />Include recorded transactions</label
      ><label class="model-switch" id="ledger-history-control" hidden><input id="ledger-all-history" type="checkbox" />All imported history</label
      ><form id="ledger-search-form" class="ledger-search" hidden>
        <label>Search recorded transactions<input type="search" id="ledger-search" maxlength="100" placeholder="Payee, category or reference" /></label>
        <button type="submit">Search</button><button type="button" id="ledger-clear-search" hidden>Clear</button>
      </form></div
    ></div
  ><p id="ledger-monzo-setup" class="ledger-basis" hidden>To view recorded bank transactions, <a href="<?php echo htmlspecialchars(cf_base_path() . '/settings.php#monzo-settings', ENT_QUOTES, 'UTF-8'); ?>">connect Monzo in Settings</a> and approve access in the Monzo app.</p
  ><p id="ledger-basis" class="ledger-basis"></p
  ><details id="ledger-dd-source" class="ledger-source" hidden
    ><summary>Direct Debit timing and reconciliation</summary><p id="ledger-dd-detail"></p></details
  ><div id="ledger-summary" class="ledger-summary"></div><p id="ledger-status" role="status"></p
  ><button type="button" id="ledger-retry" hidden>Retry ledger</button
  ><div class="table-scroll ledger-scroll" tabindex="0" aria-label="Dated bank statement"
    ><table id="ledger-table" class="ledger-table"></table></div
  ><div class="ledger-footer"
    ><span id="ledger-count"></span
    ><button type="button" id="ledger-more" hidden>Show more transactions</button></div
  ></section
>
<section id="models-panel" hidden
  ><div class="toolbar"
    ><div
      ><h2>Sales assumptions.</h2
      ><p class="muted">Products, new connections, churn and named growth scenarios in one place.</p></div
    ><div class="income-actions"
      ><button data-rule="sales:recurring">Edit recurring income</button
      ><button data-rule="sales:non_recurring">Edit installations</button></div
    ></div
  ><div class="sales-model-toolbar"
    ><label
      >Growth model<select id="sales-model-mode"
        ><option value="products">Product mix and churn</option
        ><option value="fixed">Fixed monthly increase</option></select
      ></label
    ><button id="edit-sales-model">Edit sales assumptions</button></div
  ><div id="recurring-summary" class="recurring-summary"></div><div id="sales-models-list"></div
  ><div class="models-chart-heading"
    ><h2>New sales. Customers leaving.</h2
    ><div class="models-legend"
      ><span class="mrr-key">New sales · left axis</span><span class="churn-key">Churn · left axis</span
      ><span class="recurring-revenue-key">Recurring revenue · right axis</span></div
    ></div
  ><div class="sales-chart-axes"
    ><span>New MRR and churn · £ / month</span><span>Total recurring revenue · £ / month</span></div
  ><div
    id="sales-model-chart"
    class="sales-model-chart"
    tabindex="0"
    role="group"
    aria-label="New recurring sales and churn on the left axis; total recurring revenue on the right. Use arrow keys to inspect a month."
  ></div
  ><p id="churn-scaling-basis" class="basis"></p
  ><p class="basis"
    >New recurring sales and churn share the left axis; churn appears below zero. Total recurring revenue uses
    the right axis and a fainter line. All figures include VAT. Known dated cancellations take priority over
    the general churn allowance. Sales include the separately editable unallocated-growth assumption; tariff
    changes appear in the tooltip. Installation fees and annual events do not inflate MRR. Missing history
    remains a gap.</p
  ><section class="annual-event-models"
    ><div class="toolbar"
      ><h2>Annual event sales</h2><button id="add-annual-event" type="button">Add annual sale</button></div
    ><p class="basis"
      >These receipts use their own payment dates and feed sales totals without inflating monthly recurring
      income.</p
    ><div id="annual-event-rules"></div></section
  ><details id="model-product-details"
    ><summary>Product and connection assumptions</summary><div id="product-catalog"></div
    ><h3>Calibrate the builder</h3><div id="model-history-controls"></div></details
  ><section class="stock-models"
    ><h2>Stock replenishment</h2
    ><p class="basis"
      >Purchases follow installation volumes. Known supplier bills replace their share of the stock budget.</p
    ><div id="stock-model-cards"></div></section
  ><section class="borrowing-adjustments"
    ><h2>Borrowing classification</h2
    ><p class="basis"
      >Traceable adjustments alongside the original Xero books. No second bank receipt is added.</p
    ><div id="borrowing-adjustment-cards"></div></section
  ><details id="cash-timing-builder"
    ><summary>Cash timing builder</summary
    ><form id="cash-timing-form"
      ><h3>Customer collections</h3
      ><div class="financing-editor-fields"
        ><label
          >Usual collection day<input name="collection_day" type="number" min="1" max="28" required /></label
        ><label
          >Minimum notice (calendar days)<input
            name="notice_days"
            type="number"
            min="0"
            max="31"
            required /></label
        ><label
          >Installation fees are invoiced<select name="installation_lag"
            ><option value="0">In the installation month</option
            ><option value="1">The following month</option
            ><option value="2">Two months later</option
            ><option value="3">Three months later</option></select
          ></label
        ><label class="model-switch"
          ><input name="weekend_roll" type="checkbox" />Move weekend collections to the next weekday</label
        ></div
      ><p class="basis"
        >Monthly customer invoices go out on the first. Costs follow installation dates; fees follow the
        chosen invoice cycle. Existing cash forecasts keep their cash anchors, so supplier terms do not delay
        the same forecast twice.</p
      ><h3>Supplier due dates and planned payment delays</h3
      ><p class="basis"
        >An issued bill keeps its actual Xero due date. Terms apply when a due date is missing; a usual
        payment delay then sets the planned cash date. Individual bills can override it in Bills &amp;
        charges.</p
      ><div class="table-scroll"
        ><table class="bills-table"
          ><thead
            ><tr><th>Supplier</th><th>Terms for new bills</th><th>Planned delay</th></tr></thead
          ><tbody id="supplier-timing"></tbody></table></div
      ><button type="submit" class="button button-dark">Save cash timing</button></form
    ></details
  ><details id="sales-collection-pipeline"
    ><summary>Expected customer collection dates</summary
    ><div class="table-scroll"
      ><table id="collection-pipeline" class="bills-table"></table></div></details></section
><section id="bills-panel" hidden
  ><div class="toolbar"
    ><div
      ><h2>Bills &amp; charges.</h2
      ><p class="muted"
        >Actual supplier bills replace matched predictions. Everything below feeds the cashflow and
        closing-cash graph.</p
      ></div
    ><label
      >Find a supplier<input id="bills-search" type="search" placeholder="Supplier or invoice" /></label></div
  ><div id="bills-summary" class="bills-summary"></div
  ><div class="table-scroll"><table id="bills-table" class="bills-table"></table></div
  ><p id="bills-paid-note" class="basis"></p
  ><details id="unbilled-charges"
    ><summary>Predicted charges without a bill yet</summary
    ><div class="table-scroll"><table id="charges-table" class="bills-table"></table></div
    ><button id="more-charges" hidden>Show more charges</button></details
  ></section
><section id="recurring-panel" hidden
  ><div class="toolbar"
    ><h2>Booked services &amp; source data.</h2><button id="go-models" type="button">Open models</button></div
  ><div id="pipeline" class="pipeline"></div
  ><details id="service-churn-review" class="sales-history" hidden></details
  ><details id="sales-history" class="sales-history"></details
  ><details id="recurring-unpaid" class="recurring-unpaid"></details
  ><details id="external-billing" class="source-schedules" hidden></details
  ><details class="source-schedules" data-view-key="source-schedules"
    ><summary>Active Xero repeating schedules</summary
    ><div class="recurring-controls"
      ><label
        >Find a schedule<input
          id="recurring-search"
          type="search"
          placeholder="Customer or reference" /></label
      ><label
        >Show<select id="recurring-filter"
          ><option value="all">All active schedules</option
          ><option value="ending">Schedules with an end date</option></select
        ></label
      ></div
    ><div class="table-scroll recurring-scroll"><table id="recurring-table"></table></div
    ><button id="more-recurring" hidden>Show more schedules</button></details
  ><p id="recurring-basis" class="basis"></p
></section>
<section id="costs-panel" hidden aria-label="Cost review"
  ><div class="toolbar"
    ><div
      ><h2>Cost review.</h2
      ><p class="muted"
        >A shortlist for tightening the budget. Explore targets here; the cashflow forecast stays
        unchanged.</p
      ></div
    ><button type="button" id="add-cost-review">Add candidate</button></div
  ><div id="cost-review-summary" class="cost-review-summary" aria-live="polite"></div
  ><p class="cost-review-basis"
    >Working estimates. A zero target shows the full cost that could be avoided, rather than an agreed
    saving.</p
  ><div class="table-scroll cost-review-scroll"
    ><table class="cost-review-table"
      ><thead
        ><tr
          ><th>Candidate / next step</th><th>Current / month</th><th>Target / month</th><th>Saving / month</th
          ><th>Saving / year</th><th></th></tr></thead
      ><tbody id="cost-review-rows"></tbody></table
    ><p id="cost-review-empty" class="cost-review-basis" hidden
      >Add a supplier or cost to start your review.</p
    ></div
  ></section
>
<section id="review-panel" hidden
  ><div class="toolbar"
    ><div
      ><h2>Give each item a rule.</h2
      ><p class="muted"
        >Patterns from imported bank transactions are suggestions. Review them, change them, or exclude an item.</p
      ></div
    ><label
      >Find an item<input
        id="review-search"
        type="search"
        placeholder="Account, supplier or description" /></label></div
  ><div id="review-items"></div><button id="more-review" hidden>Show more items</button></section
>
<section id="director-panel" hidden
  ><div class="toolbar"
    ><div
      ><h2>Director pay.</h2
      ><p class="muted"
        >One shared remuneration plan. Equal gross pay, with dividends limited by profit and reserves.</p
      ></div
    ></div
  ><p id="director-pay-empty" class="basis" hidden>No shared director-pay model has been configured.</p>
  <form id="director-pay-form" class="director-pay-form"
    ><div class="director-pay-switches"
      ><label class="model-switch"
        ><input name="enabled" type="checkbox" role="switch" />Use director pay plan</label
      ><label class="model-switch"
        ><input name="lock_enabled" type="checkbox" role="switch" /><span id="director-pay-lock-label">Apply dividend lock</span></label
      ></div
    ><p id="director-pay-mode" class="director-pay-mode"></p>
    <div class="director-pay-fields"
      ><label
        >Annual gross pay target · each (£)<input
          name="target"
          type="number"
          min="0"
          max="10000000"
          step="1"
          required /></label
      ><label
        >Annual PAYE salary · each (£)<input
          name="salary"
          type="number"
          min="0"
          max="10000000"
          step="1"
          required /></label
      ><label>Target from<input name="month" type="month" required /></label></div
    ><p id="director-pay-target-note" class="basis"></p
    ><div class="director-pay-fields"
      ><label
        >Maximum combined dividends (% of profit)<input
          name="dividend_percent"
          type="number"
          min="0"
          max="100"
          step="0.1"
          required /></label
      ><label
        >Lock from financial year<input
          name="lock_start_year"
          type="number"
          min="2000"
          max="2099"
          step="1"
          required /></label></div
    ><p id="director-pay-year-end" class="basis"></p>
    <details
      ><summary>Earlier pay stages</summary
      ><p class="basis"
        >Annual run rates per director. An interim stage with £0 PAYE is treated as dividend drawings and
        included in the lock.</p
      ><div id="director-pay-earlier-stages"></div
    ></details>
    <details
      ><summary>Profit and payroll assumptions</summary><p id="director-pay-source" class="basis"></p
      ><div id="director-pay-profit-overrides" class="director-pay-fields"></div
      ><p class="basis"
        >Optional annual budgets before this director plan, employer NI and corporation tax. Blank uses the
        forecast estimate. Xero already-recorded dividends are added back to profit where coded as an
        expense.</p
      ><div class="director-pay-fields"
        ><label>Model starts<input name="start" type="date" required /></label
        ><label
          >Opening reserves override (£)<input
            name="opening_reserves"
            type="number"
            min="-1000000000"
            max="1000000000"
            step="1"
            placeholder="Use Xero" /></label
        ><label
          >Corporation-tax provision (%)<input
            name="tax_rate"
            type="number"
            min="0"
            max="100"
            step="0.1"
            required /></label
        ><label
          >Tax losses available (£)<input
            name="tax_losses"
            type="number"
            min="0"
            max="1000000000"
            step="1"
            required /></label
        ><label
          >Annual depreciation / amortisation (£)<input
            name="annual_depreciation"
            type="number"
            min="0"
            max="1000000000"
            step="0.01"
            required /></label
        ><label
          >Additional annual finance interest (£)<input
            name="annual_other_interest"
            type="number"
            min="0"
            max="1000000000"
            step="1"
            required /></label
        ><label
          >Employer NI (%)<input
            name="employer_ni_rate"
            type="number"
            min="0"
            max="100"
            step="0.1"
            required /></label
        ><label
          >Employer NI annual threshold (£)<input
            name="employer_ni_threshold"
            type="number"
            min="0"
            max="1000000"
            step="1"
            required /></label
        ><label
          >Usual payment day<input
            name="payment_day"
            type="number"
            min="1"
            max="31"
            step="1"
            required /></label
        ><label
          >NI payment lag (months)<input
            name="ni_lag"
            type="number"
            min="0"
            max="3"
            step="1"
            required /></label></div></details
    ><p id="director-pay-error" class="error" hidden></p
    ><div class="editor-actions"
      ><button type="submit" class="button button-dark">Save director plan</button></div
    ></form
  >
  <div id="director-pay-output" class="director-pay-output"
    ><h3>The combined dividend pool.</h3
    ><p class="basis"
      >Both directors share this limit. The model never fills a dividend shortfall with extra PAYE
      automatically.</p
    ><div class="table-scroll"><table id="director-pay-annual"></table></div
    ><h3>Monthly pay · same for each director.</h3
    ><p class="basis"
      >Gross salary and dividends before personal income/dividend tax. Employer NI is additional company cost;
      personal commitments are shown separately below.</p
    ><div class="table-scroll"><table id="director-pay-monthly"></table></div
  ></div>
  <details class="director-pay-notes"
    ><summary>How this estimate works</summary
    ><p
      >Forecast profit uses ex-VAT trading receipts and operating costs, payroll, known schedule interest and
      the non-cash assumptions above. Borrowing, principal repayments and dividends are excluded. Cash timing
      can differ from accounting profit; use the annual overrides when an accounting budget is available. The
      reserves figure is a Xero retained-earnings proxy, not confirmation that every reserve is
      distributable.</p
    ><p
      >The lock is modelled as a percentage of annual post-tax profit, from the financial year selected.
      Confirm that definition against the eventual funding agreement. Payments also stop when projected
      reserves are exhausted, including when the lock is switched off. Company-wide dividends already posted
      to identified Xero dividend accounts count towards the cap.</p
    ><p
      >The tax provision reduces the dividend-profit estimate; this control does not create an extra
      corporation-tax cash payment. Existing tax cash rules remain in the forecast. Tax losses default to zero
      until confirmed. The 25% default is a conservative planning rate, rather than a full marginal-relief
      calculation. Salary is budgeted gross; employee tax and NI are included in it and not added to staff
      PAYE again. Employment Allowance and extra director pension contributions are not assumed.</p
    ><p
      >References:
      <a
        href="https://www.gov.uk/running-a-limited-company/taking-money-out-of-a-limited-company"
        target="_blank"
        rel="noopener"
        >dividends and available profits</a
      >
      ·
      <a
        href="https://www.gov.uk/government/publications/budget-2026-overview-of-tax-legislation-and-rates-ootlar/annex-a-rates-and-allowances"
        target="_blank"
        rel="noopener"
        >HMRC rates</a
      >.</p
    ></details
  ><details class="director-pay-models"
    ><summary>Original pay rules · used when the director plan is off</summary
    ><div id="director-pay-rules"></div></details
  ><section class="director-commitment-models"
    ><div class="toolbar"
      ><h2>Director commitments</h2
      ><button type="button" id="add-director-commitment">Add commitment</button></div
    ><p class="basis"
      >Personal repayments allocated within dividends/drawings. These do not enter company borrowing or the
      Loans table. When the shared director plan is on, commitments are funded within its permitted dividends;
      they do not bypass the dividend lock.</p
    ><div id="director-commitment-cards"></div><div id="director-commitment-docs"></div
    ><details id="director-available-details"
      ><summary>Pay available after commitments</summary
      ><p class="basis">Cash received less the planned repayments, before personal dividend tax.</p
      ><div class="table-scroll"
        ><table id="director-available-cash" class="bills-table"></table></div></details></section></section
><section id="loans-panel" hidden
  ><nav class="loan-subtabs" aria-label="Loans sections"
    ><button type="button" data-loan-tab="offers" aria-current="page">Loan Offers</button
    ><button type="button" data-loan-tab="existing">Existing loans</button
    ><button type="button" data-loan-tab="completed">Completed loans</button></nav
  ><section id="loan-offers-panel"><div id="financing-models"></div></section
  ><section id="loan-existing-panel" hidden
    ><div id="loan-adjustment-summary"></div><div id="loan-items"></div><div id="director-accounts"></div
    ><div id="short-term-borrowing"></div></section
  ><section id="loan-completed-panel" hidden><div id="completed-loan-items"></div></section
></section>
<footer class="workspace-footer"
  >Canonical · Private cashflow workspace · GBP · Recorded data and editable forecast assumptions</footer
>

<?php require __DIR__ . "/reconciliation.php"; ?>
