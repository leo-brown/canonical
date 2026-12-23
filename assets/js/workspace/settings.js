/** Manage private workspace/provider settings, Monzo authorisation and import status in the browser. */
'use strict';
const form = document.getElementById('settings-form'),
  fields = document.getElementById('settings-fields'),
  status = document.getElementById('settings-status');
let revision = 0, moduleNames = [], savedMonzo = {}, savedXero = {};
const callbackResult = new URLSearchParams(location.search).get('monzo');
const xeroCallbackResult = new URLSearchParams(location.search).get('xero');
const callbackMessages = {
  connected: 'Monzo connected. Approve access in the Monzo app to start importing history.',
  invalid: 'Authorisation expired or was cancelled. Start Connect Monzo again and complete the browser flow in the same browser.',
  failed: 'Monzo could not complete the connection. Check the confidential OAuth credentials and registered callback URL, then retry.',
  busy: 'An import was running when Monzo returned. Wait for the update to finish, then reconnect Monzo.',
};
const featureLabels = {valuation: 'Valuation', strategy: 'Strategy', pipeline: 'Sales pipeline', sales_models: 'Sales assumptions', director_pay: 'Director pay', cost_review: 'Cost review', household: 'Household buffer'};
async function request(data) {
  const response = await fetch(form.dataset.api, {
    credentials: 'same-origin',
    cache: 'no-store',
    method: data ? 'POST' : 'GET',
    headers: data
      ? {
          'Content-Type': 'application/json',
          'X-CSRF-Token': document.querySelector('meta[name=csrf-token]').content,
        }
      : {},
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Settings could not be loaded.');
  return result;
}
function render(data) {
  revision = data.revision;
  moduleNames = Object.keys(data.modules);
  const features = document.getElementById('feature-modules');
  features.replaceChildren();
  for (const name of moduleNames) {
    if (!['xero', 'monzo', 'plexus'].includes(name)) {
      const label = document.createElement('label'), input = document.createElement('input');
      input.type = 'checkbox'; input.name = name + '_enabled';
      label.append(input, document.createTextNode(' ' + (featureLabels[name] || name))); features.append(label);
    }
    form.elements[name + '_enabled'].checked = data.modules[name].enabled;
  }
  const bank = document.getElementById('settings-bank');
  bank.replaceChildren(new Option('Automatic', ''));
  for (const account of data.bank_accounts || [])
    if (account.current) bank.add(new Option(account.name, account.id));
  for (const [key, value] of Object.entries({
    company_name: data.company_name,
    workspace_preset: data.workspace_preset, household_buffer: data.household_buffer,
    ...data.xero,
    ...data.plexus,
  }))
    if (form.elements.namedItem(key)) form.elements.namedItem(key).value = value;
  const statementAccounts = (data.bank_accounts || []).filter(account => account.source === 'statement');
  const statementSection = document.getElementById('statement-settings');
  const statementList = document.getElementById('statement-account-list');
  statementSection.hidden = !statementAccounts.length;
  statementList.replaceChildren();
  for (const account of statementAccounts) {
    const row = document.createElement('p');
    const balance = new Intl.NumberFormat('en-GB', {style:'currency',currency:'GBP'}).format(account.balance);
    row.textContent = `${account.name} · ${balance} · statement history ${account.coverage_start} to ${account.statement_as_of}`;
    statementList.append(row);
  }
  const monzo = data.monzo || {};
  savedMonzo = monzo;
  renderReserveSettings(monzo, data.modules.monzo?.enabled);
  for (const name of ['client_id', 'redirect_uri', 'report_start'])
    form.elements['monzo_' + name].value = monzo[name] || '';
  if (!form.elements.monzo_redirect_uri.value && location.protocol === 'https:')
    form.elements.monzo_redirect_uri.value = new URL('oauth/monzo_callback.php', location.href).href;
  form.elements.monzo_client_secret.value = '';
  form.elements.monzo_playground_token.value = '';
  form.elements.monzo_category_overrides.value = Object.entries(monzo.category_overrides || {}).map(([payee, category]) => `${payee} = ${category}`).join('\n');
  const accounts = document.getElementById('monzo-accounts');
  const chosen = monzo.account_ids || [];
  const availableAccounts = monzo.accounts || [];
  accounts.replaceChildren();
  for (const account of availableAccounts) {
    const option = new Option(account.name, account.id, false, chosen.includes(account.id));
    option.dataset.coverage = accountCoverage(account);
    accounts.add(option);
  }
  for (const id of chosen) if (!availableAccounts.some(account => account.id === id))
    accounts.add(new Option('Previously selected account', id, false, true));
  renderMonzoAccountOptions();
  renderMonzoPrimary(monzo.primary_bank_id || '');
  const enabled = data.modules.monzo?.enabled;
  const connection = document.getElementById('monzo-connection');
  connection.textContent = monzo.credential_problem || (monzo.connected ? 'OAuth connection saved. Approve access in the Monzo app if prompted.' : monzo.secret_configured ? 'OAuth credentials saved. Connect Monzo to authorise access.' : 'Enter the client ID and client secret from Monzo Developer Tools, then click Connect Monzo.');
  connection.classList.toggle('monzo-credential-warning', !!monzo.credential_problem);
  document.getElementById('monzo-temporary-status').textContent = temporaryTokenStatus(monzo);
  document.getElementById('monzo-playground-forget').disabled = !monzo.temporary_ready;
  document.getElementById('monzo-playground').disabled = false;
  document.getElementById('monzo-connect').disabled = false;
  document.getElementById('monzo-connect').textContent = monzo.connected ? 'Reconnect Monzo' : 'Connect Monzo';
  document.getElementById('monzo-sync').disabled = !enabled || !(monzo.connected || monzo.temporary_ready);
  document.getElementById('monzo-disconnect').disabled = !monzo.connected;
  document.getElementById('monzo-status').textContent = monzo.status || '';
  if (['queued', 'running', 'paused'].includes(monzo.job)) followMonzoStatus();
  form.elements.client_secret.value = '';
  form.elements.api_key.value = '';
  savedXero = data.xero;
  form.elements.xero_auth_mode.value = data.xero.auth_mode || 'client_credentials';
  form.elements.xero_redirect_uri.value = data.xero.redirect_uri || '';
  renderXeroMode();
  document.getElementById('xero-connect').textContent = data.xero.connected ? 'Reconnect Xero' : 'Connect Xero';
  document.getElementById('plexus-connection').textContent = data.plexus.key_configured
    ? 'API key saved securely.'
    : 'No API key saved.';
  document.getElementById('settings-schedule').textContent = data.schedule;
  const storage = document.getElementById('settings-storage');
  storage.replaceChildren();
  for (const [label, value] of Object.entries(data.storage)) {
    const term = document.createElement('dt'),
      detail = document.createElement('dd');
    term.textContent = label.replaceAll('_', ' ');
    detail.textContent = value;
    storage.append(term, detail);
  }
  fields.disabled = false;
}
// Send the edited module settings with the current revision, preserving server-held secrets when their inputs are blank.
async function saveSettings() {
  fields.disabled = true;
  status.textContent = 'Saving…';
  try {
    const value = (name) => form.elements.namedItem(name).value;
    const result = await request({
      revision,
      company_name: value('company_name'),
      workspace_preset: value('workspace_preset'), household_buffer: Number(value('household_buffer')),
      modules: Object.fromEntries(moduleNames.map(name => [name, {enabled: form.elements[name + '_enabled'].checked}])),
      xero: {
        client_id: value('client_id'),
        primary_bank_id: value('primary_bank_id'),
        client_secret: value('client_secret'),
        auth_mode: value('xero_auth_mode'),
        redirect_uri: value('xero_redirect_uri'),
        report_start: value('report_start'),
        max_calls: Number(value('max_calls')),
        pause_seconds: Number(value('pause_seconds')),
      },
      monzo: {
        client_id: value('monzo_client_id'), client_secret: value('monzo_client_secret'),
        redirect_uri: value('monzo_redirect_uri'), report_start: value('monzo_report_start'),
        account_ids: [...form.elements.monzo_account_ids.selectedOptions].map(option => option.value),
        primary_bank_id: value('monzo_primary_bank_id'),
        category_overrides: monzoOverrides(value('monzo_category_overrides')),
      },
      plexus: { base_url: value('base_url'), api_key: value('api_key'), account_id: value('account_id') },
    });
    accountSelectionDirty = false;
    render(result);
    status.textContent = 'Settings saved. No data fetch was started.';
    return result;
  } catch (error) {
    fields.disabled = false;
    status.textContent = error.message;
    throw error;
  }
}
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  await saveSettings().catch(() => {});
});
request()
  .then((data) => {
    render(data);
    status.textContent = '';
    if (callbackMessages[callbackResult] && (callbackResult !== 'connected' || !data.monzo?.status)) monzoStatus.textContent = callbackMessages[callbackResult];
    if (xeroCallbackResult) document.getElementById('xero-oauth-status').textContent = xeroCallbackResult === 'connected'
      ? 'Xero connected. Check the organisation above, then request the first import from the dashboard.'
      : 'Xero could not complete authorisation. Check the saved credentials and registered callback URL, then reconnect.';
  })
  .catch((error) => {
    status.textContent = error.message;
  });

