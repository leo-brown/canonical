/** Month-end pattern detection must not silently create or remove future costs. */
'use strict';
const assert = require('node:assert/strict'), R = require('../assets/js/forecast/rules.js');
const baseline = {frequency:'review',base:100,sign:-1,anchor:'2026-12-14',growth:0,growth_period:'annual'};
const source = {as_of:'2026-12-31',cash:1000,nodes:[
  {id:'operating',kind:'group',parent:null,label:'Expenses'},
  {id:'cost',kind:'line',parent:'operating',label:'Supplier',history:{},suggestion:baseline},
]};
const plan = {horizon:3,rules:{},groups:[],manuals:[]}, view = {start:'2027-01',horizon:3};
const imported = {...source,as_of:'2027-01-01',nodes:[source.nodes[0],{
  ...source.nodes[1],suggestion:{...baseline,frequency:'monthly',base:200},forecast_baseline:baseline,
}]};
const original = JSON.stringify({source,imported,plan});
const before = R.forecast(source,plan,view), after = R.forecast(imported,plan,view);
assert.deepEqual(after.closing,before.closing);
assert.equal(after.resolved.get('cost').suggestion_changed,true);
const approved = R.forecast(imported,{...plan,rules:{cost:{frequency:'monthly',base:200}}},view);
assert.deepEqual(approved.forecastValues.get('cost'),[-200,-200,-200]);
assert.equal(approved.resolved.get('cost').suggestion_changed,false);
const ceased = {...imported,nodes:[imported.nodes[0],{
  ...imported.nodes[1],forecast_baseline:{...baseline,frequency:'monthly'},suggestion:baseline,
}]};
assert.deepEqual(R.forecast(ceased,plan,view).forecastValues.get('cost'),[-100,-100,-100]);
const changedAmount = {...imported,nodes:[imported.nodes[0],{
  ...imported.nodes[1],forecast_baseline:{...baseline,frequency:'monthly'},
}]};
assert.deepEqual(R.forecast(changedAmount,plan,view).forecastValues.get('cost'),[-100,-100,-100]);
assert.equal(JSON.stringify({source,imported,plan}),original);
console.log('PASS: month rollover preserves expense baselines; revised patterns need an explicit saved rule.');

// Raising a repeating invoice replaces the template prediction for that month;
// the next scheduled template and actual receivable must not add a second sale.
const Receipts = require('../assets/js/sales/sales-receipts.js');
const template = {id:'template',amount:1000,period:1,unit:'MONTHLY',start:'2026-01-01',
  next:'2027-01-01',due_days:5,due_type:'DAYSAFTERINVOICEDATE',customer:'Customer'};
const receiptPlan = {rules:{},manuals:[],groups:[],cash_timing:{
  collection_day:10,notice_days:5,weekend_roll:true,installation_lag:0,
}};
const unissued = {as_of:'2026-12-31',nodes:[],recurring_sales:{
  complete:true,templates:[template],all_open_invoices:[],open_invoices:[],
}};
const issued = {...unissued,as_of:'2027-01-01',recurring_sales:{
  ...unissued.recurring_sales,templates:[{...template,next:'2027-02-01'}],
  all_open_invoices:[{id:'invoice',date:'2027-01-01',due:'2027-01-06',amount:1000,recurring:true}],
}};
const months = ['2027-01','2027-02'];
assert.deepEqual(Receipts.monthlyIncome(unissued,receiptPlan,months).recurring,[100000,100000]);
assert.deepEqual(Receipts.monthlyIncome(issued,receiptPlan,months).recurring,[100000,100000]);
const staleTemplate = {...issued,recurring_sales:{...issued.recurring_sales,templates:[template]}};
assert.deepEqual(Receipts.monthlyIncome(staleTemplate,receiptPlan,months).recurring,[100000,100000]);
console.log('PASS: newly issued recurring invoices replace predictions once, including a stale next-template date.');
