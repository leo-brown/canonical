<?php
declare(strict_types=1);
require_once __DIR__ . '/presets.php';
require_once __DIR__ . '/xero-auth.php';
/** Public integration capabilities. Credentials never leave private configuration. */
function cf_modules(?array $config = null): array
{
    $c = $config ?? cf_runtime_config();
    $configured = [
        'xero' => !empty(trim($c['xero']['client_id'] ?? '')) && !empty($c['xero']['client_secret']),
        'monzo' => !empty(trim($c['monzo']['client_id'] ?? '')) && !empty($c['monzo']['client_secret']) && !empty($c['monzo']['redirect_uri']),
        'plexus' => !empty($c['plexus']['api_key']) &&
            preg_match('~^https://[^/]+~', $c['plexus']['base_url'] ?? '') === 1 &&
            preg_match('/^[0-9]+$/D', (string) ($c['plexus']['account_id'] ?? '')) === 1,
    ];
    if (cf_xero_auth_mode($c['xero'] ?? []) === 'oauth') {
        $configured['xero'] = $configured['xero'] && !empty(cf_xero_oauth_record($c));
    }
    $preset = cf_preset($c);
    foreach ($preset['features'] as $name => $default) $configured[$name] = true;
    $result = [];
    foreach ($configured as $name => $ready) {
        $enabled = ($c['modules'][$name]['enabled'] ?? ($preset['features'][$name] ?? false)) === true;
        $result[$name] = ['enabled' => $enabled, 'configured' => (bool) $ready,
            'active' => $enabled && $ready];
    }
    $result['household']['buffer'] = max(0, (float) ($c['household_buffer'] ?? 0));
    return $result;
}
