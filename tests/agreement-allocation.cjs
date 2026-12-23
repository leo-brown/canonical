/** Regression checks for cash allocation from documented agreements. */
'use strict';
const assert = require('node:assert/strict'), R = require('../assets/js/forecast/rules.js');
const source = {as_of:'2025-02-20', cash:100, nodes:[
 {id:'financing',label:'Financing',kind:'group',parent:null},
 {id:'pooled',label:'Finance',kind:'line',loan_family:'Example',parent:'financing',history:{'2025-01':-50},cash_events:[{source_id:'payment1',source_feed:'Payments',date:'2025-01-10',amount:-50}]},
]};
const plan = {rules:{'agreement-1':{frequency:'monthly',base:50,sign:-1,anchor:'2025-01-10'}},groups:[],manuals:[{id:'agreement-1',parent:'financing',label:'Documented agreement'}]};
assert.equal(R.hierarchy(source,plan).get('pooled').history['2025-01'],-50);
const mapped = {...source,agreement_history_allocations:[{source_id:'pooled',loan_family:'Example',target_prefix:'agreement-'}]};
const before=JSON.stringify({mapped,plan}), map=R.hierarchy(mapped,plan);
assert.equal(map.get('agreement-1').history['2025-01'],-50);
assert.equal(map.get('pooled').history['2025-01'],undefined);
assert.equal(JSON.stringify({mapped,plan}),before);
console.log('PASS: private documented-agreement allocation preserves recorded cash and input state.');

// Confirmed early pay fulfils the month budget without changing the bank
// balance, unrelated DLA repayments, or next month's forecast.
const earlyPay = {
  as_of: '2025-02-20', cash: 10000,
  nodes: [
    {id:'financing', label:'Financing', kind:'group', parent:null},
    {id:'director-account', label:'Director account', kind:'line', parent:'financing',
      history:{'2025-02':-3600}, cash_events:[
        {source_feed:'BankTransactions', source_id:'early-pay', date:'2025-02-18', amount:-3000},
        {source_feed:'BankTransactions', source_id:'personal-repayment', date:'2025-02-15', amount:-600},
      ]},
  ],
};
const payPlan = {
  horizon:2, groups:[], manuals:[{id:'director-pay', parent:'financing', label:'Director pay'}],
  rules:{'director-pay':{frequency:'monthly', base:3000, sign:-1, anchor:'2025-02-28',
    overrides:{'2025-02':{amount:-3000}}}},
};
const confirmed = {...earlyPay, agreement_history_allocations:[{
  source_id:'director-account', target_id:'director-pay', event_ids:['early-pay'],
}]};
const original = JSON.stringify({confirmed,payPlan});
const unmatched = R.forecast(earlyPay,payPlan), paid = R.forecast(confirmed,payPlan);
assert.deepEqual(paid.forecastValues.get('director-pay'),[0,-3000]);
assert.equal(paid.actualValues.get('director-pay')[0],-3000);
assert.equal(paid.actualValues.get('director-account')[0],-600);
assert.equal(paid.closing[0],10000);
assert.equal(paid.closing[0]-unmatched.closing[0],3000);
assert.equal(paid.actualValues.get('financing')[0],unmatched.actualValues.get('financing')[0]);
assert.equal(paid.net[0]-unmatched.net[0],3000);
assert.equal(JSON.stringify({confirmed,payPlan}),original);
const partial = R.forecast(confirmed, {...payPlan, rules:{'director-pay':{
  ...payPlan.rules['director-pay'], overrides:{'2025-02':{amount:-4000}},
}}});
assert.equal(partial.forecastValues.get('director-pay')[0],-1000);
for (const unsafe of [
  {...confirmed, agreement_history_allocations:[{source_id:'director-account',target_id:'director-pay'}]},
  {...confirmed, agreement_history_allocations:[{source_id:'director-account',target_id:'director-pay',event_ids:['unknown']}]},
  {...confirmed, nodes:confirmed.nodes.map(n=>n.id==='director-account'?{...n,history:{'2025-02':-9999}}:n)},
  {...confirmed, nodes:[...confirmed.nodes,{id:'duplicate',label:'Duplicate',kind:'line',parent:'financing',
    history:{'2025-02':-3000},cash_events:[confirmed.nodes[1].cash_events[0]]}]},
]) assert.equal(R.forecast(unsafe,payPlan).forecastValues.get('director-pay')[0],-3000);
console.log('PASS: confirmed early pay is counted once; partial pay, unrelated cash and ambiguous evidence remain safe.');
