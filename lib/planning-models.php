<?php
declare(strict_types=1);
/** Strict private-plan validation; these models never alter cached Xero data. */
function cf_valid_borrowing_adjustments($rows): bool
{
    if (!is_array($rows) || array_values($rows) !== $rows || count($rows) > 20) {
        return false;
    }
    $ids = [];
    $targets = [];
    $transactions = [];
    $allowed = [
        'id',
        'name',
        'enabled',
        'source_loan_id',
        'target_loan_id',
        'allowed_ledger_ids',
        'amount',
        'effective_date',
        'source_transactions',
        'note',
        'terms_provisional',
        'rate_inferred',
    ];
    foreach ($rows as $r) {
        if (
            !is_array($r) ||
            array_diff(array_keys($r), $allowed) ||
            !cf_id($r['id'] ?? null) ||
            isset($ids[$r['id']]) ||
            !is_string($r['name'] ?? null) ||
            trim($r['name']) === '' ||
            strlen($r['name']) > 140 ||
            !is_bool($r['enabled'] ?? null)
        ) {
            return false;
        }
        if (
            !cf_id($r['source_loan_id'] ?? null) ||
            !cf_id($r['target_loan_id'] ?? null) ||
            $r['source_loan_id'] === $r['target_loan_id'] ||
            isset($targets[$r['target_loan_id']])
        ) {
            return false;
        }
        if (
            !cf_number($r['amount'] ?? null, 0, 1e9) ||
            $r['amount'] <= 0 ||
            !cf_date($r['effective_date'] ?? null)
        ) {
            return false;
        }
        if (array_key_exists('note', $r) && (!is_string($r['note']) || strlen($r['note']) > 2000)) {
            return false;
        }
        foreach (['terms_provisional', 'rate_inferred'] as $key) {
            if (array_key_exists($key, $r) && !is_bool($r[$key])) {
                return false;
            }
        }
        $ledgers = $r['allowed_ledger_ids'] ?? null;
        if (!is_array($ledgers) || array_values($ledgers) !== $ledgers || count($ledgers) > 100) {
            return false;
        }
        $ledgerIds = [];
        foreach ($ledgers as $id) {
            if (
                !cf_id($id) ||
                $id === $r['source_loan_id'] ||
                $id === $r['target_loan_id'] ||
                isset($ledgerIds[$id])
            ) {
                return false;
            }
            $ledgerIds[$id] = true;
        }
        $sources = $r['source_transactions'] ?? null;
        if (
            !is_array($sources) ||
            array_values($sources) !== $sources ||
            count($sources) < 1 ||
            count($sources) > 100
        ) {
            return false;
        }
        $sum = 0;
        foreach ($sources as $t) {
            if (
                !is_array($t) ||
                array_diff(array_keys($t), ['source', 'source_id', 'date', 'amount']) ||
                ($t['source'] ?? null) !== 'BankTransactions' ||
                !cf_id($t['source_id'] ?? null) ||
                !cf_date($t['date'] ?? null) ||
                $t['date'] < $r['effective_date'] ||
                !cf_number($t['amount'] ?? null, 0, 1e9) ||
                $t['amount'] <= 0
            ) {
                return false;
            }
            $key = strtolower($t['source_id']);
            if (isset($transactions[$key])) {
                return false;
            }
            $transactions[$key] = true;
            $sum += (int) round($t['amount'] * 100);
        }
        if ($sum !== (int) round($r['amount'] * 100)) {
            return false;
        }
        $ids[$r['id']] = true;
        $targets[$r['target_loan_id']] = true;
    }
    return true;
}

function cf_valid_stock_models($rows): bool
{
    if (!is_array($rows) || array_values($rows) !== $rows || count($rows) > 50) {
        return false;
    }
    $ids = [];
    $rowIds = [];
    $allowed = [
        'id',
        'name',
        'enabled',
        'row_id',
        'parent_id',
        'unit_cost',
        'units_per_connection',
        'lag_months',
        'first_payment',
        'included_in_connection_cost',
        'note',
    ];
    foreach ($rows as $r) {
        if (
            !is_array($r) ||
            array_diff(array_keys($r), $allowed) ||
            !cf_id($r['id'] ?? null) ||
            isset($ids[$r['id']]) ||
            !cf_id($r['row_id'] ?? null) ||
            isset($rowIds[$r['row_id']]) ||
            !is_string($r['name'] ?? null) ||
            trim($r['name']) === '' ||
            strlen($r['name']) > 140 ||
            !is_bool($r['enabled'] ?? null)
        ) {
            return false;
        }
        if (
            !cf_number($r['unit_cost'] ?? null, 0, 1e6) ||
            !cf_number($r['units_per_connection'] ?? null, 0, 1000) ||
            !is_int($r['lag_months'] ?? null) ||
            $r['lag_months'] < 0 ||
            $r['lag_months'] > 12 ||
            !cf_date($r['first_payment'] ?? null) ||
            !is_bool($r['included_in_connection_cost'] ?? null)
        ) {
            return false;
        }
        if (array_key_exists('note', $r) && (!is_string($r['note']) || strlen($r['note']) > 2000)) {
            return false;
        }
        if (
            array_key_exists('parent_id', $r) &&
            (!cf_id($r['parent_id']) || $r['parent_id'] === $r['row_id'])
        ) {
            return false;
        }
        $ids[$r['id']] = true;
        $rowIds[$r['row_id']] = true;
    }
    return true;
}
