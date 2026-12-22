<?php
declare(strict_types=1);
function cf_valid_vat_model($m): bool
{
    if (
        !is_array($m) ||
        array_diff(array_keys($m), [
            'enabled',
            'line_id',
            'sales_rate',
            'supplier_rate',
            'frequency',
            'lag',
            'payment_day',
            'quarter_end',
            'input_overrides',
        ])
    ) {
        return false;
    }
    if (
        !is_bool($m['enabled'] ?? null) ||
        !cf_id($m['line_id'] ?? null) ||
        !cf_number($m['sales_rate'] ?? null, 0, 100) ||
        !cf_number($m['supplier_rate'] ?? null, 0, 100) ||
        !in_array($m['frequency'] ?? null, ['monthly', 'quarterly'], true)
    ) {
        return false;
    }
    foreach (['lag' => [1, 6], 'payment_day' => [1, 28], 'quarter_end' => [1, 12]] as $k => $range) {
        if (!is_int($m[$k] ?? null) || $m[$k] < $range[0] || $m[$k] > $range[1]) {
            return false;
        }
    }
    if (!is_array($m['input_overrides'] ?? null) || count($m['input_overrides']) > 1000) {
        return false;
    }
    foreach ($m['input_overrides'] as $id => $rate) {
        if (!cf_id($id) || !cf_number($rate, 0, 100)) {
            return false;
        }
    }
    return true;
}
