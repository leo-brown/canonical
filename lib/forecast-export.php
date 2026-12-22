<?php
declare(strict_types=1);

/** Authenticated, CSRF-protected snapshot export. No state writes or provider I/O. */
function cf_export_forecast(): void
{
    $raw = file_get_contents('php://input', false, null, 0, 8388609);
    if ($raw === false || strlen($raw) > 8388608) {
        cf_json(['error' => 'The forecast export is too large. Choose a shorter date range.'], 422);
    }
    // Anonymous private temporary handles are removed on close, including on
    // failure. Do not leave financial downloads in the webroot or saved state.
    $archive = tmpfile();
    $errors = tmpfile();
    if (!$archive || !$errors) {
        throw new RuntimeException('Export storage unavailable.');
    }
    try {
        $process = proc_open(
            ['python3', __DIR__ . '/forecast_xlsx.py'],
            [0 => ['pipe', 'r'], 1 => $archive, 2 => $errors],
            $pipes,
        );
        if (!is_resource($process)) {
            throw new RuntimeException('Export writer unavailable.');
        }
        $offset = 0;
        while ($offset < strlen($raw)) {
            $written = @fwrite($pipes[0], substr($raw, $offset, 65536));
            if (!$written) break;
            $offset += $written;
        }
        fclose($pipes[0]);
        $exit = proc_close($process);
        if ($exit === 2) {
            cf_json(['error' => 'Invalid forecast export. Reload the forecast and try again.'], 422);
        }
        if ($exit !== 0 || $offset !== strlen($raw)) {
            throw new RuntimeException('The Excel export writer failed.');
        }
        $snapshot = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
        $months = $snapshot['months'];
        $name = 'Canonical-cashflow-' . $months[0] . '-' . end($months) . '.xlsx';
        header('Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        header('Content-Disposition: attachment; filename="' . $name . '"');
        header('Content-Length: ' . fstat($archive)['size']);
        rewind($archive);
        fpassthru($archive);
    } finally {
        fclose($archive);
        fclose($errors);
    }
    exit();
}
