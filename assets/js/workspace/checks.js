/** Financial invariants and synthetic regression scenarios for the dashboard and test runner. */
(function (root, factory) {
  'use strict';
  const node = typeof module === 'object' && module.exports;
  const api = factory(
    node ? require('../forecast/rules.js') : root.CashflowRules,
    node ? require('../financing/debt.js') : root.CanonicalDebt,
    node ? require('../analysis/analysis.js') : root.CanonicalAnalysis,
    node ? require('../analysis/analysis-events.js') : root.CanonicalAnalysisEvents,
    node ? require('../forecast/forecast-history.js') : root.CanonicalForecastHistory,
  );
  if (node) module.exports = api;
  else root.CanonicalChecks = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (R, Debt, Analysis, Events, History) {
  'use strict';
  // This runner has no write/sync capability. Every scenario uses disposable data.
  const clone = (value) => JSON.parse(JSON.stringify(value)),
    pence = (value) => Math.round(value * 100);
  function assert(condition, message) {
    if (!condition) throw Error(message);
  }
  function equal(actual, expected, message) {
    assert(
      Number.isFinite(actual) && Number.isFinite(expected) && Math.abs(pence(actual) - pence(expected)) <= 1,
      message,
    );
  }
  function same(actual, expected, message) {
    assert(JSON.stringify(actual) === JSON.stringify(expected), message);
  }
  function basePlan() {
    return { revision: 1, horizon: 24, opening: null, rules: {}, groups: [], manuals: [] };
  }
  function financingFixture() {
    const snapshot = {
      as_of: '2026-11-25',
      cash: 1000,
      nodes: [
        { id: 'financing', parent: null, kind: 'group', label: 'Financing' },
        { id: 'old-loan', parent: 'financing', kind: 'line', label: 'Example lender' },
      ],
      loans: [{ line_id: 'old-loan', name: 'Example lender', balance: 1000 }],
    };
    const plan = basePlan();
    plan.rules['old-loan'] = {
      frequency: 'loan',
      anchor: '2026-12-15',
      sign: -1,
      loan: { balance: 1000, rate: 0, term: 10, payment: 100 },
    };
    const offer = (id, drawdown, first_payment) => ({
      id,
      name: id,
      enabled: true,
      amount: 1000,
      rate: 0,
      term: 3,
      term_basis: 'repayments',
      fees: 0,
      grant_percent: 0,
      drawdown,
      first_payment,
      replace_ids: [],
    });
    return { snapshot, plan, offer };
  }
  function salesFixture() {
    const snapshot = {
      as_of: '2026-11-25',
      cash: 10000,
      recurring_sales: { complete: true, templates: [] },
      plexus: { synced_at: '2026-11-25T12:00:00Z', current_month: '2026-11', services: [], months: [] },
      nodes: [
        { id: 'sales', parent: null, kind: 'group' },
        { id: 'sales:recurring', parent: 'sales', kind: 'group' },
        {
          id: 'recurring',
          parent: 'sales:recurring',
          kind: 'line',
          forecast_source: 'recurring_sales',
          sales_kind: 'recurring',
          history: { '2026-10': 50000 },
        },
        { id: 'sales:non_recurring', parent: 'sales', kind: 'group' },
        {
          id: 'installs',
          parent: 'sales:non_recurring',
          kind: 'line',
          forecast_source: 'recurring_sales',
          sales_kind: 'non_recurring',
        },
        { id: 'cogs', parent: null, kind: 'group' },
        {
          id: 'materials',
          parent: 'cogs',
          kind: 'line',
          suggestion: { frequency: 'monthly', base: 6250, sign: -1, anchor: '2026-12-01' },
        },
      ],
    };
    const plan = basePlan();
    plan.rules['sales:recurring'] = { base: 60000, anchor: '2026-11-01', increment: 1250 };
    plan.sales_model = {
      name: 'Example sales mix',
      enabled: true,
      start: '2026-12-01',
      pipeline_mode: 'hybrid',
      assumptions_from: '2027-02-01',
      vat_rate: 20,
      churn: 100,
      churn_includes_vat: true,
      calibration: 100,
      calibration_includes_vat: true,
      unit_cost: 250,
      cost_growth: 0,
      cost_mode: 'delta',
      reference_connections: 25,
      reference_unit_cost: 250,
      replace_ids: [],
      overrides: {},
      products: [
        {
          id: 'res',
          name: 'Example residential',
          segment: 'residential',
          monthly_price: 25,
          price_includes_vat: true,
          install_fee: 0,
          fee_includes_vat: true,
          sales_count: 20,
          sales_period: 1,
          sales_growth: 0,
        },
        {
          id: 'biz',
          name: 'Example business',
          segment: 'business',
          monthly_price: 55,
          price_includes_vat: false,
          install_fee: 150,
          fee_includes_vat: false,
          sales_count: 5,
          sales_period: 1,
          sales_growth: 0,
        },
      ],
    };
    return { snapshot, plan };
  }
  // Exercise standalone financial scenarios with synthetic fixtures and explicit expected outcomes.
  function regressions() {
    return [
      {
        id: 'regression-overdue-loans',
        title: 'Unpaid loan instalments survive due dates and month-end',
        run() {
          const { snapshot, plan } = financingFixture();
          snapshot.as_of = '2026-12-20';
          snapshot.nodes[1].history = {};
          equal(R.forecast(snapshot, plan).forecastValues.get('old-loan')[0], -100,
            'An overdue instalment disappeared before cash was recorded.');
          snapshot.as_of = '2027-01-05';
          equal(R.forecast(snapshot, plan).forecastValues.get('old-loan')[0], -200,
            'Month-end lost an unpaid instalment.');
          snapshot.nodes[1].history = { '2027-01': -150 };
          equal(R.forecast(snapshot, plan).forecastValues.get('old-loan')[0], -50,
            'A late partial payment was not deducted once.');
          snapshot.nodes[1].history = { '2027-01': -200 };
          equal(R.forecast(snapshot, plan).forecastValues.get('old-loan')[0], 0,
            'Imported instalments were counted again.');
          return 'Due dates, month-end and full/partial bank postings retain exactly the unpaid cash.';
        },
      },
      {
        id: 'regression-summer-growth',
        title: 'Summer growth replaces the earlier increase',
        run() {
          const { snapshot, plan } = salesFixture(),
            before = R.forecast(snapshot, plan);
          plan.sales_model.growth_rules = [
            {
              id: 'summer',
              name: 'Example seasonal increase',
              enabled: true,
              start: '2027-06-01',
              net_growth: 2000,
            },
          ];
          const after = R.forecast(snapshot, plan),
            at = (m) => after.months.indexOf(m),
            income = after.values.get('recurring');
          equal(
            income[at('2027-06')] - income[at('2027-05')],
            2000,
            'June growth was not £2,000 after churn.',
          );
          equal(
            income[at('2027-07')] - income[at('2027-06')],
            2000,
            'The earlier increment was added twice.',
          );
          equal(
            income[at('2027-05')],
            before.values.get('recurring')[at('2027-05')],
            'The rule changed income before its start month.',
          );
          assert(
            after.values.get('cogs')[at('2027-05')] < before.values.get('cogs')[at('2027-05')],
            'Related installation costs did not follow the earlier service month.',
          );
          plan.sales_model.growth_rules[0].enabled = false;
          same(
            [...R.forecast(snapshot, plan).values],
            [...before.values],
            'Disabling growth did not restore the baseline.',
          );
          return 'June and July rise by £2,000; costs follow installs and switching off restores the original forecast.';
        },
      },
      {
        id: 'regression-future-settlement',
        title: 'Future refinancing uses the balance on that date',
        run() {
          const { snapshot, plan, offer } = financingFixture();
          plan.financing_models = [
            {
              ...offer('First offer', '2027-03-01', '2027-04-15'),
              fees: 10,
              partial_repayments: { 'old-loan': 300 },
            },
            { ...offer('Second offer', '2027-04-01', '2027-05-15'), replace_ids: ['old-loan'] },
          ];
          const out = R.forecast(snapshot, plan),
            first = out.financingModels[0],
            second = out.financingModels[1],
            at = (m) => out.months.indexOf(m);
          equal(first.settlements[0].balance_before, 700, 'Earlier regular repayments were ignored.');
          equal(first.settlements[0].remaining, 400, 'Partial repayment did not reduce principal.');
          equal(second.settlements[0].amount, 300, 'The later model repaid already-cleared principal.');
          equal(
            out.values.get('old-loan')[at('2027-03')],
            -400,
            'Partial settlement cash was omitted or counted twice.',
          );
          equal(out.values.get('old-loan')[at('2027-04')], -300, 'The second settlement cash was incorrect.');
          equal(
            out.values.get('old-loan')[at('2027-05')],
            0,
            'Regular repayments continued after full settlement.',
          );
          equal(out.values.get(first.drawdown_id)[at('2027-03')], 1000, 'Funding was counted incorrectly.');
          equal(
            out.values.get(first.group_id + ':fees')[at('2027-03')],
            -10,
            'Fees were counted incorrectly.',
          );
          return 'Two offers share one debt correctly: earlier payments, partial settlement, final settlement and fees each count once.';
        },
      },
      {
        id: 'regression-delayed-repayments',
        title: 'Delayed repayments keep the correct final date',
        run() {
          const { snapshot, plan, offer } = financingFixture();
          plan.financing_models = [
            { ...offer('Deferred offer', '2027-01-15', '2030-03-15'), amount: 500000, rate: 10, term: 36 },
          ];
          const out = R.forecast(snapshot, plan, { horizon: 84 }),
            info = out.financingModels[0];
          assert(info.schedule.length === 36, 'The first-payment date shortened the repayment term.');
          assert(
            info.schedule[0].date === '2030-03-15' && info.schedule.at(-1).date === '2033-02-15',
            'The final repayment date is wrong.',
          );
          assert(
            out.values.get(info.payment_id).every((v, i) => out.months[i] >= '2030-03' || v === 0),
            'A repayment occurred before the first-payment date.',
          );
          equal(info.schedule.at(-1).balance, 0, 'The final payment did not clear principal.');
          const debt = Debt.project(snapshot, plan, out, { agreements: [] });
          equal(
            debt.values[out.months.indexOf('2030-02')],
            500000,
            'Borrowing fell before the first repayment.',
          );
          assert(
            debt.values[out.months.indexOf('2030-03')] < 500000,
            'Borrowing did not fall when repayments began.',
          );
          return '36 payments from March 2030 end in February 2033; borrowing plateaus until repayments begin.';
        },
      },
      {
        id: 'regression-sales-share',
        title: 'Sales-linked repayments stop at the remaining balance',
        run() {
          const snapshot = {
              as_of: '2026-11-25',
              cash: 1000,
              nodes: [
                { id: 'sales', kind: 'group', parent: null },
                {
                  id: 'income',
                  kind: 'line',
                  parent: 'sales',
                  suggestion: { frequency: 'monthly', base: 10000, sign: 1, anchor: '2026-12-01' },
                },
                { id: 'financing', kind: 'group', parent: null },
                { id: 'pipe', kind: 'line', parent: 'financing' },
              ],
            },
            plan = basePlan();
          plan.rules.pipe = {
            frequency: 'sales_share',
            sign: -1,
            share: { balance: 500, rate: 3.791, basis: 'sales', as_of: snapshot.as_of, pending: [] },
          };
          const out = R.forecast(snapshot, plan),
            values = out.values.get('pipe');
          equal(values[out.months.indexOf('2026-12')], -379.1, 'The sales percentage is wrong.');
          equal(values[out.months.indexOf('2027-01')], -120.9, 'The final payment was not capped.');
          equal(values[out.months.indexOf('2027-02')], 0, 'Payments continued after the balance cleared.');
          return 'The percentage follows receipts, the final payment is capped, and later payments are zero.';
        },
      },
      {
        id: 'regression-quarterly-and-end-dates',
        title: 'Quarterly costs and employee end dates remain effective',
        run() {
          const snapshot = {
              as_of: '2026-11-25',
              cash: 1000,
              nodes: [
                { id: 'operating', parent: null, kind: 'group' },
                { id: 'rent', parent: 'operating', kind: 'line' },
                { id: 'pay', parent: 'operating', kind: 'line' },
                { id: 'ni', parent: 'operating', kind: 'line' },
                { id: 'pension', parent: 'operating', kind: 'line' },
              ],
            },
            plan = basePlan();
          plan.rules.rent = { frequency: 'quarterly', base: 900, sign: -1, anchor: '2026-12-15' };
          for (const id of ['pay', 'ni', 'pension'])
            plan.rules[id] = {
              frequency: 'monthly',
              base: 100,
              sign: -1,
              anchor: '2026-12-01',
              end: '2026-12-31',
            };
          const out = R.forecast(snapshot, plan),
            at = (m) => out.months.indexOf(m);
          for (const m of ['2026-12', '2027-03', '2027-06'])
            equal(out.values.get('rent')[at(m)], -900, 'A quarterly payment disappeared.');
          equal(out.values.get('rent')[at('2027-01')], 0, 'Quarterly rent became monthly.');
          for (const id of ['pay', 'ni', 'pension']) {
            equal(out.values.get(id)[at('2026-12')], -100, 'The final payroll month disappeared.');
            equal(out.values.get(id)[at('2027-01')], 0, 'Payroll continued after the end date.');
          }
          return 'Quarterly payments recur; salary, employer NI and pension stop after the specified end month.';
        },
      },
      {
        id: 'regression-director-commitments',
        title: 'Director commitments stay outside company borrowing',
        run() {
          const { snapshot, plan } = financingFixture(),
            baseline = R.forecast(snapshot, plan),
            config = {
              id: 'director:example',
              name: 'Example commitment',
              owner: 'Example',
              enabled: true,
              monthly_payment: 600,
              final_payment: 550,
              remaining_payments: 3,
              next_payment: '2027-04-18',
              original_amount: 30000,
              annual_rate: 8.9,
              funding_mode: 'inside_dividends',
            };
          plan.director_commitments = [config];
          const allocated = R.forecast(snapshot, plan);
          same(
            allocated.closing,
            baseline.closing,
            'An allocation within dividends added another company payment.',
          );
          same(
            Debt.project(snapshot, plan, allocated).values,
            Debt.project(snapshot, plan, baseline).values,
            'A personal commitment became company borrowing.',
          );
          assert(
            allocated.directorCommitmentsInfo.commitments[0].end === '2027-06-18',
            'The fixed commitment end date is wrong.',
          );
          equal(
            allocated.directorCommitmentsInfo.commitments[0].total,
            1750,
            'The final payment or reference interest was counted twice.',
          );
          config.funding_mode = 'top_up';
          const topup = R.forecast(snapshot, plan),
            i = topup.months.indexOf('2027-04');
          equal(
            topup.forecastValues.get('commitment:director:example')[i],
            -600,
            'An explicit extra dividend was not counted once.',
          );
          same(
            Debt.project(snapshot, plan, topup).values,
            Debt.project(snapshot, plan, baseline).values,
            'An extra dividend created loan principal.',
          );
          return 'Fixed payments stop on time; dividend allocations add no company cash or debt, and explicit top-ups add cash only once.';
        },
      },
      {
        id: 'regression-churn-base',
        title: 'Churn scales with active connections',
        run() {
          const { snapshot, plan } = salesFixture();
          snapshot.plexus.active_connections = 1000;
          plan.sales_model.churn_mode = 'connections';
          plan.sales_model.churn_reference_connections = 1000;
          plan.sales_model.churn_reference_stops = 10;
          const out = R.forecast(snapshot, plan),
            rows = out.productProjection.months.filter((row) => row.effective_churn > 0);
          assert(
            rows.at(-1).effective_churn > rows[2].effective_churn,
            'Churn stayed fixed as active connections grew.',
          );
          assert(
            rows.at(-1).opening_connections > rows[2].opening_connections,
            'The connection base did not grow with installations.',
          );
          return 'Lost recurring income follows the active service base, rather than remaining a fixed pound amount.';
        },
      },
      {
        id: 'regression-stock',
        title: 'ONU replenishment follows prior-month sales once',
        run() {
          const { snapshot, plan } = salesFixture();
          snapshot.nodes.push(
            { id: 'capex', parent: null, kind: 'group' },
            {
              id: 'stock',
              parent: 'capex',
              kind: 'line',
              label: 'ONU stock',
              suggestion: { frequency: 'one_off', base: 1000, sign: -1, anchor: '2026-11-09' },
            },
          );
          snapshot.plexus.months = [{ month: '2026-11', connections: 40 }];
          plan.sales_model.pipeline_mode = 'assumptions';
          plan.stock_models = [
            {
              id: 'example-stock',
              name: 'Stock',
              enabled: true,
              row_id: 'stock',
              unit_cost: 50,
              units_per_connection: 1,
              lag_months: 1,
              first_payment: '2026-12-09',
              included_in_connection_cost: true,
            },
          ];
          const out = R.forecast(snapshot, plan),
            dec = out.months.indexOf('2026-12'),
            jan = out.months.indexOf('2027-01');
          equal(
            out.forecastValues.get('stock')[dec],
            -2000,
            'December stock did not use November installations.',
          );
          equal(
            out.forecastValues.get('stock')[jan],
            -1250,
            'January stock did not use December installations.',
          );
          equal(
            out.forecastValues.get('cogs:product-model:forecast')[dec],
            -5000,
            'Stock was included twice in the connection cost budget.',
          );
          return 'Prior-month physical installations set stock cash; the hardware component is removed from the installation budget once.';
        },
      },
      {
        id: 'regression-borrowing-split',
        title: 'Borrowing splits preserve cash and signed director balances',
        run() {
          const snapshot = {
              as_of: '2026-11-25',
              cash: 1000,
              loans: [{ line_id: 'loan:director', name: 'Director', balance: 100 }],
              nodes: [
                { id: 'financing', parent: null, kind: 'group' },
                { id: 'financing:funding', parent: 'financing', kind: 'group' },
                {
                  id: 'funding',
                  parent: 'financing:funding',
                  kind: 'line',
                  label: 'Director funding',
                  loan_family: 'Director',
                  history: { '2026-11': 1000 },
                  cash_events: [
                    {
                      date: '2026-11-17',
                      amount: 500,
                      source_feed: 'BankTransactions',
                      source_id: 'receipt-a',
                    },
                    {
                      date: '2026-11-18',
                      amount: 500,
                      source_feed: 'BankTransactions',
                      source_id: 'receipt-b',
                    },
                  ],
                },
              ],
            },
            plan = basePlan();
          plan.manuals.push({ id: 'loan:example-second', parent: 'financing', label: 'Second lender' });
          plan.rules['loan:example-second'] = {
            frequency: 'loan',
            anchor: '2026-12-15',
            loan: { balance: 1000, rate: 0, term: 10, payment: 100 },
          };
          plan.borrowing_adjustments = [
            {
              id: 'example-split',
              name: 'Second lender',
              enabled: true,
              source_loan_id: 'loan:director',
              target_loan_id: 'loan:example-second',
              allowed_ledger_ids: [],
              amount: 1000,
              effective_date: '2026-11-17',
              source_transactions: [
                { source: 'BankTransactions', source_id: 'receipt-a', date: '2026-11-17', amount: 500 },
                { source: 'BankTransactions', source_id: 'receipt-b', date: '2026-11-18', amount: 500 },
              ],
            },
          ];
          const before = JSON.stringify(snapshot),
            effective = R.adjustedSnapshot(snapshot, plan),
            out = R.forecast(snapshot, plan);
          equal(
            effective.loans.find((row) => row.line_id === 'loan:director').balance,
            -900,
            'A director debit was clamped or hidden.',
          );
          equal(
            effective.loans.find((row) => row.line_id === 'loan:example-second').balance,
            1000,
            'The separate lender principal was omitted.',
          );
          equal(effective.cash, snapshot.cash, 'The split fabricated another funding advance.');
          same(R.adjustedSnapshot(effective, plan), effective, 'The split was applied twice.');
          same(JSON.stringify(snapshot), before, 'Raw Xero data was changed.');
          equal(
            out.forecastValues.get('financing')[out.months.indexOf('2026-12')],
            -100,
            'The repayment was omitted or duplicated.',
          );
          return 'One funding receipt allocation, separate lender principal, an explicit director debit and no extra bank cash.';
        },
      },
      {
        id: 'regression-payroll-rise',
        title: 'December payroll rises once and departure reductions stay effective',
        run() {
          const snapshot = {
              as_of: '2026-11-26',
              cash: 10000,
              nodes: [
                { id: 'people_tax', parent: null, kind: 'group' },
                ...['salary', 'leaver', 'hmrc', 'pension'].map((id) => ({
                  id,
                  parent: 'people_tax',
                  kind: 'line',
                })),
              ],
            },
            plan = basePlan(),
            rise = (start, basis = 0) => [
              { id: 'payrise', name: 'Staff pay rise', start, percent: 10, basis_adjustment: basis },
            ];
          plan.rules.salary = {
            frequency: 'monthly',
            base: 1000,
            sign: -1,
            anchor: '2026-10-30',
            uplifts: rise('2026-12-01'),
          };
          plan.rules.leaver = {
            frequency: 'monthly',
            base: 2000,
            sign: -1,
            anchor: '2026-10-30',
            end: '2026-12-31',
            uplifts: rise('2026-12-01'),
          };
          plan.rules.hmrc = {
            frequency: 'monthly',
            base: 4568.93,
            sign: -1,
            anchor: '2026-12-23',
            reductions: [
              { start: '2027-02-01', amount: 905.24, note: 'Final employee contributions have cleared' },
            ],
            uplifts: rise('2027-01-01', 361.4),
          };
          plan.rules.pension = {
            frequency: 'monthly',
            base: 946.05,
            sign: -1,
            anchor: '2026-11-04',
            reductions: [
              { start: '2027-02-01', amount: 167.78, note: 'Final pension contributions have cleared' },
            ],
            uplifts: rise('2027-01-01'),
          };
          const out = R.forecast(snapshot, plan),
            at = (month) => out.months.indexOf(month),
            value = (id, month) => out.forecastValues.get(id)[at(month)];
          equal(value('salary', '2026-11'), -1000, 'November salary was changed.');
          equal(value('salary', '2026-12'), -1100, 'December payroll did not rise by 10%.');
          equal(value('salary', '2027-02'), -1100, 'The pay rise compounded instead of applying once.');
          equal(value('leaver', '2027-01'), 0, 'A departed employee remained on payroll.');
          equal(value('hmrc', '2026-12'), -4568.93, 'December tax cash was changed early.');
          equal(
            value('hmrc', '2027-01'),
            -5061.96,
            'The staff tax reserve changed a protected director credit.',
          );
          equal(value('hmrc', '2027-02'), -4066.2, 'The employee departure left a tax tail.');
          equal(
            value('pension', '2027-01'),
            -1040.66,
            'Pension cash did not rise at the following collection.',
          );
          equal(value('pension', '2027-02'), -856.1, 'The final employee pension did not stop.');
          return 'December staff cash rises once; January tax/pensions include the reserve, with departure dates and protected credits retained.';
        },
      },
      {
        id: 'regression-residual-exception',
        title: 'Residual exceptions are reversible and never change cash',
        run() {
          const { snapshot, plan } = financingFixture();
          snapshot.loans.push({ line_id: 'loan:residual', name: 'Residual lender', balance: 125.50 });
          snapshot.nodes.push({
            id: 'loan:residual',
            parent: 'financing',
            kind: 'line',
            label: 'Residual lender',
          });
          const cash = R.forecast(snapshot, plan),
            before = Debt.project(snapshot, plan, cash);
          plan.projection_exceptions = [
            {
              id: 'example-exception',
              name: 'Small residual',
              type: 'loan_residual',
              loan_id: 'loan:residual',
              max_amount: 125.50,
              enabled: true,
            },
          ];
          const activeCash = R.forecast(snapshot, plan),
            active = Debt.project(snapshot, plan, activeCash);
          same(activeCash.closing, cash.closing, 'An exception changed bank cash.');
          equal(
            active.currentBalance,
            before.currentBalance - 125.50,
            'The residual was not excluded exactly once.',
          );
          assert(active.exceptionInfo.active.length === 1, 'The capped residual exception was not applied.');
          plan.projection_exceptions[0].enabled = false;
          equal(
            Debt.project(snapshot, plan, R.forecast(snapshot, plan)).currentBalance,
            before.currentBalance,
            'Disabling did not restore the balance.',
          );
          plan.projection_exceptions[0].enabled = true;
          snapshot.loans.at(-1).balance = 50000;
          const grown = Debt.project(snapshot, plan, R.forecast(snapshot, plan));
          assert(
            grown.exceptionInfo.active.length === 0,
            'A growing loan was hidden by a small residual exception.',
          );
          return 'The capped exception affects projected borrowing only, switches off cleanly and stops applying when the balance grows.';
        },
      },
      {
        id: 'regression-cutoff-history',
        title: 'Temporary budgets stop before their replacement; history explains the change',
        run() {
          const snapshot = {
              as_of: '2026-11-26',
              cash: 1000,
              nodes: [{ id: 'people', parent: null, kind: 'group', label: 'People' }],
            },
            plan = basePlan();
          plan.manuals = [
            { id: 'interim', parent: 'people', label: 'Temporary pay' },
            { id: 'replacement', parent: 'people', label: 'Replacement pay' },
          ];
          plan.rules.interim = {
            frequency: 'monthly',
            base: 100,
            sign: -1,
            anchor: '2026-12-01',
            end: '2027-03-31',
          };
          plan.rules.replacement = { frequency: 'monthly', base: 200, sign: -1, anchor: '2027-04-01' };
          const fixed = R.forecast(snapshot, plan),
            april = fixed.months.indexOf('2027-04');
          equal(fixed.values.get('interim')[april], 0, 'Temporary pay continued after its cutoff.');
          equal(fixed.values.get('people')[april], -200, 'Temporary pay overlapped its replacement.');
          const make = (p, out) => ({
              plan: clone(p),
              summary: { cash: 1000, as_of: snapshot.as_of },
              inputs: { 'rules.json': JSON.stringify(p.rules) },
              sources: { 'rules.js': 'fixture' },
              report: History.report(out, { values: out.months.map(() => 0) }, p),
            }),
            before = make(plan, fixed);
          delete plan.rules.interim.end;
          const ongoing = R.forecast(snapshot, plan),
            after = make(plan, ongoing),
            diff = History.diff(before, after);
          assert(
            diff.contributions.length === 1 && diff.contributions[0].id === 'interim',
            'The history blamed an unchanged or aggregate row.',
          );
          assert(
            diff.changes.some((r) => r.field === 'end' && r.after === undefined),
            'The removed cutoff was not explained.',
          );
          equal(
            diff.point.change,
            diff.contributions[0].change,
            'The row attribution does not explain the cash change.',
          );
          return 'A temporary budget stops before its replacement; saved-output comparison isolates the extra cash and removed stop date.';
        },
      },
      {
        id: 'regression-linked-receipt',
        title: 'An invoice moves from planned receipt to bank cash exactly once',
        run() {
          const snapshot = {
              as_of: '2026-11-26',
              cash: 1000,
              recurring_sales: {
                complete: true,
                templates: [],
                all_open_invoices: [
                  { id: 'invoice', date: '2026-11-24', due: '2026-11-27', amount: 120, recurring: false },
                ],
                outstanding_invoices: [{ id: 'invoice', amount: 120 }],
              },
              nodes: [
                { id: 'sales', parent: null, kind: 'group' },
                { id: 'sales:non_recurring', parent: 'sales', kind: 'group' },
                {
                  id: 'receipt',
                  parent: 'sales:non_recurring',
                  kind: 'line',
                  forecast_source: 'recurring_sales',
                  sales_kind: 'non_recurring',
                  history: {},
                },
              ],
            },
            plan = basePlan();
          plan.cash_timing = { collection_day: 10, notice_days: 5, weekend_roll: true, installation_lag: 0 };
          plan.rules['sales:non_recurring'] = {
            overrides: { '2026-11': { uplift: 120, invoice_id: 'invoice' } },
          };
          const before = R.forecast(snapshot, plan);
          equal(before.closing[0], 1120, 'The outstanding invoice was counted more than once.');
          snapshot.cash += 120;
          snapshot.as_of = '2026-11-27';
          snapshot.nodes[2].history['2026-11'] = 120;
          snapshot.recurring_sales.all_open_invoices = [];
          snapshot.recurring_sales.outstanding_invoices = [];
          same(
            R.forecast(snapshot, plan).closing,
            before.closing,
            'Marking an expected invoice paid changed projected closing cash.',
          );
          return 'Linked invoice allocations replace automatic collections; payment moves the receipt into Xero cash without dropping or duplicating it.';
        },
      },
      {
        id: 'regression-vat',
        title: 'VAT follows sales less eligible supplier VAT',
        run() {
          const snapshot = {
              as_of: '2026-11-25',
              cash: 1000,
              vat: { monthly: {}, input_profiles: {} },
              nodes: [
                { id: 'sales', parent: null, kind: 'group' },
                {
                  id: 'income',
                  parent: 'sales',
                  kind: 'line',
                  suggestion: { frequency: 'monthly', base: 1200, sign: 1, anchor: '2026-12-01' },
                },
                { id: 'cogs', parent: null, kind: 'group' },
                {
                  id: 'cost',
                  parent: 'cogs',
                  kind: 'line',
                  suggestion: { frequency: 'monthly', base: 600, sign: -1, anchor: '2026-12-01' },
                },
                { id: 'tax', parent: null, kind: 'group' },
                { id: 'vat', parent: 'tax', kind: 'line' },
              ],
            },
            plan = basePlan();
          plan.vat_model = {
            enabled: true,
            line_id: 'vat',
            sales_rate: 20,
            supplier_rate: 20,
            frequency: 'monthly',
            lag: 1,
            payment_day: 11,
            quarter_end: 3,
            input_overrides: {},
          };
          const out = R.forecast(snapshot, plan);
          equal(
            out.values.get('vat')[out.months.indexOf('2027-01')],
            -100,
            'Input VAT was omitted or VAT was counted twice.',
          );
          return '£1,200 income less £600 eligible cost produces £100 VAT at the configured payment date.';
        },
      },
    ];
  }
  // Check the calculated model as a whole, including its hierarchy and month-by-month totals.
  function checkForecast(out, currentMonth = out.months[0]) {
    const count = out.months.length,
      children = new Map(),
      roots = [...out.map.values()].filter((node) => !node.parent).map((node) => node.id);
    for (const node of out.map.values()) {
      const list = children.get(node.parent) || [];
      list.push(node.id);
      children.set(node.parent, list);
    }
    for (let i = 0; i < count; i++) {
      equal(
        out.closing[i],
        out.opening[i] + out.net[i] + out.positionAdjustments[i],
        'Closing cash does not reconcile in ' + out.months[i] + '.',
      );
      equal(
        out.net[i],
        roots.reduce((sum, id) => sum + out.values.get(id)[i], 0),
        'Root totals do not reconcile in ' + out.months[i] + '.',
      );
      if (i && out.months[i] > currentMonth)
        equal(
          out.opening[i],
          out.closing[i - 1],
          'Opening cash does not carry forward in ' + out.months[i] + '.',
        );
    }
    for (const [id, values] of out.values) {
      assert(
        values.length === count && values.every(Number.isFinite),
        'A forecast row contains missing or invalid money.',
      );
      for (let i = 0; i < count; i++)
        equal(
          values[i],
          out.actualValues.get(id)[i] + out.forecastValues.get(id)[i],
          'Actual and forecast cash do not add up for ' + id + '.',
        );
      if (out.map.get(id).kind === 'group')
        for (let i = 0; i < count; i++)
          equal(
            values[i],
            (children.get(id) || []).reduce((sum, child) => sum + out.values.get(child)[i], 0),
            'A group differs from its child rows: ' + id + '.',
          );
    }
  }
  // Run independent checks in sequence and record failures or skipped checks without editing the forecast.
  async function run({ read, documentCheck, protectionCheck, viewCheck, onResult = () => {}, signal } = {}) {
    const report = { version: 1, started_at: new Date().toISOString(), results: [] };
    async function check(id, title, fn, ready = true) {
      if (signal?.aborted) throw Error('Checks cancelled.');
      let result = { id, title, status: 'skipped', detail: 'An earlier data check failed.' };
      if (ready)
        try {
          const value = await fn();
          result = {
            id,
            title,
            status: value?.status || 'pass',
            detail: typeof value === 'string' ? value : value?.detail || 'Passed.',
          };
        } catch (error) {
          if (signal?.aborted) throw error;
          result = { id, title, status: 'fail', detail: error.message || 'Check failed.' };
        }
      report.results.push(result);
      onResult({ ...result });
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    let source, plan, plexus, evidence, out, debt, before;
    await check('saved-data', 'Saved Xero, Plexus, rules and evidence load', async () => {
      [source, plan, plexus, evidence] = await Promise.all(
        ['actuals', 'rules', 'plexus', 'loan-evidence'].map(read),
      );
      assert(
        /^20\d{2}-\d{2}-\d{2}$/.test(source.as_of) && Number.isFinite(source.cash) && source.nodes?.length,
        'The saved Xero snapshot is incomplete.',
      );
      assert(
        Number.isInteger(plan.revision) && plan.rules && Array.isArray(evidence.agreements),
        'Saved rules or evidence could not be read.',
      );
      source = clone(source);
      if (plexus?.synced_at) source.plexus = clone(plexus);
      plan = clone(plan);
      before = JSON.stringify({ source, plan, evidence });
      report.revision = plan.revision;
      report.as_of = source.as_of;
      return (
        'Authenticated cached data loaded; no upstream sync requested. Saved plan revision ' +
        plan.revision +
        '.'
      );
    });
    const loaded = !!before;
    await check(
      'forecast-totals',
      'Saved forecast balances from every row to closing cash',
      () => {
        out = R.forecast(source, plan, { start: source.as_of.slice(0, 7), horizon: 60 });
        checkForecast(out, source.as_of.slice(0, 7));
        const future = out.forecastValues;
        equal(
          out.closing[0],
          source.cash +
            [...out.map.values()].filter((n) => !n.parent).reduce((sum, n) => sum + future.get(n.id)[0], 0),
          'Opening cash is not based on Xero.',
        );
        return '60 months checked: child rows, group totals, actual/forecast split and Xero cash carry-forward reconcile.';
      },
      loaded,
    );
    await check(
      'equity-cash',
      'Equity enters bank cash once and stays separate from borrowing',
      () => {
        const e = out.equityInfo,
          info = out.financingModels.find((i) => i.id === e.id);
        equal(info.principal, 0, 'Equity was counted as a loan.');
        equal(info.total_interest, 0, 'Equity accrued loan interest.');
        assert(info.schedule.length === 0, 'Equity acquired a repayment schedule.');
        equal(
          info.total_growth_funded + info.unspent,
          info.config.amount,
          'Growth funding does not reconcile to the raise.',
        );
        for (let i = 0; i < out.months.length; i++) {
          assert(e.unallocated_growth[i] >= 0, 'Unallocated growth budget became negative.');
          equal(e.bank_cash[i], out.closing[i], 'Closing cash differs from bank cash.');
        }
        assert(
          !out.map.has(info.group_id + ':ringfence') && !out.map.has(info.group_id + ':release'),
          'A synthetic allocation altered cash.',
        );
        return 'Equity has no interest, principal or repayment schedule. The raise enters closing cash once; growth allocations do not add another expense or income.';
      },
      !!out?.equityInfo,
    );
    await check(
      'director-pay-lock',
      'Equal director pay and the combined dividend limit reconcile',
      () => {
        const info = out.directorPayInfo;
        assert(info, 'The enabled director plan has no calculation output.');
        const salaries = [...out.values].filter(([id]) => /^manual:director:[^:]+:paye$/.test(id));
        const dividends = [...out.values].filter(([id]) => /^manual:director:[^:]+:dividend$/.test(id));
        for (const [, values] of salaries) same(values, salaries[0][1], 'Director salaries differ.');
        for (const [, values] of dividends) same(values, dividends[0][1], 'Director dividends differ.');
        for (const row of info.rows) {
          assert(row.dividend_each >= 0, 'A dividend is negative.');
          if (row.locked && row.dividend_each > 0) {
            const year = info.years.find((y) => y.year === row.year);
            assert(year.paid <= year.cap + 0.01, 'Projected distributions exceed the combined annual cap.');
          }
          assert(row.gross_each <= row.target_each + 0.01, 'The model exceeds its gross-pay target.');
        }
        const shortfall = info.years.some((y) => y.shortfall > 0.01);
        return shortfall
          ? {
              status: 'review',
              detail:
                'The dividend lock is enforced. Some gross-pay targets cannot be met; Director pay shows the monthly and annual shortfalls.',
            }
          : 'Equal salaries/dividends reconcile to the forecast; the shared annual cap and reserves gate are enforced.';
      },
      !!out && plan?.director_pay?.enabled === true,
    );
    await check(
      'history-and-periods',
      'Historical periods and view lengths agree',
      () => {
        const start = R.monthAdd(source.as_of, -12),
          history = R.forecast(source, plan, { start, horizon: 24 });
        checkForecast(history, source.as_of.slice(0, 7));
        for (const [id, values] of history.forecastValues)
          assert(
            values.every((v, i) => history.months[i] >= source.as_of.slice(0, 7) || v === 0),
            'A forecast was projected into history: ' + id + '.',
          );
        for (const horizon of [12, 24, 48]) {
          const smaller = R.forecast(source, plan, { horizon });
          same(
            smaller.closing,
            out.closing.slice(0, horizon),
            'Changing the period changed shared monthly balances.',
          );
        }
        for (const month of history.months.filter((m) => out.months.includes(m)))
          equal(
            history.closing[history.months.indexOf(month)],
            out.closing[out.months.indexOf(month)],
            'Scrolling back changed a shared monthly balance.',
          );
        return 'Past months stay actual; 12, 24, 48 and 60-month views show the same balances for shared months.';
      },
      !!out,
    );
    await check(
      'saved-loan-models',
      'Enabled loan funding and repayment schedules reconcile',
      () => {
        for (const info of out.financingModels || []) {
          if (!info.effective) continue;
          if (info.config.type === 'sales_advance') {
            const p = info.pipe;
            equal(p.total, p.gross + p.fee, 'Pipe fixed fee is not included once in its repayment cap.');
            equal(p.gross, p.net + p.rollover, 'Pipe net cash and rollover do not reconcile.');
            equal(
              p.total_paid + p.remaining,
              p.total,
              'Pipe payments exceed or fail to reconcile to its cap.',
            );
            equal(
              p.cash.filter((c) => c.kind === 'advance').reduce((s, c) => s + c.amount, 0),
              p.net,
              'Pipe net funding is duplicated.',
            );
            assert(
              p.cash.filter((c) => c.kind === 'repayment').every((c) => c.date >= info.config.drawdown),
              'Pipe collects before funding.',
            );
            for (let i = 0; i < out.months.length; i++) {
              const month = out.months[i],
                payments = p.cash
                  .filter((c) => c.kind === 'repayment' && c.date.slice(0, 7) === month)
                  .reduce((s, c) => s + c.amount, 0);
              equal(
                out.forecastValues.get(info.payment_id)[i],
                payments,
                'Pipe schedule and cashflow differ.',
              );
            }
            if (p.drawdowns) {
              equal(p.drawdowns.reduce((sum, d) => sum + d.fee, 0), p.fee, 'Staged Pipe fees differ from the per-advance fees.');
              for (const draw of p.drawdowns) {
                const payments = p.cash.filter((c) => c.kind === 'repayment' && c.drawdown_id === draw.id);
                assert(payments.every((c) => c.date >= draw.date), 'A staged advance collects before it is funded.');
                equal(payments.reduce((sum, c) => sum - c.amount, 0) + draw.remaining, draw.total, 'A staged advance does not reconcile.');
              }
            }
            if (p.policy) {
              assert(p.coverage.filter((r) => r.month >= p.policy.start && r.month <= p.policy.end).every((r) => r.cash + 0.005 >= p.policy.cash_buffer), 'Automatic Pipe leaves a month below its cash target.');
              assert(p.drawdowns.every((d) => d.net <= p.policy.monthly_offer), 'Automatic Pipe exceeds its monthly offer assumption.');
            }
            if (p.payoff) equal(p.remaining, 0, 'Pipe payoff marker has an outstanding balance.');
            continue;
          }
          if (['revolving', 'overdraft', 'equity'].includes(info.config.type)) continue;
          assert(
            info.schedule.length === info.repayment_months,
            'A loan model has the wrong number of payments.',
          );
          equal(
            info.schedule.reduce((sum, row) => sum + row.principal, 0),
            info.principal,
            'Repayments do not clear funded principal.',
          );
          equal(info.schedule.at(-1).balance, 0, 'A loan model does not clear its final balance.');
          let balance = info.principal;
          for (const row of info.schedule) {
            equal(row.payment, row.principal + row.interest, 'Payment differs from interest plus principal.');
            equal(
              row.balance,
              balance - row.principal,
              'A repayment does not reduce the loan balance correctly.',
            );
            balance = row.balance;
            assert(row.date >= info.config.first_payment, 'A loan starts paying too early.');
          }
          for (let i = 0; i < out.months.length; i++) {
            const due = out.months[i] === info.config.drawdown.slice(0, 7);
            equal(
              out.forecastValues.get(info.drawdown_id)[i],
              due ? info.principal : 0,
              'A model advance was duplicated or misplaced.',
            );
          }
          for (const settlement of info.settlements) {
            assert(
              settlement.amount <= settlement.balance_before + 0.005 && settlement.remaining >= 0,
              'A refinance repaid more than the outstanding balance.',
            );
            equal(
              settlement.amount + settlement.remaining,
              settlement.balance_before,
              'Settlement principal does not reconcile.',
            );
          }
        }
        const assumed = (out.financingModels || []).filter((m) => m.effective && m.pipe?.policy?.repeat_funding_assumed);
        if (assumed.length) return {status: 'review', detail: 'Pipe cash and repayments reconcile; repeated monthly offers are an unconfirmed funding assumption.'};
        const paused = (out.financingModels || []).filter((m) => m.config.enabled && !m.effective);
        if (paused.length)
          return {
            status: 'review',
            detail:
              paused.length + ' enabled offers are paused by their dates or terms. Open Loans to review.',
          };
        return (
          (out.financingModels || []).filter((m) => m.effective).length +
          ' enabled loan models checked, including future settlement caps and final principal.'
        );
      },
      !!out,
    );
    await check(
      'revolving-facilities',
      'Revolving facilities reconcile cash, redraws and maturity',
      () => {
        const { snapshot, plan } = financingFixture(),
          c = {
            id: 'facility-check',
            name: 'Facility check',
            type: 'revolving',
            enabled: true,
            strategy: 'staged',
            amount: 500000,
            rate: 1.1,
            term: 36,
            fees: 10000,
            drawdown: '2026-12-01',
            drawdown_fee: 0,
            drawdown_percent: 0,
            unused_rate: 0,
            transactions: [
              { id: 'a', type: 'drawdown', date: '2026-12-01', amount: 500000 },
              { id: 'b', type: 'repayment', date: '2027-01-01', amount: 50000 },
              { id: 'c', type: 'drawdown', date: '2027-01-01', amount: 50000 },
            ],
          };
        const example = R.forecast(snapshot, { ...plan, financing_models: [c] }, { horizon: 48 })
          .financingModels[0];
        equal(example.total_interest, 198000, 'A redraw changed the interest on an unchanged drawn balance.');
        equal(example.facility.capital_due, 500000, 'The final balloon is incorrect.');
        const annualQuote = R.forecast(
          snapshot,
          { ...plan, financing_models: [{ ...c, rate: 13.2, rate_period: 'annual' }] },
          { horizon: 48 },
        ).financingModels[0];
        same(
          annualQuote.facility.cash,
          example.facility.cash,
          'Changing from 1.1% monthly to 13.2% nominal annual changed the cash payments.',
        );
        const automatic = R.forecast(
          snapshot,
          {
            ...plan,
            financing_models: [
              { ...c, strategy: 'buffer', cash_buffer: 50000, step_amount: 100000, transactions: [] },
            ],
          },
          { horizon: 48 },
        ).financingModels[0].facility;
        for (const t of automatic.generated_transactions)
          equal(t.amount % 100000, 0, 'Cash-buffer movements must use the selected step.');
        for (const row of automatic.schedule)
          if (
            row.month < automatic.maturity.slice(0, 7) &&
            !automatic.policy.issues.some((issue) => issue.month === row.month)
          )
            assert(
              automatic.policy.cash_by_month[row.month] >= 50000,
              'An automatic repayment spent the cash buffer.',
            );
        for (const info of [
          example,
          ...(out.financingModels || []).filter((m) => m.effective && m.config.type === 'revolving'),
        ]) {
          const f = info.facility;
          equal(f.schedule.at(-1).balance, 0, 'The facility does not clear at maturity.');
          equal(
            f.total_drawn,
            f.schedule.reduce((sum, r) => sum + r.principal, 0),
            'Facility capital is not repaid exactly once.',
          );
          let balance = 0;
          for (const row of f.schedule) {
            balance += row.drawdowns - row.principal;
            equal(row.balance, balance, 'Facility credit balance does not reconcile.');
            assert(balance >= 0 && balance <= info.config.amount, 'A facility exceeded its credit limit.');
            equal(
              row.payment,
              row.principal + row.interest + row.fees,
              'Facility payments omit interest or fees.',
            );
          }
          equal(
            f.cash.reduce((sum, t) => sum + t.amount, 0),
            -f.total_cost,
            'Facility cash does not equal its interest plus fees after principal clears.',
          );
        }
        return 'Daily interest, redraw capacity, fee cash and the final balloon reconcile; saved enabled facilities use the same checks.';
      },
      !!out,
    );
    await check(
      'overdraft-usage',
      'Overdraft usage follows bank cash without an advance',
      () => {
        const snapshot = {
            as_of: '2026-12-31',
            cash: -10000,
            loans: [],
            nodes: [{ id: 'financing', kind: 'group', parent: null, label: 'Financing' }],
          },
          c = {
            id: 'overdraft-check',
            name: 'Overdraft check',
            type: 'overdraft',
            enabled: true,
            amount: 100000,
            rate: 14.82,
            rate_period: 'effective_annual',
            term: 12,
            fees: 0,
            drawdown: '2027-01-01',
            review_months: 12,
            renewal_fee: 0,
            excess_rate: 19.5,
            note: 'Regression fixture.',
          },
          example = R.forecast(snapshot, { ...basePlan(), financing_models: [c] });
        assert(!example.map.has('scenario:overdraft-check:advance'), 'The overdraft created a cash advance.');
        for (const info of [
          example.financingModels[0],
          ...(out.financingModels || []).filter((m) => m.effective && m.config.type === 'overdraft'),
        ])
          for (const row of info.overdraft.schedule) {
            equal(row.principal, 0, 'The overdraft created a principal repayment.');
            if (row.month >= info.config.drawdown.slice(0, 7))
              equal(
                row.balance,
                Math.max(0, -row.bank_balance),
                'Overdraft usage differs from the negative bank balance.',
              );
            assert(row.interest >= 0 && row.fees >= 0, 'Overdraft costs became negative.');
          }
        return 'Only usage interest and fees enter cashflow; negative bank cash sets the used balance and excess is flagged.';
      },
      !!out,
    );
    await check(
      'saved-vat',
      'Saved VAT agrees with its cashflow row',
      () => {
        if (!out.vatInfo)
          return {
            status: 'skipped',
            detail: 'The VAT model is not enabled or no VAT snapshot is available.',
          };
        const info = out.vatInfo;
        for (let i = 0; i < out.months.length; i++)
          equal(
            out.forecastValues.get(info.config.line_id)[i],
            -info.details
              .filter((row) => row.due.slice(0, 7) === out.months[i])
              .reduce((sum, row) => sum + row.net, 0),
            'VAT payment differs from its underlying tax periods.',
          );
        return 'Forecast tax periods, supplier VAT deductions and dated cash payments agree.';
      },
      !!out,
    );
    await check(
      'supplier-bills',
      'Supplier bills replace predictions without consuming a charge twice',
      () => {
        if (!out.billsInfo) return { status: 'skipped', detail: 'No supplier-bill snapshot is available.' };
        const info = out.billsInfo;
        for (const slot of info.slots) {
          const removed = info.removals
            .filter((row) => row.line_id === slot.line_id && row.month === slot.month)
            .reduce((sum, row) => sum + row.amount, 0);
          equal(slot.original, slot.remaining + removed, 'A supplier charge was replaced twice.');
          assert(slot.remaining >= 0, 'A bill consumed more than its charge budget.');
        }
        for (const row of info.bills)
          if (row.mode !== 'exclude')
            equal(
              row.payments.reduce((sum, p) => sum + p.amount, 0) + row.outside,
              row.bill.amount,
              'A bill balance is missing or duplicated.',
            );
        for (const [id, node] of out.map)
          if (node.known_bill)
            for (let i = 0; i < out.months.length; i++)
              equal(
                out.forecastValues.get(id)[i],
                -info.payments
                  .filter((payment) => payment.row_id === id && payment.date.slice(0, 7) === out.months[i])
                  .reduce((sum, p) => sum + p.amount, 0),
                'The bill pipeline differs from the forecast.',
              );
        const review = info.bills.filter((row) => row.review).length;
        return review
          ? {
              status: 'review',
              detail:
                'All bill balances and replacement budgets reconcile. ' +
                review +
                ' bills need matching, timing or aged-balance review in Bills & charges.',
            }
          : 'Bill balances, cash dates and replacement budgets reconcile without duplicate charges.';
      },
      !!out,
    );
    await check(
      'debt-and-milestones',
      'Loan balances, graph and milestone dates agree',
      () => {
        debt = Debt.project(source, plan, out, evidence);
        for (let i = 0; i < debt.futureMonths.length; i++) {
          equal(
            debt.futureValues[i],
            debt.loans.reduce((sum, loan) => sum + (loan.future[i] || 0), 0),
            'The total-loans graph differs from individual balances.',
          );
          assert(debt.futureValues[i] >= 0, 'Total borrowing became negative.');
        }
        const summary = Analysis.summarize(out.months, out.closing);
        equal(summary.minimum, Math.min(...out.closing), 'The lowest-cash card is wrong.');
        if (summary.recoveryIndex >= 0)
          assert(out.closing[summary.recoveryIndex] > 0, 'The cash-positive marker is below zero.');
        const events = Events.collect(out, debt, evidence.agreements);
        assert(Array.isArray(events), 'Chart events did not load.');
        for (const event of events) {
          assert(
            out.months[event.index] === event.month && event.date.slice(0, 7) === event.month,
            'An event is plotted in the wrong month.',
          );
          equal(
            event.value,
            (event.series === 'cash' ? out.closing : debt.values)[event.index],
            'An event marker differs from its graph point.',
          );
        }
        assert(
          events.find((event) => event.type === 'lowest_cash')?.index === summary.lowIndex,
          'The lowest-cash marker is in the wrong month.',
        );
        if (summary.recoveryIndex >= 0)
          assert(
            events.find((event) => event.type === 'cash_positive')?.index === summary.recoveryIndex,
            'The cash-positive marker is in the wrong month.',
          );
        return 'Individual balances add to total borrowing; the cash minimum, cash-positive date and graph events agree.';
      },
      !!out,
    );
    await check(
      'loan-terms',
      'Loan information is complete enough to confirm payoff dates',
      () =>
        debt.issues.length
          ? {
              status: 'review',
              detail:
                debt.issues.length +
                ' borrowing items need confirmed terms or matching evidence. See Loans; this is a data gap, not a failed calculation.',
            }
          : 'All projected borrowing has sufficient terms to determine a payoff date.',
      !!debt,
    );
    await check(
      'visible-workspace',
      'The displayed table and graph match the saved forecast',
      () => viewCheck({ source, plan, forecast: out }),
      !!out && !!viewCheck,
    );
    await check(
      'document-access',
      'An original lender document opens and passes its checksum',
      () => documentCheck(evidence),
      loaded && !!documentCheck,
    );
    await check(
      'private-files',
      'Keys, cache files and helper source stay blocked',
      () => protectionCheck(),
      !!protectionCheck,
    );
    for (const test of regressions()) await check(test.id, test.title, test.run);
    await check(
      'read-only',
      'Checks leave the saved plan and source snapshots untouched',
      async () => {
        same(JSON.stringify({ source, plan, evidence }), before, 'A check mutated its input data.');
        const latest = await read('rules');
        if (latest.revision !== plan.revision)
          return {
            status: 'review',
            detail:
              'The saved plan changed in another session during this run. Run checks again against the new revision.',
          };
        same(latest, plan, 'Saved plan content changed without a new revision.');
        return 'Disposable calculations only; saved rules are unchanged and no provider refresh was requested.';
      },
      loaded,
    );
    report.finished_at = new Date().toISOString();
    report.counts = { pass: 0, fail: 0, review: 0, skipped: 0 };
    for (const result of report.results) report.counts[result.status]++;
    report.ok = report.counts.fail === 0;
    return report;
  }
  return { run, regressions, checkForecast };
});
