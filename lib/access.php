<?php
declare(strict_types=1);
/** The only supported paths are the trusted network, or Apache-verified HTTPS auth. */
function cf_cashflow_local_preview(array $server, string $sapi): bool
{
    return $sapi === 'cli-server' &&
        getenv('CASHFLOW_LOCAL_PREVIEW') === '1' &&
        ($server['REMOTE_ADDR'] ?? '') === '127.0.0.1';
}
function cf_cashflow_network_access(array $server): bool
{
    $packed = @inet_pton($server['REMOTE_ADDR'] ?? '');
    if (
        $packed !== false &&
        strlen($packed) === 16 &&
        substr($packed, 0, 12) === str_repeat(chr(0), 10) . chr(255) . chr(255)
    ) {
        $packed = substr($packed, 12);
    }
    $config = function_exists('cf_runtime_config') ? cf_runtime_config() : [];
    foreach ($config['access']['trusted_networks'] ?? [] as $cidr) {
        if (!is_string($cidr) || !preg_match('/^([0-9.]+)\/(\d{1,2})$/D', $cidr, $m)) {
            continue;
        }
        $network = @inet_pton($m[1]);
        $bits = (int) $m[2];
        if (
            $packed === false ||
            strlen($packed) !== 4 ||
            $network === false ||
            strlen($network) !== 4 ||
            $bits > 32
        ) {
            continue;
        }
        $mask = $bits === 0 ? 0 : 0xffffffff << 32 - $bits;
        if ((unpack('N', $packed)[1] & $mask) === (unpack('N', $network)[1] & $mask)) {
            return true;
        }
    }
    return false;
}
function cf_cashflow_access_allowed(array $server, string $sapi): bool
{
    if (cf_cashflow_network_access($server) || cf_cashflow_local_preview($server, $sapi)) {
        return true;
    }
    // REMOTE_USER and AUTH_TYPE are set only after Apache has verified AuthUserFile.
    // Never trust PHP_AUTH_USER, Authorization, cookies or forwarded HTTP_* headers.
    $tls = strtolower((string) ($server['HTTPS'] ?? '')) === 'on';
    return !in_array($sapi, ['cli', 'cli-server'], true) &&
        $tls &&
        ($server['AUTH_TYPE'] ?? '') === 'Basic' &&
        ($server['REMOTE_USER'] ?? '') ===
            ((function_exists('cf_runtime_config') ? cf_runtime_config() : [])['access']['basic_user'] ??
                'canonical');
}
