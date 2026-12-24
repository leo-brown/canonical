<?php
declare(strict_types=1);

// Plan schemas are shared by API saves and CLI regression checks.
// Keep isset() versus array_key_exists(): optional nulls have field-specific meaning.
function cf_default_plan(): array
{
    return [
        'schema_version' => 2,
        'revision' => 0,
        'horizon' => 12,
        'opening' => null,
        'rules' => [],
        'manuals' => [],
        'groups' => [],
        'updated_at' => null,
    ];
}

function cf_number($value, float $min, float $max): bool
{
    return (is_int($value) || is_float($value)) &&
        is_finite((float) $value) &&
        $value >= $min &&
        $value <= $max;
}

function cf_id($value): bool
{
    return is_string($value) && preg_match('/^[A-Za-z0-9:._-]{1,100}$/D', $value) === 1;
}

function cf_date($value): bool
{
    return is_string($value) &&
        preg_match('/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/D', $value) === 1 &&
        checkdate((int) substr($value, 5, 2), (int) substr($value, 8, 2), (int) substr($value, 0, 4));
}

/** Review candidates are stored with the plan but never consumed by the forecast. */
function cf_valid_cost_review($rows): bool
{
    if (!is_array($rows) || array_values($rows) !== $rows || count($rows) > 100) {
        return false;
    }
    $seenIds = [];
    $fields = ['id', 'name', 'amount', 'interval_months', 'target', 'note'];
    foreach ($rows as $row) {
        if (
            !is_array($row) ||
            array_diff(array_keys($row), [...$fields, 'kind']) ||
            (array_key_exists('kind', $row) && !in_array($row['kind'], ['cost', 'income'], true)) ||
            array_diff($fields, array_keys($row)) ||
            !cf_id($row['id']) ||
            isset($seenIds[$row['id']]) ||
            !is_string($row['name']) ||
            trim($row['name']) === '' ||
            strlen($row['name']) > 140 ||
            !cf_number($row['amount'], 0, 1e9) ||
            !cf_number($row['target'], 0, 1e9) ||
            (($row['kind'] ?? 'cost') === 'income'
                ? $row['target'] < $row['amount']
                : $row['target'] > $row['amount']) ||
            !in_array($row['interval_months'], [1, 3, 12], true) ||
            !is_string($row['note']) ||
            strlen($row['note']) > 2000
        ) {
            return false;
        }
        $seenIds[$row['id']] = true;
    }
    return true;
}

function cf_valid_plan($plan): bool
{
    if (
        !is_array($plan) ||
        !is_int($plan['revision'] ?? null) ||
        $plan['revision'] < 0 ||
        !in_array($plan['horizon'] ?? null, [1, 6, 12, 24, 36, 48, 60], true) ||
        !is_array($plan['rules'] ?? null) ||
        count($plan['rules']) > 10000 ||
        !is_array($plan['manuals'] ?? null) ||
        count($plan['manuals']) > 500 ||
        !is_array($plan['groups'] ?? null) ||
        count($plan['groups']) > 500
    ) {
        return false;
    }
    if (array_key_exists('cost_review', $plan) && !cf_valid_cost_review($plan['cost_review'])) {
        return false;
    }
    if (isset($plan['financing_models']) && !cf_valid_financing_models($plan['financing_models'])) {
        return false;
    }
    if (isset($plan['vat_model']) && !cf_valid_vat_model($plan['vat_model'])) {
        return false;
    }
    if (isset($plan['sales_model']) && !cf_valid_sales_model($plan['sales_model'])) {
        return false;
    }
    if (
        isset($plan['projection_exceptions']) &&
        !cf_valid_projection_exceptions($plan['projection_exceptions'])
    ) {
        return false;
    }
    if (
        isset($plan['borrowing_adjustments']) &&
        !cf_valid_borrowing_adjustments($plan['borrowing_adjustments'])
    ) {
        return false;
    }
    if (isset($plan['director_pay']) && !cf_valid_director_pay($plan['director_pay'])) {
        return false;
    }
    if (isset($plan['stock_models']) && !cf_valid_stock_models($plan['stock_models'])) {
        return false;
    }
    if (isset($plan['payables']) && !cf_valid_payables($plan['payables'])) {
        return false;
    }
    if (isset($plan['cash_timing']) && !cf_valid_cash_timing($plan['cash_timing'])) {
        return false;
    }
    if (
        isset($plan['director_commitments']) &&
        !cf_valid_director_commitments($plan['director_commitments'])
    ) {
        return false;
    }
    if (($plan['opening'] ?? null) !== null) {
        return false;
    }
    return cf_valid_plan_rules($plan['rules'], $plan['groups']) &&
        cf_valid_plan_hierarchy($plan['groups'], $plan['manuals']);
}

