/** Exercise chart data, persisted line selection and temporary visibility with synthetic inputs. */
'use strict';
const assert = require('node:assert/strict');
const Series = require('../assets/js/analysis/analysis-series.js');
const actuals = {
  provider:'monzo', workspace_preset:'personal', as_of:'2025-03-20',
  months:['2025-02','2025-03'], monzo_history_from:'2025-02-01', cash:400, primary_bank_id:'joint',
  cash_accounts:[{id:'joint',name:'Joint',balance:150,current:true},{id:'personal',name:'Personal',balance:250,current:true}],
  account_cash_history:{joint:{from:'2025-02-01',months:{'2025-02':{closing:125}}},personal:{from:'2025-02-01',months:{'2025-02':{closing:225}}}},
  reserved_cash:[{id:'reserve',label:'Example reserve',balance:100,since:'2025-02-01',history:{'2025-02':80}}],
};
const map = new Map([
  ['sales',{id:'sales',kind:'group',parent:null,label:'Income'}],
  ['cogs',{id:'cogs',kind:'group',parent:null,label:'Everyday'}],
  ['monzo:category:eating_out',{id:'monzo:category:eating_out',kind:'group',parent:'cogs',label:'Eating out'}],
  ['restaurant',{id:'restaurant',kind:'line',parent:'monzo:category:eating_out',label:'Restaurant'}],
]);
const model = {months:['2025-02','2025-03','2025-04'],closing:[350,450,550],map,
  values:new Map([['sales',[800,800,800]],['cogs',[-10,-20,-30]],['restaurant',[-10,-20,-30]]])};
const debt = {values:[1000,950,900]};
const chart = Series.build(actuals,model,debt);
const series = id => chart.all.find(line => line.id === id);
assert.equal(series('cash').label,'Cash');
assert.deepEqual(series('cash').values,[270,350,450]);
assert.equal(series('cash-reserve').label,'Reserves');
assert.deepEqual(series('cash-reserve').values,[80,100,100]);
assert.deepEqual(series('cash-total').values,[350,450,550]);
assert.deepEqual(series('spend-daily').values,[10,20,30]);
assert.equal(series('spend-insurance').label,'Insurance');
assert.equal(series('spend-utilities').color,'#00869c');
assert.equal(series('spend-mortgages').label,'Mortgages');
assert.equal(series('spend-financing').label,'Financing');
assert.equal(series('spend-tax').label,'Tax');
assert.deepEqual(series(Series.categoryId('monzo:category:eating_out')).values,[10,20,30]);
assert.equal(chart.accountLines.length,2);
assert.equal(new Set(chart.all.map(line=>line.id)).size,chart.all.length);
const business=Series.build({...actuals,provider:'xero',workspace_preset:'work',reserved_cash:[]},model,debt);
assert.equal(business.personal,false);
assert.equal(business.groups.length,0);
assert.equal(business.accountLines.length,0);
assert.equal(business.balances.find(line=>line.id==='cash').label,'Closing cash');

const financeMap = new Map([...map,
  ['financing',{id:'financing',kind:'group',parent:null,label:'Financing'}],
  ['monzo:category:mortgages',{id:'monzo:category:mortgages',kind:'group',parent:'financing',label:'Mortgages'}],
  ['monzo:category:financing',{id:'monzo:category:financing',kind:'group',parent:'financing',label:'Financing'}],
  ['mortgage',{id:'mortgage',kind:'line',parent:'monzo:category:mortgages',label:'Mortgage'}],
  ['loan',{id:'loan',kind:'line',parent:'monzo:category:financing',label:'Personal loan'}],
  ['receipt',{id:'receipt',kind:'line',parent:'monzo:category:financing',label:'Loan reimbursement',reimbursement_of:'loan'}],
]);
const loanForecast = new Map([['mortgage',[-100,-150,-200]],['loan',[-50,-60,-70]],['receipt',[25,30,35]]]);
const financeChart = Series.build(actuals,{...model,map:financeMap,forecastValues:loanForecast,values:new Map([...model.values,...loanForecast])},debt);
assert.deepEqual(financeChart.all.find(line=>line.id==='spend-mortgages').values,[100,150,200]);
assert.deepEqual(financeChart.all.find(line=>line.id==='spend-financing').values,[25,30,35]);
assert.deepEqual(financeChart.all.find(line=>line.id==='payments').values,[125,180,235]);

