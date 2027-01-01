/** Application coordinator: load private state, persist plan and view changes, and direct feature panels to the shared forecast. */
'use strict';
const $ = (id) => document.getElementById(id),
  R = CashflowRules,
  S = CashflowSalesModel;
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const gbp = new Intl.NumberFormat('en-GB', {
  style: 'currency',
  currency: 'GBP',
  maximumFractionDigits: 0,
});
const precise = new Intl.NumberFormat('en-GB', {
  style: 'currency',
  currency: 'GBP',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const money = (n) => gbp.format(Math.abs(n) < 0.005 ? 0 : n);
const monthFormatter = new Intl.DateTimeFormat('en-GB', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }),
  monthLabels = new Map();
const monthName = (m) => {
  if (!monthLabels.has(m)) monthLabels.set(m, monthFormatter.format(new Date(m + '-01T12:00:00Z')));
  return monthLabels.get(m);
};
const dayFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Europe/London',
});
const dateName = (s) => {
  if (!s) return 'Not available';
  const d = new Date(s.length === 10 ? s + 'T12:00:00Z' : s);
  return Number.isNaN(d.getTime()) ? 'Invalid Date' : dayFormatter.format(d);
};
const dateTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/London',
  timeZoneName: 'short',
});
const dateTimeName = (s) => {
  if (!s) return 'Not available';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? 'Invalid Date' : dateTimeFormatter.format(d);
};
const csrf = document.querySelector('meta[name="csrf-token"]').content;
const historyDataHashes = {};
let historySavedPlanKey = '';
const historyPlanKey = (p) => JSON.stringify({ ...p, horizon: undefined, updated_at: undefined });
let actuals,
  plan,
  model,
  plexusData = null,
  providerModules = {},
  loanEvidence = { agreements: [] },
  plexusWatch = { service_ids: [] },
  activeTab = 'analysis',
  expanded = new Set(),
  reviewLimit = 75,
  pending = null,
  saving = false,
  saveBlocked = false,
  revision = 0,
  timer = null;
let syncTimer = null,
  viewStart = null,
  recurringLimit = 60;
// Store view preferences only; financial assumptions continue to save on the server.
const viewKey = 'canonical.cashflow.view.v1';
let restoringView = false,
  viewTimer;
// Browser preferences control presentation, separately from the saved financial model.
function readView() {
  try {
    const v = JSON.parse(localStorage.getItem(viewKey));
    return v && v.version === 1 ? v : null;
  } catch {
    return null;
  }
}
const savedView = readView();
const modellingTabs = new Set(['bills', 'recurring', 'models', 'director', 'costs', 'review']);
const workspaceTabs = ['analysis', 'valuation', 'strategy', 'forecast', 'ledger', 'reconcile', 'spending', ...modellingTabs, 'loans'];
let modellingOpen =
  typeof savedView?.modellingOpen === 'boolean'
    ? savedView.modellingOpen
    : modellingTabs.has(savedView?.tab);
let forecastPosition = savedView?.scroll || { left: 0, top: 0 },
  forecastColumnWidth = 0,
  activeLoanTab = ['offers', 'existing', 'completed'].includes(savedView?.loanTab)
    ? savedView.loanTab
    : 'offers';
function detailKey(el) {
  return el.hasAttribute('data-transient') ? null : el.dataset.viewKey || el.id || null;
}
function rememberView() {
  if (!model || restoringView) return;
  const details = { ...readView()?.details };
  for (const el of document.querySelectorAll('main details, #reconciliation')) {
    const key = detailKey(el);
    if (key) details[key] = el.open;
  }
  const sc = $('forecast-scroll');
  const value = {
    version: 1,
    financingEvents: $('analysis-financing-events')?.checked === true,
    tab: activeTab,
    modellingOpen,
    ledger: ledgerView?.preferences(),
    loanTab: activeLoanTab,
    start: viewStart,
    horizon: plan.horizon,
    expanded: [...expanded],
    details,
    scroll: $('forecast-panel').hidden
      ? forecastPosition
      : {
          left: sc.scrollLeft,
          top: sc.scrollTop,
          column: Math.round(sc.scrollLeft / (forecastColumnWidth || 142)),
        },
    pageY: window.scrollY,
    recurringFilter: $('recurring-filter').value,
    recurringSearch: $('recurring-search').value,
    reviewSearch: $('review-search').value,
    reviewLimit,
    recurringLimit,
  };
  try {
    localStorage.setItem(viewKey, JSON.stringify(value));
  } catch {
    /* The workspace also works with browser storage disabled. */
  }
}
function restoreDetails() {
  const prefs = readView()?.details;
  if (!prefs) return;
  restoringView = true;
  for (const el of document.querySelectorAll('main details, #reconciliation')) {
    const key = detailKey(el);
    if (key && typeof prefs[key] === 'boolean') el.open = prefs[key];
  }
  restoringView = false;
}
function scheduleViewSave() {
  clearTimeout(viewTimer);
  viewTimer = setTimeout(rememberView, 100);
}
document.addEventListener(
  'toggle',
  (event) => {
    if (event.target.matches('main details, #reconciliation') && detailKey(event.target)) scheduleViewSave();
  },
  true,
);
$('forecast-scroll').addEventListener(
  'scroll',
  () => {
    if (!$('forecast-panel').hidden) {
      forecastPosition = {
        left: $('forecast-scroll').scrollLeft,
        top: $('forecast-scroll').scrollTop,
        column: Math.round($('forecast-scroll').scrollLeft / (forecastColumnWidth || 142)),
      };
      scheduleViewSave();
    }
  },
  { passive: true },
);
window.addEventListener('scroll', scheduleViewSave, { passive: true });
window.addEventListener('pagehide', rememberView);
$('analysis-financing-events')?.addEventListener('change', rememberView);
async function api(name, data) {
  const response = await fetch(
    (document.querySelector('meta[name=canonical-base]')?.content ?? '/cashflow') + '/?api=' + name,
    {
      method: data === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: data === undefined ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: data === undefined ? undefined : JSON.stringify(data),
    },
  );
  let result;
  try {
    result = await response.json();
  } catch {
    throw Error('The server did not return cashflow data.');
  }
  if (!response.ok) {
    const error = Error(result.error || 'The request could not be completed.');
    error.status = response.status;
    throw error;
  }
  if (['actuals', 'rules', 'plexus', 'loan-evidence'].includes(name)) {
    const hash = response.headers.get('X-Canonical-Data-Hash');
    if (hash) historyDataHashes[name] = hash;
  }
  if (name === 'rules') historySavedPlanKey = historyPlanKey(result);
  return result;
}
function alertError(error) {
  $('error').hidden = false;
  $('error').textContent = error.message || error;
}
function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// Queue immutable plan snapshots; view-only preferences never enter this save path.
function changed() {
  pending = structuredClone(plan);
  clearTimeout(timer);
  timer = setTimeout(flush, 500);
}
// A single writer advances revisions in order. Conflicts keep the unsaved snapshot
// in this page until the user retries or reloads the saved rules.
async function flush() {
  if (saving || saveBlocked || !pending) return;
  saving = true;
  while (pending && !saveBlocked) {
    const snapshot = pending;
    pending = null;
    snapshot.revision = revision;
    try {
      const saved = await api('rules', snapshot);
      revision = saved.revision;
      plan.revision = revision;
      $('save-status').textContent = '';
      $('save-status').hidden = true;
      $('retry-save').hidden = true;
    } catch (error) {
      pending = pending || snapshot;
      saveBlocked = true;
      $('save-status').textContent = error.message + ' Your edits remain in this page.';
      $('save-status').hidden = false;
      $('retry-save').hidden = false;
      $('retry-save').textContent = error.status === 409 ? 'Reload saved rules' : 'Retry save';
      $('retry-save').dataset.conflict = error.status === 409 ? '1' : '';
    }
  }
  saving = false;
  forecastHistoryView?.schedule();
}
$('retry-save').addEventListener('click', () => {
  if ($('retry-save').dataset.conflict) {
    if (
      confirm(
        'Export your unsaved rules first if you need them. Reload the saved rules and discard these edits?',
      )
    )
      location.reload();
  } else {
    saveBlocked = false;
    flush();
  }
});
$('export-rules').addEventListener('click', () => {
  if (plan) download('canonical-rules.json', JSON.stringify(plan, null, 2), 'application/json');
});
window.addEventListener('beforeunload', (e) => {
  if (pending || saving) {
    e.preventDefault();
    e.returnValue = '';
  }
});
const chevron =
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>';
function pathOf(n) {
  return R.ancestors(n, model.map)
    .map((v) => R.presentation(v, plan).name)
    .join(' / ');
}
function ruleLabel(node) {
  if (node.director_commitment_id) return 'Edit director commitment';
  if (node.known_bill) return 'Review Xero bill';
  if (node.id === plan.vat_model?.line_id) return 'Edit net VAT model';
  if (node.financing_model_id) return 'Edit funding model';
  if (node.sales_model_component) return 'Edit connection-cost model';
  if (plan.sales_model?.enabled && node.id === 'sales:recurring')
    return 'Product mix · ' + money(S.stats(plan.sales_model, R.monthAdd(actuals.as_of, 1)).net) + ' / month';
  if (plan.sales_model?.enabled && node.id === 'sales:non_recurring') return 'Product installation fees';
  if (node.forecast_source) return 'View sales model';
  if (node.adjustment_for) return 'Edit group adjustments';
  const own = plan.rules[node.id];
  if (own?.units !== undefined) return `${own.units} × ${money(own.unit_price || 0)} / month`;
  if (own?.increment !== undefined) return `${money(own.increment)} / month`;
  if (node.kind === 'group')
    return own && own.growth !== undefined
      ? own.growth === 0
        ? 'Static'
        : `${own.growth > 0 ? '+' : ''}${own.growth}% / ${own.growth_period === 'monthly' ? 'month' : 'year'}`
      : 'Group rule';
  const r = model.resolved.get(node.id);
  const labels = {
    monthly: 'Monthly',
    quarterly: 'Quarterly',
    annual: 'Yearly',
    one_off: 'One off',
    excluded: 'Excluded',
    review: 'Review',
    loan: 'Loan schedule',
    sales_share: 'Share of sales',
    adjustment: 'Month adjustment',
  };
  return (
    (labels[r.frequency] || 'Review') +
    (r.growth && r.frequency !== 'loan' ? ` · ${r.growth > 0 ? '+' : ''}${r.growth}%` : '')
  );
}
const noteIcon =
  '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="M10 9v5"/><circle cx="10" cy="6" r=".6"/></svg>';