function cf_valid_payables($payables): bool
{
    if (
        !is_array($payables) ||
        array_diff(array_keys($payables), ['overrides', 'suppliers']) ||
        !is_array($payables['overrides'] ?? null) ||
        count($payables['overrides']) > 2000
    ) {
        return false;
    }
    if (isset($payables['suppliers'])) {
        if (!is_array($payables['suppliers']) || count($payables['suppliers']) > 2000) {
            return false;
        }
        foreach ($payables['suppliers'] as $id => $supplier) {
            if (
                !cf_id($id) ||
                !is_array($supplier) ||
                array_diff(array_keys($supplier), [
                    'delay_days',
                    'weekend_roll',
                    'terms',
                    'excluded',
                    'note',
                ]) ||
                !is_int($supplier['delay_days'] ?? null) ||
                $supplier['delay_days'] < 0 ||
                $supplier['delay_days'] > 365 ||
                !is_bool($supplier['weekend_roll'] ?? null)
            ) {
                return false;
            }
            if (array_key_exists('excluded', $supplier) && !is_bool($supplier['excluded'])) {
                return false;
            }
            if (
                isset($supplier['note']) &&
                (!is_string($supplier['note']) || strlen($supplier['note']) > 2000)
            ) {
                return false;
            }
            if (($supplier['excluded'] ?? false) && trim($supplier['note'] ?? '') === '') {
                return false;
            }
            if (
                isset($supplier['terms']) &&
                (!is_array($supplier['terms']) ||
                    array_diff(array_keys($supplier['terms']), ['days', 'type']) ||
                    !is_int($supplier['terms']['days'] ?? null) ||
                    $supplier['terms']['days'] < 0 ||
                    $supplier['terms']['days'] > 365 ||
                    !in_array(
                        $supplier['terms']['type'] ?? null,
                        ['DAYSAFTERBILLMONTH', 'DAYSAFTERBILLDATE'],
                        true,
                    ))
            ) {
                return false;
            }
        }
    }
    foreach ($payables['overrides'] as $id => $override) {
        if (
            !cf_id($id) ||
            !is_array($override) ||
            array_diff(array_keys($override), [
                'mode',
                'payment_date',
                'target_id',
                'forecast_month',
                'treatment',
                'note',
            ])
        ) {
            return false;
        }
        if (
            !in_array(
                $override['mode'] ?? 'auto',
                ['auto', 'match', 'instalments', 'additional', 'exclude'],
                true,
            )
        ) {
            return false;
        }
        if (isset($override['payment_date']) && !cf_date($override['payment_date'])) {
            return false;
        }
        if (isset($override['forecast_month']) && !cf_date($override['forecast_month'] . '-01')) {
            return false;
        }
        if (isset($override['target_id']) && !cf_id($override['target_id'])) {
            return false;
        }
        if (
            in_array($override['mode'] ?? 'auto', ['match', 'instalments'], true) &&
            !isset($override['target_id'])
        ) {
            return false;
        }
        if (isset($override['treatment']) && !in_array($override['treatment'], ['replace', 'budget'], true)) {
            return false;
        }
        if (isset($override['note']) && (!is_string($override['note']) || strlen($override['note']) > 2000)) {
            return false;
        }
        if (($override['mode'] ?? '') === 'exclude' && trim($override['note'] ?? '') === '') {
            return false;
        }
    }
    return true;
}

function cf_valid_cash_timing($timing): bool
{
    if (
        !is_array($timing) ||
        array_diff(array_keys($timing), [
            'collection_day',
            'notice_days',
            'weekend_roll',
            'installation_lag',
        ]) ||
        !is_int($timing['collection_day'] ?? null) ||
        $timing['collection_day'] < 1 ||
        $timing['collection_day'] > 28 ||
        !is_int($timing['notice_days'] ?? null) ||
        $timing['notice_days'] < 0 ||
        $timing['notice_days'] > 31 ||
        !is_bool($timing['weekend_roll'] ?? null) ||
        !is_int($timing['installation_lag'] ?? null) ||
        $timing['installation_lag'] < 0 ||
        $timing['installation_lag'] > 3
    ) {
        return false;
    }
    return true;
}

