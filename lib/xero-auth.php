<?php
declare(strict_types=1);

/** Standard OAuth is an alternative to the existing Xero client-credentials connection. */
function cf_xero_auth_mode(array $settings): string
{
    return $settings['auth_mode'] ?? 'client_credentials';
}

function cf_xero_fingerprint(array $settings): string
{
    return hash('sha256', implode("\0", [
        $settings['client_id'] ?? '', $settings['client_secret'] ?? '', $settings['redirect_uri'] ?? '',
    ]));
}

function cf_xero_oauth_record(array $config): array
{
    $directory = $config['storage']['data_dir'] ?? '';
    if (!is_string($directory) || $directory === '' || $directory[0] !== '/') return [];
    $path = $directory . '/xero-oauth.json';
    if (!is_file($path)) return [];
    $record = json_decode(file_get_contents($path), true);
    if (!is_array($record) || empty($record['refresh_token']) || empty($record['tenant_id']) ||
        empty($record['organisation_id']) || !hash_equals(cf_xero_fingerprint($config['xero'] ?? []), (string) ($record['configuration'] ?? ''))) {
        return [];
    }
    return $record;
}

function cf_xero_oauth_scopes(): string
{
    return implode(' ', [
        'offline_access', 'accounting.invoices.read', 'accounting.payments.read',
        'accounting.banktransactions.read', 'accounting.manualjournals.read',
        'accounting.contacts.read', 'accounting.settings.read',
        'accounting.reports.balancesheet.read', 'accounting.reports.banksummary.read',
        'accounting.reports.profitandloss.read', 'accounting.reports.trialbalance.read',
    ]);
}

function cf_xero_start(): void
{
    $config = cf_runtime_config();
    $settings = $config['xero'] ?? [];
    if (($config['modules']['xero']['enabled'] ?? false) !== true || cf_xero_auth_mode($settings) !== 'oauth' ||
        empty($settings['client_id']) || empty($settings['client_secret']) || empty($settings['redirect_uri'])) {
        cf_json(['error' => 'Enable Xero, select standard OAuth and save its client credentials and callback URL first.'], 409);
    }
    session_start();
    $state = bin2hex(random_bytes(32));
    $_SESSION['xero_oauth'] = ['state' => $state, 'expires' => time() + 900, 'configuration' => cf_xero_fingerprint($settings)];
    session_write_close();
    cf_json(['url' => 'https://login.xero.com/identity/connect/authorize?' . http_build_query([
        'client_id' => $settings['client_id'], 'redirect_uri' => $settings['redirect_uri'],
        'response_type' => 'code', 'scope' => cf_xero_oauth_scopes(), 'state' => $state,
    ], '', '&', PHP_QUERY_RFC3986)]);
}

/** Request only JSON from Xero's fixed OAuth/accounting hosts. Never expose response bodies in errors. */
function cf_xero_oauth_request(string $url, array $headers, ?array $body = null, ?array $settings = null): array
{
    $curl = curl_init($url);
    curl_setopt_array($curl, [
        CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 30,
        CURLOPT_FOLLOWLOCATION => false, CURLOPT_HTTPHEADER => array_merge(['Accept: application/json'], $headers),
    ]);
    if ($body !== null) {
        curl_setopt_array($curl, [
            CURLOPT_POST => true, CURLOPT_POSTFIELDS => http_build_query($body, '', '&', PHP_QUERY_RFC3986),
            CURLOPT_HTTPAUTH => CURLAUTH_BASIC, CURLOPT_USERPWD => $settings['client_id'] . ':' . $settings['client_secret'],
        ]);
    }
    $response = curl_exec($curl);
    $status = curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    curl_close($curl);
    $data = is_string($response) ? json_decode($response, true) : null;
    if ($status !== 200 || !is_array($data)) throw new RuntimeException('Xero could not complete the OAuth request.');
    return $data;
}