const forecastTable = CanonicalForecastTable.create({
  $,
  R,
  esc,
  money,
  precise,
  monthName,
  dateName,
  ruleLabel,
  chevron,
  noteIcon,
  getState: () => ({
    actuals,
    plan,
    model,
    expanded,
    position: forecastPosition,
  }),
  getColumnWidth: () => forecastColumnWidth,
  setColumnWidth: (value) => {
    forecastColumnWidth = value;
  },
});
function rowNotes(node) {
  return forecastTable.notes(node);
}
// Export the immutable displayed calculation. No save, projection or provider
// refresh is needed; the server only validates and packages the workbook.
$('export-forecast').onclick = async () => {
  if (!model) return;
  const button = $('export-forecast'), status = $('forecast-export-status');
  button.disabled = true;
  button.textContent = 'Exporting…';
  status.hidden = true;
  try {
    const snapshot = forecastTable.exportSnapshot();
    const response = await fetch('?api=forecast-export', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(snapshot),
    });
    if (!response.ok || !response.headers.get('Content-Type')?.includes('spreadsheetml.sheet')) {
      const error = await response.json().catch(() => ({}));
      throw Error(error.error || 'Excel export could not finish. Please try again.');
    }
    const url = URL.createObjectURL(await response.blob()), link = document.createElement('a');
    link.href = url;
    link.download = `Canonical-cashflow-${snapshot.months[0]}-${snapshot.months.at(-1)}.xlsx`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    status.textContent = 'Excel exported.';
    status.classList.remove('negative');
  } catch (error) {
    status.textContent = error.message;
    status.classList.add('negative');
  } finally {
    status.hidden = false;
    button.disabled = false;
    button.textContent = 'Export .xlsx';
  }
};
function openRowNotes(id) {
  const node = model.map.get(id);
  if (!node) return;
  $('row-notes-title').textContent = R.presentation(node, plan).name;
  $('row-notes-content').innerHTML =
    rowNotes(node)
      .map(
        (note) =>
          `<article><p class="row-note-date">${dateName(note.date)}${note.amount ? ' · Monthly cost reduces by ' + precise.format(note.amount) + ' including VAT' : ''}</p><p>${esc(note.text)}</p>${note.label !== node.label ? `<p class="muted">${esc(note.label)}</p>` : ''}${note.source ? `<p><a href="https://go.xero.com/AccountsPayable/View.aspx?InvoiceID=${encodeURIComponent(note.source)}" target="_blank" rel="noopener">View source Xero bill ${esc(note.reference || '')}</a></p>` : ''}<button type="button" data-edit-row-note="${esc(note.id)}">Edit rule</button></article>`,
      )
      .join('') + renderResearchEvidence({ line_id: node.id });
  $('row-notes-dialog').showModal();
}
$('close-row-notes').onclick = () => $('row-notes-dialog').close();
function fitForecastColumns(column) {
  forecastTable.fit(column);
}
CanonicalViewRendering.observeWidth($('forecast-scroll'), () => fitForecastColumns());
function updateForecastControls() {
  $('view-start').value = model.months[0];
  $('view-month').value = model.months[0].slice(5, 7);
  $('view-year').value = model.months[0].slice(0, 4);
  $('view-year').min = CanonicalAccountBalances.firstMonth(actuals).slice(0, 4);
  $('view-year').max = R.monthAdd(actuals.as_of, 120).slice(0, 4);
  $('view-start').min = CanonicalAccountBalances.firstMonth(actuals);
  $('view-start').max = R.monthAdd(actuals.as_of, 120);
  $('view-range').textContent =
    `${monthName(model.months[0])} – ${monthName(model.months.at(-1))} · Actuals / forecast`;
  $('earlier').disabled = model.months[0] <= CanonicalAccountBalances.firstMonth(actuals);
  const unreviewed = [...model.map.values()].filter(
    (n) =>
      n.kind === 'line' &&
      !n.director_commitment_id &&
      !n.known_bill &&
      !n.adjustment_for &&
      !n.forecast_source &&
      !n.sales_model_component &&
      !n.financing_model_id &&
      !plan.rules[n.id],
  ).length;
  $('review-count').textContent = String(unreviewed);
  $('forecast-note').textContent =
    `${unreviewed.toLocaleString()} items use suggested or unreviewed rules. Suggested recurring expenses are included; historical one-offs and uncertain expenses are not repeated. Edit recurring invoice receipts to change the monthly increase or add month-specific exceptions. Percentage growth can be inherited by a group’s items. Individual rules take priority.`;
  if (plan.sales_model?.enabled)
    $('forecast-note').textContent +=
      ' The sales model uses ' +
      (plan.sales_model.pipeline_mode === 'assumptions'
        ? 'product assumptions throughout.'
        : plan.sales_model.pipeline_mode === 'booked'
          ? 'booked installations and estimated churn.'
          : 'booked installations, with product assumptions from service month ' +
            monthName(plan.sales_model.assumptions_from.slice(0, 7)) +
            '.') +
      ' Recurring service income is billed in the following month; installation income and costs follow the installation month. Dated uplifts are additional one-off cash assumptions.';
  else if (actuals.sales_basis)
    $('forecast-note').textContent +=
      ' Full future months use a recurring monthly baseline plus planned growth, with billing-date swings averaged. Installations use a separate volume × price assumption. Extra receipts are explicit month uplifts.';
  if (model.warnings.length) $('forecast-note').textContent += ' ' + model.warnings.join(' ');
  $('horizon').value = String(plan.horizon);
  $('basis').textContent =
    (actuals.history_basis || '') +
    ' ' +
    actuals.basis +
    ' Forecast rules are assumptions, not confirmed future transactions.';
}
let reconciliationSource = null,
  reconciliationPlexus = null;