form.elements.workspace_preset.addEventListener('change', () => {
  for (const name of Object.keys(featureLabels)) form.elements[name + '_enabled'].checked = (name === 'household') === (form.elements.workspace_preset.value === 'personal');
});

function renderXeroMode() {
  const oauth = form.elements.xero_auth_mode.value === 'oauth';
  document.getElementById('xero-redirect-label').hidden = !oauth;
  document.getElementById('xero-oauth-actions').hidden = !oauth;
  if (oauth && !form.elements.xero_redirect_uri.value && location.protocol === 'https:') {
    form.elements.xero_redirect_uri.value = new URL('oauth/xero_callback.php', location.href).href;
  }
  document.getElementById('xero-connection').textContent = oauth
    ? (savedXero.connected ? 'Connected to ' + savedXero.tenant_name + '. Tokens renew automatically.'
      : savedXero.secret_configured ? 'Client credentials saved. Connect Xero to authorise read-only access.' : 'Enter your web app client ID and secret.')
    : savedXero.secret_configured ? 'Client secret saved securely.' : 'No client secret saved.';
}
form.elements.xero_auth_mode.addEventListener('change', renderXeroMode);

document.getElementById('xero-connect').addEventListener('click', async () => {
  const message = document.getElementById('xero-oauth-status');
  const button = document.getElementById('xero-connect');
  if (!form.elements.xero_enabled.checked) {
    message.textContent = 'Enable the Xero module above first.';
    return;
  }
  if (!form.elements.client_id.value.trim()) {
    message.textContent = 'Enter the Client ID from your Xero developer app first.';
    form.elements.client_id.focus();
    return;
  }
  if (!form.elements.client_secret.value.trim() && !savedXero.secret_configured) {
    message.textContent = 'Enter the Client Secret from your Xero developer app first.';
    form.elements.client_secret.focus();
    return;
  }
  if (!form.elements.xero_redirect_uri.value.trim()) {
    message.textContent = 'Enter the redirect URI registered for this Xero app.';
    form.elements.xero_redirect_uri.focus();
    return;
  }
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  message.textContent = 'Saving credentials and opening Xero…';
  try {
    await saveSettings();
    const data = await providerAction('xero-connect');
    location.assign(data.url);
  } catch (error) {
    button.disabled = false;
    message.textContent = error.message;
  } finally {
    button.removeAttribute('aria-busy');
  }
});

