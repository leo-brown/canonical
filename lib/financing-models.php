<?php
declare(strict_types=1);
function cf_valid_financing_models($models): bool
{
    if (!is_array($models) || count($models) > 20) {
        return false;
    }
    $ids = [];
    $enabledSalesAdvances = 0;
    $keys = [
        'id',
        'name',
        'enabled',
        'amount',
        'rate',
        'rate_period',
        'repayment_style',
        'capital_start',
        'term',
        'term_basis',
        'fees',
        'drawdown',
        'first_payment',
        'replace_ids',
        'grant_percent',
        'partial_repayments',
        'holiday_months',
        'holiday_interest',
    ];
    foreach ($models as $m) {
        if (
            !is_array($m) ||
            !is_string($m['id'] ?? null) ||
            preg_match('/^[A-Za-z0-9_-]{1,40}$/D', $m['id']) !== 1 ||
            isset($ids[$m['id']])
        ) {
            return false;
        }
        $ids[$m['id']] = true;
        if (
            !is_string($m['name'] ?? null) ||
            trim($m['name']) === '' ||
            strlen($m['name']) > 120 ||
            !is_bool($m['enabled'] ?? null)
        ) {
            return false;
        }
        if (array_key_exists('type', $m)) {
            if ($m['type'] === 'sales_advance') {
                if (!cf_valid_sales_advance($m) || ($m['enabled'] && ++$enabledSalesAdvances > 1)) return false;
            } elseif ($m['type'] === 'revolving') {
                if (!cf_valid_revolving_facility($m)) {
                    return false;
                }
            } elseif ($m['type'] === 'equity') {
                if (!cf_valid_equity($m)) {
                    return false;
                }
            } elseif ($m['type'] === 'overdraft') {
                if (!cf_valid_overdraft($m)) {
                    return false;
                }
            } else {
                return false;
            }
            continue;
        }
        if (array_diff(array_keys($m), $keys)) {
            return false;
        }
        if (array_key_exists('repayment_style', $m) &&
            !in_array($m['repayment_style'], ['amortising', 'interest_only', 'interest_then_amortising'], true)) return false;
        if (array_key_exists('capital_start', $m) && !cf_date($m['capital_start'])) return false;
        if (($m['repayment_style'] ?? '') === 'interest_then_amortising') {
            if (($m['term_basis'] ?? '') !== 'repayments' || !cf_date($m['capital_start'] ?? null) ||
                !cf_date($m['first_payment'] ?? null) || !is_int($m['term'] ?? null)) return false;
            $interestMonths = ((int)substr($m['capital_start'],0,4)-(int)substr($m['first_payment'],0,4))*12+
                (int)substr($m['capital_start'],5,2)-(int)substr($m['first_payment'],5,2);
            if ($interestMonths < 1 || $interestMonths + $m['term'] > 600) return false;
        }
        // A switched-off offer can retain quoted terms while its amount is unknown.
        $pending = isset($m['amount']) && is_numeric($m['amount']) && $m['amount'] == 0 && !$m['enabled'];
        if (!cf_valid_borrowing_rate($m)) {
            return false;
        }
        if (
            !cf_number($m['amount'] ?? null, $pending ? 0 : 0.01, 1e9) ||
            !cf_number($m['fees'] ?? null, 0, $pending ? 1e9 : $m['amount']) ||
            !is_int($m['term'] ?? null) ||
            $m['term'] < 1 ||
            $m['term'] > 600
        ) {
            return false;
        }
        if (
            array_key_exists('term_basis', $m) &&
            !in_array($m['term_basis'], ['total', 'repayments'], true)
        ) {
            return false;
        }
        // Legacy holiday fields remain readable but no longer govern the model.
        if (
            array_key_exists('holiday_months', $m) &&
            (!is_int($m['holiday_months']) || $m['holiday_months'] < 0 || $m['holiday_months'] > 600)
        ) {
            return false;
        }
        if (
            array_key_exists('holiday_interest', $m) &&
            !in_array($m['holiday_interest'], ['capitalized', 'simple', 'none'], true)
        ) {
            return false;
        }
        $grant = $m['grant_percent'] ?? 0;
        if (
            !cf_number($grant, 0, 99.99) ||
            (!$pending && round($m['amount'] - round(($m['amount'] * $grant) / 100, 2), 2) < 0.01)
        ) {
            return false;
        }
        if (
            !cf_date($m['drawdown'] ?? null) ||
            !cf_date($m['first_payment'] ?? null) ||
            $m['first_payment'] <= $m['drawdown']
        ) {
            return false;
        }
        $distance =
            ((int) substr($m['first_payment'], 0, 4) - (int) substr($m['drawdown'], 0, 4)) * 12 +
            (int) substr($m['first_payment'], 5, 2) -
            (int) substr($m['drawdown'], 5, 2);
        if (($m['term_basis'] ?? 'total') === 'total' && max(0, $distance - 1) >= $m['term']) {
            return false;
        }
        if (!is_array($m['replace_ids'] ?? null) || count($m['replace_ids']) > 100) {
            return false;
        }
        $seen = [];
        foreach ($m['replace_ids'] as $id) {
            if (!cf_id($id) || isset($seen[$id])) {
                return false;
            }
            $seen[$id] = true;
        }
        if (isset($m['partial_repayments'])) {
            if (!is_array($m['partial_repayments']) || count($m['partial_repayments']) > 100) {
                return false;
            }
            foreach ($m['partial_repayments'] as $id => $amount) {
                if (!cf_id($id) || isset($seen[$id]) || !cf_number($amount, 0.01, 1e9)) {
                    return false;
                }
                $seen[$id] = true;
            }
        }
    }
    return true;
}
/** Persist the same transaction limits as the browser calculator; no provider writes. */
function cf_valid_revolving_facility(array $m): bool
{
    $keys = [
        'id',
        'name',
        'enabled',
        'type',
        'strategy',
        'amount',
        'rate',
        'rate_period',
        'term',
        'fees',
        'drawdown',
        'drawdown_fee',
        'drawdown_percent',
        'unused_rate',
        'transactions',
        'cash_buffer',
        'step_amount',
        'interest_accrual',
        'review_months',
        'renewal_fee',
        'note',
        'min_hold_months',
        'repay_lookahead',
        'interest_basis',
        'advance_term',
        'redraw_capital',
        'redraw_delay',
        'minimum_advance',
        'payment_interval',
        'redraw_rate',
        'evidence_id',
        'redraw_policy',
    ];
    if (
        array_diff(array_keys($m), $keys) ||
        !in_array($m['strategy'] ?? null, ['full', 'staged', 'buffer'], true) ||
        !cf_date($m['drawdown'] ?? null) ||
        !is_int($m['term'] ?? null) ||
        $m['term'] < 1 ||
        $m['term'] > 600
    ) {
        return false;
    }
    if (!cf_valid_borrowing_rate($m)) {
        return false;
    }
    if (array_key_exists('interest_basis', $m) &&
        !in_array($m['interest_basis'], ['balance', 'flat'], true)) return false;
    if (array_key_exists('evidence_id', $m) && !cf_id($m['evidence_id'])) return false;
    $flat = ($m['interest_basis'] ?? '') === 'flat';
    if (array_key_exists('redraw_policy', $m) && !in_array($m['redraw_policy'], ['always', 'cash_buffer'], true)) return false;
    if ($flat && ($m['redraw_policy'] ?? '') === 'cash_buffer' && !cf_number($m['cash_buffer'] ?? null, 0, 1e9)) return false;
    if ($flat && (
        ($m['rate_period'] ?? 'monthly') === 'effective_annual' ||
        !is_int($m['advance_term'] ?? null) || $m['advance_term'] < 1 || $m['advance_term'] > 60 ||
        !is_int($m['redraw_delay'] ?? null) || $m['redraw_delay'] < 0 || $m['redraw_delay'] > 30 ||
        !is_bool($m['redraw_capital'] ?? null) ||
        !cf_number($m['minimum_advance'] ?? null, .01, $m['amount'] ?? 0) ||
        !cf_number($m['redraw_rate'] ?? null, 0, 100) ||
        !in_array($m['payment_interval'] ?? null, ['calendar_month', '30_days'], true) ||
        $m['strategy'] === 'buffer' || ($m['unused_rate'] ?? 0) != 0
    )) return false;
    foreach (
        [
            'amount' => [0.01, 1e9],
            'fees' => [0, 1e9],
            'drawdown_fee' => [0, 1e9],
            'drawdown_percent' => [0, 100],
            'unused_rate' => [0, 100],
        ]
        as $key => [$min, $max]
    ) {
        if (!cf_number($m[$key] ?? null, $min, $max)) {
            return false;
        }
    }
    foreach (
        ['cash_buffer' => [0, 1e9], 'step_amount' => [0.01, $m['strategy'] === 'buffer' ? $m['amount'] : 1e9]]
        as $key => [$min, $max]
    ) {
        if (
            (array_key_exists($key, $m) || $m['strategy'] === 'buffer') &&
            !cf_number($m[$key] ?? null, $min, $max)
        ) {
            return false;
        }
    }
    if (
        isset($m['interest_accrual']) &&
        !in_array($m['interest_accrual'], ['monthly_period', 'daily_365'], true)
    ) {
        return false;
    }
    if (
        array_key_exists('review_months', $m) &&
        (!is_int($m['review_months']) || $m['review_months'] < 0 || $m['review_months'] > 600)
    ) {
        return false;
    }
    if (
        array_key_exists('renewal_fee', $m) &&
        (!cf_number($m['renewal_fee'], 0, 1e9) || ($m['renewal_fee'] > 0 && empty($m['review_months'])))
    ) {
        return false;
    }
    if (array_key_exists('note', $m) && (!is_string($m['note']) || strlen($m['note']) > 2000)) {
        return false;
    }
    foreach (['min_hold_months', 'repay_lookahead'] as $key) {
        if (array_key_exists($key, $m) && (!is_int($m[$key]) || $m[$key] < 0 || $m[$key] > 24)) {
            return false;
        }
    }
    $date = new DateTimeImmutable(substr($m['drawdown'], 0, 7) . '-01');
    $date = $date->modify('+' . $m['term'] . ' months');
    $maturity =
        $date->format('Y-m-') .
        str_pad(
            (string) min((int) substr($m['drawdown'], 8, 2), (int) $date->format('t')),
            2,
            '0',
            STR_PAD_LEFT,
        );
    if (
        !cf_date($maturity) ||
        !is_array($m['transactions'] ?? null) ||
        count($m['transactions']) > 200 ||
        array_values($m['transactions']) !== $m['transactions']
    ) {
        return false;
    }
    $ids = [];
    $ordered = [];
    foreach ($m['transactions'] as $i => $t) {
        if (
            !is_array($t) ||
            array_diff(array_keys($t), ['id', 'type', 'date', 'amount']) ||
            !is_string($t['id'] ?? null) ||
            preg_match('/^[A-Za-z0-9_-]{1,60}$/D', $t['id']) !== 1 ||
            isset($ids[$t['id']]) ||
            !in_array($t['type'] ?? null, ['drawdown', 'repayment'], true) ||
            !cf_date($t['date'] ?? null) ||
            !cf_number($t['amount'] ?? null, 0.01, 1e9)
        ) {
            return false;
        }
        if (
            $t['date'] < $m['drawdown'] ||
            $t['date'] > $maturity ||
            ($t['type'] === 'drawdown' && $t['date'] === $maturity)
        ) {
            return false;
        }
        if ($flat && ($t['amount'] > $m['amount'] ||
            ($t['type'] === 'drawdown' && $t['amount'] < $m['minimum_advance']))) return false;
        $ids[$t['id']] = true;
        $t['order'] = $i;
        $ordered[] = $t;
    }
    usort($ordered, fn($a, $b) => strcmp($a['date'], $b['date']) ?: $a['order'] <=> $b['order']);
    // Amortising instalments can free credit between entered transactions. The
    // browser's dated advance schedule checks the actual available balance.
    if ($flat) return true;
    $balance = 0;
    $limit = (int) round($m['amount'] * 100);
    foreach ($ordered as $t) {
        $balance += (int) round($t['amount'] * 100) * ($t['type'] === 'drawdown' ? 1 : -1);
        if ($balance < 0 || $balance > $limit) {
            return false;
        }
    }
    return true;
}

