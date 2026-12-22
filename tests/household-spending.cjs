const assert = require('node:assert/strict');
const S = require('../household-spending.js');
const snapshot = {as_of:'2026-03-15',monzo_history_from:'2024-12-10',months:['2024-12','2025-01','2026-01','2026-02','2026-03'],nodes:[
  {id:'cogs',kind:'group',parent:null,label:'Everyday'}, {id:'operating',kind:'group',parent:null,label:'Bills'},
  {id:'financing',kind:'group',parent:null,label:'Debt'}, {id:'other',kind:'group',parent:null,label:'Other'},
  {id:'monzo:category:groceries',kind:'group',parent:'cogs',label:'Groceries'}, {id:'mortgages',kind:'group',parent:'financing',label:'Mortgages'},
  {id:'wedding',kind:'group',parent:'other',label:'Wedding'},
  {id:'food',kind:'line',parent:'monzo:category:groceries',label:'Food shop',history:{'2024-12':-10,'2026-01':-100,'2026-02':-200,'2026-03':-20}},
  {id:'refund',kind:'line',parent:'monzo:category:groceries',label:'Food shop',history:{'2026-02':50}},
  {id:'mortgage',kind:'line',parent:'mortgages',label:'Example loan',history:{'2026-01':-500,'2026-02':-500}},
  {id:'hotel',kind:'line',parent:'wedding',label:'Wedding hotel',history:{'2026-01':-9999}}
]};
const allowance={id:'manual:household-budget:groceries',kind:'line',parent:'budget',label:'Groceries allowance'};
const map=new Map([...snapshot.nodes,{id:'budget',kind:'group',parent:'cogs',label:'Variable spending'},allowance].map(n=>[n.id,n]));
const forecast={months:['2026-04','2026-05'],map,values:new Map([[allowance.id,[-125,-125]],['mortgage',[-500,-500]]])};
const result=S.summarize(snapshot,forecast,'2026');
assert.deepEqual(result.comparison,['2024','2025','2026']);
assert.deepEqual(result.period.complete,['2026-01','2026-02']);
assert.equal(S.coverage(snapshot,'2024').complete.length,0);
assert.equal(result.totals['2026'],127000);
assert.equal(result.average,62500);
const grocery=result.breakdown[0].items.find(g=>g.label==='Groceries');
assert.equal(grocery.yearly['2026'],27000);
assert.equal(grocery.forecast,25000);
assert.deepEqual(grocery.payees,[['Food shop',27000]]);
assert.equal(result.months[2].known,true);
assert.equal(result.months[2].complete,false);
assert.equal(result.months[3].known,false);
const categorized = [
  ['family','cogs','family'], ['childcare','cogs','family'], ['gifts','cogs','gifts'],
  ['charity','operating','gifts'], ['bills','operating','household'], ['house_maintenance','operating','household'],
  ['gas','operating','utilities'], ['electricity','operating','utilities'], ['general','operating','other'],
];
for (const [category, root] of categorized) {
  snapshot.nodes.push({id:'monzo:category:'+category,kind:'group',parent:root,label:category},
    {id:'payee:'+category,kind:'line',parent:'monzo:category:'+category,label:category,history:{'2026-01':-20}});
  const budget = {id:'manual:household-budget:'+category,parent:'budget',kind:'line',label:category+' allowance'};
  map.set(budget.id,budget);
  forecast.values.set(budget.id,[-10,-10]);
}
const split = S.summarize(snapshot, forecast, '2026');
for (const [category, , section] of categorized) {
  const item = split.breakdown.find(s => s.id === section).items.find(g => g.id === 'monzo:category:'+category);
  assert.equal(item.yearly['2026'],2000);
  assert.equal(item.forecast,2000);
}
assert.equal(split.totals['2026'],127000+categorized.length*2000);
const february = S.summarize(snapshot, forecast, '2026', '2026-02');
assert.equal(february.month, '2026-02');
assert.equal(february.total.selected, 65000);
assert.equal(february.total.average, split.total.average);
assert.deepEqual(february.breakdown.find(s=>s.id==='daily').items.find(g=>g.label==='Groceries').payees, [['Food shop',15000]]);
const invalidMonth = S.summarize(snapshot, forecast, '2026', '2025-01');
assert.equal(invalidMonth.month, '');
assert.equal(invalidMonth.total.selected, split.total.selected);
// A purchase and refund in different months still belong in both monthly bars.
snapshot.nodes.push({id:'monzo:category:transport',kind:'group',parent:'cogs',label:'Transport'},
  {id:'transport',kind:'line',parent:'monzo:category:transport',label:'Rail',history:{'2026-01':-50,'2026-02':50}});
const refundMonth = S.summarize(snapshot, forecast, '2026', '2026-02');
assert.equal(refundMonth.total.selected,60000);
assert.equal(refundMonth.totals['2026'],split.totals['2026']);
assert.equal(refundMonth.breakdown.find(s=>s.id==='daily').items.find(g=>g.label==='Transport').selected,-5000);

console.log('PASS: annual household spending, expense groups, net refunds, partial months, project exclusion and forecast allowances.');