function renderReconciliation() {
  const data = actuals.reconciliation,
    section = $('reconciliation');
  section.hidden = false;
  if (reconciliationSource === actuals && reconciliationPlexus === plexusData) return;
  reconciliationSource = actuals;
  reconciliationPlexus = plexusData;
  if (actuals.provider === 'monzo') {
    section.innerHTML = `<summary>Imported bank balances</summary><div class="header-data-panel"><p>Available bank cash: <b>${money(actuals.cash)}</b> · ${dateName(actuals.as_of)}</p><p>Last import ${dateTimeName(actuals.import_completed_at)} · History from ${dateName(actuals.monzo_history_from)}</p>${(actuals.cash_accounts || []).map(account => `<p>${esc(account.name)}: ${money(account.balance)}${account.statement_as_of ? ` · Statement ${dateName(account.statement_as_of)}` : ''}</p>`).join('')}</div>`;
    return;
  }
  if (!actuals.import_completed_at && !actuals.data_updated_at) {
    section.innerHTML = '<summary>No bank data imported</summary>';
    return;
  }
  const balances = new Map((actuals.cash_accounts || []).map((a) => [a.name, a.balance]));
  if (!data) {
    section.innerHTML = '<summary>Reconciliation dates unavailable</summary>';
    return;
  }
  const primary = data.accounts.filter((a) => (actuals.cash_accounts || []).some((bank) => bank.id === a.id)).slice(0, 2);
  section.innerHTML = `<summary>Data & reconciliation</summary><div class="header-data-panel"><p><b>Latest reconciled entries</b></p><p>${primary.map((a) => `${esc(a.name)}: ${dateName(a.latest_reconciled_transaction)}`).join(' · ')}</p><p>Xero book cash: <b>${money(actuals.cash)}</b> · Bank Summary dated ${dateName(actuals.as_of)}.</p><p>Xero imported ${dateTimeName(actuals.import_completed_at || actuals.data_updated_at)}.</p><p>Plexus synced ${plexusData?.synced_at ? dateTimeName(plexusData.synced_at) : 'not yet'}.</p><p>These are the latest transactions marked reconciled. A complete bank-statement reconciliation through-date is not confirmed.</p><div class="reconciliation-table-scroll"><table class="reconciliation-table"><thead><tr><th>Cash account</th><th>Xero book balance</th><th>Latest recorded</th><th>Latest reconciled</th><th>Unreconciled</th></tr></thead><tbody>${data.accounts.map((a) => `<tr><th>${esc(a.name)}</th><td>${balances.has(a.name) ? money(balances.get(a.name)) : 'Unavailable'}</td><td>${dateName(a.latest_recorded_transaction)}</td><td>${dateName(a.latest_reconciled_transaction)}</td><td>${a.unreconciled_count}</td></tr>`).join('')}</tbody></table></div><p>Book balance versus imported cash movements: ${precise.format(Math.abs(actuals.control_difference || 0))} difference.</p></div>`;
}
function renderDataStatus() {
  renderSourceButtons();
  const warnings = (actuals.warnings || []).filter(
    (w) =>
      !(w.startsWith('Imported cash movements differ') && Math.abs(actuals.control_difference || 0) < 50),
  );
  // Coverage limitations remain available without occupying the forecast workspace.
  // Other import warnings retain their existing prominent presentation.
  const history = actuals.provider === 'monzo'
    ? warnings.filter(w => /history starts|combined history (?:starts|begins)|reconnect monzo to request older history/i.test(w))
    : [];
  const notice = $('history-notice');
  notice.hidden = history.length === 0;
  if (!history.length) notice.open = false;
  $('history-notice-details').textContent = history.join(' ');
  const prominent = warnings.filter(w => !history.includes(w));
  $('data-warning').hidden = prominent.length === 0;
  $('data-warning').textContent = prominent.join(' ');
  $('data-date').textContent =
    `${actuals.provider === 'monzo' ? 'Monzo balance' : 'Bank Summary'} dated ${dateName(actuals.as_of)} · Last import ${dateTimeName(actuals.import_completed_at || actuals.data_updated_at)}. ${actuals.nodes.filter((n) => n.kind === 'line').length.toLocaleString()} cash items.`;
}
function renderReview() {
  if (!model) return;
  const query = $('review-search').value.trim().toLowerCase();
  let rows = [...model.map.values()].filter(
    (n) =>
      n.kind === 'line' &&
      !n.director_commitment_id &&
      !n.known_bill &&
      !n.adjustment_for &&
      !n.forecast_source &&
      !n.sales_model_component &&
      (!query ||
        (
          pathOf(n) +
          ' ' +
          n.label +
          ' ' +
          (plan.rules[n.id]?.note || '') +
          ' ' +
          (plan.rules[n.id]?.reductions || []).map((c) => c.note).join(' ')
        )
          .toLowerCase()
          .includes(query)),
  );
  rows.sort(
    (a, b) =>
      Number(!!model.resolved.get(b.id)?.suggestion_changed) -
        Number(!!model.resolved.get(a.id)?.suggestion_changed) ||
      Number(!!plan.rules[a.id]) - Number(!!plan.rules[b.id]) ||
      Math.abs(b.history?.[actuals.latest_full_month] || 0) -
        Math.abs(a.history?.[actuals.latest_full_month] || 0),
  );
  $('review-items').innerHTML = `<div class="review-list">${
    rows
      .slice(0, reviewLimit)
      .map((n) => {
        const r = model.resolved.get(n.id),
          display = R.presentation(n, plan);
        return `<article class="review-item"><div><h3>${esc(display.name)}</h3>${display.subtitle ? `<p class="muted">${esc(display.subtitle)}</p>` : ''}<p class="muted">${esc(pathOf(n))}</p><p>${r.end ? `<b>Ends ${dateName(r.end)}</b> · ` : ''}${(r.reductions || []).map((c) => `<b>Reduces ${money(c.amount)} from ${dateName(c.start)}</b> · `).join('')}${n.transactions ? `${n.transactions} recorded movements · ` : ''}${esc(r.confidence || 'Manual forecast item')}${r.trend_monthly !== null && r.trend_monthly !== undefined ? ` · Recent monthly trend ${r.trend_monthly > 0 ? '+' : ''}${r.trend_monthly}%` : ''}</p></div><div class="review-item-action"><strong>${money(r.base)} <small>per occurrence</small></strong><button data-rule="${esc(n.id)}">${r.suggestion_changed ? 'Review updated pattern' : plan.rules[n.id] ? 'Edit rule' : 'Review rule'}</button></div></article>`;
      })
      .join('') || '<p>No matching items.</p>'
  }</div>`;
  $('more-review').hidden = rows.length <= reviewLimit;
}
const select = (name, label, options, value) =>
  `<label>${label}<select name="${name}">${options.map(([v, text]) => `<option value="${v}" ${String(value) === String(v) ? 'selected' : ''}>${text}</option>`).join('')}</select></label>`;
