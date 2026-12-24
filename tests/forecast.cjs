/** Run the forecast invariants using standalone synthetic scenarios. */
'use strict';
const assert=require('node:assert/strict'), R=require('../assets/js/forecast/rules.js'), L=require('../assets/js/accounts/ledger.js'), Checks=require('../assets/js/workspace/checks.js');
const source={as_of:'2025-01-20',cash:1000,nodes:[
 {id:'income',label:'Income',kind:'group',parent:null},
 {id:'salary',label:'Pay',kind:'line',parent:'income',history:{}},
 {id:'expenses',label:'Expenses',kind:'group',parent:null},
 {id:'rent',label:'Rent',kind:'line',parent:'expenses',history:{}},
]};
const plan={horizon:12,rules:{salary:{frequency:'monthly',base:2000,sign:1,anchor:'2025-02-01'},rent:{frequency:'monthly',base:500,sign:-1,anchor:'2025-02-05'}},manuals:[],groups:[]};
const before=JSON.stringify({source,plan}), f=R.forecast(source,plan);
assert.equal(f.closing[0],1000);assert.equal(f.closing[1],2500);assert.equal(f.closing.at(-1),17500);
const rows=L.forecast(source,plan,f,[{id:'cash',name:'Cash',current:true,balance:1000}]);
assert.equal(rows.filter(r=>r.date.startsWith('2025-02')).reduce((n,r)=>n+r.amount,0),1500);
const ledgerData={bank:'all',accounts:[{id:'cash',name:'Cash',current:true,balance:1000}],opening:900,from:'2025-01-01',range_income:150,range_paid:50,range_total:100,transactions:[{id:'payment',date:'2025-01-06',amount:-50,description:'Groceries',running_balance:1000}],filtered:true};
const filtered=L.statement(source,plan,f,ledgerData,{includeActual:true});
assert.deepEqual(filtered.rows.map(row=>[row.id,row.balance]),[['payment',1000]]);
assert.equal(filtered.projectedClosing,f.closing.at(-1));
const completeHistory=L.statement(source,plan,f,{...ledgerData,from:'2018-05-06'},{allHistory:true});
assert.equal(completeHistory.from,'2018-05-06');
assert.equal(completeHistory.last,source.as_of);
assert.equal(completeHistory.projectedClosing,1000);
assert.deepEqual(completeHistory.rows.map(row=>row.id),['payment']);
assert.equal(JSON.stringify({source,plan}),before);
for(const test of Checks.regressions())test.run();
const review = require('../assets/js/business/cost-review.js').summary;
const mixedReview = review([
  { amount: 120, target: 0, interval_months: 12 },
  { kind: 'income', amount: 800, target: 950, interval_months: 3 },
]);
assert.equal(mixedReview.savingMonthly, 10);
assert.equal(mixedReview.incomeMonthly, 50);
assert.equal(mixedReview.totalAnnual, 720);
assert.throws(() => review([{ amount: 10, target: 11, interval_months: 1 }]));
assert.throws(() => review([{ kind: 'income', amount: 11, target: 10, interval_months: 1 }]));
const configuredBanks = [{id:'dd',name:'Collections',current:true},{id:'main',name:'Current',current:true}];
const configuredSnapshot = {direct_debit_settlements:{bank_id:'dd'}};
assert.equal(L.directDebitAccount(configuredSnapshot, configuredBanks).id,'dd');
assert.equal(L.primaryBank(configuredSnapshot, configuredBanks).id,'main');
const externalBilling = {as_of:'2026-12-23',recurring_sales:{templates:[],external_billing:{run_rate:120}}};
assert.equal(R.recurringRunRate(externalBilling),120);
const SalesReceipts=require('../assets/js/sales/sales-receipts.js');
const delayedInvoice={as_of:'2026-12-23',nodes:[],recurring_sales:{
  templates:[],external_billing:{run_rate:120,customers:[{contact_id:'c',amount:120,payment_days:45}]},
  open_invoices:[{id:'inv',contact_id:'c',date:'2026-11-30',due:'2027-01-14',amount:100,recurring:true}]
}};
const income=SalesReceipts.monthlyIncome(delayedInvoice,{rules:{}},['2026-12','2027-01','2027-02']);
assert.deepEqual(income.recurring,[0,10000,12000]);
const externalPaidByBank={...delayedInvoice,cash:1000,primary_bank_id:'main',
  cash_accounts:[{id:'main',name:'Current',balance:1000,current:true},{id:'dd',name:'Collections',balance:0,current:true}],
  direct_debit_settlements:{as_of:'2026-12-23',bank_id:'dd',balance:0,charges:[]},
  nodes:[{id:'sales',label:'Revenue',kind:'group',parent:null},
    {id:'sales:recurring',label:'Recurring income',kind:'group',parent:'sales'},
    {id:'sales:recurring:cash',label:'Recurring receipts',kind:'line',parent:'sales:recurring',history:{},sales_kind:'recurring',forecast_source:'recurring_sales'}],
  recurring_sales:{...delayedInvoice.recurring_sales,external_billing:{run_rate:220,customers:[
    {contact_id:'c',customer:'Direct customer',amount:120,payment_days:45,billing_day:31,payment_bank_id:'main',payment_day:14},
    {contact_id:'d',customer:'Direct debit customer',amount:100,payment_bank_id:'dd',payment_day:7}
  ]}}
};
const externalPlan={horizon:12,rules:{},manuals:[],groups:[]};
const externalForecast=R.forecast(externalPaidByBank,externalPlan);
const externalLedger=L.forecast(externalPaidByBank,externalPlan,externalForecast,externalPaidByBank.cash_accounts);
const januaryReceipts=externalLedger.filter(r=>r.date.startsWith('2027-01')&&r.amount>0&&!r.internal_transfer);
assert.deepEqual(januaryReceipts.map(r=>[r.date,r.bank_id,r.amount]).sort(),[['2027-01-07','dd',100],['2027-01-14','main',100]]);
assert.deepEqual(externalLedger.filter(r=>r.date.startsWith('2027-01')&&r.internal_transfer&&r.amount>0).map(r=>[r.date,r.bank_id,r.amount]),[['2027-01-11','main',100]]);



