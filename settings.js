'use strict';
const form = document.getElementById('settings-form'),
  fields = document.getElementById('settings-fields'),
  status = document.getElementById('settings-status');
let revision = 0, moduleNames = [];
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
    if (!['xero', 'plexus'].includes(name)) {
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
  form.elements.client_secret.value = '';
  form.elements.api_key.value = '';
  document.getElementById('xero-connection').textContent = data.xero.secret_configured
    ? 'Client secret saved securely.'
    : 'No client secret saved.';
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
form.addEventListener('submit', async (event) => {
  event.preventDefault();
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
        report_start: value('report_start'),
        max_calls: Number(value('max_calls')),
        pause_seconds: Number(value('pause_seconds')),
      },
      plexus: { base_url: value('base_url'), api_key: value('api_key'), account_id: value('account_id') },
    });
    render(result);
    status.textContent = 'Settings saved. No data fetch was started.';
  } catch (error) {
    fields.disabled = false;
    status.textContent = error.message;
  }
});
request()
  .then((data) => {
    render(data);
    status.textContent = '';
  })
  .catch((error) => {
    status.textContent = error.message;
  });

form.elements.workspace_preset.addEventListener('change', () => {
  for (const name of Object.keys(featureLabels)) form.elements[name + '_enabled'].checked = (name === 'household') === (form.elements.workspace_preset.value === 'personal');
});