/** EAR is converted to a monthly equivalent rather than divided by twelve. */
function cf_valid_borrowing_rate(array $m): bool
{
    $period = array_key_exists('rate_period', $m)
        ? $m['rate_period']
        : (($m['type'] ?? '') === 'revolving'
            ? 'monthly'
            : 'annual');
    if (!in_array($period, ['annual', 'monthly', 'effective_annual'], true)) {
        return false;
    }
    $monthly = ($m['type'] ?? '') === 'revolving' ? 100 : 100 / 12;
    $max =
        $period === 'monthly'
            ? $monthly
            : ($period === 'annual'
                ? $monthly * 12
                : (pow(1 + $monthly / 100, 12) - 1) * 100);
    return cf_number($m['rate'] ?? null, 0, $max);
}

function cf_valid_overdraft(array $m): bool
{
    $keys = [
        'id',
        'name',
        'type',
        'enabled',
        'amount',
        'rate',
        'rate_period',
        'term',
        'fees',
        'drawdown',
        'review_months',
        'renewal_fee',
        'excess_rate',
        'note',
    ];
    if (
        array_diff(array_keys($m), $keys) ||
        !cf_valid_borrowing_rate($m) ||
        !cf_number($m['amount'] ?? null, 0.01, 1e9) ||
        !cf_number($m['fees'] ?? null, 0, 1e9) ||
        !cf_number($m['renewal_fee'] ?? null, 0, 1e9) ||
        !cf_number($m['excess_rate'] ?? null, 0, 100) ||
        !cf_date($m['drawdown'] ?? null) ||
        !is_int($m['term'] ?? null) ||
        $m['term'] < 1 ||
        $m['term'] > 600 ||
        !is_int($m['review_months'] ?? null) ||
        $m['review_months'] < 1 ||
        $m['review_months'] > 120 ||
        !is_string($m['note'] ?? null) ||
        strlen($m['note']) > 2000
    ) {
        return false;
    }
    $end = (new DateTimeImmutable(substr($m['drawdown'], 0, 7) . '-01'))->modify(
        '+' . $m['term'] . ' months',
    );
    return (int) $end->format('Y') < 2100;
}

