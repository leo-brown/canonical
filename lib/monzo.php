<?php
declare(strict_types=1);

function cf_monzo_fingerprint(array $settings): string
{
    return hash('sha256', implode("\0", [
        $settings['client_id'] ?? '', $settings['client_secret'] ?? '', $settings['redirect_uri'] ?? '',
    ]));
}

function cf_monzo_connected(array $config): bool
{
    $tokens = cf_read('monzo-tokens.json', []);
    return !empty($tokens['refresh_token']) && hash_equals(
        cf_monzo_fingerprint($config['monzo'] ?? []), (string) ($tokens['configuration'] ?? ''),
    );
}

function cf_monzo_temporary_ready(): bool
{
    $record = cf_read('monzo-playground.json', []);
    return !empty($record['access_token']);
}

function cf_monzo_ready(array $config): bool
{
    return cf_monzo_connected($config) || cf_monzo_temporary_ready();
}

function cf_monzo_public(array $config): array
{
    $m = $config['monzo'] ?? [];
    $accounts = cf_read('monzo-accounts.json', []);
    $ledger = cf_read('ledger-index.json', []);
    $history = [];
    $pots = [];
    if (($ledger['provider'] ?? '') === 'monzo') {
        foreach ($ledger['accounts'] ?? [] as $account) {
            $months = $account['months'] ?? [];
            foreach ($account['pot_catalog'] ?? [] as $pot) $pots[] = [
                'id' => $pot['id'], 'name' => $pot['name'], 'balance' => $pot['balance'] / 100,
                'bank_id' => $account['id'], 'bank_name' => $account['name'], 'deleted' => $pot['deleted'] ?? false,
            ];
            $first = $months ? min(array_keys($months)) : null;
            $history[$account['id']] = [
                'history_from' => $account['coverage_start'] ?? ($first ? $first . '-01' : null),
                'transactions' => array_sum(array_column($months, 'count')),
                'history_since' => $account['coverage_since'] ?? null,
                'zero_before_opening' => $account['zero_before_opening'] ?? false,
            ];
        }
    }
    $london = new DateTimeZone('Europe/London');
    foreach ($accounts as &$account) {
        if (isset($history[$account['id']])) $account += $history[$account['id']];
        if (!empty($account['created'])) {
            try {
                $opening = (new DateTimeImmutable($account['created']))->setTimezone($london)->setTime(0, 0);
                $account['opened_on'] = $opening->format('Y-m-d');
                $first = $account['history_from'] ?? null;
                if (!empty($account['history_since'])) {
                    $account['history_complete'] = new DateTimeImmutable($account['history_since']) <= $opening->modify('+1 second');
                } else {
                    $account['history_complete'] = $first && ($first < $account['opened_on'] || ($first === $account['opened_on'] && !empty($account['zero_before_opening'])));
                }
            } catch (Exception $ignore) {
                // Keep the discovered account available even if old metadata is malformed.
            }
        }
        unset($account['history_since'], $account['zero_before_opening']);
    }
    unset($account);
    $reconciliation = cf_read('monzo-reconciliation.json', []);
    return [
        'client_id' => $m['client_id'] ?? '',
        'secret_configured' => !empty($m['client_secret']),
        'credential_problem' => cf_monzo_credential_problem($m),
        'temporary_ready' => cf_monzo_temporary_ready(),
        'temporary_received_at' => cf_read('monzo-playground.json', [])['received_at'] ?? null,
        'redirect_uri' => $m['redirect_uri'] ?? '',
        'report_start' => $m['report_start'] ?? '2024-01-01',
        'account_ids' => $m['account_ids'] ?? [],
        'primary_bank_id' => $m['primary_bank_id'] ?? '',
        'category_overrides' => (object) ($m['category_overrides'] ?? []),
        'connected' => cf_monzo_connected($config),
        'accounts' => $accounts,
        'pots' => $pots,
        'pots_as_of' => $ledger['as_of'] ?? null,
        'reserve_revision' => $reconciliation['revision'] ?? 0,
        'reserved_pots' => (object) ($reconciliation['reserved_monzo_pots'] ?? []),
        'status' => ($config['modules']['monzo']['enabled'] ?? false) ? (cf_read('sync-status.json', [])['message'] ?? '') : '',
        'job' => ($config['modules']['monzo']['enabled'] ?? false) ? (cf_read('sync-status.json', [])['status'] ?? 'idle') : 'idle',
    ];
}

