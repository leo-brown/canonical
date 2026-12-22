<?php
declare(strict_types=1);
/** Reviewed graph-only residual exclusions; never cash payments or Xero write-offs. */
function cf_valid_projection_exceptions($rows): bool
{
    if (
        !is_array($rows) ||
        count($rows) > 100 ||
        ($rows && array_keys($rows) !== range(0, count($rows) - 1))
    ) {
        return false;
    }
    $ids = [];
    $loans = [];
    foreach ($rows as $row) {
        if (
            !is_array($row) ||
            array_diff(array_keys($row), ['id', 'name', 'type', 'loan_id', 'max_amount', 'enabled', 'note'])
        ) {
            return false;
        }
        if (
            !cf_id($row['id'] ?? null) ||
            isset($ids[$row['id']]) ||
            !cf_id($row['loan_id'] ?? null) ||
            isset($loans[$row['loan_id']])
        ) {
            return false;
        }
        if (
            !is_string($row['name'] ?? null) ||
            trim($row['name']) === '' ||
            strlen($row['name']) > 140 ||
            ($row['type'] ?? null) !== 'loan_residual'
        ) {
            return false;
        }
        if (
            !cf_number($row['max_amount'] ?? null, 0, 1e9) ||
            $row['max_amount'] <= 0 ||
            !is_bool($row['enabled'] ?? null)
        ) {
            return false;
        }
        if (array_key_exists('note', $row) && (!is_string($row['note']) || strlen($row['note']) > 2000)) {
            return false;
        }
        $ids[$row['id']] = true;
        $loans[$row['loan_id']] = true;
    }
    return true;
}