function cf_xero_callback(): void
{
    session_start();
    $pending = $_SESSION['xero_oauth'] ?? [];
    unset($_SESSION['xero_oauth']);
    session_write_close();
    $config = cf_runtime_config();
    $settings = $config['xero'] ?? [];
    $state = $_GET['state'] ?? '';
    $code = $_GET['code'] ?? '';
    $result = 'invalid';
    if (is_string($state) && is_string($code) && $code !== '' && isset($pending['state'], $pending['configuration'], $pending['expires']) &&
        $pending['expires'] >= time() && hash_equals($pending['state'], $state) &&
        hash_equals($pending['configuration'], cf_xero_fingerprint($settings)) &&
        ($config['modules']['xero']['enabled'] ?? false) === true && cf_xero_auth_mode($settings) === 'oauth') {
        try {
            // The provider worker and OAuth callback cannot change the connection concurrently.
            $worker = cf_monzo_worker_lock();
            try {
                $lockPath = CASHFLOW_STATE . '/xero-oauth.lock';
                $lock = fopen($lockPath, is_file($lockPath) ? 'r' : 'c');
                if (!$lock || !flock($lock, LOCK_EX)) throw new RuntimeException('OAuth connection storage unavailable.');
                try {
                    $token = cf_xero_oauth_request('https://identity.xero.com/connect/token', ['Content-Type: application/x-www-form-urlencoded'], [
                        'grant_type' => 'authorization_code', 'code' => $code, 'redirect_uri' => $settings['redirect_uri'],
                    ], $settings);
                    if (!is_string($token['access_token'] ?? null) || $token['access_token'] === '' ||
                        !is_string($token['refresh_token'] ?? null) || $token['refresh_token'] === '' || (int) ($token['expires_in'] ?? 0) <= 0) {
                        throw new RuntimeException('Xero did not return an offline access token.');
                    }
                    $headers = ['Authorization: Bearer ' . $token['access_token']];
                    $connections = array_values(array_filter(cf_xero_oauth_request('https://api.xero.com/connections', $headers),
                        static fn($connection) => is_array($connection) && ($connection['tenantType'] ?? '') === 'ORGANISATION'));
                    if (count($connections) !== 1 || empty($connections[0]['tenantId'])) {
                        throw new RuntimeException('Connect exactly one Xero organisation.');
                    }
                    $connection = $connections[0];
                    $previous = cf_read('xero-oauth.json', []);
                    if (!empty($previous['tenant_id']) && $previous['tenant_id'] !== $connection['tenantId']) {
                        throw new RuntimeException('Use a separate workspace for a different Xero organisation.');
                    }
                    $organisation = cf_xero_oauth_request('https://api.xero.com/api.xro/2.0/Organisation', array_merge($headers, ['Xero-tenant-id: ' . $connection['tenantId']]));
                    $org = $organisation['Organisations'][0] ?? [];
                    if (empty($org['OrganisationID'])) throw new RuntimeException('Could not verify the Xero organisation.');
                    cf_write('xero-oauth.json', [
                        'access_token' => $token['access_token'], 'refresh_token' => $token['refresh_token'],
                        'expires_at' => time() + (int) $token['expires_in'], 'scope' => $token['scope'] ?? cf_xero_oauth_scopes(),
                        'tenant_id' => $connection['tenantId'], 'tenant_name' => $org['Name'] ?? $connection['tenantName'] ?? '',
                        'organisation_id' => $org['OrganisationID'], 'configuration' => cf_xero_fingerprint($settings),
                    ]);
                    $result = 'connected';
                } finally {
                    fclose($lock);
                }
            } finally {
                fclose($worker);
            }
        } catch (Throwable $error) {
            // The callback contains credentials; keep errors generic and redirect off the callback URL.
            $result = 'failed';
        }
    }
    header('Location: ' . cf_base_path() . '/settings.php?xero=' . $result, true, 303);
    exit;
}