function cf_valid_director_commitments($commitments): bool
{
    if (!is_array($commitments) || count($commitments) > 50) {
        return false;
    }
    $ids = [];
    foreach ($commitments as $commitment) {
        if (
            !is_array($commitment) ||
            array_diff(array_keys($commitment), [
                'id',
                'name',
                'owner',
                'enabled',
                'monthly_payment',
                'final_payment',
                'remaining_payments',
                'next_payment',
                'original_amount',
                'annual_rate',
                'funding_mode',
                'date_provisional',
                'note',
                'settlement_date',
                'settlement_amount',
            ]) ||
            !cf_id($commitment['id'] ?? null) ||
            isset($ids[$commitment['id']]) ||
            !is_string($commitment['name'] ?? null) ||
            trim($commitment['name']) === '' ||
            strlen($commitment['name']) > 140 ||
            (!is_string($commitment['owner'] ?? null) || trim($commitment['owner']) === '' || strlen($commitment['owner']) > 80) ||
            !is_bool($commitment['enabled'] ?? null)
        ) {
            return false;
        }
        $ids[$commitment['id']] = true;
        foreach (['monthly_payment', 'final_payment', 'original_amount'] as $key) {
            if (!cf_number($commitment[$key] ?? null, 0, 1e9)) {
                return false;
            }
        }
        if (
            !cf_number($commitment['annual_rate'] ?? null, 0, 100) ||
            !is_int($commitment['remaining_payments'] ?? null) ||
            $commitment['remaining_payments'] < 1 ||
            $commitment['remaining_payments'] > 600 ||
            !cf_date($commitment['next_payment'] ?? null) ||
            !in_array($commitment['funding_mode'] ?? null, ['inside_dividends', 'top_up'], true)
        ) {
            return false;
        }
        if (isset($commitment['date_provisional']) && !is_bool($commitment['date_provisional'])) {
            return false;
        }
        if (
            isset($commitment['note']) &&
            (!is_string($commitment['note']) || strlen($commitment['note']) > 2000)
        ) {
            return false;
        }
        if (
            isset($commitment['settlement_date']) &&
            (!cf_date($commitment['settlement_date']) ||
                !cf_number($commitment['settlement_amount'] ?? null, 0, 1e9))
        ) {
            return false;
        }
        if (isset($commitment['settlement_amount']) && !isset($commitment['settlement_date'])) {
            return false;
        }
    }
    return true;
}

