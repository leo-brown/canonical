/** Verify annual household spending and forecast grouping from synthetic transactions. */
const assert = require('node:assert/strict');
const S = require('../assets/js/household/household-spending.js');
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
  ['home_insurance','operating','insurance'], ['life_assurance','operating','insurance'], ['insurance','operating','insurance'],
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

// The chart filter changes its displayed sums and scale without changing annual or monthly reports.
const allBars = S.chartBreakdown(result.months);
assert.equal(allBars.max,65000);
const visibleDaily = S.chartBreakdown(result.months, new Set(S.sections.filter(s=>s.id!=='daily').map(s=>s.id)));
assert.deepEqual(visibleDaily.visible.map(s=>s.id),['daily']);
assert.equal(visibleDaily.max,15000);
assert.equal(visibleDaily.bars.find(m=>m.month==='2026-02').total,15000);
assert.equal(visibleDaily.bars.find(m=>m.month==='2026-04').known,false);
assert.equal(result.totals['2026'],127000);
const emptyBars = S.chartBreakdown(result.months, new Set(S.sections.map(s=>s.id)));
assert.equal(emptyBars.visible.length,0);
assert.equal(emptyBars.max,1);
assert.equal(emptyBars.bars.find(m=>m.known).total,0);
const refundBar = S.chartBreakdown([{known:true, amounts:{daily:-1500,financing:1000}}], new Set(S.sections.filter(s=>!['daily','financing'].includes(s.id)).map(s=>s.id)));
assert.equal(refundBar.bars[0].total,-500);
assert.equal(refundBar.max,1000);

// The in-progress month uses recorded payments plus the remaining forecast once.
const currentForecast={months:['2026-03','2026-04','2026-05'],map,
  values:new Map([[allowance.id,[-80,-125,-125]],['mortgage',[-500,-500,-500]],['food',[-20,0,0]]]),
  forecastValues:new Map([[allowance.id,[-80,-125,-125]],['mortgage',[-500,-500,-500]]])};
const projected=S.summarize(snapshot,currentForecast,'2026','2026-03');
assert.equal(projected.projectedMonth,'2026-03');
assert.equal(projected.total.actualSelected,2000);
assert.equal(projected.total.remainingSelected,58000);
assert.equal(projected.total.selected,60000);
assert.equal(projected.months[2].projected,true);
assert.equal(projected.months[2].amounts.daily,10000);
assert.equal(projected.months[2].amounts.mortgages,50000);
assert.equal(projected.totals['2026'],refundMonth.totals['2026']+58000);
assert.equal(projected.forecastMonths,2);
assert.equal(projected.total.forecast,125000);
assert.equal(projected.average,refundMonth.average);
const previousMonth=S.summarize(snapshot,currentForecast,'2026','2026-02');
assert.equal(previousMonth.total.selected,refundMonth.total.selected);
assert.equal(previousMonth.total.remainingSelected,0);
assert.equal(S.summarize({...snapshot,as_of:'2026-03-31'},currentForecast,'2026','2026-03').projectedMonth,'');

console.log('PASS: annual household spending, expense groups, net refunds, partial months, project exclusion and forecast allowances.');

