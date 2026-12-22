'use strict';
const $ = id => document.getElementById(id);
const base = document.querySelector('meta[name=canonical-base]').content;
const csrf = document.querySelector('meta[name=csrf-token]').content;
const money = new Intl.NumberFormat('en-GB', {style:'currency', currency:'GBP'});
const dates = new Intl.DateTimeFormat('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
let offset = 0, current = null, generation = 0, saving = false, pollTimer;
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
function categoryName(key) { return current.categories[key]?.label || key.replaceAll('_',' '); }
function categorySelect(row) {
  const select = element('select');
  select.setAttribute('aria-label', `Category for ${row.description}`);
  const categories = {...current.categories};
  if (!categories[row.category]) categories[row.category] = {label:categoryName(row.category)};
  const groups = [
    ['Income', ['sales']], ['Household spending', ['cogs','operating']], ['Tax and financing', ['people_tax','financing','capex']], ['Transfers and other', ['other']],
  ];
  const included = new Set();
  for (const [label, roots] of groups) {
    const group = document.createElement('optgroup'); group.label = label;
    for (const [key, value] of Object.entries(categories).sort((a,b)=>a[1].label.localeCompare(b[1].label))) {
      if (!roots.includes(value.root) || (key.startsWith('salary') && row.amount <= 0)) continue;
      group.append(new Option(value.label,key)); included.add(key);
    }
    if (group.children.length) select.append(group);
  }
  if (!included.has(row.category)) select.append(new Option(categoryName(row.category),row.category));
  select.value = row.category;
  return select;
}
function makeRow(row) {
  const tr = element('tr');
  const date = element('td', dates.format(new Date(row.date + 'T00:00:00Z'))); date.append(element('small',row.bank_name));
  const description = element('td'); description.append(element('strong',row.description)); if(row.reference) description.append(element('small',row.reference));
  const amount = element('td', money.format(row.amount), row.amount > 0 ? 'amount-in' : 'amount-out');
  const category = element('td'); const action = element('td',undefined,'reconcile-row-buttons');
  if(row.status==='automatic') { category.append(element('strong',categoryName(row.category)), element('small','Automatically reconciled')); action.append(element('span','Transfer')); }
  else {
    const select=categorySelect(row); const remember=element('input'); remember.type='checkbox';
    const rememberLabel=element('label',undefined,'remember-payee'); rememberLabel.append(remember,document.createTextNode('Remember payee')); rememberLabel.title='Apply to matching payee and direction. Salary rules apply to this account.';
    const reason = row.status==='pending' ? 'Suggested · ' + row.reason : row.status==='rule' ? 'Reconciled by payee rule' : 'Reconciled individually';
    category.append(select,rememberLabel,element('small',reason));
    const button=element('button',row.status==='pending'?'Confirm':'Update','button button-dark'); button.type='button';
    button.onclick=()=>saveChanges([{id:row.id,category:select.value,remember:remember.checked}]); action.append(button);
    if(row.status!=='pending') {
      const clear=element('button',row.status==='rule'?'Forget rule':'Clear'); clear.type='button';
      clear.onclick=()=>{if(row.status==='rule'&&!window.confirm('Forget the remembered category for matching payee transactions?')) return; saveChanges([{id:row.id,clear:true}]);};action.append(clear);
    }
    rowControls.set(row.id,{row,select,remember});
    select.onchange=updateConfirmButton;
  }
  tr.append(date,description,amount,category,action);return tr;
}
function updateConfirmButton() {
  $('reconcile-confirm-page').disabled=![...rowControls.values()].some(({row,select})=>row.status==='pending'&&select.value!=='general');
}
function render(data) {
  current=data;
  const bank=$('reconcile-bank'), value=bank.value;
  bank.replaceChildren(new Option('All accounts','all'),...data.accounts.map(a=>new Option(a.name,a.id)));
  if([...bank.options].some(option=>option.value===value)) bank.value=value;
  const summary=$('reconcile-summary');summary.replaceChildren();
  for(const [label,key] of [['To review','pending'],['Reconciled','reviewed'],['Automatic transfers','automatic']]) {
    const item=element('article');item.append(element('span',label),element('strong',data.counts[key].toLocaleString('en-GB')));summary.append(item);
  }
  rowControls.clear();
  const tbody=$('reconcile-rows');tbody.replaceChildren(...data.rows.map(makeRow));
  if(!data.rows.length){const tr=element('tr');const td=element('td',data.ready?'No transactions match these filters.':'Preparing existing Monzo history…');td.colSpan=5;tr.append(td);tbody.append(tr);}
  $('reconcile-count').textContent=`${data.count.toLocaleString('en-GB')} transactions`;
  $('reconcile-page').textContent=data.count?`${offset+1}–${Math.min(offset+data.rows.length,data.count)} of ${data.count.toLocaleString('en-GB')}`:'0 transactions';
  $('reconcile-prev').disabled=offset===0;$('reconcile-next').disabled=offset+50>=data.count;
  updateConfirmButton();
  const salaries=Object.values(data.salary_sources);$('reconcile-sources').textContent=salaries.length?'Salary sources: '+salaries.join(', '):'Add a salary source to identify receipts from a specific business.';
  updateApplied(data);
}
function updateApplied(data) {
  clearTimeout(pollTimer);
  if(data.applied_revision===data.revision && data.ready) {$('reconcile-save-status').textContent='Cashflow is up to date.';return;}
  $('reconcile-save-status').textContent=data.worker_status==='error'?'Reclassification will retry. Saved decisions are retained.':'Saved changes will update Cashflow shortly.';
  pollTimer=setTimeout(async()=>{
    try {
      const status=await request({action:'status'});
      if(!current?.ready&&status.ready) {await load();return;}
      updateApplied(status);
    } catch {pollTimer=setTimeout(()=>current&&updateApplied(current),5000);}
  },4000);
}
async function load() {
  const run=++generation;
  try {
    const data=await request({action:'list',bank:$('reconcile-bank').value,status:$('reconcile-status').value,direction:$('reconcile-direction').value,search:$('reconcile-search').value.trim(),offset});
    if(run!==generation)return;
    if(offset>0&&offset>=data.count){offset=Math.max(0,Math.floor((data.count-1)/50)*50);return load();}
    render(data);message();
  } catch(error){if(run===generation) message(error.message,true);}
}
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
for(const id of ['reconcile-bank','reconcile-status','reconcile-direction']) $(id).onchange=()=>{offset=0;load();};
$('reconcile-prev').onclick=()=>{offset=Math.max(0,offset-50);load();};
$('reconcile-next').onclick=()=>{offset+=50;load();};
$('reconcile-confirm-page').onclick=()=>{
  const changes=[...rowControls.values()].filter(({row,select})=>row.status==='pending'&&select.value!=='general').map(({row,select,remember})=>({id:row.id,category:select.value,remember:remember.checked}));
  if(changes.length) saveChanges(changes);
};
$('reconcile-category-form').onsubmit=event=>{event.preventDefault();const type=$('reconcile-category-type').value;saveChanges([],type==='salary'?'add_salary':'add_category',{name:$('reconcile-category-name').value,root:type});};
load();