/** Group-only restrictions are checked before validating the hierarchy itself. */
function cf_valid_plan_rules(array $rules, array $groups): bool
{
    $groupIds = array_fill_keys(
        ['sales', 'cogs', 'operating', 'people_tax', 'capex', 'financing', 'other'],
        true,
    );
    foreach ($groups as $group) {
        if (is_array($group) && is_string($group['id'] ?? null)) {
            $groupIds[$group['id']] = true;
        }
    }
    $allowedFields = [
        'frequency',
        'base',
        'sign',
        'growth',
        'growth_period',
        'anchor',
        'end',
        'loan',
        'increment',
        'growth_anchor',
        'overrides',
        'share',
        'units',
        'unit_price',
        'reductions',
        'uplifts',
        'name',
        'note',
        'connection_cost_eligible',
        'final_bill',
        'show_zero',
    ];
    foreach ($rules as $id => $rule) {
        if (!cf_id($id) || !is_array($rule) || array_diff(array_keys($rule), $allowedFields)) {
            return false;
        }
        if (
            array_key_exists('final_bill', $rule) &&
            (isset($groupIds[$id]) || !cf_valid_rule_final_bill($rule['final_bill']))
        ) {
            return false;
        }
        if (
            array_key_exists('connection_cost_eligible', $rule) &&
            !is_bool($rule['connection_cost_eligible'])
        ) {
            return false;
        }
        if (array_key_exists('show_zero', $rule) && !is_bool($rule['show_zero'])) {
            return false;
        }
        if (
            isset($rule['frequency']) &&
            !in_array(
                $rule['frequency'],
                ['monthly', 'quarterly', 'annual', 'one_off', 'excluded', 'review', 'loan', 'sales_share'],
                true,
            )
        ) {
            return false;
        }
        if (isset($rule['note']) && (!is_string($rule['note']) || strlen($rule['note']) > 2000)) {
            return false;
        }
        if (
            array_key_exists('name', $rule) &&
            (!is_string($rule['name']) || trim($rule['name']) === '' || strlen($rule['name']) > 140)
        ) {
            return false;
        }
        if (isset($rule['base']) && !cf_number($rule['base'], 0, 1e9)) {
            return false;
        }
        if (isset($rule['sign']) && !in_array($rule['sign'], [-1, 1], true)) {
            return false;
        }
        if (isset($rule['growth']) && !cf_number($rule['growth'], -100, 1000)) {
            return false;
        }
        if (
            isset($rule['units']) &&
            (!is_int($rule['units']) || $rule['units'] < 0 || $rule['units'] > 1000000)
        ) {
            return false;
        }
        if (isset($rule['unit_price']) && !cf_number($rule['unit_price'], 0, 1e9)) {
            return false;
        }
        if (isset($rule['increment']) && !cf_number($rule['increment'], -1e9, 1e9)) {
            return false;
        }
        if (isset($rule['growth_anchor']) && !cf_date($rule['growth_anchor'])) {
            return false;
        }
        if (isset($rule['growth_period']) && !in_array($rule['growth_period'], ['monthly', 'annual'], true)) {
            return false;
        }
        if (isset($rule['anchor']) && !cf_date($rule['anchor'])) {
            return false;
        }
        if (isset($rule['end']) && !cf_date($rule['end'])) {
            return false;
        }
        if (($rule['frequency'] ?? '') === 'loan' && !isset($rule['loan'])) {
            return false;
        }
        if (isset($rule['overrides']) && !cf_valid_rule_overrides($rule['overrides'])) {
            return false;
        }
        if (($rule['frequency'] ?? '') === 'sales_share' && !isset($rule['share'])) {
            return false;
        }
        if (isset($rule['reductions']) && !cf_valid_rule_reductions($rule['reductions'])) {
            return false;
        }
        if (
            array_key_exists('uplifts', $rule) &&
            (isset($groupIds[$id]) || !cf_valid_rule_uplifts($rule['uplifts']))
        ) {
            return false;
        }
        if (isset($rule['share']) && !cf_valid_rule_share($rule['share'])) {
            return false;
        }
        if (isset($rule['loan']) && !cf_valid_rule_loan($rule['loan'])) {
            return false;
        }
    }
    return true;
}

/** IDs are shared by groups and manual rows; only group ancestry can form a cycle. */
function cf_valid_plan_hierarchy(array $groups, array $manuals): bool
{
    $ids = [];
    foreach (array_merge($groups, $manuals) as $row) {
        if (
            !is_array($row) ||
            !cf_id($row['id'] ?? null) ||
            !cf_id($row['parent'] ?? null) ||
            !is_string($row['label'] ?? null) ||
            trim($row['label']) === '' ||
            strlen($row['label']) > 300 ||
            isset($ids[$row['id']])
        ) {
            return false;
        }
        $ids[$row['id']] = true;
    }
    $parents = [];
    foreach ($groups as $group) {
        $parents[$group['id']] = $group['parent'];
    }
    foreach ($parents as $id => $parent) {
        $seen = [$id => true];
        while (isset($parents[$parent])) {
            if (isset($seen[$parent])) {
                return false;
            }
            $seen[$parent] = true;
            $parent = $parents[$parent];
        }
    }
    return true;
}

function cf_valid_rule_final_bill($finalBill): bool
{
    $keys = ['contact_id', 'invoice_date', 'description_contains', 'forecast_month', 'vat_rate'];
    if (
        !is_array($finalBill) ||
        array_diff(array_keys($finalBill), $keys) ||
        array_diff($keys, array_keys($finalBill)) ||
        !cf_id($finalBill['contact_id']) ||
        !cf_date($finalBill['invoice_date']) ||
        !cf_date($finalBill['forecast_month'] . '-01') ||
        !cf_number($finalBill['vat_rate'], 0, 100) ||
        !is_string($finalBill['description_contains']) ||
        trim($finalBill['description_contains']) === '' ||
        strlen($finalBill['description_contains']) > 200
    ) {
        return false;
    }

    return true;
}