/** Equity has no repayment, dividend or lender settlement controls. */
function cf_valid_equity(array $m): bool
{
    $keys = [
        'id',
        'name',
        'type',
        'enabled',
        'amount',
        'drawdown',
        'ownership_percent',
        'growth_start',
        'growth_rows',
        'cash_buffer',
    ];
    if (
        array_diff(array_keys($m), $keys) ||
        array_diff($keys, array_keys($m)) ||
        !cf_number($m['amount'], 0.01, 1e9) ||
        !cf_date($m['drawdown']) ||
        !cf_date($m['growth_start'] . '-01') ||
        $m['growth_start'] < substr($m['drawdown'], 0, 7) ||
        !cf_number($m['cash_buffer'], 0, 1e9)
    ) {
        return false;
    }
    if ($m['ownership_percent'] !== null && !cf_number($m['ownership_percent'], 0.01, 99.99)) {
        return false;
    }
    if (
        !is_array($m['growth_rows']) ||
        array_values($m['growth_rows']) !== $m['growth_rows'] ||
        count($m['growth_rows']) > 100 ||
        count(array_unique($m['growth_rows'])) !== count($m['growth_rows'])
    ) {
        return false;
    }
    foreach ($m['growth_rows'] as $id) {
        if (!cf_id($id)) {
            return false;
        }
    }
    return true;
}