// Analysis and Spending share the categories, including allowances under a
// different cashflow heading, while capital works and projects have separate lines.
const chartNodes = [
  {id:'people_tax',kind:'group',parent:null,label:'Taxes'},
  {id:'capex',kind:'group',parent:null,label:'Capital'},
  {id:'monzo:category:tax',kind:'group',parent:'people_tax',label:'Tax'},
  {id:'monzo:category:building_works',kind:'group',parent:'capex',label:'Building works'},
  {id:'tax-payment',kind:'line',parent:'monzo:category:tax',label:'Tax'},
  {id:'building-payment',kind:'line',parent:'monzo:category:building_works',label:'Building'},
  {id:'monzo:category:utilities',kind:'group',parent:'operating',label:'Other utilities'},
  {id:'water',kind:'line',parent:'monzo:category:utilities',label:'Water'},
];
const chartMap = new Map([...snapshot.nodes,...map.values(),...chartNodes].map(node=>[node.id,node]));
const chartValues = new Map([
  ['food',[-100,-200]], ['refund',[0,50]], [allowance.id,[-125,-125]],
  ['payee:family',[-20,-20]], ['manual:household-budget:childcare',[-10,-10]],
  ['payee:gifts',[-5,-10]], ['payee:charity',[-5,-10]],
  ['payee:gas',[-200,-100]], ['payee:electricity',[-300,-250]], ['water',[-15,-15]],
  ['payee:home_insurance',[-50,0]], ['payee:life_assurance',[-20,-20]], ['payee:insurance',[-10,0]],
  ['building-payment',[-4560,0]], ['tax-payment',[-1400,-1400]], ['hotel',[-9999,0]],
]);
const analysis = S.analysisSeries({months:['2026-04','2026-05'],map:chartMap,values:chartValues},[500,null],[200,300]);
const get = id=>analysis.sections.find(section=>section.id===id);
assert.deepEqual(get('daily').values,[225,275]);
assert.deepEqual(get('family').values,[30,30]);
assert.deepEqual(analysis.household,[255,305]);
assert.deepEqual(get('gifts').values,[10,20]);
assert.deepEqual(get('insurance').values,[80,20]);
assert.deepEqual(get('household').values,[0,0]);
assert.deepEqual(get('utilities').values,[515,365]);
assert.deepEqual(get('utilities').components.find(category=>category.label==='Other utilities').values,[15,15]);
assert.deepEqual(get('major').values,[4560,0]);
assert.deepEqual(get('financing').values,[500,null]);
assert.deepEqual(get('mortgages').values,[200,300]);
assert.deepEqual(get('tax').values,[1400,1400]);
assert.deepEqual(analysis.withoutPropertyWorks,[2960,null]);

// A subcategory contributes to its parent and the section once, including its forecast allowance.
const nestedSnapshot={as_of:'2026-02-10',months:['2026-01','2026-02'],nodes:[
  {id:'cogs',kind:'group',parent:null,label:'Everyday'},
  {id:'monzo:category:shopping',kind:'group',parent:'cogs',label:'Shopping'},
  {id:'monzo:category:clothes',kind:'group',parent:'monzo:category:shopping',label:'Clothes'},
  {id:'retail',kind:'line',parent:'monzo:category:shopping',label:'Misc shopping',history:{'2026-01':-100}},
  {id:'clothing',kind:'line',parent:'monzo:category:clothes',label:'Example clothing',history:{'2026-01':-60}},
  {id:'clothing-refund',kind:'line',parent:'monzo:category:clothes',label:'Example clothing',history:{'2026-01':10}},
]};
const nestedMap=new Map([...nestedSnapshot.nodes,
  {id:'budget',kind:'group',parent:'cogs',label:'Variable allowances'},
  {id:'manual:household-budget:shopping',kind:'line',parent:'budget',label:'Shopping allowance'},
  {id:'manual:household-budget:clothes',kind:'line',parent:'budget',label:'Clothes allowance'},
].map(n=>[n.id,n]));
const nestedForecast={months:['2026-03'],map:nestedMap,values:new Map([['manual:household-budget:shopping',[-100]],['manual:household-budget:clothes',[-40]]])};
const nestedReport=S.summarize(nestedSnapshot,nestedForecast,'2026','2026-01');
const shopping=nestedReport.breakdown.find(s=>s.id==='daily').items.find(g=>g.label==='Shopping');
assert.equal(shopping.selected,15000);
assert.equal(shopping.forecast,14000);
assert.equal(shopping.children[0].label,'Clothes');
assert.equal(shopping.children[0].selected,5000);
assert.equal(shopping.children[0].forecast,4000);
assert.equal(nestedReport.total.selected,15000);
assert.equal(nestedReport.months[0].amounts.daily,15000);
assert.equal(nestedReport.forecast,14000);
const nestedAnalysis=S.analysisSeries(nestedForecast,[0],[0]);
const daily=nestedAnalysis.sections.find(s=>s.id==='daily');
assert.deepEqual(daily.values,[140]);
assert.deepEqual(daily.components.find(c=>c.label==='Shopping').values,[140]);
assert.deepEqual(daily.components.find(c=>c.label==='Shopping / Clothes').values,[40]);