const memory=new Map([['canonical.analysis.hidden-series.v1',JSON.stringify(['cash','financing'])]]);
const storage={getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,value),removeItem:key=>memory.delete(key)};
let visibility=Series.visibility(storage);
visibility.initialise({personal:true,hasReserves:true});
assert.ok(visibility.visible('cash'));
assert.ok(!visibility.visible('cash-total'));
assert.ok(!visibility.visible('cash-reserve'));
assert.ok(!visibility.visible('financing'));
assert.ok(visibility.visible(Series.categoryId('monzo:category:eating_out')));
visibility.toggleSelection('cash-reserve');
assert.ok(visibility.visible('cash-reserve'));
const eatingOut = Series.categoryId('monzo:category:eating_out');
const rawFlows = [{id:eatingOut, values:[null,100,300,200,500,null,900,300]}, {id:'cash', values:[10,20,30,40,50,60,70,80]}];
const smoothed = Series.smoothFlows(rawFlows, chart.balanceLineIds);
assert.deepEqual(smoothed[0].values,[null,100,200,200,333.33,null,900,600]);
assert.deepEqual(smoothed[0].rawValues,rawFlows[0].values);
assert.equal(rawFlows[0].values[4],500);
assert.equal(smoothed[1],rawFlows[1]);
const lineIds=chart.all.map(line=>line.id);
visibility.toggleSmoothing(eatingOut);
assert.ok(visibility.isSmoothed(eatingOut));
assert.ok(!visibility.isSmoothed('revenue'));
assert.equal(visibility.smoothingState(lineIds).pressed,'mixed');
visibility.toggleSmoothing('cash');
assert.ok(!visibility.isSmoothed('cash'));
let smoothingReload=Series.visibility(storage);
smoothingReload.initialise({personal:true,hasReserves:true,lineIds});
assert.ok(smoothingReload.isSmoothed(eatingOut));
const independentlySmoothed=Series.smoothFlows([...rawFlows,{id:'revenue',values:[10,30]}],chart.balanceLineIds,smoothingReload.isSmoothed);
assert.deepEqual(independentlySmoothed[0].values,smoothed[0].values);
assert.deepEqual(independentlySmoothed[2].values,[10,30]);
smoothingReload.toggleAllSmoothing(lineIds);
assert.equal(smoothingReload.smoothingState(lineIds).pressed,'true');
smoothingReload.toggleAllSmoothing(lineIds);
assert.equal(smoothingReload.smoothingState(lineIds).pressed,'false');
visibility.toggleSmoothing(eatingOut);
for (const id of ['cash-reserve', eatingOut]) {
  visibility.toggleVisibility(id);
  assert.ok(visibility.selected(id));
  assert.ok(!visibility.visible(id));
}
visibility=Series.visibility(storage);
visibility.initialise({personal:true,hasReserves:true});
for (const id of ['cash-reserve', eatingOut]) {
  assert.ok(visibility.selected(id));
  assert.ok(!visibility.visible(id));
  visibility.toggleSelection(id);
  assert.ok(!visibility.selected(id));
  visibility.toggleSelection(id);
  assert.ok(visibility.visible(id));
}
visibility.toggleVisibility('bank-personal');
const beforeFocus=chart.balanceLineIds.filter(visibility.visible);
visibility.toggleFocus(chart.balanceLineIds);
assert.ok(visibility.focused(chart.balanceLineIds));
assert.ok(visibility.selected('cash'));
// A page reload retains both the focused view and the prior balance selection.
visibility=Series.visibility(storage);
visibility.initialise({personal:true,hasReserves:true});
assert.ok(visibility.focused(chart.balanceLineIds));
visibility.toggleFocus(chart.balanceLineIds);
assert.deepEqual(chart.balanceLineIds.filter(visibility.visible),beforeFocus);
assert.ok(!visibility.visible('cash-total'));
assert.ok(visibility.visible('cash-reserve'));
assert.ok(!visibility.visible('financing'));
assert.ok(visibility.selected('bank-personal'));
assert.ok(!visibility.visible('bank-personal'));

// A saved focus from the previous version restores its selected chips without showing them.
memory.delete('canonical.analysis.muted-series.v1');
memory.set('canonical.analysis.hidden-series.v2', JSON.stringify(['cash','cash-reserve','cash-total','financing','bank-joint','bank-personal']));
memory.set('canonical.analysis.balance-focus.v1', JSON.stringify(['cash','cash-reserve','bank-joint']));
visibility=Series.visibility(storage);
visibility.initialise({personal:true,hasReserves:true});
assert.ok(visibility.focused(chart.balanceLineIds));
assert.ok(visibility.selected('cash'));
assert.ok(!visibility.selected('cash-total'));
visibility.toggleSelection('cash-reserve');
visibility.initialise({personal:true,hasReserves:true});
visibility.toggleFocus(chart.balanceLineIds);
assert.ok(visibility.visible('cash'));
assert.ok(!visibility.selected('cash-reserve'));
assert.ok(visibility.visible('bank-joint'));

// Preserve the user's visibility and smoothing choices when the combined debt group is split.
memory.set('canonical.analysis.visible-spending.v2', JSON.stringify(['spend-debt']));
memory.set('canonical.analysis.muted-series.v1', JSON.stringify(['spend-debt']));
memory.set('canonical.analysis.smoothed-series.v1', JSON.stringify(['spend-debt']));
visibility=Series.visibility(storage);
visibility.initialise({personal:true,hasReserves:true});
for (const id of ['spend-mortgages','spend-financing','spend-tax']) {
  assert.ok(visibility.selected(id));
  assert.ok(!visibility.visible(id));
  assert.ok(visibility.isSmoothed(id));
}
assert.ok(!JSON.parse(memory.get('canonical.analysis.visible-spending.v2')).includes('spend-debt'));
console.log('PASS: analysis series, reserves, line selection, temporary visibility and focus restoration.');
