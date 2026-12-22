<?php
declare(strict_types=1);

/** Read from private state; missing files use the caller's default. */
function cf_read(string $name, $default = null)
{
    $path = CASHFLOW_STATE . '/' . $name;
    if (!is_file($path)) {
        return $default;
    }
    return json_decode(file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
}

/** Replace one file atomically. Callers hold the lock for their whole transaction. */
function cf_write(string $name, array $value): void
{
    $tmp = tempnam(CASHFLOW_STATE, '.write-');
    if ($tmp === false) {
        throw new RuntimeException('Storage unavailable.');
    }
    try {
        $json = json_encode($value, JSON_THROW_ON_ERROR);
        $fp = fopen($tmp, 'wb');
        if (!$fp || fwrite($fp, $json) !== strlen($json)) {
            throw new RuntimeException('Storage unavailable.');
        }
        fflush($fp);
        if (function_exists('fsync')) {
            fsync($fp);
        }
        fclose($fp);
        chmod($tmp, 0660);
        if (!rename($tmp, CASHFLOW_STATE . '/' . $name)) {
            throw new RuntimeException('Storage unavailable.');
        }
    } finally {
        if (is_file($tmp)) {
            unlink($tmp);
        }
    }
}
