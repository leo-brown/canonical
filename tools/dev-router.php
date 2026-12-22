<?php
/** Loopback-only development routing with the same private-path boundary as Apache. */
$root = dirname(__DIR__);
require_once $root . '/lib/runtime.php';
if (getenv('CASHFLOW_LOCAL_PREVIEW') !== '1' || ($_SERVER['REMOTE_ADDR'] ?? '') !== '127.0.0.1') {
    http_response_code(403);
    return;
}
$path = rawurldecode(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/');
$base = cf_base_path();
if ($base !== '') {
    if ($path !== $base && strpos($path, $base . '/') !== 0) {
        http_response_code(404);
        return;
    }
    $path = substr($path, strlen($base));
}
if (preg_match('~(^|/)(?:\.|lib(?:/|$)|tests(?:/|$)|views(?:/|$)|integrations(?:/|$)|tools(?:/|$)|config(?:/|$)|docs(?:/|$))|\.(?:json|md|py|sqlite3?|ini|key|env|log|zip)$~i', $path)) {
    http_response_code(403);
    return;
}
$file = realpath($root . ($path === '' || $path === '/' ? '/index.php' : $path));
if (!$file || !is_file($file) || strpos($file, $root . '/') !== 0) {
    http_response_code(404);
    return;
}
if (substr($file, -4) === '.php') {
    require $file;
} else {
    $types = ['js' => 'text/javascript', 'css' => 'text/css', 'svg' => 'image/svg+xml'];
    header('Content-Type: ' . ($types[pathinfo($file, PATHINFO_EXTENSION)] ?? 'application/octet-stream'));
    readfile($file);
}