const input = (name, label, value, type = 'number', extra = '') =>
  `<label>${label}<input name="${name}" type="${type}" value="${esc(value ?? '')}" ${extra}></label>`;
// Controllers read live workspace bindings so asynchronous callbacks never retain
// a superseded model or imported snapshot. Only importing data and temporary loan
// creation replace these values; the forecast engine owns their calculations.
const workspaceState = {
  get actuals() {
    return actuals;
  },
  set actuals(value) {
    actuals = value;
  },
  get plan() {
    return plan;
  },
  get model() {
    return model;
  },
  set model(value) {
    model = value;
  },
  get plexusData() {
    return plexusData;
  },
  set plexusData(value) {
    plexusData = value;
  },
  get plexusWatch() {
    return plexusWatch;
  },
  set plexusWatch(value) {
    plexusWatch = value;
  },
  get loanEvidence() {
    return loanEvidence;
  },
  get viewStart() {
    return viewStart;
  },
  get activeLoanTab() {
    return activeLoanTab;
  },
  set activeLoanTab(value) {
    activeLoanTab = value;
  },
  get expanded() {
    return expanded;
  },
  get recurringLimit() {
    return recurringLimit;
  },
  get plexusSyncJob() {
    return plexusSyncJob;
  },
  set plexusSyncJob(value) {
    plexusSyncJob = value;
  },
};
const ruleEditor = CanonicalRuleEditorUI.create({
  state: workspaceState,
  $,
  R,
  esc,
  money,
  precise,
  monthName,
  dateName,
  input,
  select,
  pathOf,
  render,
  changed,
  switchTab,
  openStock: (id) => planningModelsView?.openStock(id),
  openSalesEditor,
  ruleSaved: (id) => loanWorkspace.ruleSaved(id),
});
const salesWorkspace = CanonicalSalesWorkspaceUI.create({
  state: workspaceState,
  $,
  R,
  S,
  esc,
  money,
  precise,
  monthName,
  dateName,
  dateTimeName,
  input,
  select,
  pathOf,
  render,
  changed,
  switchTab,
  api,
  alertError,
  renderSourceButtons,
});
const loanWorkspace = CanonicalLoanWorkspaceUI.create({
  state: workspaceState,
  $,
  R,
  esc,
  money,
  precise,
  monthName,
  dateName,
  dateTimeName,
  render,
  alertError,
  openEditor,
  renderBorrowing: () => planningModelsView?.renderBorrowing(),
  clearFinancingDetails: () => financingWorkspace.clearOpenedDetails(),
  editFinancingDetails: () => financingWorkspace.editOpenedDetails(),
  editMortgage: id => mortgageView?.open(id),
});
const financingWorkspace = CanonicalFinancingWorkspaceUI.create({
  state: workspaceState,
  $,
  R,
  esc,
  money,
  precise,
  dateName,
  monthName,
  render,
  changed,
  alertError,
  loanMetric: (...args) => loanWorkspace.loanMetric(...args),
  clearLoanDetails: () => loanWorkspace.clearOpenedDetails(),
});
// Keep entry points used by existing views and browser checks in the bootstrap.
function openEditor(...args) {
  const node = model?.map.get(args[0]);
  const mortgageId = node?.mortgage_id || model?.map.get(node?.reimbursement_of)?.mortgage_id;
  if (mortgageId && mortgageView) return mortgageView.open(mortgageId);
  return ruleEditor.openEditor(...args);
}
function renderRecurring() {
  return salesWorkspace.renderRecurring();
}
function renderProductCatalog() {
  return salesWorkspace.renderProductCatalog();
}
function openSalesEditor(...args) {
  return salesWorkspace.openSalesEditor(...args);
}
function checkPlexusSync() {
  if (!providerModules.plexus?.active) return;
  return salesWorkspace.checkPlexusSync();
}
function renderLoans() {
  return loanWorkspace.renderLoans();
}
function getLoanRecords() {
  return loanWorkspace.getLoanRecords();
}
function renderResearchEvidence(...args) {
  return loanWorkspace.renderResearchEvidence(...args);
}
function openLoanDetails(...args) {
  return loanWorkspace.openLoanDetails(...args);
}
function renderFinancingModels() {
  return financingWorkspace.renderFinancingModels();
}
function openFinancingEditor(...args) {
  return financingWorkspace.openFinancingEditor(...args);
}
function setModelEnabled(...args) {
  return financingWorkspace.setModelEnabled(...args);
}
function openFinancingDetails(...args) {
  return financingWorkspace.openFinancingDetails(...args);
}
// Each panel is built once per calculated model; navigation preserves its DOM.
const renderPanel = CanonicalViewRendering.panels({
  analysis: () => renderAnalysis(),
  valuation: () => valuationView.render(),
  strategy: () => strategyView.render(),
  forecast: () => forecastTable.render(),
  ledger: () => ledgerView.render(),
  reconcile: () => reconciliationView?.render(actuals),
  spending: () => { spendingView.render(); renderRetirementAssets(); },
  recurring: () => renderRecurring(),
  models: () => renderModels(),
  director: () => directorPayView.render(),
  bills: () => billsView?.render(),
  costs: () => costReviewView.render(),
  review: () => renderReview(),
  loans: () => renderLoans(),
});
// Editors can pass their already-validated calculation. Reuse it so rendering,
// panel caches and history capture all see the same model identity.
function render(calculated = null) {
  try {
    model = calculated?.map instanceof Map ? calculated : R.forecast(actuals, plan, { start: viewStart });
    updateForecastControls();
    renderFinancingModels();
    renderPanel(activeTab, model);
    projectionExceptionsView?.refresh();
    renderDataStatus();
    renderReconciliation();
    restoreDetails();
    $('error').hidden = true;
    forecastHistoryView?.schedule();
  } catch (error) {
    alertError(error);
    throw error;
  }
}
function updateModellingNavigation() {
  $('modelling-navigation').hidden = !modellingOpen;
  $('modelling-toggle').setAttribute('aria-expanded', String(modellingOpen));
  $('modelling-toggle').classList.toggle('is-current', modellingTabs.has(activeTab));
}
function availableTab(tab) {
  if (!workspaceTabs.includes(tab)) return 'analysis';
  const target = document.querySelector('[data-tab="' + tab + '"]');
  if (!target || (target.dataset.module && !providerModules[target.dataset.module]?.active)) return 'analysis';
  if (tab === 'reconcile' && !providerModules.monzo?.enabled) return 'analysis';
  if (tab === 'spending' && actuals?.provider !== 'monzo') return 'analysis';
  return tab;
}
// Tab changes draw only a missing panel; navigation never recalculates money.
// Resolve enabled feature tabs and render the chosen panel using the current model.
function switchTab(tab, bringIntoView = false) {
  tab = availableTab(tab);
  if (!$('forecast-panel').hidden)
    forecastPosition = {
      left: $('forecast-scroll').scrollLeft,
      top: $('forecast-scroll').scrollTop,
      column: Math.round($('forecast-scroll').scrollLeft / (forecastColumnWidth || 142)),
    };
  activeTab = tab;
  if (bringIntoView) modellingOpen = modellingTabs.has(tab);
  updateModellingNavigation();
  for (const b of document.querySelectorAll('[data-tab]')) {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  for (const name of workspaceTabs)
    $(name + '-panel').hidden = name !== tab;
  $('cashflow-view-controls').hidden = !['analysis', 'forecast', 'ledger', 'models', 'director'].includes(
    tab,
  );
  const drawn = renderPanel(tab, model);
  if (tab === 'forecast') {
    fitForecastColumns(
      forecastPosition.column ??
        Math.round(forecastPosition.left / (forecastColumnWidth || (innerWidth <= 700 ? 122 : 142))),
    );
    $('forecast-scroll').scrollTop = forecastPosition.top;
  }
  restoreDetails();
  const tools = $('forecast-tools');
  if (tools) {
    tools.hidden = !['analysis', 'forecast', 'ledger', 'models', 'director'].includes(tab);
    if (tools.hidden) tools.open = false;
  }
  rememberView();
  if (drawn && ['analysis', 'loans'].includes(tab)) forecastHistoryView?.schedule();
  if (bringIntoView)
    document.querySelector('.workspace-tabs').scrollIntoView({
      block: 'start',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
}
// Poll the import worker and only replace the calculated inputs when a newer bank snapshot is available.
async function checkSync() {
  if (!providerModules.xero?.active && !providerModules.monzo?.connected && !providerModules.monzo?.temporary_ready) return;
  try {
    const job = await api('sync');
    xeroSyncJob = job;
    renderSourceButtons();
    const active = ['queued', 'running', 'paused'].includes(job.status);
    $('refresh').disabled = active || (job.next_allowed && job.next_allowed > Date.now() / 1000);
    $('sync-status').hidden = !active && job.status !== 'error';
    $('sync-status').textContent = job.message || '';
    if (job.status === 'paused' && job.retry_after)
      $('sync-status').textContent +=
        ' Next attempt after ' +
        new Date(job.retry_after * 1000).toLocaleTimeString('en-GB', {
          hour: '2-digit',
          minute: '2-digit',
        }) +
        '.';
    if (
      job.status === 'complete' &&
      job.as_of &&
      actuals &&
      Date.parse(job.completed_at) > Date.parse(actuals.generated_at)
    ) {
      const latest = await api('actuals');
      if (!CanonicalViewRendering.sameBankSnapshot(actuals, latest)) {
        actuals = latest;
        if (plexusData?.synced_at) actuals.plexus = plexusData;
        render();
      }
    }
    clearTimeout(syncTimer);
    if (active) syncTimer = setTimeout(checkSync, 4000);
  } catch (error) {
    $('sync-status').hidden = false;
    $('sync-status').textContent = error.message;
  }
}
$('refresh').onclick = async () => {
  try {
    $('refresh').disabled = true;
    await api('refresh', {});
    checkSync();
  } catch (error) {
    $('refresh').disabled = false;
    alertError(error);
  }
};
function navigateMonth(month) {
  const min = CanonicalAccountBalances.firstMonth(actuals),
    max = R.monthAdd(actuals.as_of, 120);
  const next = month < min ? min : month > max ? max : month;
  if (viewStart === next && model.months[0] === next && model.months.length === plan.horizon) return;
  viewStart = next;
  render();
  rememberView();
}
$('earlier').onclick = () => navigateMonth(R.monthAdd(model.months[0], -plan.horizon));
$('later').onclick = () => navigateMonth(R.monthAdd(model.months[0], plan.horizon));
$('view-today').onclick = () => navigateMonth(actuals.as_of.slice(0, 7));
$('view-history').onclick = () => {
  plan.horizon = 12;
  navigateMonth(R.monthAdd(actuals.as_of, -11));
};
$('view-start').onchange = () => {
  if (/^20[0-9]{2}-[0-9]{2}$/.test($('view-start').value)) navigateMonth($('view-start').value);
};
function changeVisibleMonth() {
  const year = Number($('view-year').value);
  if (!Number.isInteger(year) || year < 2000 || year > 2099) {
    updateForecastControls();
    return;
  }
  navigateMonth(year + '-' + $('view-month').value);
}
$('view-month').onchange = changeVisibleMonth;
$('view-year').onchange = changeVisibleMonth;
$('horizon').onchange = () => {
  if (!plan) return;
  plan.horizon = Number($('horizon').value);
  render();
  rememberView();
};
$('recurring-search').oninput = () => {
  recurringLimit = 60;
  renderRecurring();
  rememberView();
};
$('recurring-filter').onchange = () => {
  recurringLimit = 60;
  renderRecurring();
  rememberView();
};
$('more-recurring').onclick = () => {
  recurringLimit += 60;
  renderRecurring();
  rememberView();
};
$('review-search').oninput = () => {
  reviewLimit = 75;
  renderReview();
  rememberView();
};
$('more-review').onclick = () => {
  reviewLimit += 75;
  renderReview();
  rememberView();
};
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => switchTab(b.dataset.tab, true);
if ($('open-reconciliation')) $('open-reconciliation').onclick = () => { $('open-reconciliation').closest('details').open = false; switchTab('reconcile', true); };
$('modelling-toggle').onclick = () => {
  modellingOpen = !modellingOpen;
  updateModellingNavigation();
  rememberView();
};
document.querySelector('.workspace-nav').addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && modellingOpen) {
    event.preventDefault();
    modellingOpen = false;
    updateModellingNavigation();
    $('modelling-toggle').focus();
    rememberView();
  }
});
document.addEventListener('click', (event) => {
  const loanTab = event.target.closest('[data-loan-tab]');
  if (loanTab) {
    activeLoanTab = loanTab.dataset.loanTab;
    renderLoans();
    rememberView();
    return;
  }
  const toggle = event.target.closest('button[data-toggle-financing]');
  if (toggle) {
    setModelEnabled(toggle.dataset.toggleFinancing, toggle.getAttribute('aria-pressed') !== 'true', toggle);
    return;
  }
  const manage = event.target.closest('[data-manage-financing]');
  if (manage) {
    activeLoanTab = 'offers';
    switchTab('loans', true);
    requestAnimationFrame(() => $('financing-models').scrollIntoView({ block: 'start' }));
    return;
  }
  const financing = event.target.closest('[data-financing-model]');
  if (financing) {
    openFinancingEditor(financing.dataset.financingModel);
    return;
  }
  const modelDetail = event.target.closest('[data-open-financing]');
  if (modelDetail) {
    openFinancingDetails(modelDetail.dataset.openFinancing);
    return;
  }
  const note = event.target.closest('[data-row-note]');
  if (note) {
    openRowNotes(note.dataset.rowNote);
    return;
  }
  const editNote = event.target.closest('[data-edit-row-note]');
  if (editNote) {
    $('row-notes-dialog').close();
    openEditor(editNote.dataset.editRowNote);
    return;
  }
  if (event.target.closest('[data-recurring]')) {
    switchTab('recurring');
    return;
  }
  const expand = event.target.closest('[data-expand],[data-row-expand]');
  if (expand && !event.target.closest('.rule-chip')) {
    const id = expand.dataset.expand || expand.dataset.rowExpand;
    forecastTable.toggle(id);
    rememberView();
    return;
  }
  const cell = event.target.closest('[data-cell-rule]');
  if (cell) {
    const node = model.map.get(cell.dataset.cellRule);
    if (node?.stock_model_id) planningModelsView?.openStock(node.stock_model_id);
    else if (node?.director_commitment_id) directorCommitmentsView?.open(node.director_commitment_id);
    else if (node?.known_bill) billsView?.open(node.bill_id);
    else if (node?.financing_model_id) openFinancingEditor(node.financing_model_id);
    else openEditor(cell.dataset.cellRule);
    return;
  }
  const commitment = event.target.closest('[data-commitment]');
  if (commitment) {
    directorCommitmentsView?.open(commitment.dataset.commitment);
    return;
  }
  const bill = event.target.closest('[data-bill]');
  if (bill) {
    billsView?.open(bill.dataset.bill);
    return;
  }
  if (event.target.closest('[data-sales-model]')) {
    openSalesEditor();
    return;
  }
  const rule = event.target.closest('[data-rule]');
  if (rule) {
    openEditor(rule.dataset.rule);
    return;
  }
  const loan = event.target.closest('[data-open-loan]');
  if (loan) {
    openLoanDetails(loan.dataset.openLoan);
    return;
  }
});
$('export-csv').onclick = () => {
  if (!model) return;
  const quote = (s) => '"' + String(s).replace(/"/g, '""') + '"';
  const label = (s) => quote(/^[=+\-@\t\r]/.test(s) ? "'" + s : s);
  const rows = [
    ['Cashflow item', ...model.months.map(monthName)],
    ['Opening cash', ...CanonicalAccountBalances.combined(actuals, model, model.opening)],
  ];
  for (const node of model.map.values()) rows.push([pathOf(node), ...model.values.get(node.id)]);
  rows.push(
    ['Net cash movement', ...CanonicalAccountBalances.combined(actuals, model, model.net)],
    ['Bank reconciliation / opening adjustment', ...model.positionAdjustments],
    ...CanonicalAccountBalances.closingRows(actuals, model).map(row => [row.name, ...row.values]),
  );
  download(
    'canonical-cashflow.csv',
    rows
      .map((row) =>
        row
          .map((v, j) => (j === 0 ? label(String(v)) : typeof v === 'number' ? v.toFixed(2) : quote(v ?? '')))
          .join(','),
      )
      .join('\r\n'),
    'text/csv',
  );
};
// Analysis receives current state and callbacks; it owns no financial assumptions.
const analysisView = CanonicalAnalysisView.create({
  $,
  R,
  money,
  monthName,
  dateName,
  esc,
  getState: () => ({ actuals, plan, model, loanEvidence, modules: providerModules }),
  getLoanRecords,
  reviewLoanTerms: () => {
    activeLoanTab = 'existing';
    switchTab('loans', true);
  },
});
function renderAnalysis() {
  analysisView.render();
}
function renderRetirementAssets() {
  const assets = actuals.retirement_assets || [];
  $('retirement-assets').hidden = !assets.length;
  $('retirement-assets-list').innerHTML = assets.map(asset => `<article class="retirement-asset"><div><strong>${esc(asset.name)}</strong><small>${esc(asset.provider)} · valuation ${dateName(asset.as_of)}</small><small>Retirement access planning age ${esc(asset.access_age ?? 'not entered')}${asset.access_age ? '+' : ''}</small></div><strong class="retirement-asset-value">${precise.format(asset.value)}</strong><dl><div><dt>Net contributions</dt><dd>${precise.format(asset.contributions || 0)}</dd></div><div><dt>Returns after fees</dt><dd>${precise.format(asset.returns || 0)}</dd></div><div><dt>Monthly contribution</dt><dd>${precise.format(asset.monthly_contribution || 0)}</dd></div></dl><details data-transient><summary>Recorded pension contributions and credits</summary><div class="table-scroll"><table class="spending-table"><thead><tr><th>Date</th><th>Description</th><th>Amount</th></tr></thead><tbody>${(asset.history || []).map(row => `<tr><th>${dateName(row.date)}</th><td>${esc(row.description)}</td><td>${precise.format(row.amount)}</td></tr>`).join('')}</tbody></table></div></details><p class="spending-note">Restricted retirement assets are tracked separately from available cash and monthly outgoings.</p></article>`).join('');
}
let xeroSyncJob = null,
  plexusSyncJob = null;
const sourceDate = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Europe/London',
});
function renderSourceButton(id, name, stamp, job) {
  const button = $(id);
  if (!button) return;
  const parsed = Date.parse(stamp),
    valid = Number.isFinite(parsed),
    stale =
      valid &&
      (id === 'refresh'
        ? Boolean(job?.next_allowed && Date.now() / 1000 > job.next_allowed + 900)
        : Date.now() - parsed > 86400000),
    active = ['queued', 'running', 'paused'].includes(job?.status);
  const readyAt = job?.next_allowed || 0,
    cooling = readyAt > Date.now() / 1000;
  const sameDay =
    valid &&
    new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'numeric',
      year: 'numeric',
      timeZone: 'Europe/London',
    }).format(new Date(parsed)) ===
      new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'numeric',
        year: 'numeric',
        timeZone: 'Europe/London',
      }).format(new Date(Date.now()));
  const label = active
    ? 'Updating ' + name + '…'
    : cooling
      ? name + (sameDay ? ' updated today' : ' updated')
      : 'Fetch ' + name + ' latest';
  button.disabled = active || cooling;
  button.classList.add('source-refresh');
  button.classList.toggle('is-stale', stale);
  button.innerHTML = `<span class="sync-button-label">${label}</span>${valid ? `<time class="sync-button-date" datetime="${esc(new Date(parsed).toISOString())}">${esc(sourceDate.format(new Date(parsed)))}</time>` : '<span class="sync-button-date">Not synced yet</span>'}`;
  const description = valid
    ? 'Last updated ' + dateTimeName(stamp) + (stale ? ' · update overdue.' : '.')
    : 'No successful sync recorded.';
  button.setAttribute('aria-label', label + '. ' + description);
  button.title =
    description +
    (cooling
      ? ' Next update available ' +
        dateTimeName(new Date(readyAt * 1000).toISOString()) +
        (id === 'refresh' ? ' (automatic sync at 08:00 and 18:00 UK time).' : ' (provider rate limit).')
      : '');
}
function renderSourceButtons() {
  for (const button of document.querySelectorAll('[data-module]')) button.hidden = !providerModules[button.dataset.module]?.active;
  const monzo = providerModules.monzo;
  const monzoReady = monzo?.enabled && (monzo.connected || monzo.temporary_ready);
  const monzoNeedsSetup = monzo?.enabled && !monzoReady;
  if ($('monzo-setup')) $('monzo-setup').hidden = !monzoNeedsSetup;
  if ($('ledger-monzo-setup')) $('ledger-monzo-setup').hidden = !monzoNeedsSetup;
  $('refresh').hidden = !providerModules.xero?.active && !monzoReady;
  $('plexus-refresh').hidden = !providerModules.plexus?.active;
  renderSourceButton(
    'refresh',
    providerModules.monzo?.enabled ? 'Monzo' : 'Xero',
    actuals?.import_completed_at || actuals?.data_updated_at,
    xeroSyncJob,
  );
  renderSourceButton('plexus-refresh', 'Plexus', plexusData?.synced_at, plexusSyncJob);
}
renderSourceButtons();
setInterval(renderSourceButtons, 60000);
// An already-open page may still have the previous script list during a release.
const billsView =
  typeof CanonicalPayablesUI === 'undefined'
    ? null
    : CanonicalPayablesUI.create({
        getState: () => ({ actuals, plan, model }),
        $,
        esc,
        money,
        dateName,
        monthName,
        changed,
        renderWorkspace: render,
        alertError,
      });