/** Captured pricing is tenant data. Repayment percentages are not APRs. */
function cf_valid_sales_advance(array $m): bool
{
    $keys=['id','name','enabled','type','amount','drawdown','fee_percent','maximum_advance','maximum_sales_percent','existing_balance','existing_sales_percent','existing_id','quoted_at','basis','refinance','quote_samples','drawdowns','strategy','cash_buffer','cover_months','offer_day','monthly_offer'];
    if (array_diff(array_keys($m),$keys) || !cf_date($m['drawdown']??null) || !cf_date($m['quoted_at']??null) || $m['quoted_at']>$m['drawdown'] || ($m['basis']??'')!=='sales:recurring' || !cf_id($m['existing_id']??null) || !in_array($m['refinance']??null,['auto','additional','replace'],true)) return false;
    foreach (['amount'=>[0.01,1e9],'fee_percent'=>[0,100],'maximum_advance'=>[0.01,1e9],'maximum_sales_percent'=>[0.001,100],'existing_balance'=>[0,1e9],'existing_sales_percent'=>[0,100]] as $key=>[$min,$max]) if (!cf_number($m[$key]??null,$min,$max)) return false;
    if (isset($m['strategy']) && !in_array($m['strategy'], ['staged','buffer'], true)) return false;
    $automatic = ($m['strategy'] ?? '') === 'buffer';
    if ($automatic && (!isset($m['drawdowns']) || !cf_number($m['cash_buffer'] ?? null, 0, 1e9) || !cf_number($m['monthly_offer'] ?? null, 25000, $m['maximum_advance']) || !is_int($m['offer_day'] ?? null) || $m['offer_day'] < 1 || $m['offer_day'] > 28 || !is_int($m['cover_months'] ?? null) || $m['cover_months'] < 1 || $m['cover_months'] > 120)) return false;
    if (array_key_exists('drawdowns', $m)) {
        if (!is_array($m['drawdowns']) || array_values($m['drawdowns']) !== $m['drawdowns'] || (count($m['drawdowns']) < 1 && !$automatic) || count($m['drawdowns']) > 120 || $m['refinance'] !== 'additional') return false;
        $ids = []; $sum = 0; $first = null;
        foreach ($m['drawdowns'] as $d) {
            if (!is_array($d) || count($d) !== 3 || array_diff(array_keys($d), ['id', 'date', 'amount']) || !cf_id($d['id'] ?? null) || isset($ids[$d['id']]) || !cf_date($d['date'] ?? null) || $d['date'] < $m['quoted_at'] || !cf_number($d['amount'] ?? null, 25000, $m['maximum_advance'])) return false;
            $pence = (int) round($d['amount'] * 100);
            if ($pence % 2500000 !== 0 || abs($d['amount'] * 100 - $pence) > 0.000001) return false;
            $ids[$d['id']] = true; $sum += $pence;
            if ($first === null || $d['date'] < $first) $first = $d['date'];
        }
        if (!$automatic && (abs($m['amount'] * 100 - $sum) > 0.000001 || $m['drawdown'] !== $first)) return false;
    }
    if (!is_array($m['quote_samples']??null) || count($m['quote_samples'])>12) return false;
    foreach ($m['quote_samples'] as $s) {
        if (!is_array($s) || count($s)!==5 || array_diff(array_keys($s),['net','gross','fee','rate','rollover'])) return false;
        foreach (['net','gross','fee','rate','rollover'] as $key) if (!cf_number($s[$key]??null,0,$key==='rate'?100:1e9)) return false;
    }
    return true;
}
