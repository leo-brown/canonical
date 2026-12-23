/** Synthetic personal account balances, combined coverage and business compatibility. */
'use strict';
const assert = require('node:assert/strict');
const balances = require('../assets/js/accounts/account-balances.js');
const actuals = {
  provider: 'monzo', workspace_preset: 'personal', as_of: '2025-03-20',
  months: ['2025-02', '2025-03'], monzo_history_from: '2025-02-01', primary_bank_id: 'joint', cash: 400,
  cash_accounts: [
    { id: 'joint', name: 'Joint', balance: 150, current: true },
    { id: 'personal', name: 'Personal', balance: 250, current: true },
  ],
  account_cash_history: {
    joint: { from: '2025-01-01', months: { '2025-01': { opening: 80, closing: 100 }, '2025-02': { opening: 100, closing: 125 } } },
    personal: { from: '2025-02-01', months: { '2025-02': { opening: 200, closing: 225 } } },
  },
};
const model = { months: ['2025-01','2025-02','2025-03','2025-04'], closing: [0,350,450,600] };
assert.equal(balances.firstMonth(actuals),'2025-01');
const rows=balances.closingRows(actuals,model);
assert.deepEqual(rows.map(row=>row.name),['Joint','Personal','Total closing cash']);
assert.deepEqual(rows[0].values,[100,125,200,350]);
assert.deepEqual(rows[1].values,[null,225,250,250]);
assert.deepEqual(rows[2].values,[null,350,450,600]);
for(let i=1;i<model.months.length;i++) assert.equal(rows[0].values[i]+rows[1].values[i],rows[2].values[i]);
const complete={...actuals,monzo_history_from:'2025-01-01',account_cash_history:{
  ...actuals.account_cash_history,
  personal:{...actuals.account_cash_history.personal,zero_before_opening:true},
}};
const completeRows=balances.closingRows(complete,{...model,closing:[100,350,450,600]});
assert.deepEqual(completeRows[1].values,[0,225,250,250]);
for(let i=0;i<model.months.length;i++) assert.equal(completeRows[0].values[i]+completeRows[1].values[i],completeRows[2].values[i]);
const work={...actuals,workspace_preset:'work'};
assert.deepEqual(balances.closingRows(work,model),[{id:'total',name:'Closing cash',values:model.closing}]);
const single={...actuals,cash_accounts:[actuals.cash_accounts[0]],cash:150};
assert.deepEqual(balances.closingRows(single,model).map(row=>row.name),['Joint']);
const protectedCash={...actuals,reserved_cash:[{id:'pot_a',label:'Reserve',balance:75,since:'2025-02-10',history:{'2025-02':100}},{id:'pot_b',label:'Other reserve',balance:25,since:'2025-03-01',history:{}}]};
assert.deepEqual(balances.reserved(protectedCash,model),[0,100,100,100]);
assert.deepEqual(balances.available(protectedCash,model),[null,250,350,500]);
assert.deepEqual(balances.closingRows(protectedCash,model).map(row=>row.name),['Joint','Personal','Total closing cash','Reserved cash (included in total)','Available household cash']);
assert.deepEqual(balances.closingRows(protectedCash,model)[2].values,rows[2].values);
console.log('PASS: personal account balances, missing history, primary-account allocation and business compatibility.');
