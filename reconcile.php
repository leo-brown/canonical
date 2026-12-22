<?php
declare(strict_types=1);
require __DIR__ . '/lib/bootstrap.php';
$query = ['view' => 'reconcile'];
foreach (['month','category','direction','status'] as $key) if (isset($_GET[$key]) && is_string($_GET[$key])) $query[$key] = $_GET[$key];
header('Location: ' . cf_base_path() . '/?' . http_build_query($query, '', '&', PHP_QUERY_RFC3986), true, 303);
exit;
