<?php
declare(strict_types=1);
function cf_sales_model_defaults(string $asOf): array
{
    $profile =
        defined('CASHFLOW_STATE') && is_file(CASHFLOW_STATE . '/profile.json')
            ? json_decode(file_get_contents(CASHFLOW_STATE . '/profile.json'), true, 64, JSON_THROW_ON_ERROR)
            : [];
    $model =
        $profile['sales_model_defaults'] ??
        json_decode(
            file_get_contents(dirname(__DIR__) . '/config/sales-model.example.json'),
            true,
            64,
            JSON_THROW_ON_ERROR,
        );
    $model['start'] = (new DateTimeImmutable($asOf))->modify('first day of next month')->format('Y-m-d');
    $model['assumptions_from'] = (new DateTimeImmutable($asOf))
        ->modify('first day of +3 months')
        ->format('Y-m-d');
    return $model;
}

function cf_valid_sales_model($m): bool
{
    if (
        !is_array($m) ||
        array_diff(array_keys($m), [
            'name',
            'growth_rules',
            'pipeline_mode',
            'assumptions_from',
            'enabled',
            'start',
            'vat_rate',
            'churn',
            'churn_mode',
            'churn_reference_connections',
            'churn_reference_stops',
            'unit_cost',
            'cost_growth',
            'cost_mode',
            'reference_connections',
            'reference_unit_cost',
            'replace_ids',
            'overrides',
            'products',
            'churn_includes_vat',
            'calibration',
            'calibration_includes_vat',
            'lookback',
            'history_includes_vat',
            'history',
        ])
    ) {
        return false;
    }
    if (array_key_exists('churn_mode', $m) && !in_array($m['churn_mode'], ['fixed', 'connections'], true)) {
        return false;
    }
    if (
        array_key_exists('churn_reference_connections', $m) &&
        !cf_number($m['churn_reference_connections'], 0.000001, 1e7)
    ) {
        return false;
    }
    if (array_key_exists('churn_reference_stops', $m) && !cf_number($m['churn_reference_stops'], 0, 1e6)) {
        return false;
    }
    if (
        isset($m['churn_reference_connections'], $m['churn_reference_stops']) &&
        $m['churn_reference_stops'] > $m['churn_reference_connections']
    ) {
        return false;
    }
    if (
        array_key_exists('name', $m) &&
        (!is_string($m['name']) || trim($m['name']) === '' || strlen($m['name']) > 100)
    ) {
        return false;
    }
    if (array_key_exists('growth_rules', $m)) {
        if (!is_array($m['growth_rules']) || count($m['growth_rules']) > 100) {
            return false;
        }
        $growthIds = [];
        $starts = [];
        foreach ($m['growth_rules'] as $r) {
            if (
                !is_array($r) ||
                array_diff(array_keys($r), ['id', 'name', 'enabled', 'start', 'net_growth']) ||
                !cf_id($r['id'] ?? null) ||
                isset($growthIds[$r['id']]) ||
                !is_string($r['name'] ?? null) ||
                trim($r['name']) === '' ||
                strlen($r['name']) > 100 ||
                !is_bool($r['enabled'] ?? null) ||
                !cf_date($r['start'] ?? null) ||
                substr($r['start'], 8) !== '01' ||
                !cf_number($r['net_growth'] ?? null, -1e9, 1e9)
            ) {
                return false;
            }
            if ($r['enabled'] && isset($starts[$r['start']])) {
                return false;
            }
            $growthIds[$r['id']] = true;
            if ($r['enabled']) {
                $starts[$r['start']] = true;
            }
        }
    }
    if (
        isset($m['pipeline_mode']) &&
        (!in_array($m['pipeline_mode'], ['hybrid', 'booked', 'assumptions'], true) ||
            !cf_date($m['assumptions_from'] ?? null))
    ) {
        return false;
    }
    if (
        !is_bool($m['enabled'] ?? null) ||
        !cf_date($m['start'] ?? null) ||
        !cf_number($m['vat_rate'] ?? null, 0, 100) ||
        !cf_number($m['churn'] ?? null, 0, 1e9) ||
        !cf_number($m['unit_cost'] ?? null, 0, 1e9) ||
        !cf_number($m['cost_growth'] ?? null, -100, 1000) ||
        !cf_number($m['reference_connections'] ?? null, 0, 1e6) ||
        !cf_number($m['reference_unit_cost'] ?? null, 0, 1e9) ||
        !in_array($m['cost_mode'] ?? null, ['delta', 'replace'], true)
    ) {
        return false;
    }
    if (
        !is_bool($m['churn_includes_vat'] ?? null) ||
        !cf_number($m['calibration'] ?? null, -1e9, 1e9) ||
        !is_bool($m['calibration_includes_vat'] ?? null) ||
        !is_bool($m['history_includes_vat'] ?? null) ||
        !is_int($m['lookback'] ?? null) ||
        $m['lookback'] < 1 ||
        $m['lookback'] > 120 ||
        !is_array($m['history'] ?? null) ||
        count($m['history']) > 120
    ) {
        return false;
    }
    foreach ($m['history'] as $row) {
        if (!is_array($row) || !is_string($row['month'] ?? null) || !cf_date($row['month'] . '-01')) {
            return false;
        }
        foreach (['growth', 'churn', 'total'] as $key) {
            if (!cf_number($row[$key] ?? null, 0, 1e9)) {
                return false;
            }
        }
        if (!cf_number($row['net'] ?? null, -1e9, 1e9)) {
            return false;
        }
        foreach (['invoices', 'installs', 'new_customers', 'lost_customers'] as $key) {
            if (!is_int($row[$key] ?? null) || $row[$key] < 0 || $row[$key] > 10000000) {
                return false;
            }
        }
    }
    if (!is_array($m['replace_ids'] ?? null) || count($m['replace_ids']) > 1000) {
        return false;
    }
    foreach ($m['replace_ids'] as $id) {
        if (!cf_id($id)) {
            return false;
        }
    }
    if ($m['cost_mode'] === 'replace' && !count($m['replace_ids'])) {
        return false;
    }
    if (!is_array($m['products'] ?? null) || ($m['enabled'] && !count($m['products'])) || count($m['products']) > 50) {
        return false;
    }
    $ids = [];
    foreach ($m['products'] as $p) {
        if (
            !is_array($p) ||
            array_diff(array_keys($p), [
                'id',
                'name',
                'segment',
                'monthly_price',
                'price_includes_vat',
                'install_fee',
                'fee_includes_vat',
                'sales_count',
                'sales_period',
                'sales_growth',
            ])
        ) {
            return false;
        }
        if (
            !cf_id($p['id'] ?? null) ||
            isset($ids[$p['id']]) ||
            !is_string($p['name'] ?? null) ||
            trim($p['name']) === '' ||
            strlen($p['name']) > 200 ||
            !in_array($p['segment'] ?? null, ['residential', 'business'], true) ||
            !cf_number($p['monthly_price'] ?? null, 0, 1e9) ||
            !is_bool($p['price_includes_vat'] ?? null) ||
            !cf_number($p['install_fee'] ?? null, 0, 1e9) ||
            !is_bool($p['fee_includes_vat'] ?? null) ||
            !cf_number($p['sales_count'] ?? null, 0, 1e6) ||
            !is_int($p['sales_period'] ?? null) ||
            $p['sales_period'] < 1 ||
            $p['sales_period'] > 120 ||
            !cf_number($p['sales_growth'] ?? null, -100, 1000)
        ) {
            return false;
        }
        $ids[$p['id']] = true;
    }
    if (!is_array($m['overrides'] ?? null) || count($m['overrides']) > 600) {
        return false;
    }
    foreach ($m['overrides'] as $month => $o) {
        if (
            !is_string($month) ||
            !cf_date($month . '-01') ||
            !is_array($o) ||
            array_diff(array_keys($o), ['sales', 'churn', 'calibration', 'note'])
        ) {
            return false;
        }
        if (isset($o['calibration']) && !cf_number($o['calibration'], -1e9, 1e9)) {
            return false;
        }
        if (isset($o['churn']) && !cf_number($o['churn'], 0, 1e9)) {
            return false;
        }
        if (isset($o['note']) && (!is_string($o['note']) || strlen($o['note']) > 500)) {
            return false;
        }
        if (isset($o['sales'])) {
            if (!is_array($o['sales']) || count($o['sales']) > 50) {
                return false;
            }
            foreach ($o['sales'] as $id => $quantity) {
                if (!isset($ids[$id]) || !cf_number($quantity, 0, 1e6)) {
                    return false;
                }
            }
        }
    }
    return true;
}