console.log('PASS: generic income/expense forecast, dated ledger, immutable input and built-in financial regressions.');

// Tracked mortgage terms use lender instalments for principal, external funding for bank cash.
const mortgageSchedule=R.loanSchedule({frequency:'loan',anchor:'2027-01-01',loan:{balance:284865,rate:5.5,term:240,payment:2028,funding_extra:22,rate_until:'2027-03-31',follow_on_rate:8.24}},['2027-01','2027-02','2027-03','2027-04'],'2026-12-22',{});
assert.equal(mortgageSchedule.schedule[0].payment,2028);
assert.equal(mortgageSchedule.schedule[0].cash_payment,2050);
assert.equal(mortgageSchedule.values[0],-205000);
assert.equal(mortgageSchedule.schedule[3].rate,8.24);
assert.ok(mortgageSchedule.schedule[3].payment>2028);
assert.equal(Math.round((mortgageSchedule.schedule[3].cash_payment-mortgageSchedule.schedule[3].payment)*100),2200);

const openEnded=R.loanSchedule({frequency:'loan',anchor:'2027-01-17',loan:{balance:160000,rate:1.34,term:2,payment:178.67,repayment_style:'interest_only',open_ended:true}},['2027-01','2027-02'],'2026-12-22',{});
assert.deepEqual(openEnded.values,[-17867,-17867]);
assert.equal(openEnded.schedule[1].balance,160000);
const Analysis=require('../assets/js/analysis/analysis.js');
const financingHistory={months:['2025-01','2025-02'],map:new Map([['financing',{id:'financing',kind:'group'}],['payment',{id:'payment',parent:'financing',kind:'line',cash_events:[{date:'2025-01-01',amount:-100},{date:'2025-02-01',amount:-150}]}]]),actualValues:new Map([['payment',[-100,-150]]]),forecastValues:new Map([['payment',[0,0]]])};
assert.deepEqual(Analysis.financingPayments(financingHistory).values,[100,150]);

const expenseModel={...financingHistory,values:new Map([
  ['cogs',[-50,-40]], ['operating',[-200,10]], ['people_tax',[-25,0]], ['capex',[-100,-75]],
  ['sales',[2000,3000]], ['financing',[900,-150]], ['other',[-5000,-4000]],
])};
assert.deepEqual(Analysis.expenditure(expenseModel),[475,255]);
assert.deepEqual(Analysis.expenditure(expenseModel,[null,150]),[null,255]);

const matchedLoan={as_of:'2026-12-22',cash:1000,nodes:[
  {id:'financing',kind:'group',parent:null,label:'Financing'},
  {id:'loan:lender',kind:'line',parent:'financing',label:'Lender',history:{'2026-12':-100},
    cash_events:[{date:'2026-12-15',amount:-100}],suggestion:{frequency:'loan',base:100,sign:-1,anchor:'2027-01-15',loan:{balance:150,rate:0,term:2,payment:100}}},
  {id:'linked-receipt',kind:'line',parent:'financing',label:'Company reimbursement',history:{'2026-12':60},
    reimbursement_of:'loan:lender',suggestion:{frequency:'monthly',base:100,sign:1,anchor:'2027-01-15'}},
]};
const matching=R.forecast(matchedLoan,{horizon:4,rules:{},manuals:[],groups:[]});
assert.deepEqual(matching.forecastValues.get('loan:lender'),[0,-100,-50,0]);
assert.deepEqual(matching.forecastValues.get('linked-receipt'),[40,100,50,0]);
assert.deepEqual(matching.values.get('financing'),[0,0,0,0]);
assert.deepEqual(Analysis.financingPayments(matching).values,[100,100,50,0]);
assert.deepEqual(Analysis.financingPayments(matching).netValues,[0,0,0,0]);
assert.deepEqual(Analysis.expenditure(matching),[0,0,0,0]);

