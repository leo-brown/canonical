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