const modelsView =
  typeof CanonicalModelsView === 'undefined'
    ? null
    : CanonicalModelsView.create({
        getState: () => ({ actuals, plan, model }),
        $,
        esc,
        money,
        monthName,
      });
const timingView =
  typeof CanonicalTimingView === 'undefined'
    ? null
    : CanonicalTimingView.create({
        getState: () => ({ actuals, plan, model }),
        $,
        esc,
        money,
        dateName,
        monthName,
        changed,
        renderWorkspace: render,
        alertError,
      });
function renderAnnualEvents() {
  const rows = plan.manuals.filter((node) => node.parent === 'group:sales:annual-events');
  $('add-annual-event').disabled = !model.map.has('group:sales:annual-events');
  $('annual-event-rules').innerHTML = rows
    .map((node) => {
      const rule = plan.rules[node.id] || {};
      return `<article class="annual-event-rule"><div><strong>${esc(node.label)}</strong><small>${dateName(rule.anchor)} · ${rule.frequency === 'annual' ? 'Every year' : 'One off'}</small></div><strong>${money(rule.base || 0)}</strong><button type="button" data-rule="${esc(node.id)}">Edit rule</button></article>`;
    })
    .join('');
}
function renderDirectorPay() {
  const rows = plan.manuals.filter((node) => node.director_pay);
  $('director-pay-rules').innerHTML = rows
    .map((node) => {
      const rule = plan.rules[node.id] || {};
      return `<article class="annual-event-rule"><div><strong>${esc(node.label)}</strong><small>From ${dateName(rule.anchor)}${rule.end ? ' · until ' + dateName(rule.end) : ''}${rule.frequency === 'excluded' ? ' · excluded' : ''}</small></div><strong>${money(rule.base || 0)} / month</strong><button type="button" data-rule="${esc(node.id)}">Edit rule</button></article>`;
    })
    .join('');
}
const directorCommitmentsView =
  typeof CanonicalDirectorCommitmentsUI === 'undefined'
    ? null
    : CanonicalDirectorCommitmentsUI.create({
        getState: () => ({ actuals, plan, model, loanEvidence }),
        $,
        esc,
        money,
        dateName,
        monthName,
        changed,
        renderWorkspace: render,
        alertError,
      });