const returnedLoan={as_of:'2026-12-22',cash:10000,nodes:[
  {id:'financing',kind:'group',parent:null,label:'Financing'},
  {id:'monzo:mortgage:example',kind:'line',parent:'financing',label:'Mortgage',history:{},cash_events:[
    {date:'2026-12-01',amount:-2050},{date:'2026-12-01',amount:2050,returned_payment:true}],
    suggestion:{frequency:'loan',base:2050,sign:-1,anchor:'2026-12-01',loan:{balance:12000,rate:0,term:6,payment:2028,funding_extra:22}}},
]};
const returned=R.forecast(returnedLoan,{horizon:4,rules:{},manuals:[],groups:[]});
assert.equal(returned.actualValues.get('financing')[0],0);
assert.equal(returned.forecastValues.get('financing')[0],-2050);
assert.equal(Analysis.financingPayments(returned).netValues[0],2050);

// A recorded transfer may fund a different lender instalment. Estimate the
// historical split from the latest balance and leave a fully returned payment at zero.
const LoanDetails = require('../assets/js/financing/loan-details.js');
const mortgageHistory = [
  { date: '2025-03-01', amount: -1520 },
  { date: '2025-03-01', amount: 1520 },
  { date: '2025-02-01', amount: -1520 },
  { date: '2025-01-01', amount: -1520 },
];
const recentPayments = LoanDetails.recentMortgageRepayments({
  balance: 100000,
  mortgage: { rate: 6, payment: 1500, funding_account: true },
}, mortgageHistory, { rate: 6, payment: 1500 });
assert.deepEqual(recentPayments.map(({payment, interest, principal, closing, cash, returned}) =>
  [payment, interest, principal, closing, cash, returned]), [
  [1500, 509.93, 990.07, 100995.02, 1520, false],
  [1500, 504.98, 995.02, 100000, 1520, false],
  [0, 0, 0, 100000, 0, true],
]);
const interestOnlyHistory = LoanDetails.recentMortgageRepayments({
  balance: 40000,
  mortgage: {rate: 3, payment: 100, repayment_style: 'interest_only'},
}, [{date: '2025-05-01', amount: -100}], {rate: 3, payment: 100});
assert.deepEqual(interestOnlyHistory.map(({interest, principal, closing}) => [interest, principal, closing]), [[100, 0, 40000]]);

// Actual lender evidence can identify a payment made outside the funding account,
// including the exact interest for an annual statement month.
const lenderEvidence = LoanDetails.recentMortgageRepayments({
  balance: 99000,
  mortgage: {rate: 6, payment: 1500, funding_account: true, lender_history: [
    {date: '2025-02-08', payment: 1500, interest: 500, closing: 100000, source: 'Lender statement'},
    {date: '2025-03-23', payment: 1500, source: 'Reported external payment'},
  ]},
}, mortgageHistory, {rate: 6, payment: 1500});
assert.equal(lenderEvidence[1].interest,500);
assert.equal(lenderEvidence[1].estimated,false);
assert.equal(lenderEvidence[2].cash,0);
assert.equal(lenderEvidence[2].payment,1500);
assert.equal(lenderEvidence[2].returned,false);

// A provisional renewal spans its announced fixed-rate period, then reverts to the contractual follow-on.
const renewalMonths = Array.from({length:28},(_,i)=>R.monthAdd('2027-01',i));
const renewalSchedule = R.loanSchedule({frequency:'loan',anchor:'2027-01-01',loan:{
  balance:120000,rate:4.5,term:240,payment:800,funding_extra:10,rate_until:'2027-03-31',follow_on_rate:7,
  planned_renewal:{rate:5,starts_on:'2027-04-01',ends_on:'2029-02-28'},
}},renewalMonths,'2026-12-23',{});
assert.equal(renewalSchedule.schedule[2].rate,4.5);
assert.equal(renewalSchedule.schedule[3].rate,5);
assert.equal(renewalSchedule.schedule[25].rate,5);
assert.equal(renewalSchedule.schedule[26].rate,7);
assert.equal(Math.round((renewalSchedule.schedule[3].cash_payment-renewalSchedule.schedule[3].payment)*100),1000);

// A small rounding remainder belongs in the last contractual instalment.
const roundedInstalment = R.loanSchedule({frequency:'loan',anchor:'2027-01-03',loan:{balance:100.03,rate:0,term:4,payment:25}},['2027-01','2027-02','2027-03','2027-04','2027-05'],'2026-12-23',{});
assert.deepEqual(roundedInstalment.values,[-2500,-2500,-2500,-2503,0]);