function temporaryTokenStatus(monzo) {
  if (!monzo.temporary_ready) return 'Paste a freshly approved token to start an import.';
  const received = Number(monzo.temporary_received_at || 0);
  const time = received ? new Date(received * 1000).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '';
  return 'Temporary access token saved' + (time ? ' at ' + time : '') + '. Fetch latest while it remains valid; use a fresh approved token for older history.';
}
function accountCoverage(account) {
  if (!account.history_from) return 'Waiting for the first import';
  const opened = account.opened_on || account.created?.slice(0, 10);
  const complete = account.history_complete ?? (opened && account.history_from <= opened);
  return `${Number(account.transactions || 0).toLocaleString('en-GB')} transactions • ${complete ? 'complete to account opening' : 'history from ' + account.history_from}${opened && !complete ? ' • opened ' + opened : ''}`;
}
// Display discovered bank accounts and retain the selected main account when it remains eligible.
function renderMonzoAccountOptions() {
  const container = document.getElementById('monzo-account-options');
  const select = form.elements.monzo_account_ids;
  container.replaceChildren();
  if (!select.options.length) {
    container.textContent = 'Connect Monzo or import with a temporary token to discover accounts.';
    return;
  }
  for (const option of select.options) {
    const label = document.createElement('label'); label.className = 'monzo-account-checkbox';
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = option.selected;
    const detail = document.createElement('span'); detail.textContent = option.text;
    if (option.dataset.coverage) { const summary = document.createElement('small'); summary.textContent = option.dataset.coverage; detail.append(summary); }
    label.append(checkbox, detail); container.append(label);
    checkbox.addEventListener('change', () => {
      option.selected = checkbox.checked;
      accountSelectionDirty = true;
      renderMonzoPrimary(form.elements.monzo_primary_bank_id.value);
    });
  }
}
function renderMonzoPrimary(value = '') {
  const primary = form.elements.monzo_primary_bank_id;
  primary.replaceChildren(new Option('Automatic', ''));
  for (const option of form.elements.monzo_account_ids.selectedOptions) primary.add(new Option(option.text, option.value));
  primary.value = [...primary.options].some(option => option.value === value) ? value : '';
}
form.elements.monzo_account_ids.addEventListener('change', () => renderMonzoPrimary(form.elements.monzo_primary_bank_id.value));
function monzoOverrides(text) {
  const pairs = text.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    const index = line.indexOf('=');
    if (index < 1 || !line.slice(index + 1).trim()) throw Error('Use Payee = Category for each Monzo override.');
    return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
  });
  return Object.fromEntries(pairs);
}
let reserveCatalog = [], reserveDraft = [], reserveRevision = 0, reserveDate = '', reserveDirty = false;
const reserveMoney = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
function renderReserveSettings(monzo, enabled) {
  const panel = document.getElementById('monzo-reserve-settings');
  panel.hidden = !enabled;
  if (!enabled || reserveDirty) return;
  reserveCatalog = monzo.pots || [];
  reserveRevision = monzo.reserve_revision;
  reserveDate = monzo.pots_as_of || '';
  reserveDraft = Object.entries(monzo.reserved_pots || {}).map(([id, value]) => ({ id, label: value.label, since: value.since }));
  renderReserveDraft();
  document.getElementById('monzo-reserve-status').textContent = reserveCatalog.length ? '' : 'Sync Monzo to list the pots available to reserve.';
}
function renderReserveDraft() {
  const list = document.getElementById('monzo-reserve-list');
  list.replaceChildren();
  for (const reserve of reserveDraft) {
    const pot = reserveCatalog.find(item => item.id === reserve.id);
    const row = document.createElement('div'); row.className = 'monzo-reserve-row';
    const info = document.createElement('div');
    const name = document.createElement('strong'); name.textContent = pot?.name || 'Previously reserved pot';
    const balance = document.createElement('small'); balance.textContent = pot ? pot.bank_name + ' · ' + reserveMoney.format(pot.balance) : 'Awaiting refreshed pot data';
    info.append(name, balance);
    const label = document.createElement('label'); label.textContent = 'Reserve name';
    const labelInput = document.createElement('input'); labelInput.maxLength = 100; labelInput.value = reserve.label; labelInput.oninput = () => { reserve.label = labelInput.value; markReserveDirty(); }; label.append(labelInput);
    const since = document.createElement('label'); since.textContent = 'Reserved from';
    const sinceInput = document.createElement('input'); sinceInput.type = 'date'; sinceInput.max = reserveDate; sinceInput.value = reserve.since; sinceInput.oninput = () => { reserve.since = sinceInput.value; markReserveDirty(); }; since.append(sinceInput);
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Release';
    remove.onclick = () => { reserveDraft = reserveDraft.filter(item => item.id !== reserve.id); markReserveDirty(); renderReserveDraft(); };
    row.append(info, label, since, remove); list.append(row);
  }
  const select = document.getElementById('monzo-reserve-pot');
  select.replaceChildren(new Option('Choose a pot',''), ...reserveCatalog.filter(pot => !pot.deleted && !reserveDraft.some(item => item.id === pot.id)).map(pot => new Option(pot.name + ' · ' + reserveMoney.format(pot.balance), pot.id)));
  document.getElementById('monzo-reserve-add').disabled = true;
  document.getElementById('monzo-reserve-save').disabled = !reserveDirty;
}
function markReserveDirty() {
  reserveDirty = true;
  document.getElementById('monzo-reserve-save').disabled = false;
}
document.getElementById('monzo-reserve-pot').addEventListener('change', event => {
  document.getElementById('monzo-reserve-add').disabled = !event.target.value;
});
document.getElementById('monzo-reserve-add').addEventListener('click', () => {
  const pot = reserveCatalog.find(item => item.id === document.getElementById('monzo-reserve-pot').value);
  if (!pot) return;
  reserveDraft.push({ id: pot.id, label: pot.name, since: reserveDate });
  markReserveDirty(); renderReserveDraft();
});
document.getElementById('monzo-reserve-save').addEventListener('click', async () => {
  const button = document.getElementById('monzo-reserve-save');
  const message = document.getElementById('monzo-reserve-status');
  button.disabled = true;
  try {
    const result = await providerAction('monzo-reconciliation', { action:'reserve_pots', revision:reserveRevision, reserves:reserveDraft });
    reserveRevision = result.revision; reserveDirty = false;
    message.textContent = 'Reserved pots saved. Available cash updates shortly.';
  } catch (error) { message.textContent = error.message; button.disabled = false; }
});
async function providerAction(action, payload = {}) {
  const url = new URL(form.dataset.api, location.href);
  url.searchParams.set('api', action);
  const response = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: {
    'Content-Type': 'application/json', 'X-CSRF-Token': document.querySelector('meta[name=csrf-token]').content,
  }, body: JSON.stringify(payload) });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Provider request failed.');
  return data;
}
const monzoStatus = document.getElementById('monzo-status');
document.getElementById('monzo-connect').addEventListener('click', async () => {
  if (!form.elements.monzo_enabled.checked) {
    monzoStatus.textContent = 'Enable the Monzo module above first.';
    form.elements.monzo_enabled.focus();
    return;
  }
  if (!form.elements.monzo_client_id.value.trim()) {
    monzoStatus.textContent = 'Enter your Monzo Developer Tools client ID above.';
    form.elements.monzo_client_id.focus();
    return;
  }
  if (!form.elements.monzo_client_secret.value && !savedMonzo.secret_configured) {
    monzoStatus.textContent = 'Enter the client secret for your Monzo OAuth client above.';
    form.elements.monzo_client_secret.focus();
    return;
  }
  const button = document.getElementById('monzo-connect');
  button.setAttribute('aria-busy', 'true');
  try {
    await saveSettings();
    button.disabled = true;
    monzoStatus.textContent = 'Opening Monzo authorisation…';
    const data = await providerAction('monzo-connect');
    location.assign(data.url);
  } catch (error) {
    button.disabled = false;
    monzoStatus.textContent = error.message;
  } finally {
    button.removeAttribute('aria-busy');
  }
});
document.getElementById('monzo-playground').addEventListener('click', async () => {
  const token = form.elements.monzo_playground_token.value.trim();
  const temporaryStatus = document.getElementById('monzo-temporary-status');
  if (!token) {
    temporaryStatus.textContent = 'Paste the access token from the Monzo API Playground first.';
    form.elements.monzo_playground_token.focus();
    return;
  }
  if (!form.elements.monzo_enabled.checked) {
    temporaryStatus.textContent = 'Enable the Monzo module above first.';
    return;
  }
  const button = document.getElementById('monzo-playground');
  button.setAttribute('aria-busy', 'true');
  try {
    await saveSettings();
    button.disabled = true;
    const result = await providerAction('monzo-playground', {access_token: token});
    form.elements.monzo_playground_token.value = '';
    temporaryStatus.textContent = 'Temporary token saved. ' + (result.message || 'Import queued.');
    render(await request());
    followMonzoStatus();
  } catch (error) {
    temporaryStatus.textContent = error.message;
    form.elements.monzo_playground_token.value = token;
  } finally { button.disabled = false; button.removeAttribute('aria-busy'); }
});
document.getElementById('monzo-playground-forget').addEventListener('click', async () => {
  try { render(await providerAction('monzo-playground-forget')); }
  catch (error) { document.getElementById('monzo-temporary-status').textContent = error.message; }
});
document.getElementById('monzo-sync').addEventListener('click', async () => {
  try { await saveSettings(); const data = await providerAction('refresh'); monzoStatus.textContent = data.message || 'Monzo update requested.'; followMonzoStatus(); }
  catch (error) { monzoStatus.textContent = error.message; }
});
document.getElementById('monzo-disconnect').addEventListener('click', async () => {
  try { render(await providerAction('monzo-disconnect')); }
  catch (error) { monzoStatus.textContent = error.message; }
});