const projectionExceptionsView = globalThis.CanonicalProjectionExceptionsUI?.create({
  getState: () => ({ actuals, plan, model, loanEvidence }),
  $,
  esc,
  money,
  precise,
  changed: () => changed(),
  renderWorkspace: render,
});
const planningModelsView = globalThis.CanonicalPlanningModelsUI?.create({
  getState: () => ({ actuals, plan, model }),
  $,
  esc,
  money,
  precise,
  dateName,
  monthName,
  changed,
  renderWorkspace: render,
  openRule: openEditor,
  openLoan: openLoanDetails,
});
function renderModels() {
  planningModelsView?.render();
  renderAnnualEvents();
  renderProductCatalog();
  if (!plan.sales_model?.enabled) {
    const r = plan.rules['sales:recurring'] || {},
      n = plan.rules['sales:non_recurring'] || {};
    $('recurring-summary').innerHTML = [
      ['Recurring baseline', money(r.base ?? R.recurringRunRate(actuals))],
      ['Net monthly increase', money(r.increment || 0)],
      ['Installation cash / month', money((n.units || 0) * (n.unit_price || 0))],
    ]
      .map(([label, value]) => `<div><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`)
      .join('');
  }
  $('sales-model-mode').value = plan.sales_model?.enabled ? 'products' : 'fixed';
  modelsView?.render();
  const churn = model.productProjection?.churnModel;
  $('churn-scaling-basis').textContent =
    churn?.mode === 'connections'
      ? `${S.stats({ ...plan.sales_model, growth_rules: [], overrides: {} }, plan.sales_model.start.slice(0, 7)).connections.toLocaleString('en-GB', { maximumFractionDigits: 1 })} installs / month in the base mix, before named growth scenarios. Churn: ${churn.reference_stops.toLocaleString('en-GB', { maximumFractionDigits: 2 })} ceases at ${Math.round(churn.reference_connections).toLocaleString('en-GB')} connections (${churn.monthly_rate.toFixed(2)}% / month), scaled with the active base. Forecast assumptions; recorded history stays unchanged. Live count dated ${dateName(actuals.plexus?.active_connections_as_of?.slice(0, 10))}.`
      : churn?.basis || '';
  timingView?.render();
}
const strategyView = CanonicalStrategyView.create({ api, $, esc });
const valuationView = CanonicalValuationView.create({
  getState: () => ({ actuals, plan, model, loanEvidence }),
  api,
  $,
  esc,
  money,
  monthName,
});
const directorPayView = CanonicalDirectorPayUI.create({
  $,
  esc,
  money,
  monthName,
  dateName,
  getState: () => ({ actuals, plan, model }),
  renderCommitments: () => directorCommitmentsView?.render(),
  renderLegacy: renderDirectorPay,
  save: (config) => {
    const previous = plan.director_pay;
    try {
      plan.director_pay = config;
      render();
      changed();
    } catch (e) {
      plan.director_pay = previous;
      render();
      throw e;
    }
  },
});
const spendingView = CanonicalHouseholdSpending.create({ $, esc, money, getState: () => ({ actuals, plan, model }),
  forecast: (snapshot, rules) => R.forecast(snapshot, rules, { start: snapshot.as_of.slice(0, 7), horizon:13 }) });
