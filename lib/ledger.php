<?php
/** Read only a bank/month page from the private, derived transaction cache. */
function cf_ledger_response(array $query): array
{
    $index = cf_read('ledger-index.json');
    if (!$index) {
        throw new RuntimeException('Ledger history is being prepared.');
    }
    $generation = $index['generation'] ?? '';
    if (!is_string($generation) || !preg_match('/^ledger-[A-Za-z0-9_-]{1,80}$/D', $generation)) {
        throw new RuntimeException('Ledger cache is unavailable.');
    }
    $from = $query['from'] ?? $index['as_of'];
    $to = $query['to'] ?? $index['as_of'];
    $bank = $query['bank'] ?? 'all';
    $offset = filter_var($query['offset'] ?? 0, FILTER_VALIDATE_INT);
    $limit = filter_var($query['limit'] ?? 200, FILTER_VALIDATE_INT);
    if (
        !cf_date($from) ||
        !cf_date($to) ||
        $from > $to ||
        strtotime($to) - strtotime($from) > 366 * 86400 * 10 ||
        $offset === false ||
        $offset < 0 ||
        $offset > 1000000 ||
        $limit === false ||
        $limit < 1 ||
        $limit > 1000 ||
        !is_string($bank) ||
        !cf_id($bank)
    ) {
        throw new InvalidArgumentException('Choose a valid bank and statement period.');
    }
    $accounts = $index['accounts'];
    $selected = array_values(array_filter($accounts, fn($a) => $bank === 'all' || $a['id'] === $bank));
    if (!$selected) {
        throw new InvalidArgumentException('Unknown cash account.');
    }
    $read = function (array $a, string $month) use ($generation): array {
        if (!preg_match('/^[a-f0-9]{24}$/D', $a['key']) || !cf_date($month . '-01')) {
            throw new RuntimeException('Ledger cache is unavailable.');
        }
        $path = CASHFLOW_STATE . '/ledger-cache/' . $generation . '/' . $a['key'] . '--' . $month . '.json';
        return is_file($path) ? json_decode(file_get_contents($path), true, 512, JSON_THROW_ON_ERROR) : [];
    };
    $monthSet = [];
    $opening = 0;
    $balance = 0;
    foreach ($selected as $a) {
        $balance += $a['balance'];
        $first = substr($from, 0, 7);
        $month = $a['months'][$first] ?? null;
        $position = $month
            ? $month['opening']
            : ($first > substr($index['as_of'], 0, 7)
                ? $a['balance']
                : $a['opening']);
        if ($month && substr($from, 8, 2) !== '01') {
            foreach ($read($a, $first) as $r) {
                if ($r['date'] < $from) {
                    $position += $r['amount'];
                }
            };
        }
        $opening += $position;
        foreach ($a['months'] as $m => $meta) {
            if ($m >= substr($from, 0, 7) && $m <= substr($to, 0, 7)) {
                $monthSet[$m] = true;
            }
        }
    }
    ksort($monthSet);
    $rows = [];
    $count = 0;
    $total = 0;
    $income = 0;
    $paid = 0;
    foreach (array_keys($monthSet) as $month) {
        $bucket = [];
        foreach ($selected as $a) {
            foreach ($read($a, $month) as $r) {
                // Transfers between managed accounts are not aggregate income or spending.
                // Filter before totals and pagination; individual statements retain each leg.
                if ($bank === 'all' && !empty($r['internal_transfer'])) continue;
                if ($r['date'] >= $from && $r['date'] <= $to) {
                    $r['bank_name'] = $a['name'];
                    $bucket[] = $r;
                }
            };
        }
        usort(
            $bucket,
            fn($a, $b) => strcmp($a['date'], $b['date']) ?:
            (isset($a['created'], $b['created']) ? strcmp($a['created'], $b['created']) :
                (int) ($b['amount'] > 0) - (int) ($a['amount'] > 0)) ?:
            strcmp($a['id'], $b['id']),
        );
        foreach ($bucket as $r) {
            if ($count >= $offset && count($rows) < $limit) {
                $rows[] = $r;
            }
            $count++;
            $total += $r['amount'];
            if ($bank !== 'all' || empty($r['internal_transfer'])) {
                if ($r['amount'] > 0) {
                    $income += $r['amount'];
                } else {
                    $paid -= $r['amount'];
                }
            }
        }
    }
    $observations = cf_read('ledger-observations.json', []);
    $observation = null;
    foreach ($observations as $o) {
        if (
            ($o['bank_id'] ?? null) === $bank &&
            cf_date($o['date'] ?? null) &&
            cf_number($o['balance'] ?? null, -9e12, 9e12)
        ) {
            $observation = $o;
        }
    }
    return [
        'as_of' => $index['as_of'],
        'from' => $from,
        'xero_updated' => $index['xero_updated'],
        'accounts' => array_map(
            fn($a) => [
                'id' => $a['id'],
                'name' => $a['name'],
                'balance' => $a['balance'],
                'current' => $a['current'],
            ],
            $accounts,
        ),
        'bank' => $bank,
        'balance' => round($balance, 2),
        'opening' => round($opening, 2),
        'range_total' => round($total, 2),
        'range_income' => round($income, 2),
        'range_paid' => round($paid, 2),
        'count' => $count,
        'offset' => $offset,
        'has_more' => $offset + count($rows) < $count,
        'transactions' => $rows,
        'observation' => $observation,
    ];
}