let monzoPollTimer;
let accountSelectionDirty = false;
form.elements.monzo_account_ids.addEventListener('change', () => { accountSelectionDirty = true; });
// Poll the current import job until the settings screen can show its updated status.
function followMonzoStatus() {
  clearTimeout(monzoPollTimer);
  monzoPollTimer = setTimeout(async () => {
    try {
      const data = await request();
      const monzo = data.monzo;
      renderReserveSettings(monzo, form.elements.monzo_enabled.checked);
      monzoStatus.textContent = monzo.status || '';
      document.getElementById('monzo-sync').disabled = !form.elements.monzo_enabled.checked || !(monzo.connected || monzo.temporary_ready);
      document.getElementById('monzo-playground-forget').disabled = !monzo.temporary_ready;
      document.getElementById('monzo-temporary-status').textContent = temporaryTokenStatus(monzo);
      if (!accountSelectionDirty) {
        const select = form.elements.monzo_account_ids;
        const known = new Set([...select.options].map(option => option.value));
        for (const account of monzo.accounts || []) {
          let option = [...select.options].find(option => option.value === account.id);
          if (!known.has(account.id)) { option = new Option(account.name, account.id, false, (monzo.account_ids || []).includes(account.id)); select.add(option); }
          else option.text = account.name;
          option.dataset.coverage = accountCoverage(account);
        }
        renderMonzoAccountOptions();
        renderMonzoPrimary(form.elements.monzo_primary_bank_id.value);
      }
      if (['queued', 'running', 'paused'].includes(monzo.job)) followMonzoStatus();
    } catch (error) { monzoStatus.textContent = error.message; }
  }, 4000);
}

form.elements.monzo_enabled.addEventListener('change', () => { if (form.elements.monzo_enabled.checked) form.elements.xero_enabled.checked = false; });
form.elements.xero_enabled.addEventListener('change', () => { if (form.elements.xero_enabled.checked) form.elements.monzo_enabled.checked = false; });
