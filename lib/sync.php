<?php
declare(strict_types=1);

/** Next automatic UK slot; wall-clock time remains 08:00/18:00 across DST. */
function cf_next_xero_sync(int $success): int
{
    $local = (new DateTimeImmutable('@' . $success))->setTimezone(new DateTimeZone('Europe/London'));
    foreach ([8, 18] as $hour) {
        $slot = $local->setTime($hour, 0);
        if ($slot->getTimestamp() > $success) return $slot->getTimestamp();
    }
    return $local->modify('+1 day')->setTime(8, 0)->getTimestamp();
}

function cf_bank_provider(): string
{
    return (cf_modules()['monzo']['enabled'] ?? false) ? 'monzo' : 'xero';
}

/** Derive refresh eligibility from cached imports without contacting a provider. */
function cf_daily_sync_status(string $provider): array
{
    $modules = cf_modules();
    if (!($modules[$provider]['active'] ?? false) && !($provider === 'monzo' && ($modules['monzo']['enabled'] ?? false) && cf_monzo_temporary_ready())) return ['status' => 'disabled'];
    $plexus = $provider === 'plexus';
    $job = cf_read($plexus ? 'plexus-status.json' : 'sync-status.json', [
        'status' => 'idle',
    ]);
    $data = cf_read($plexus ? 'plexus.json' : 'actuals.json', []);
    $stamp = $plexus
        ? $data['synced_at'] ?? null
        : $data['import_completed_at'] ?? ($data['data_updated_at'] ?? null);
    $success = is_string($stamp) ? strtotime($stamp) : false;
    if ($success !== false) {
        $job['last_success_at'] = $stamp;
    }
    if ($provider === 'monzo') {
        if (($job['status'] ?? '') === 'disabled') $job['status'] = 'idle';
        if (($job['status'] ?? '') !== 'paused') $job['next_allowed'] = 0;
        $job['schedule'] = '08:00 and 18:00 Europe/London';
    } elseif (!$plexus && $success !== false) {
        // Retire the old 24-hour gate; preserve a live provider retry pause.
        $job['next_allowed'] = max(cf_next_xero_sync($success),
            in_array($job['status'] ?? '', ['paused', 'error'], true) ? (int) ($job['next_allowed'] ?? 0) : 0);
        $job['schedule'] = '08:00 and 18:00 Europe/London';
    } elseif ($plexus && ($job['status'] ?? '') !== 'paused') {
        $job['next_allowed'] = 0;
    }
    return $job;
}

/** Queue a worker request under its provider lock; provider I/O stays in the workers. */
function cf_request_sync(string $provider): void
{
    $modules = cf_modules();
    if ($provider === 'monzo') {
        if (!($modules['monzo']['enabled'] ?? false) || !cf_monzo_ready(cf_runtime_config())) cf_json(['error' => 'Enable and connect Monzo, or provide temporary access in Settings.'], 409);
    } elseif (!($modules[$provider]['active'] ?? false)) {
        cf_json(['error' => 'Enable and configure this module in Settings first.'], 409);
    }
    $plexus = $provider === 'plexus';
    $label = $plexus ? 'Plexus' : ucfirst($provider);
    $lockName = $plexus ? 'plexus-request.lock' : 'request.lock';
    $statusName = $plexus ? 'plexus-status.json' : 'sync-status.json';
    $requestName = $plexus ? 'plexus-request.json' : 'refresh-request.json';
    $lock = fopen(CASHFLOW_STATE . '/' . $lockName, 'c');
    if (!$lock || !flock($lock, LOCK_EX)) {
        throw new RuntimeException('Storage unavailable.');
    }
    try {
        $job = cf_daily_sync_status($provider);
        $request = cf_read($requestName);
        if ($request || in_array($job['status'] ?? '', ['queued', 'running', 'paused'], true)) {
            cf_json(
                $job ?: [
                    'status' => 'queued',
                    'message' => $label . ' update is queued.',
                ],
                202,
            );
        }
        $until = (int) ($job['next_allowed'] ?? 0);
        if ($until > time()) {
            header('Retry-After: ' . ($until - time()));
            $message = $plexus
                ? 'Plexus has requested a rate-limit pause. Retry after ' .
                    gmdate('d M H:i', $until) .
                    ' UTC.'
                : $label . ' was already updated. Next refresh: ' .
                    gmdate('d M H:i', $until) .
                    ' UTC (08:00 and 18:00 UK time).';
            cf_json(['error' => $message, 'retry_after' => $until - time()], 429);
        }
        cf_history_capture('Before ' . $label . ' refresh');
        $request = ['requested_at' => gmdate('c'), 'not_before' => time()];
        if ($provider === 'monzo') $request += ['provider' => 'monzo', 'auth_mode' => cf_monzo_connected(cf_runtime_config()) ? 'oauth' : 'temporary'];
        $job = [
            'status' => 'queued',
            'message' => 'Queued. The ' . $label . ' worker will start shortly.',
            'requested_at' => $request['requested_at'],
        ];
        cf_write($statusName, $job);
        cf_write($requestName, $request);
    } finally {
        fclose($lock);
    }
    cf_json($job, 202);
}