const costReviewView = CanonicalCostReview.create({
  getState: () => ({ plan }),
  $,
  esc,
  money: amount => precise.format(amount),
  changed,
});
const checksView =
  typeof CanonicalChecksUI === 'undefined'
    ? null
    : CanonicalChecksUI.create({
        money,
        getWorkspace: () => ({
          actuals,
          plan,
          model,
          revision,
          pending,
          saving,
          saveBlocked,
        }),
        prepareViews: () => {
          forecastTable.render();
          renderAnalysis();
        },
      });
const ledgerView = CanonicalLedgerUI.create({
  $,
  api,
  esc,
  money,
  precise,
  dateName,
  getState: () => ({ actuals, plan, model }),
  remember: rememberView,
  saved: savedView?.ledger || {},
});
const mortgageView = globalThis.CanonicalMortgageUI?.create({
  $, api, getState: () => ({ actuals }),
  async onUpdated(id) {
    actuals = await api('actuals');
    if (plexusData?.synced_at) actuals.plexus = plexusData;
    render();
    const loan = actuals.loans?.find(item => item.mortgage?.id === id);
    if (loan) { activeLoanTab = 'existing'; switchTab('loans'); loanWorkspace.openLoanDetails(loan.name); }
  },
});
const requestedView = new URLSearchParams(location.search);
let reconciliationReload = false;
const reconciliationView = globalThis.CanonicalReconciliationView?.create({
  initialFilters: Object.fromEntries(['month','category','direction','status'].map(key => [key,requestedView.get(key)])),
  async onApplied(revision) {
    if (!actuals || actuals.provider !== 'monzo' || reconciliationReload || revision <= (actuals.reconciliation_revision ?? -1)) return;
    reconciliationReload = true;
    try {
      actuals = await api('actuals');
      if (plexusData?.synced_at) actuals.plexus = plexusData;
      render();
    } catch (error) { $('reconcile-save-status').textContent = 'Changes saved. Reload the dashboard to view the updated Cashflow.'; }
    finally { reconciliationReload = false; }
  },
});
const forecastHistoryView = globalThis.CanonicalForecastHistoryUI?.create({
  getState: () => ({
    actuals,
    plan,
    model,
    loanEvidence,
    revision,
    pending,
    saving,
    saveBlocked,
    savedPlanMatches: plan && historyPlanKey(plan) === historySavedPlanKey,
    hashes: { ...historyDataHashes },
  }),
  api,
  $,
  esc,
  money,
  monthName,
  dateTimeName,
});
if (!checksView && $('run-checks'))
  $('run-checks').onclick = () => alertError(Error('Reload the workspace to load the checks runner.'));