function cf_monzo_credential_problem(array $settings): ?string
{
    $id = $settings['client_id'] ?? '';
    $secret = $settings['client_secret'] ?? '';
    $problems = [];
    if (preg_match('/^(user_|acc_)/', $id)) $problems[] = 'Use the OAuth Client ID from Monzo Developer Tools → Clients (usually starts oauth2client_).';
    if (strpos($secret, 'eyJ') === 0 && substr_count($secret, '.') === 2) $problems[] = 'The saved secret is a Playground access token. Enter the confidential client secret or use the temporary access token field below.';
    return $problems ? implode(' ', $problems) : null;
}

function cf_monzo_validate(array $settings, array $previous): array
{
    $allowed = ['client_id', 'client_secret', 'redirect_uri', 'report_start', 'account_ids', 'primary_bank_id', 'category_overrides'];
    if (array_diff(array_keys($settings), $allowed)) cf_json(['error' => 'Check Monzo settings.'], 422);
    $m = array_merge($previous, $settings);
    if (($settings['client_secret'] ?? null) === '') $m['client_secret'] = $previous['client_secret'] ?? '';
    foreach (['client_id' => 200, 'client_secret' => 4096, 'redirect_uri' => 500, 'primary_bank_id' => 100] as $key => $max) {
        if (!is_string($m[$key] ?? null) || strlen($m[$key]) > $max) cf_json(['error' => 'Check Monzo settings.'], 422);
    }
    $m['client_id'] = trim($m['client_id']);
    $m['client_secret'] = trim($m['client_secret']);
    $credentialChanged = $m['client_id'] !== ($previous['client_id'] ?? '') || $m['client_secret'] !== ($previous['client_secret'] ?? '');
    if ($credentialChanged && ($problem = cf_monzo_credential_problem($m))) cf_json(['error' => $problem], 422);
    if ((bool) $m['client_id'] !== (bool) $m['client_secret'] || !cf_date($m['report_start'] ?? null)) {
        cf_json(['error' => 'Monzo requires a client ID, client secret and valid history date.'], 422);
    }
    $url = parse_url($m['redirect_uri']);
    if ($m['redirect_uri'] !== '' && (!$url || ($url['scheme'] ?? '') !== 'https' || empty($url['host']) ||
        ($url['path'] ?? '') !== cf_base_path() . '/oauth/monzo_callback.php' ||
        isset($url['user']) || isset($url['pass']) || isset($url['query']) || isset($url['fragment']))) {
        cf_json(['error' => 'Use the HTTPS Monzo callback URL displayed in Settings.'], 422);
    }
    $ids = $m['account_ids'] ?? [];
    if (!is_array($ids) || array_values($ids) !== $ids || count($ids) > 30) cf_json(['error' => 'Choose valid Monzo accounts.'], 422);
    foreach ($ids as $id) {
        if (!is_string($id) || preg_match('/^acc_[A-Za-z0-9_-]{1,90}$/D', $id) !== 1) cf_json(['error' => 'Invalid Monzo account selection.'], 422);
    }
    $m['account_ids'] = array_values(array_unique($ids));
    if ($m['primary_bank_id'] !== '' && !in_array($m['primary_bank_id'], $m['account_ids'], true)) {
        cf_json(['error' => 'Choose the main cash account from the selected Monzo accounts.'], 422);
    }
    $overrides = $m['category_overrides'] ?? [];
    if (!is_array($overrides) || count($overrides) > 150) cf_json(['error' => 'Check Monzo category overrides.'], 422);
    foreach ($overrides as $payee => $category) {
        if (!is_string($payee) || trim($payee) === '' || strlen($payee) > 150 || !is_string($category) || trim($category) === '' || strlen($category) > 80) {
            cf_json(['error' => 'Use one payee and category per override.'], 422);
        }
    }
    $m['category_overrides'] = $overrides;
    return $m;
}

