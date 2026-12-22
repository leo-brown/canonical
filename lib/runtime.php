<?php
declare(strict_types=1);
/** Deployment configuration is private and separate from saved financial assumptions. */
function cf_config_file(): string
{
    return getenv('CANONICAL_CONFIG_FILE') ?: dirname(__DIR__, 2) . '/.canonical/config.json';
}
function cf_runtime_config(): array
{
    $path = cf_config_file();
    if (!is_file($path)) {
        return [];
    }
    if (filesize($path) > 65536) {
        throw new RuntimeException('Configuration is too large.');
    }
    $config = json_decode(file_get_contents($path), true, 64, JSON_THROW_ON_ERROR);
    if (!is_array($config) || ($config['schema_version'] ?? null) !== 1) {
        throw new RuntimeException('Invalid deployment configuration.');
    }
    return $config;
}
function cf_runtime_path(string $key, string $fallback): string
{
    $value = cf_runtime_config()['storage'][$key] ?? $fallback;
    if (!is_string($value) || $value === '' || $value[0] !== '/') {
        throw new RuntimeException('Use an absolute private storage path.');
    }
    return $value;
}
function cf_base_path(): string
{
    return rtrim(cf_runtime_config()['base_path'] ?? '/cashflow', '/');
}

function cf_runtime_actuals(array $data, ?array $profile = null): array
{
    $config = $profile ?? cf_runtime_config();
    $source = ($config['modules']['monzo']['enabled'] ?? false) ? 'monzo' : 'xero';
    $id = ($config[$source]['primary_bank_id'] ?? '') ?: ($profile['primary_bank_id'] ?? '');
    if ($source === 'monzo' && ($data['provider'] ?? '') === 'monzo') {
        // Account selection is applied to the snapshot after a successful sync. A
        // newly chosen main account may be absent from the previous cached snapshot.
        $available = array_column(array_filter($data['cash_accounts'] ?? [], fn($account) => !empty($account['current'])), 'id');
        if ($id !== '' && in_array($id, $available, true)) {
            $data['primary_bank_id'] = $id;
        } elseif (isset($data['primary_bank_id']) && !in_array($data['primary_bank_id'], $available, true)) {
            unset($data['primary_bank_id']);
        }
    } elseif ($source !== 'monzo' && $id !== '') {
        $data['primary_bank_id'] = $id;
    }
    require_once __DIR__ . '/presets.php';
    $labels = array_merge(cf_preset($profile)['roots'], $config['root_labels'] ?? []);
    if (!empty($config['agreement_history_allocations'])) $data['agreement_history_allocations'] = $config['agreement_history_allocations'];
    if (($config['workspace_preset'] ?? 'personal') === 'personal' && ($data['provider'] ?? '') === 'monzo') {
        $data['workspace_preset'] = 'personal';
    }
    foreach ($data['nodes'] ?? [] as $i => $node) {
        if (isset($labels[$node['id']])) $data['nodes'][$i]['label'] = $labels[$node['id']];
    }
    return $data;
}
