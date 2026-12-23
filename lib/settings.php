<?php
declare(strict_types=1);
/** A redacted settings DTO: secrets are write-only and never part of forecast exports. */
function cf_public_settings(): array
{
    $c = cf_runtime_config();
    $xeroMode = cf_xero_auth_mode($c['xero'] ?? []);
    $xeroOAuth = cf_xero_oauth_record($c);
    return [
        'revision' => $c['revision'] ?? 0,
        'modules' => cf_modules($c),
        'company_name' => $c['company_name'] ?? '',
        'workspace_preset' => $c['workspace_preset'] ?? 'personal',
        'household_buffer' => $c['household_buffer'] ?? 0,
        'monzo' => cf_monzo_public($c),
        'xero' => [
            'client_id' => $c['xero']['client_id'] ?? '',
            'primary_bank_id' => $c['xero']['primary_bank_id'] ?? '',
            'secret_configured' => !empty($c['xero']['client_secret']),
            'report_start' => $c['xero']['report_start'] ?? '2024-01-01',
            'pause_seconds' => $c['xero']['pause_seconds'] ?? 2.5,
            'max_calls' => $c['xero']['max_calls'] ?? 150,
            'auth_mode' => $xeroMode,
            'redirect_uri' => $c['xero']['redirect_uri'] ?? '',
            'connected' => $xeroMode === 'oauth' && !empty($xeroOAuth),
            'tenant_name' => $xeroOAuth['tenant_name'] ?? '',
            'authentication' => $xeroMode === 'oauth' ? 'Xero standard OAuth' : 'Xero Client Credentials',
        ],
        'plexus' => [
            'base_url' => $c['plexus']['base_url'] ?? '',
            'account_id' => $c['plexus']['account_id'] ?? '',
            'key_configured' => !empty($c['plexus']['api_key']),
        ],
        'bank_accounts' => cf_read('ledger-index.json', [])['accounts'] ?? [],
        'storage' => [
            'configuration' => cf_config_file(),
            'rules_and_data' => CASHFLOW_STATE,
            'xero_cache' => cf_runtime_path('xero_dir', dirname(CASHFLOW_ROOT) . '/.xero'),
        ],
        'schedule' => '08:00 and 18:00 Europe/London',
    ];
}
function cf_save_settings(): void
{
    $raw = file_get_contents('php://input', false, null, 0, 65537);
    if (strlen($raw) > 65536) {
        cf_json(['error' => 'Settings are too large.'], 413);
    }
    try {
        $input = json_decode($raw, true, 64, JSON_THROW_ON_ERROR);
    } catch (Throwable $e) {
        cf_json(['error' => 'Use valid JSON settings.'], 422);
    }
    if (!is_array($input)) {
        cf_json(['error' => 'Check the settings.'], 422);
    }
    $path = cf_config_file();
    $realParent = realpath(dirname($path));
    if (!$realParent || strpos($realParent . '/', realpath(CASHFLOW_ROOT) . '/') === 0) {
        throw new RuntimeException('Configure private settings storage outside the application first.');
    }
    $workerExists = is_file(CASHFLOW_STATE . '/worker.lock');
    $worker = fopen(CASHFLOW_STATE . '/worker.lock', $workerExists ? 'r' : 'c');
    if (!$workerExists && $worker) {
        chmod(CASHFLOW_STATE . '/worker.lock', 0660);
    }
    if (!$worker || !flock($worker, LOCK_EX | LOCK_NB)) {
        cf_json(['error' => 'An integration update is running. Save settings after it finishes.'], 409);
    }
    // Plexus has an independent worker; a settings save must wait for either provider.
    $plexusExists = is_file(CASHFLOW_STATE . '/plexus-worker.lock');
    $plexusWorker = fopen(CASHFLOW_STATE . '/plexus-worker.lock', $plexusExists ? 'r' : 'c');
    if (!$plexusExists && $plexusWorker) {
        chmod(CASHFLOW_STATE . '/plexus-worker.lock', 0660);
    }
    if (!$plexusWorker || !flock($plexusWorker, LOCK_EX | LOCK_NB)) {
        cf_json(['error' => 'An integration update is running. Save settings after it finishes.'], 409);
    }
    $lock = fopen(dirname($path) . '/settings.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX)) {
        throw new RuntimeException('Settings storage unavailable.');
    }
    try {
        $c = cf_runtime_config();
        if (($input['revision'] ?? null) !== ($c['revision'] ?? 0)) {
            cf_json(['error' => 'Settings changed. Reload before saving.'], 409);
        }
        $x = $input['xero'] ?? [];
        $p = $input['plexus'] ?? [];
        $modules = $input['modules'] ?? [];
        if (!is_array($modules) || array_diff(array_keys($modules), array_keys(cf_modules($c)))) cf_json(['error' => 'Invalid modules.'], 422);
        foreach (array_keys($modules) as $name) {
            $item = $modules[$name] ?? null;
            if (!is_array($item) || array_keys($item) !== ['enabled'] || !is_bool($item['enabled'])) cf_json(['error' => 'Choose module enablement.'], 422);
        }
        if (
            array_diff(array_keys($input), ['revision', 'company_name', 'xero', 'monzo', 'plexus', 'modules', 'workspace_preset', 'household_buffer']) ||
            !is_string($input['company_name'] ?? null) ||
            strlen($input['company_name']) > 140 ||
            !is_array($x) ||
            !is_array($p) ||
            (array_key_exists('auth_mode', $x) && !is_string($x['auth_mode'])) ||
            (array_key_exists('redirect_uri', $x) && !is_string($x['redirect_uri'])) ||
            array_diff(array_keys($x), [
                'client_id',
                'client_secret',
                'report_start',
                'pause_seconds',
                'max_calls',
                'primary_bank_id',
                'auth_mode',
                'redirect_uri',
            ]) ||
            array_diff(array_keys($p), ['base_url', 'api_key', 'account_id']) ||
            !is_string($x['client_id'] ?? null) ||
            strlen($x['client_id']) > 200 ||
            !is_string($x['primary_bank_id'] ?? null) ||
            ($x['primary_bank_id'] !== '' && !cf_id($x['primary_bank_id'])) ||
            !is_string($x['client_secret'] ?? null) ||
            strlen($x['client_secret']) > 4096 ||
            !cf_date($x['report_start'] ?? null) ||
            !cf_number($x['pause_seconds'] ?? null, 2.5, 60) ||
            !is_int($x['max_calls'] ?? null) ||
            $x['max_calls'] < 1 ||
            $x['max_calls'] > 300 ||
            !is_string($p['account_id'] ?? null) ||
            ($p['account_id'] !== '' && preg_match('/^[0-9]{1,30}$/D', $p['account_id']) !== 1) ||
            !is_string($p['base_url'] ?? null) ||
            strlen($p['base_url']) > 500 ||
            !is_string($p['api_key'] ?? null) ||
            strlen($p['api_key']) > 4096
        ) {
            cf_json(['error' => 'Check the integration settings.'], 422);
        }
        $url = parse_url($p['base_url']);
        if (
            $p['base_url'] !== '' &&
            (!$url ||
                ($url['scheme'] ?? '') !== 'https' ||
                empty($url['host']) ||
                isset($url['user']) ||
                isset($url['pass']) ||
                isset($url['query']) ||
                isset($url['fragment']))
        ) {
            cf_json(
                ['error' => 'Use an HTTPS Plexus base URL without credentials or query parameters.'],
                422,
            );
        }
        $preset = $input['workspace_preset'] ?? ($c['workspace_preset'] ?? 'personal');
        $buffer = $input['household_buffer'] ?? ($c['household_buffer'] ?? 0);
        if (!in_array($preset, ['personal', 'work'], true) || !cf_number($buffer, 0, 1000000000)) cf_json(['error' => 'Check the preset and household buffer.'], 422);
        $next = $c;
        $next['workspace_preset'] = $preset;
        $next['household_buffer'] = $buffer;
        $next['schema_version'] = 1;
        $next['revision'] = ($c['revision'] ?? 0) + 1;
        $next['company_name'] = trim($input['company_name']);
        $next['modules'] = array_merge($c['modules'] ?? [], $modules);
        if (isset($input['monzo'])) {
            if (!is_array($input['monzo'])) cf_json(['error' => 'Check Monzo settings.'], 422);
            $next['monzo'] = cf_monzo_validate($input['monzo'], $c['monzo'] ?? []);
        }
        if (($next['modules']['monzo']['enabled'] ?? false) && ($next['modules']['xero']['enabled'] ?? false)) {
            cf_json(['error' => 'Choose one bank data provider for this workspace.'], 422);
        }
        $next['xero'] = array_merge($c['xero'] ?? [], $x);
        if ($x['client_secret'] === '') {
            $next['xero']['client_secret'] = $c['xero']['client_secret'] ?? '';
        }
        $authMode = cf_xero_auth_mode($next['xero']);
        $redirect = $next['xero']['redirect_uri'] ?? '';
        if (!in_array($authMode, ['client_credentials', 'oauth'], true) || !is_string($redirect) || strlen($redirect) > 500) {
            cf_json(['error' => 'Choose a valid Xero authentication method.'], 422);
        }
        $callback = parse_url($redirect);
        if ($redirect !== '' && (!$callback || ($callback['scheme'] ?? '') !== 'https' || empty($callback['host']) ||
            ($callback['path'] ?? '') !== cf_base_path() . '/oauth/xero_callback.php' || isset($callback['user']) ||
            isset($callback['pass']) || isset($callback['query']) || isset($callback['fragment']))) {
            cf_json(['error' => 'Use the HTTPS Xero callback URL shown in Settings.'], 422);
        }
        if ($authMode === 'oauth' && !empty($next['xero']['client_id']) && $redirect === '') {
            cf_json(['error' => 'Standard OAuth requires the registered callback URL.'], 422);
        }
        $next['plexus'] = array_merge($c['plexus'] ?? [], $p);
        $next['plexus']['base_url'] = rtrim($p['base_url'], '/');
        if ($p['api_key'] === '') {
            $next['plexus']['api_key'] = $c['plexus']['api_key'] ?? '';
        }
        if ((bool) trim($next['xero']['client_id']) !== (bool) $next['xero']['client_secret']) {
            cf_json(['error' => 'Xero requires both a client ID and client secret.'], 422);
        }
        $tmp = tempnam(dirname($path), '.settings-');
        try {
            $f = fopen($tmp, 'wb');
            $data = json_encode($next, JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT);
            if (!$f || fwrite($f, $data) !== strlen($data)) {
                throw new RuntimeException('Settings could not be saved.');
            }
            fflush($f);
            if (function_exists('fsync')) {
                fsync($f);
            }
            fclose($f);
            chmod($tmp, 0640);
            if (!rename($tmp, $path)) {
                throw new RuntimeException('Settings could not be saved.');
            }
        } finally {
            if (is_file($tmp)) {
                unlink($tmp);
            }
        }
    } finally {
        fclose($lock);
        fclose($worker);
        fclose($plexusWorker);
    }
    cf_json(cf_public_settings());
}
