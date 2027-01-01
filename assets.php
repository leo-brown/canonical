<?php
declare(strict_types=1);
require __DIR__ . '/lib/bootstrap.php';

// Only fixed source manifests are accepted. Authentication stays identical to
// the dashboard, and this endpoint never reads financial state into its output.
$bundle = $_GET['bundle'] ?? '';
if (!is_string($bundle) || !cf_bundle_files($bundle)) {
    http_response_code(404);
    exit('Not found.');
}
$version = cf_bundle_version($bundle);
header('Content-Type: ' . ($bundle === 'app-js' ? 'application/javascript' : 'text/css') . '; charset=utf-8');
if (($_GET['v'] ?? '') === $version) {
    header_remove('Pragma');
    header('Cache-Control: private, max-age=31536000, immutable');
}
echo cf_bundle_body($bundle);
