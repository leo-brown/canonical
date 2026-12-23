/** Transaction reconciliation controls, revisioned changes and review navigation for the imported bank ledger. */
(function (root) {
'use strict';
root.CanonicalReconciliationView = {
create({ onApplied = () => {}, initialFilters = {} } = {}) {
const $ = id => document.getElementById(id);
const base = document.querySelector('meta[name=canonical-base]').content;
const csrf = document.querySelector('meta[name=csrf-token]').content;
const money = new Intl.NumberFormat('en-GB', {style:'currency', currency:'GBP'});
const dates = new Intl.DateTimeFormat('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
let offset = 0, current = null, generation = 0, saving = false, pollTimer, loadedImport = null;
let desiredCategory = typeof initialFilters.category === 'string' ? initialFilters.category : '';
if (/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(initialFilters.month || '')) $('reconcile-month').value = initialFilters.month;
if (['all','in','out'].includes(initialFilters.direction)) $('reconcile-direction').value = initialFilters.direction;
if (['attention','pending','reviewed','automatic','all'].includes(initialFilters.status)) $('reconcile-status').value = initialFilters.status;
const rowControls = new Map();
async function request(payload) {
  const response = await fetch(base + '/?api=monzo-reconciliation', {method:'POST', credentials:'same-origin', cache:'no-store', headers:{'Content-Type':'application/json','X-CSRF-Token':csrf}, body:JSON.stringify(payload)});
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Reconciliation could not be loaded.');
  return data;
}
function message(text='', error=false) {
  $('reconcile-message').textContent = text;
  $('reconcile-message').hidden = !text;
  $('reconcile-message').classList.toggle('error', error);
}
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function categoryPath(key, categories) {
  const path = [key];
  const root = categories[key]?.root;
  while (categories[path.at(-1)]?.parent_category) {
    const parent = categories[path.at(-1)].parent_category;
    if (!categories[parent] || categories[parent].root !== root || path.includes(parent)) return [key];
    path.push(parent);
  }
  return path.reverse();
}
function categoryName(key, categories = current.categories) {
  return categoryPath(key, categories).map(id => categories[id]?.label || id.replaceAll('_',' ')).join(' / ');
}
function categoryOptions(categories) {
  const spending = root.CanonicalHouseholdSpending;
  const groups = [
    {id:'income',label:'Income'}, ...spending.sections,
    {id:'projects',label:'Projects'}, {id:'transfers',label:'Transfers and other movements'},
  ];
  const grouped = new Map(groups.map(group => [group.id, []]));
  const sorted = Object.keys(categories).map(key => ({key, label:categoryName(key, categories), top:categoryPath(key, categories)[0]})).sort((a,b) => a.label.localeCompare(b.label));
  for (const {key, label, top} of sorted) {
    const value = categories[key];
    const group = value.project ? 'projects' : value.root === 'sales' ? 'income' : value.spending_group || spending.sectionFor(value.root,top) || 'transfers';
    grouped.get(group).push([key,label]);
  }
  function build(allowSalary) {
    const fragment = document.createDocumentFragment();
    for (const {id,label} of groups) {
      const group = document.createElement('optgroup');
      group.label = label;
      for (const [key,name] of grouped.get(id)) {
        if (allowSalary || !key.startsWith('salary')) group.append(new Option(name,key));
      }
      if (group.children.length) fragment.append(group);
    }
    return fragment;
  }
  return {in:build(true),out:build(false)};
}

function renderCategoryParents() {
  const type = $('reconcile-category-type').value;
  const field = $('reconcile-category-parent-field');
  const select = $('reconcile-category-parent');
  const previous = select.value;
  const canNest = !['salary','project','other'].includes(type);
  field.hidden = !canNest;
  select.disabled = !canNest;
  const categories = current?.categories || {};
  const eligible = canNest ? Object.entries(categories).filter(([key, value]) => value.root === type && !value.project && !key.startsWith('salary:') && !key.startsWith('mortgage:')) : [];
  select.replaceChildren(new Option('No parent category',''), ...eligible.map(([key]) => new Option(categoryName(key,categories),key)).sort((a,b)=>a.text.localeCompare(b.text)));
  if ([...select.options].some(option=>option.value===previous)) select.value=previous;
}
let options;
function categorySelect(row) {
  const select = element('select');
  select.setAttribute('aria-label', `Category for ${row.description}`);
  select.append(options[row.amount > 0 ? 'in' : 'out'].cloneNode(true));
  select.value = row.category;
  if (select.selectedIndex < 0) select.append(new Option(categoryName(row.category),row.category,true,true));
  return select;
}
// Present the current classification and remember scope for each imported transaction.
function makeRow(row) {
  const tr = element('tr');
  const date = element('td', dates.format(new Date(row.date + 'T00:00:00Z'))); date.append(element('small',row.bank_name));
  const description = element('td'); description.append(element('strong',row.description)); if(row.reference) description.append(element('small',row.reference)); if(row.attention) description.append(element('small',row.attention,'reconcile-attention'));
  const amount = element('td', money.format(row.amount), row.amount > 0 ? 'amount-in' : 'amount-out');
  const category = element('td'); const action = element('td',undefined,'reconcile-row-buttons');
  if(row.status==='automatic') { category.append(element('strong',categoryName(row.category)), element('small',row.reason || 'Automatically reconciled')); action.append(element('span',row.rule_kind==='mortgage'?'Mortgage repayment':'Transfer')); }
  else {
    const select=categorySelect(row); const remember=element('input'); remember.type='checkbox';
    const rememberLabel=element('label',undefined,'remember-payee'); rememberLabel.append(remember,document.createTextNode(row.rule_kind==='reference'?'Remember payment reference':row.can_remember_account?'Remember bank account':'Remember payee')); rememberLabel.title=row.can_remember_account?'Match the same bank account, direction and Monzo account.':'Apply to matching payee and direction. Salary rules apply to this account.';
    const reason = row.rule_kind==='statement_category' ? row.reason : row.rule_kind==='income_attribution' ? 'HSBC statement · ' + row.reason : row.status==='pending' ? 'Suggested · ' + row.reason : row.status==='rule' ? (row.rule_kind==='reference' ? (row.reason || 'Reconciled by payment reference') : row.rule_kind==='loan_reimbursement' ? 'Matched to the linked loan repayment' : row.rule_kind==='bank_account' ? 'Reconciled by bank account rule' + (row.source_label ? ' · ' + row.source_label : '') : 'Reconciled by payee rule') : 'Reconciled individually';
    category.append(select,rememberLabel,element('small',reason));
    const button=element('button',row.status==='pending'?'Confirm':'Update','button button-dark'); button.type='button';
    button.onclick=()=>saveChanges([{id:row.id,category:select.value,remember:remember.checked,remember_scope:row.rule_kind==='reference'?'reference':row.can_remember_account?'counterparty':'payee'}]); action.append(button);
    if(row.status!=='pending') {
      const clear=element('button',row.status==='rule'?'Forget rule':'Clear'); clear.type='button';
      clear.onclick=()=>{if(row.status==='rule'&&!window.confirm('Forget the remembered category for matching payee transactions?')) return; saveChanges([{id:row.id,clear:true}]);};action.append(clear);
    }
    const flag=element('button',row.flagged?'Remove flag':'Flag for review','reconcile-flag'); flag.type='button'; flag.onclick=()=>saveChanges([{id:row.id,flag:!row.flagged}]); action.append(flag);
    rowControls.set(row.id,{row,select,remember});
    select.onchange=updateConfirmButton;
  }
  tr.append(date,description,amount,category,action);return tr;
}
function updateConfirmButton() {
  $('reconcile-confirm-page').disabled=![...rowControls.values()].some(({row,select})=>row.status==='pending'&&!row.attention&&select.value!=='general');
}
function render(data) {
  current=data;
  const bank=$('reconcile-bank'), value=bank.value;
  bank.replaceChildren(new Option('All accounts','all'),...data.accounts.map(a=>new Option(a.name,a.id)));
  if([...bank.options].some(option=>option.value===value)) bank.value=value;
  options=categoryOptions(data.categories);
  renderCategoryParents();
  const filter=$('reconcile-filter-category');
  filter.replaceChildren(new Option('All categories',''),options.in.cloneNode(true));
  if([...filter.options].some(option=>option.value===desiredCategory)) filter.value=desiredCategory;
  const projectCards=$('reconcile-project-cards');projectCards.replaceChildren();
  for(const [key,project] of Object.entries(data.projects || {})) {
    const card=element('button',undefined,'reconcile-project-card');card.type='button';
    card.append(element('strong',project.label),element('span','Received '+money.format(project.in)),element('span','Paid '+money.format(project.out)),element('b','Net '+money.format(project.in-project.out)));
    if(project.external) {card.append(element('span','Includes '+money.format(project.external)+' paid directly by contributors'+(project.external_items?.some(item=>item.provisional)?' (provisional)':'')));}
    card.onclick=()=>{desiredCategory=key;filter.value=key;$('reconcile-direction').value='all';$('reconcile-status').value='all';$('reconcile-search').value='';offset=0;load();};projectCards.append(card);
  }
  $('reconcile-projects').hidden=!projectCards.children.length;
  const external=$('reconcile-external');external.replaceChildren();
  if(desiredCategory && data.projects?.[desiredCategory]?.external_items?.length) {
    external.hidden=false;external.append(element('strong','Direct payments reported by contributors'));
    for(const item of data.projects[desiredCategory].external_items) external.append(element('p',dates.format(new Date(item.date+'T00:00:00Z'))+' · '+item.description+' · '+money.format(item.amount)+(item.provisional?' · provisional':'')));
  } else external.hidden=true;
  const summary=$('reconcile-summary');summary.replaceChildren();
  for(const [label,key] of [['Needs attention','attention'],['To review','pending'],['Reconciled','reviewed'],['Automatic matches','automatic']]) {
    const item=element('article');item.append(element('span',label),element('strong',(data.counts[key]||0).toLocaleString('en-GB')));summary.append(item);
  }
  rowControls.clear();
  const tbody=$('reconcile-rows');tbody.replaceChildren(...data.rows.map(makeRow));
  if(!data.rows.length){const tr=element('tr');const td=element('td',data.ready?'No transactions match these filters.':'Preparing existing Monzo history…');td.colSpan=5;tr.append(td);tbody.append(tr);}
  $('reconcile-count').textContent=`${data.count.toLocaleString('en-GB')} transactions · Received ${money.format(data.amount_in)} · Paid ${money.format(data.amount_out)}`;
  $('reconcile-page').textContent=data.count?`${offset+1}–${Math.min(offset+data.rows.length,data.count)} of ${data.count.toLocaleString('en-GB')}`:'0 transactions';
  $('reconcile-prev').disabled=offset===0;$('reconcile-next').disabled=offset+50>=data.count;
  updateConfirmButton();
  const salaries=Object.values(data.salary_sources);$('reconcile-sources').textContent=salaries.length?'Salary sources: '+salaries.join(', '):'Add a salary source to identify receipts from a specific business.';
  updateApplied(data);
}
function updateApplied(data) {
  clearTimeout(pollTimer);
  if(data.applied_revision===data.revision && data.ready) {$('reconcile-save-status').textContent='Cashflow is up to date.';onApplied(data.applied_revision);return;}
  $('reconcile-save-status').textContent=data.worker_status==='error'?'Reclassification will retry. Saved decisions are retained.':'Saved changes will update Cashflow shortly.';
  const run=generation;
  pollTimer=setTimeout(async()=>{
    try {
      const status=await request({action:'status'});
      if(run!==generation)return;
      if(!current?.ready&&status.ready) {await load();return;}
      updateApplied(status);
    } catch {
      if(run===generation)pollTimer=setTimeout(()=>current&&updateApplied(current),5000);
    }
  },4000);
}
async function load() {
  const run=++generation;
  try {
    const data=await request({action:'list',bank:$('reconcile-bank').value,status:$('reconcile-status').value,direction:$('reconcile-direction').value,search:$('reconcile-search').value.trim(),month:$('reconcile-month').value,category:desiredCategory,offset});
    if(run!==generation)return;
    if(offset>0&&offset>=data.count){offset=Math.max(0,Math.floor((data.count-1)/50)*50);return load();}
    render(data);message();
  } catch(error){if(run===generation) message(error.message,true);}
}
// Submit revisioned reconciliation changes and reload the review; the status poll tracks worker application.
async function saveChanges(changes, action='save', extra={}) {
  if(saving||!current)return;
  saving=true;
  try {
    await request({action,revision:current.revision,changes,...extra});
    if(action!=='save') $('reconcile-category-name').value='';
    await load();
  } catch(error){message(error.message,true);} finally {saving=false;}
}
$('reconcile-filters').onsubmit=event=>{event.preventDefault();offset=0;load();};
for(const id of ['reconcile-bank','reconcile-status','reconcile-direction','reconcile-month']) $(id).onchange=()=>{offset=0;load();};
$('reconcile-filter-category').onchange=()=>{desiredCategory=$('reconcile-filter-category').value;offset=0;load();};
$('reconcile-prev').onclick=()=>{offset=Math.max(0,offset-50);load();};
$('reconcile-next').onclick=()=>{offset+=50;load();};
$('reconcile-confirm-page').onclick=()=>{
  const changes=[...rowControls.values()].filter(({row,select})=>row.status==='pending'&&!row.attention&&select.value!=='general').map(({row,select,remember})=>({id:row.id,category:select.value,remember:remember.checked,remember_scope:row.rule_kind==='reference'?'reference':row.can_remember_account?'counterparty':'payee'}));
  if(changes.length) saveChanges(changes);
};
$('reconcile-category-type').onchange=renderCategoryParents;
$('reconcile-category-form').onsubmit=event=>{event.preventDefault();const type=$('reconcile-category-type').value;saveChanges([],type==='salary'?'add_salary':'add_category',{name:$('reconcile-category-name').value,root:type,parent_category:$('reconcile-category-parent').disabled?'':$('reconcile-category-parent').value});};
return { render(snapshot) {
  const stamp = snapshot?.import_completed_at || snapshot?.as_of;
  if (!current || loadedImport !== stamp) {loadedImport = stamp; load();}
} };
}
};
})(typeof globalThis !== 'undefined' ? globalThis : this);
