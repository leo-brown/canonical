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
console.log('PASS: generic income/expense forecast, dated ledger, immutable input and built-in financial regressions.');