function cf_valid_rule_overrides($overrides): bool
{
    if (!is_array($overrides) || count($overrides) > 600) {
        return false;
    }
    foreach ($overrides as $month => $override) {
        if (
            !is_string($month) ||
            !cf_date($month . '-01') ||
            !is_array($override) ||
            array_diff(array_keys($override), [
                'amount',
                'exclude',
                'skip_growth',
                'uplift',
                'note',
                'invoice_id',
            ])
        ) {
            return false;
        }
        if (isset($override['amount']) && !cf_number($override['amount'], -1e9, 1e9)) {
            return false;
        }
        if (isset($override['uplift']) && !cf_number($override['uplift'], -1e9, 1e9)) {
            return false;
        }
        if (isset($override['invoice_id']) && !cf_id($override['invoice_id'])) {
            return false;
        }
        if (isset($override['note']) && (!is_string($override['note']) || strlen($override['note']) > 500)) {
            return false;
        }
        foreach (['exclude', 'skip_growth'] as $key) {
            if (isset($override[$key]) && !is_bool($override[$key])) {
                return false;
            }
        }
    }

    return true;
}

function cf_valid_rule_reductions($reductions): bool
{
    if (!is_array($reductions) || count($reductions) > 100) {
        return false;
    }
    foreach ($reductions as $change) {
        if (
            !is_array($change) ||
            array_diff(array_keys($change), ['start', 'amount', 'note']) ||
            !cf_date($change['start'] ?? null) ||
            !cf_number($change['amount'] ?? null, 0, 1e9) ||
            !is_string($change['note'] ?? null) ||
            strlen($change['note']) > 500
        ) {
            return false;
        }
    }

    return true;
}

function cf_valid_rule_uplifts($uplifts): bool
{
    if (!is_array($uplifts) || array_values($uplifts) !== $uplifts || count($uplifts) > 100) {
        return false;
    }
    $upliftIds = [];
    foreach ($uplifts as $change) {
        if (
            !is_array($change) ||
            array_diff(array_keys($change), ['id', 'name', 'start', 'percent', 'basis_adjustment', 'note']) ||
            !cf_id($change['id'] ?? null) ||
            isset($upliftIds[$change['id']]) ||
            !is_string($change['name'] ?? null) ||
            trim($change['name']) === '' ||
            strlen($change['name']) > 140 ||
            !cf_date($change['start'] ?? null) ||
            !cf_number($change['percent'] ?? null, -100, 1000)
        ) {
            return false;
        }
        if (
            array_key_exists('basis_adjustment', $change) &&
            !cf_number($change['basis_adjustment'], 0, 1e9)
        ) {
            return false;
        }
        if (
            array_key_exists('note', $change) &&
            (!is_string($change['note']) || strlen($change['note']) > 2000)
        ) {
            return false;
        }
        $upliftIds[$change['id']] = true;
    }

    return true;
}

function cf_valid_rule_share($share): bool
{
    if (
        !is_array($share) ||
        !cf_number($share['balance'] ?? null, 0, 1e9) ||
        !cf_number($share['rate'] ?? null, 0, 100) ||
        !cf_id($share['basis'] ?? null) ||
        !cf_date($share['as_of'] ?? null) ||
        !is_array($share['pending'] ?? null) ||
        count($share['pending']) > 100
    ) {
        return false;
    }
    foreach ($share['pending'] as $payment) {
        if (
            !is_array($payment) ||
            !cf_date($payment['collection'] ?? null) ||
            !cf_number($payment['amount'] ?? null, 0, 1e8)
        ) {
            return false;
        }
    }

    return true;
}

function cf_valid_rule_loan($loan): bool
{
    if (
        !is_array($loan) ||
        !cf_number($loan['balance'] ?? null, 0, 1e9) ||
        !cf_number($loan['rate'] ?? null, 0, 100) ||
        !is_int($loan['term'] ?? null) ||
        $loan['term'] < 1 ||
        $loan['term'] > 600 ||
        !cf_number($loan['payment'] ?? null, 0, 1e8)
    ) {
        return false;
    }
    if (isset($loan['suspend_payments']) && !is_bool($loan['suspend_payments'])) {
        return false;
    }
    if (isset($loan['planned_renewal'])) {
        $renewal = $loan['planned_renewal'];
        if (!is_array($renewal) || !cf_number($renewal['rate'] ?? null, 0, 100) ||
            !cf_date($renewal['starts_on'] ?? null) || !cf_date($renewal['ends_on'] ?? null) ||
            $renewal['ends_on'] < $renewal['starts_on']) return false;
    }

    return true;
}
