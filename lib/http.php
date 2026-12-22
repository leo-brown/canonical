<?php
declare(strict_types=1);

/** Finish an API response; all callers inherit bootstrap's private/no-store headers. */
function cf_json($body, int $status = 200): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=UTF-8');
    echo json_encode($body, JSON_THROW_ON_ERROR | JSON_HEX_TAG | JSON_HEX_AMP);
    exit();
}
