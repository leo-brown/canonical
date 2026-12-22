<?php
declare(strict_types=1);
/** Explicit planning assumptions, separate from source payroll and Xero cash. */
function cf_valid_director_pay($c): bool
{
    $allowed = [
        'enabled',
        'lock_enabled',
        'lock_model_id',
        'start',
        'year_end_month',
        'year_end_day',
        'lock_start_year',
        'dividend_percent',
        'employer_ni_rate',
        'employer_ni_threshold',
        'tax_rate',
        'tax_losses',
        'annual_depreciation',
        'annual_other_interest',
        'opening_reserves',
        'payment_day',
        'ni_lag',
        'stages',
        'profit_overrides',
    ];
    if (
        !is_array($c) ||
        array_diff(array_keys($c), $allowed) ||
        array_diff(array_diff($allowed, ['lock_model_id']), array_keys($c)) ||
        !is_bool($c['enabled']) ||
        !is_bool($c['lock_enabled']) ||
        !cf_date($c['start'])
    ) {
        return false;
    }
    if (array_key_exists('lock_model_id', $c) &&
        (!is_string($c['lock_model_id']) || preg_match('/^[A-Za-z0-9_-]{1,40}$/D', $c['lock_model_id']) !== 1)) return false;
    foreach (
        [
            'year_end_month' => [1, 12],
            'year_end_day' => [28, 31],
            'lock_start_year' => [2000, 2099],
            'payment_day' => [1, 31],
            'ni_lag' => [0, 3],
        ]
        as $k => $bounds
    ) {
        if (!is_int($c[$k]) || $c[$k] < $bounds[0] || $c[$k] > $bounds[1]) {
            return false;
        }
    }
    if (
        !checkdate($c['year_end_month'], $c['year_end_day'], 2027) ||
        (int) date('t', strtotime('2027-' . sprintf('%02d', $c['year_end_month']) . '-01')) !==
            $c['year_end_day']
    ) {
        return false;
    }
    foreach (
        [
            'dividend_percent' => 100,
            'employer_ni_rate' => 100,
            'employer_ni_threshold' => 1e6,
            'tax_rate' => 100,
            'tax_losses' => 1e9,
            'annual_depreciation' => 1e9,
            'annual_other_interest' => 1e9,
        ]
        as $k => $max
    ) {
        if (!cf_number($c[$k], 0, $max)) {
            return false;
        }
    }
    if ($c['opening_reserves'] !== null && !cf_number($c['opening_reserves'], -1e9, 1e9)) {
        return false;
    }
    if (
        !is_array($c['stages']) ||
        array_values($c['stages']) !== $c['stages'] ||
        count($c['stages']) < 1 ||
        count($c['stages']) > 20
    ) {
        return false;
    }
    $dates = [];
    foreach ($c['stages'] as $s) {
        if (
            !is_array($s) ||
            array_diff(array_keys($s), ['month', 'target', 'salary']) ||
            !cf_date(($s['month'] ?? '') . '-01') ||
            isset($dates[$s['month']]) ||
            !cf_number($s['target'] ?? null, 0, 1e7) ||
            !cf_number($s['salary'] ?? null, 0, $s['target'])
        ) {
            return false;
        }
        $dates[$s['month']] = true;
    }
    if (!is_array($c['profit_overrides']) || count($c['profit_overrides']) > 100) {
        return false;
    }
    foreach ($c['profit_overrides'] as $year => $amount) {
        if (!preg_match('/^20\d{2}$/', (string) $year) || !cf_number($amount, -1e9, 1e9)) {
            return false;
        }
    }
    return true;
}
