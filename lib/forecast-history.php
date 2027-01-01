<?php
declare(strict_types=1);
require_once __DIR__ . '/runtime.php';
require_once __DIR__ . '/frontend-assets.php';
/** Private, content-addressed forecast evidence. No provider requests or changes to Xero. */
function cf_history_json($value): string
{
    return json_encode($value, JSON_THROW_ON_ERROR | JSON_HEX_TAG | JSON_HEX_AMP);
}
function cf_history_sources(): array
{
    $files = [];
    foreach (
        array_merge(
            array_map(fn($file) => CASHFLOW_ROOT . '/' . $file, array_merge(cf_frontend_scripts(), cf_settings_scripts())),
            glob(CASHFLOW_ROOT . '/config/presets/*.json'),
            glob(CASHFLOW_ROOT . '/lib/*.php'),
            glob(CASHFLOW_ROOT . '/lib/*.py'),
            glob(CASHFLOW_ROOT . '/integrations/xero/*.py'),
            glob(CASHFLOW_ROOT . '/integrations/monzo/*.py'),
            glob(CASHFLOW_ROOT . '/views/*.php'),
            glob(CASHFLOW_ROOT . '/views/dialogs/*.php'),
            [CASHFLOW_ROOT . '/index.php', CASHFLOW_ROOT . '/assets.php', CASHFLOW_ROOT . '/.htaccess'],
        )
        as $path
    ) {
        if (is_file($path)) {
            $files[substr($path, strlen(CASHFLOW_ROOT) + 1)] = file_get_contents($path);
        }
    }
    ksort($files);
    return $files;
}
function cf_history_hashes(array $files): array
{
    return array_map(fn($data) => hash('sha256', $data), $files);
}
function cf_history_engine(): string
{
    return hash('sha256', cf_history_json(cf_history_hashes(cf_history_sources())));
}
function cf_history_header(string $name, array $data): void
{
    header('X-Canonical-Data-Hash: ' . hash('sha256', cf_history_json($data)));
}
function cf_history_inputs(): array
{
    $files = [];
    foreach (
        [
            'profile.json',
            'rules.json',
            'actuals.json',
            'plexus.json',
            'loan-evidence.json',
            'loan-dates.json',
            'churn-review.json',
            'ledger-observations.json',
            'direct-debit-observations.json',
        ]
        as $name
    ) {
        $path = CASHFLOW_STATE . '/' . $name;
        if (is_file($path)) {
            $files[$name] = file_get_contents($path);
        }
    }
    $config = cf_runtime_config();
    $provider = ($config['modules']['monzo']['enabled'] ?? false) ? 'monzo' : 'xero';
    $files['deployment-profile.json'] = cf_history_json([
        'primary_bank_id' => $config[$provider]['primary_bank_id'] ?? '',
        'workspace_preset' => $config['workspace_preset'] ?? 'personal',
        'root_labels' => $config['root_labels'] ?? [],
        'agreement_history_allocations' => $config['agreement_history_allocations'] ?? [],
    ]);
    return $files;
}
function cf_history_context(array $files): array
{
    $read = fn($name, $default = []) => isset($files[$name])
        ? json_decode($files[$name], true, 512, JSON_THROW_ON_ERROR)
        : $default;
    $rules = cf_preset_plan($read('rules.json', cf_default_plan()), $read('deployment-profile.json'));
    $rules['opening'] = null;
    if (!isset($rules['sales_model'])) {
        $m = cf_sales_model_defaults($read('actuals.json')['as_of'] ?? gmdate('Y-m-d'));
        $m['enabled'] = false;
        $rules['sales_model'] = $m;
    }
    $plexus = $read('plexus.json', ['synced_at' => null, 'months' => [], 'services' => [], 'history' => []]);
    $plexus['churn_review'] = $read('churn-review.json', null);
    // Evidence has derived document URLs and date overlays, so use the same API builder.
    $bodies = [
        'actuals' => cf_runtime_actuals($read('actuals.json'), $read('deployment-profile.json')),
        'rules' => $rules,
        'plexus' => $plexus,
        'loan-evidence' => cf_loan_evidence(),
    ];
    return array_map(fn($body) => hash('sha256', cf_history_json($body)), $bodies);
}
function cf_history_dir(string $path): void
{
    if (!is_dir($path) && !mkdir($path, 0770, true) && !is_dir($path)) {
        throw new RuntimeException('History storage unavailable.');
    }
}
function cf_history_atomic(string $path, string $data): void
{
    $tmp = tempnam(dirname($path), '.history-');
    if ($tmp === false) {
        throw new RuntimeException('History storage unavailable.');
    }
    try {
        $f = fopen($tmp, 'wb');
        if (!$f || fwrite($f, $data) !== strlen($data)) {
            throw new RuntimeException('History storage unavailable.');
        }
        fflush($f);
        if (function_exists('fsync')) {
            fsync($f);
        }
        fclose($f);
        chmod($tmp, 0660);
        if (!rename($tmp, $path)) {
            throw new RuntimeException('History storage unavailable.');
        }
    } finally {
        if (is_file($tmp)) {
            unlink($tmp);
        }
    }
}
function cf_history_blob(string $data): string
{
    $hash = hash('sha256', $data);
    $dir = CASHFLOW_STATE . '/forecast-history/objects';
    cf_history_dir($dir);
    $path = $dir . '/' . $hash;
    if (!is_file($path)) {
        cf_history_atomic($path, $data);
    }
    return $hash;
}
function cf_history_object(string $hash): string
{
    if (!preg_match('/^[a-f0-9]{64}$/D', $hash)) {
        throw new InvalidArgumentException('Invalid history object.');
    }
    $data = file_get_contents(CASHFLOW_STATE . '/forecast-history/objects/' . $hash);
    if ($data === false || !hash_equals($hash, hash('sha256', $data))) {
        throw new RuntimeException('History checksum failed.');
    }
    return $data;
}
function cf_history_valid_forecast($f): bool
{
    if (
        !is_array($f) ||
        array_diff(array_keys($f), ['months', 'opening', 'closing', 'net', 'total_loans', 'rows']) ||
        !is_array($f['months'] ?? null) ||
        count($f['months']) < 1 ||
        count($f['months']) > 60 ||
        !is_array($f['rows'] ?? null) ||
        count($f['rows']) > 4000
    ) {
        return false;
    }
    $count = count($f['months']);
    $last = null;
    foreach ($f['months'] as $month) {
        if (
            !is_string($month) ||
            !cf_date($month . '-01') ||
            ($last !== null && date('Y-m', strtotime($last . '-01 +1 month')) !== $month)
        ) {
            return false;
        }
        $last = $month;
    }
    $series = fn($values, $nullable = false) => is_array($values) &&
        array_values($values) === $values &&
        count($values) === $count &&
        !array_filter($values, fn($n) => !($nullable && $n === null) && !cf_number($n, -9e12, 9e12));
    foreach (['opening', 'closing', 'net', 'total_loans'] as $key) {
        if (!$series($f[$key] ?? null, $key === 'total_loans')) {
            return false;
        }
    }
    $ids = [];
    foreach ($f['rows'] as $r) {
        if (
            !is_array($r) ||
            array_diff(array_keys($r), ['id', 'label', 'parent', 'kind', 'values', 'forecast']) ||
            !cf_id($r['id'] ?? null) ||
            isset($ids[$r['id']]) ||
            !is_string($r['label'] ?? null) ||
            strlen($r['label']) > 4000 ||
            !in_array($r['kind'] ?? null, ['group', 'line'], true) ||
            (($r['parent'] ?? null) !== null && !cf_id($r['parent'])) ||
            !$series($r['values'] ?? null) ||
            !$series($r['forecast'] ?? null)
        ) {
            return false;
        }
        $ids[$r['id']] = true;
    }
    return true;
}
function cf_history_store(
    array $inputs,
    array $sources,
    ?array $forecast,
    string $label,
    array $context = []
): array {
    $dir = CASHFLOW_STATE . '/forecast-history/records';
    cf_history_dir($dir);
    $inputHashes = cf_history_hashes($inputs);
    $sourceHashes = cf_history_hashes($sources);
    ksort($sourceHashes);
    $report = $forecast === null ? null : cf_history_blob(cf_history_json($forecast));
    $identity = [
        'inputs' => $inputHashes,
        'sources' => $sourceHashes,
        'forecast' => $report,
        'label' => $label,
    ];
    $id = hash('sha256', cf_history_json($identity));
    $path = $dir . '/' . $id . '.json';
    if (is_file($path)) {
        return json_decode(file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
    }
    foreach ($inputs as $data) {
        cf_history_blob($data);
    }
    foreach ($sources as $data) {
        cf_history_blob($data);
    }
    $plan = json_decode(
        $inputs['rules.json'] ?? cf_history_json(cf_default_plan()),
        true,
        512,
        JSON_THROW_ON_ERROR,
    );
    $actuals = json_decode($inputs['actuals.json'] ?? '{}', true, 512, JSON_THROW_ON_ERROR);
    $plexus = json_decode($inputs['plexus.json'] ?? '{}', true, 512, JSON_THROW_ON_ERROR);
    $summary = [
        'revision' => $plan['revision'],
        'as_of' => $actuals['as_of'] ?? null,
        'xero_updated' => $actuals['import_completed_at'] ?? ($actuals['data_updated_at'] ?? null),
        'plexus_updated' => $plexus['synced_at'] ?? null,
        'cash' => $actuals['cash'] ?? null,
        'models' => array_values(
            array_map(
                fn($m) => $m['name'],
                array_filter($plan['financing_models'] ?? [], fn($m) => $m['enabled']),
            ),
        ),
    ];
    if ($forecast) {
        $minimum = min($forecast['closing']);
        $summary += [
            'start' => $forecast['months'][0],
            'months' => count($forecast['months']),
            'minimum' => $minimum,
            'minimum_month' => $forecast['months'][array_search($minimum, $forecast['closing'], true)],
            'final_cash' => end($forecast['closing']),
        ];
    }
    $record = [
        'id' => $id,
        'created_at' => gmdate('c'),
        'label' => $label,
        'summary' => $summary,
        'inputs' => $inputHashes,
        'sources' => $sourceHashes,
        'forecast' => $report,
        'context' => $context,
    ];
    cf_history_atomic($path, cf_history_json($record));
    return $record;
}
function cf_history_capture(
    string $label,
    ?array $forecast = null,
    ?array $expected = null,
    ?string $engine = null
): array {
    $inputs = cf_history_inputs();
    $sources = cf_history_sources();
    $context = cf_history_context($inputs);
    if (
        ($expected !== null && $expected != $context) ||
        ($engine !== null &&
            !hash_equals($engine, hash('sha256', cf_history_json(cf_history_hashes($sources)))))
    ) {
        throw new DomainException(
            'The saved data or calculation code changed. Reload before saving this view.',
        );
    }
    if ($inputs !== cf_history_inputs()) {
        throw new DomainException('Data changed during capture. Try again.');
    }
    return cf_history_store($inputs, $sources, $forecast, $label, $context);
}
function cf_history_list(): array
{
    $rows = [];
    foreach (glob(CASHFLOW_STATE . '/forecast-history/records/*.json') ?: [] as $path) {
        $r = json_decode(file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
        $rows[] = [
            'id' => $r['id'],
            'created_at' => $r['created_at'],
            'label' => $r['label'],
            'summary' => $r['summary'],
            'has_forecast' => $r['forecast'] !== null,
            'inputs' => $r['inputs'],
            'source_hash' => hash('sha256', cf_history_json($r['sources'])),
        ];
    }
    usort($rows, fn($a, $b) => strcmp($b['created_at'], $a['created_at']) ?: strcmp($b['id'], $a['id']));
    return array_slice($rows, 0, 100);
}
function cf_history_get(string $id): array
{
    if (
        !preg_match('/^[a-f0-9]{64}$/D', $id) ||
        !is_file(CASHFLOW_STATE . '/forecast-history/records/' . $id . '.json')
    ) {
        throw new InvalidArgumentException('Snapshot not found.');
    }
    $r = json_decode(
        file_get_contents(CASHFLOW_STATE . '/forecast-history/records/' . $id . '.json'),
        true,
        512,
        JSON_THROW_ON_ERROR,
    );
    $r['report'] = $r['forecast']
        ? json_decode(cf_history_object($r['forecast']), true, 512, JSON_THROW_ON_ERROR)
        : null;
    $r['plan'] = isset($r['inputs']['rules.json'])
        ? json_decode(cf_history_object($r['inputs']['rules.json']), true, 512, JSON_THROW_ON_ERROR)
        : cf_default_plan();
    return $r;
}