function cf_monzo_start(): void
{
    $config = cf_runtime_config();
    if (!(cf_modules($config)['monzo']['active'] ?? false)) cf_json(['error' => 'Enable Monzo and save its credentials and callback URL first.'], 409);
    $m = $config['monzo'];
    if ($problem = cf_monzo_credential_problem($m)) cf_json(['error' => $problem], 422);
    session_start();
    $state = bin2hex(random_bytes(32));
    $_SESSION['monzo_oauth'] = ['state' => $state, 'expires' => time() + 900, 'configuration' => cf_monzo_fingerprint($m)];
    session_write_close();
    cf_json(['url' => 'https://auth.monzo.com/?' . http_build_query([
        'client_id' => $m['client_id'], 'redirect_uri' => $m['redirect_uri'], 'response_type' => 'code', 'state' => $state,
    ], '', '&', PHP_QUERY_RFC3986)]);
}

function cf_monzo_worker_lock()
{
    $path = CASHFLOW_STATE . '/worker.lock';
    $lock = fopen($path, is_file($path) ? 'r' : 'c');
    if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) throw new RuntimeException('A bank update is running. Try again shortly.');
    return $lock;
}

function cf_monzo_exchange(array $m, string $code): array
{
    $curl = curl_init('https://api.monzo.com/oauth2/token');
    curl_setopt_array($curl, [
        CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 25,
        CURLOPT_HTTPHEADER => ['Accept: application/json', 'Content-Type: application/x-www-form-urlencoded'],
        CURLOPT_POSTFIELDS => http_build_query([
            'grant_type' => 'authorization_code', 'client_id' => $m['client_id'], 'client_secret' => $m['client_secret'],
            'redirect_uri' => $m['redirect_uri'], 'code' => $code,
        ], '', '&', PHP_QUERY_RFC3986),
    ]);
    $body = curl_exec($curl);
    $status = curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    curl_close($curl);
    $token = is_string($body) ? json_decode($body, true) : null;
    if ($status !== 200 || !is_array($token) || !is_string($token['access_token'] ?? null) ||
        $token['access_token'] === '' || !is_string($token['refresh_token'] ?? null) ||
        $token['refresh_token'] === '' || (int) ($token['expires_in'] ?? 0) <= 0) {
        throw new RuntimeException('Monzo could not exchange the code. Check confidential client credentials and the registered callback URL.');
    }
    return [
        'access_token' => $token['access_token'], 'refresh_token' => $token['refresh_token'],
        'expires_at' => time() + (int) $token['expires_in'], 'authorised_at' => time(),
        'configuration' => cf_monzo_fingerprint($m),
        'client_id' => $token['client_id'] ?? '', 'user_id' => $token['user_id'] ?? '',
    ];
}

function cf_monzo_callback(): void
{
    session_start();
    $pending = $_SESSION['monzo_oauth'] ?? [];
    unset($_SESSION['monzo_oauth']);
    session_write_close();
    $state = $_GET['state'] ?? '';
    $code = $_GET['code'] ?? '';
    $config = cf_runtime_config();
    $m = $config['monzo'] ?? [];
    if (!is_string($state) || !is_string($code) || $code === '' ||
        !isset($pending['state'], $pending['configuration'], $pending['expires']) || $pending['expires'] < time() ||
        !hash_equals($pending['state'], $state) || !hash_equals($pending['configuration'], cf_monzo_fingerprint($m)) ||
        !(cf_modules($config)['monzo']['active'] ?? false)) {
        header('Location: ' . cf_base_path() . '/settings.php?monzo=invalid', true, 303);
        exit;
    }
    try {
        $lock = cf_monzo_worker_lock();
    } catch (RuntimeException $e) {
        header('Location: ' . cf_base_path() . '/settings.php?monzo=busy', true, 303);
        exit;
    }
    try {
        try {
            cf_write('monzo-tokens.json', cf_monzo_exchange($m, $code));
            $request = ['requested_at' => gmdate('c'), 'not_before' => time(), 'provider' => 'monzo', 'auth_mode' => 'oauth'];
            cf_write('refresh-request.json', $request);
            cf_write('sync-status.json', ['status' => 'queued', 'message' => 'Monzo connected. Approve the access request in the Monzo app; history import will begin shortly.', 'requested_at' => $request['requested_at']]);
        } finally {
            fclose($lock);
        }
        $result = 'connected';
    } catch (Throwable $e) {
        $result = 'failed';
    }
    header('Location: ' . cf_base_path() . '/settings.php?monzo=' . $result, true, 303);
    exit;
}