(async () => {
  try {
    [actuals, plan, plexusData, loanEvidence, plexusWatch, providerModules] = await Promise.all([
      api('actuals'),
      api('rules'),
      api('plexus'),
      api('loan-evidence'),
      api('plexus-watch'),
      api('modules'),
    ]);
    if (plexusData?.synced_at) actuals.plexus = plexusData;
    renderSourceButtons();
    plan.opening = null;
    plan.rules = { ...plan.rules };
    plan.manuals = plan.manuals || [];
    plan.groups = plan.groups || [];
    revision = plan.revision;
    if (savedView) {
      if ($('analysis-financing-events'))
        $('analysis-financing-events').checked = savedView.financingEvents === true;
      expanded = new Set(
        Array.isArray(savedView.expanded)
          ? savedView.expanded.filter((id) => typeof id === 'string').slice(0, 10000)
          : [],
      );
      if ([1, 6, 12, 24, 36, 48, 60].includes(savedView.horizon)) plan.horizon = savedView.horizon;
      if (/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(savedView.start || ''))
        viewStart =
          savedView.start < CanonicalAccountBalances.firstMonth(actuals)
            ? CanonicalAccountBalances.firstMonth(actuals)
            : savedView.start > R.monthAdd(actuals.as_of, 120)
              ? R.monthAdd(actuals.as_of, 120)
              : savedView.start;
      for (const [id, key] of [
        ['recurring-search', 'recurringSearch'],
        ['review-search', 'reviewSearch'],
      ])
        if (typeof savedView[key] === 'string') $(id).value = savedView[key].slice(0, 500);
      $('recurring-filter').value = savedView.recurringFilter === 'ending' ? 'ending' : 'all';
      if (Number.isInteger(savedView.reviewLimit))
        reviewLimit = Math.max(75, Math.min(10000, savedView.reviewLimit));
      if (Number.isInteger(savedView.recurringLimit))
        recurringLimit = Math.max(60, Math.min(10000, savedView.recurringLimit));
    } else if (actuals.sales_basis) expanded.add('sales');
    const requestedTab = requestedView.get('view');
    const hasRequestedTab = workspaceTabs.includes(requestedTab);
    activeTab = availableTab(hasRequestedTab ? requestedTab : savedView?.tab);
    if (actuals.loans?.some(loan => loan.mortgage) && activeLoanTab === 'offers') activeLoanTab = 'existing';
    if (requestedTab === 'loans') activeLoanTab = 'existing';
    if (hasRequestedTab) modellingOpen = modellingTabs.has(activeTab);
    render();
    switchTab(activeTab);
    $('loading-status')?.remove();
    if (savedView?.scroll) {
      fitForecastColumns(
        Number.isFinite(savedView.scroll.column)
          ? savedView.scroll.column
          : Math.round((Number(savedView.scroll.left) || 0) / (innerWidth <= 700 ? 122 : 142)),
      );
      $('forecast-scroll').scrollTop = Number(savedView.scroll.top) || 0;
    }
    if (!requestedView.get('view') && Number.isFinite(savedView?.pageY)) requestAnimationFrame(() => window.scrollTo(0, savedView.pageY));
    rememberView();
    $('save-status').textContent = '';
    checkSync();
    checkPlexusSync();
  } catch (error) {
    $('loading-status')?.remove();
    alertError(error);
    $('refresh').disabled = false;
  }
})();
