'use strict';
const assert=require('node:assert/strict'), R=require('../rules.js'), L=require('../ledger.js'), Checks=require('../checks.js');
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
assert.equal(JSON.stringify({source,plan}),before);
for(const test of Checks.regressions())test.run();
console.log('PASS: generic income/expense forecast, dated ledger, immutable input and built-in financial regressions.');