function cf_monzo_disconnect(): void
{
    try { $lock = cf_monzo_worker_lock(); }
    catch (RuntimeException $e) { cf_json(['error' => $e->getMessage()], 409); }
    try {
        $tokens = CASHFLOW_STATE . '/monzo-tokens.json';
        if (is_file($tokens) && !unlink($tokens)) throw new RuntimeException('Monzo connection could not be removed.');
        $request = CASHFLOW_STATE . '/refresh-request.json';
        if ((cf_bank_provider() === 'monzo') && is_file($request)) unlink($request);
        if (cf_bank_provider() === 'monzo') cf_write('sync-status.json', ['status' => 'idle', 'message' => 'Monzo disconnected. Previously imported transactions are retained.']);
    } finally { fclose($lock); }
    cf_json(cf_public_settings());
}

/** Explicit read-only Playground access, independently of the permanent OAuth client. */
function cf_monzo_playground_import(): void
{
    $config = cf_runtime_config();
    if (!(cf_modules($config)['monzo']['enabled'] ?? false)) cf_json(['error' => 'Enable Monzo in Settings first.'], 409);
    $raw = file_get_contents('php://input', false, null, 0, 8193);
    $input = is_string($raw) ? json_decode($raw, true) : null;
    $token = is_array($input) && is_string($input['access_token'] ?? null) ? trim($input['access_token']) : '';
    if (strlen($token) > 4096 || preg_match('/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/D', $token) !== 1) {
        cf_json(['error' => 'Paste the access token shown in the Monzo API Playground.'], 422);
    }
    try { $lock = cf_monzo_worker_lock(); }
    catch (RuntimeException $e) { cf_json(['error' => $e->getMessage()], 409); }
    try {
        cf_write('monzo-playground.json', ['access_token' => $token, 'received_at' => time()]);
        $request = ['requested_at' => gmdate('c'), 'not_before' => time(), 'provider' => 'monzo', 'auth_mode' => 'temporary'];
        cf_write('refresh-request.json', $request);
        $job = ['status' => 'queued', 'message' => 'Temporary Monzo import queued. Approve access in the Monzo app if prompted.', 'requested_at' => $request['requested_at']];
        cf_write('sync-status.json', $job);
    } finally { fclose($lock); }
    cf_json($job, 202);
}

function cf_monzo_playground_forget(): void
{
    try { $lock = cf_monzo_worker_lock(); }
    catch (RuntimeException $e) { cf_json(['error' => $e->getMessage()], 409); }
    try {
        $path = CASHFLOW_STATE . '/monzo-playground.json';
        if (is_file($path) && !unlink($path)) throw new RuntimeException('Temporary Monzo token could not be removed.');
        $request = cf_read('refresh-request.json', []);
        if (($request['auth_mode'] ?? '') === 'temporary') {
            unlink(CASHFLOW_STATE . '/refresh-request.json');
            cf_write('sync-status.json', ['status' => 'idle', 'message' => 'Temporary access removed. Previously imported transactions are retained.']);
        }
    } finally { fclose($lock); }
    cf_json(cf_public_settings());
}
