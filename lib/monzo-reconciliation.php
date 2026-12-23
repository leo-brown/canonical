<?php
declare(strict_types=1);

function cf_reconciliation_state(): array
{
    return array_merge(['schema_version' => 1, 'revision' => 0, 'transactions' => [], 'payees' => [],
        'account_payees' => [], 'reference_rules' => [], 'income_attributions' => [], 'attention' => [], 'counterparty_rules' => [], 'mortgages' => [], 'external_project_payments' => [], 'salary_sources' => [], 'categories' => [], 'suggestions' => [], 'merchant_patterns' => [], 'reserved_monzo_pots' => []], cf_read('monzo-reconciliation.json', []));
}

function cf_reconciliation_base_catalog(): array
{
    static $catalog;
    if ($catalog === null) $catalog = json_decode(file_get_contents(CASHFLOW_ROOT . '/integrations/monzo/category_catalog.json'), true, 512, JSON_THROW_ON_ERROR);
    return $catalog;
}

function cf_reconciliation_category(string $category): string
{
    return cf_reconciliation_base_catalog()[$category]['alias_of'] ?? $category;
}

function cf_reconciliation_catalog(array $state): array
{
    $catalog = array_filter(cf_reconciliation_base_catalog(), fn($entry) => !isset($entry['alias_of']));
    foreach ($state['categories'] as $key => $category) $catalog[$key] = $category;
    foreach ($state['mortgages'] as $key => $mortgage) {
        $loan = in_array($mortgage['kind'] ?? '', ['family_loan', 'personal_loan', 'utility_arrears', 'tax_arrears'], true);
        $catalog['mortgage:' . $key] = ['label' => ($loan ? 'Loan — ' : 'Mortgage — ') . $mortgage['name'], 'root' => 'financing', 'spending_group' => $loan ? 'financing' : 'mortgages'];
    }
    foreach ($state['salary_sources'] as $key => $name) $catalog['salary:' . $key] = ['label' => 'Salary — ' . $name, 'root' => 'sales'];
    return $catalog;
}

/** Category paths share a cashflow root; malformed private hierarchies stay flat. */
function cf_reconciliation_category_path(string $category, array $catalog): array
{
    $root = $catalog[$category]['root'] ?? null;
    $path = [$category];
    while ($parent = ($catalog[end($path)]['parent_category'] ?? null)) {
        if (!is_string($parent) || !isset($catalog[$parent]) || $catalog[$parent]['root'] !== $root || in_array($parent, $path, true)) return [$category];
        $path[] = $parent;
    }
    return array_reverse($path);
}

function cf_reconciliation_index(): array
{
    if (!(cf_modules()['monzo']['enabled'] ?? false)) cf_json(['error' => 'Enable Monzo in Settings to reconcile transactions.'], 409);
    $index = cf_read('ledger-index.json', []);
    if (($index['provider'] ?? '') !== 'monzo') cf_json(['error' => 'Import Monzo transactions to begin reconciliation.'], 409);
    if (!preg_match('/^ledger-[A-Za-z0-9_-]{1,80}$/D', $index['generation'] ?? '')) throw new RuntimeException('Ledger cache unavailable.');
    return $index;
}

function cf_reconciliation_rows(array $index, string $bank = 'all', string $month_filter = ''): Generator
{
    $accounts = array_filter($index['accounts'], fn($a) => $bank === 'all' || $a['id'] === $bank);
    $months = [];
    foreach ($accounts as $account) foreach ($account['months'] as $month => $_) if ($month_filter === '' || $month === $month_filter) $months[$month] = true;
    krsort($months);
    foreach (array_keys($months) as $month) {
        $rows = [];
        foreach ($accounts as $account) {
            if (!preg_match('/^[a-f0-9]{24}$/D', $account['key']) || !cf_date($month . '-01')) throw new RuntimeException('Ledger cache unavailable.');
            $path = CASHFLOW_STATE . '/ledger-cache/' . $index['generation'] . '/' . $account['key'] . '--' . $month . '.json';
            if (!is_file($path)) continue;
            foreach (json_decode(file_get_contents($path), true, 512, JSON_THROW_ON_ERROR) as $row) {
                $row['bank_name'] = $account['name'];
                $rows[] = $row;
            }
        }
        usort($rows, fn($a, $b) => strcmp($b['created'], $a['created']) ?: strcmp($b['id'], $a['id']));
        foreach ($rows as $row) yield $row;
    }
}

function cf_reconciliation_contains(string $text, string $pattern): bool
{
    return function_exists('mb_stripos') ? mb_stripos($text, $pattern, 0, 'UTF-8') !== false : stripos($text, $pattern) !== false;
}

function cf_reconciliation_assignment(array $row, array $state): array
{
    $base = cf_reconciliation_category($row['base_category'] ?? $row['category']);
    if (!empty($row['internal_transfer']) || !empty($row['managed_transfer'])) {
        $attribution = $state['income_attributions'][$row['id']] ?? null;
        if (!empty($row['statement_transfer']) && $attribution) {
            $labels = [];
            foreach ($attribution['parts'] as $key => $amount) $labels[] = ($key === 'income' ? 'Unattributed' : ($state['salary_sources'][substr($key, 7)] ?? $key)) . ' £' . number_format($amount / 100, 2);
            return ['category' => 'transfers', 'status' => 'automatic', 'rule_kind' => 'statement_transfer', 'reason' => 'HSBC statement · ' . ($attribution['method'] ?? 'Statement allocation') . ' · ' . implode(', ', $labels)];
        }
        return ['category' => 'transfers', 'status' => 'automatic'];
    }
    if ($base === 'pots') return ['category' => 'pots', 'status' => 'automatic'];
    if (isset($state['mortgages'][$row['mortgage_match'] ?? ''])) return ['category' => 'mortgage:' . $row['mortgage_match'], 'status' => 'automatic', 'rule_kind' => 'mortgage'];
    $decision = $state['transactions'][$row['id']] ?? null;
    if ($decision !== null) return ['category' => cf_reconciliation_category($decision), 'status' => 'confirmed'];
    if ($row['amount'] > 0) foreach ($state['mortgages'] as $mortgage) {
        $match = $mortgage['reimbursement'] ?? [];
        $payer = strtolower(trim(preg_replace('/\s+/', ' ', $match['match_payee'] ?? '')));
        if ($payer !== '' && strtolower(trim(preg_replace('/\s+/', ' ', $row['description']))) === $payer &&
            $row['bank_id'] === ($match['bank_id'] ?? '') && $row['date'] >= ($match['from'] ?? '') &&
            (int) round($row['amount'] * 100) === (int) round($mortgage['cash_payment'] * 100) && !empty($match['category'])) {
            return ['category' => $match['category'], 'status' => 'rule', 'rule_kind' => 'loan_reimbursement', 'reason' => 'Matching loan reimbursement'];
        }
    }

    $reference = strtolower(trim(preg_replace('/\s+/', ' ', $row['reference'] ?? '')));
    $reference_key = ($row['reconciliation_payee'] ?? '') . ':' . $reference;
    if ($reference !== '' && isset($state['reference_rules'][$reference_key])) {
        return ['category' => cf_reconciliation_category($state['reference_rules'][$reference_key]), 'status' => 'rule', 'rule_kind' => 'reference', 'reason' => 'Matching payment reference' . (!empty($row['utility_arrears_allocation']) ? ' · £' . number_format($row['utility_arrears_allocation'], 2) . ' allocated to utility arrears' : '')];
    }
    $bank_rule = $state['counterparty_rules'][$row['reconciliation_counterparty'] ?? ''] ?? null;
    if (cf_reconciliation_category($bank_rule['category'] ?? '') === 'income' && $row['amount'] > 0 && isset($state['income_attributions'][$row['id']])) {
        $attribution = $state['income_attributions'][$row['id']];
        $parts = $attribution['parts'] ?? [];
        $catalog = cf_reconciliation_catalog($state);
        if ($parts && array_sum($parts) === (int) round($row['amount'] * 100)) {
            $labels = [];
            foreach ($parts as $key => $amount) {
                if (!is_int($amount) || $amount <= 0 || ($key !== 'income' && (strpos($key, 'salary:') !== 0 || !isset($catalog[$key])))) { $labels = []; break; }
                $labels[] = ($key === 'income' ? 'Unattributed' : $catalog[$key]['label']) . ' £' . number_format($amount / 100, 2);
            }
            if ($labels) return ['category' => count($parts) === 1 ? array_key_first($parts) : 'salary', 'status' => 'confirmed', 'rule_kind' => 'income_attribution', 'reason' => ($attribution['method'] ?? 'Statement allocation') . ' · ' . implode(', ', $labels)];
        }
    }
    if (isset($bank_rule['category'])) return ['category' => cf_reconciliation_category($bank_rule['category']), 'status' => 'rule', 'rule_kind' => 'bank_account', 'source_label' => $bank_rule['label'] ?? ''];
    $rule = $state['account_payees'][$row['reconciliation_account_payee'] ?? ''] ?? $state['payees'][$row['reconciliation_payee'] ?? ''] ?? null;
    if ($rule !== null) return ['category' => cf_reconciliation_category($rule), 'status' => 'rule'];
    foreach ($state['merchant_patterns'] as $pattern => $category) {
        if (cf_reconciliation_contains($row['description'], $pattern)) return ['category' => cf_reconciliation_category($category), 'status' => 'rule'];
    }
    if (($row['source'] ?? 'Monzo') !== 'Monzo' && strpos($base, 'salary:') === 0 && isset($state['salary_sources'][substr($base, 7)])) return ['category' => $base, 'status' => 'confirmed', 'rule_kind' => 'statement_category', 'reason' => 'Company payer identified in bank statement'];
    $suggestion = $base;
    $reason = 'Monzo category';
    if ($row['amount'] > 0 && stripos($row['bank_name'], 'personal') !== false) {
        $description = $row['description'] . ' ' . ($row['reference'] ?? '');
        $text = strtolower(preg_replace('/[^a-zA-Z0-9]+/', '', $description));
        foreach ($state['salary_sources'] as $key => $source) {
            $payer = strtolower(preg_replace('/[^a-zA-Z0-9]+/', '', $source));
            if ($payer !== '' && strpos($text, $payer) !== false) {
                return ['category' => 'salary:' . $key, 'status' => 'pending', 'reason' => 'Possible salary from ' . $source];
            }
        }
        if (preg_match('/\b(salary|payroll|wages)\b/i', $description)) return ['category' => 'salary', 'status' => 'pending', 'reason' => 'Possible salary receipt'];
    }
    foreach ($state['suggestions'] as $pattern => $category) {
        if ($row['amount'] < 0 && cf_reconciliation_contains($row['description'], $pattern)) {
            $suggestion = cf_reconciliation_category($category);
            $reason = 'Payee suggestion';
            break;
        }
    }
    return ['category' => $suggestion, 'status' => 'pending', 'reason' => $reason];
}

function cf_reconciliation_attention(array $row, array $assignment, array $state): string
{
    if ($assignment['status'] === 'automatic') return '';
    if (!empty($state['attention'][$row['id']])) return (string) $state['attention'][$row['id']];
    if ($assignment['status'] === 'pending' && abs($row['amount']) >= 100 && in_array($assignment['category'], ['general', 'income', 'expenses'], true)) {
        return 'Large payment with an unconfirmed general category';
    }
    return '';
}

function cf_reconciliation_list(array $input): array
{
    $state = cf_reconciliation_state();
    $catalog = cf_reconciliation_catalog($state);
    $index = cf_reconciliation_index();
    $bank = $input['bank'] ?? 'all';
    $status = $input['status'] ?? 'pending';
    $direction = $input['direction'] ?? 'all';
    $search = $input['search'] ?? '';
    $month = $input['month'] ?? '';
    $category_filter = $input['category'] ?? '';
    $offset = filter_var($input['offset'] ?? 0, FILTER_VALIDATE_INT);
    if (!is_string($bank) || ($bank !== 'all' && !in_array($bank, array_column($index['accounts'], 'id'), true)) ||
        !in_array($status, ['all', 'attention', 'pending', 'reviewed', 'automatic'], true) || !in_array($direction, ['all','in','out'], true) ||
        !is_string($search) || strlen($search) > 400 || !is_string($month) || ($month !== '' && !cf_date($month . '-01')) ||
        !is_string($category_filter) || strlen($category_filter) > 100 || $offset === false || $offset < 0 || $offset > 1000000) {
        cf_json(['error' => 'Choose a valid reconciliation filter.'], 422);
    }
    $rows = [];
    $count = 0;
    $amount_in = 0;
    $amount_out = 0;
    $projects = [];
    $category_filter = cf_reconciliation_category($category_filter);
    $counts = ['pending' => 0, 'reviewed' => 0, 'automatic' => 0, 'attention' => 0];
    $ready = isset($index['reconciliation_revision']);
    if ($ready) foreach (cf_reconciliation_rows($index, $bank, $month) as $row) {
        $assignment = cf_reconciliation_assignment($row, $state);
        $effective = $assignment['status'] === 'pending' ? cf_reconciliation_category($row['base_category'] ?? $row['category']) : $assignment['category'];
        if (!empty($catalog[$effective]['project'])) {
            if (!isset($projects[$effective])) $projects[$effective] = ['label' => $catalog[$effective]['label'], 'in' => 0, 'out' => 0, 'count' => 0];
            $projects[$effective][$row['amount'] > 0 ? 'in' : 'out'] += (int) round(abs($row['amount']) * 100);
            $projects[$effective]['count']++;
        }
        if ($category_filter !== '' && !in_array($category_filter, cf_reconciliation_category_path($effective, $catalog), true)) continue;
        if (($direction === 'in' && $row['amount'] <= 0) || ($direction === 'out' && $row['amount'] >= 0)) continue;
        $group = in_array($assignment['status'], ['confirmed', 'rule'], true) ? 'reviewed' : $assignment['status'];
        if ($search !== '' && !cf_ledger_matches($row, trim($search))) {
            $category_path = cf_reconciliation_category_path($assignment['category'], $catalog);
            $label = implode(' / ', array_map(fn($key) => $catalog[$key]['label'] ?? $key, $category_path));
            if (!cf_reconciliation_contains($label, trim($search))) continue;
        }
        $counts[$group]++;
        $attention = cf_reconciliation_attention($row, $assignment, $state);
        if ($attention !== '') $counts['attention']++;
        if ($status === 'attention' ? $attention === '' : ($status !== 'all' && $status !== $group)) continue;
        if ($row['amount'] > 0) $amount_in += (int) round($row['amount'] * 100);
        else $amount_out += (int) round(-$row['amount'] * 100);
        if ($status === 'attention' || ($count >= $offset && count($rows) < 50)) {
            $rows[] = ['id' => $row['id'], 'date' => $row['date'], 'bank_name' => $row['bank_name'], 'description' => $row['description'],
                'reference' => $row['reference'] ?? '', 'amount' => $row['amount'], 'base_category' => cf_reconciliation_category($row['base_category'] ?? $row['category']),
                'category' => $assignment['category'], 'status' => $assignment['status'], 'reason' => $assignment['reason'] ?? '',
                'rule_kind' => $assignment['rule_kind'] ?? '', 'source_label' => $assignment['source_label'] ?? '', 'can_remember_account' => !empty($row['reconciliation_counterparty']),
                'attention' => $attention, 'flagged' => !empty($state['attention'][$row['id']])];
        }
        $count++;
    }
    if ($status === 'attention') {
        usort($rows, fn($a,$b) => abs($b['amount']) <=> abs($a['amount']) ?: strcmp($b['date'], $a['date']) ?: strcmp($a['id'], $b['id']));
        $rows = array_slice($rows, $offset, 50);
    }
    if ($bank === 'all') foreach ($state['external_project_payments'] as $entry) {
        $key = $entry['category'] ?? '';
        if (empty($catalog[$key]['project']) || ($month !== '' && substr($entry['date'],0,7) !== $month)) continue;
        if (!isset($projects[$key])) $projects[$key] = ['label' => $catalog[$key]['label'], 'in' => 0, 'out' => 0, 'count' => 0];
        $amount = (int) round($entry['amount'] * 100);
        $projects[$key]['in'] += $amount;
        $projects[$key]['out'] += $amount;
        $projects[$key]['external'] = ($projects[$key]['external'] ?? 0) + $amount;
        $projects[$key]['external_items'][] = ['date' => $entry['date'], 'amount' => $entry['amount'], 'description' => $entry['description'], 'provisional' => !empty($entry['provisional'])];
    }
    foreach ($projects as &$project) { $project['in'] /= 100; $project['out'] /= 100; if (isset($project['external'])) $project['external'] /= 100; }
    unset($project);
    $snapshot = cf_read('actuals.json', []);
    $worker = cf_read('monzo-reconciliation-status.json', []);
    return ['revision' => $state['revision'], 'applied_revision' => $snapshot['reconciliation_revision'] ?? null, 'ready' => $ready,
        'worker_status' => ($worker['revision'] ?? null) === $state['revision'] ? ($worker['status'] ?? '') : '',
        'accounts' => array_map(fn($a) => ['id' => $a['id'], 'name' => $a['name']], $index['accounts']),
        'categories' => (object) $catalog, 'salary_sources' => (object) $state['salary_sources'], 'rows' => $rows, 'counts' => $counts, 'count' => $count, 'offset' => $offset, 'amount_in' => $amount_in / 100, 'amount_out' => $amount_out / 100, 'projects' => (object) $projects];
}

function cf_reconciliation_save(array $input): array
{
    $lock = fopen(CASHFLOW_STATE . '/reconciliation.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX)) throw new RuntimeException('Storage unavailable.');
    try {
        $state = cf_reconciliation_state();
        if (($input['revision'] ?? null) !== $state['revision']) cf_json(['error' => 'Reconciliation changed in another session. Reload the list and try again.'], 409);
        $action = $input['action'];
        if ($action === 'reserve_pots') {
            $index = cf_reconciliation_index();
            $catalog = [];
            foreach ($index['accounts'] as $account) foreach ($account['pot_catalog'] ?? [] as $pot) {
                $catalog[$pot['id']] = ['bank_id' => $account['id'], 'deleted' => $pot['deleted'] ?? false];
            }
            $input_reserves = $input['reserves'] ?? null;
            if (!is_array($input_reserves) || array_values($input_reserves) !== $input_reserves || count($input_reserves) > 100) cf_json(['error' => 'Choose valid Monzo pots to reserve.'], 422);
            $reserves = [];
            foreach ($input_reserves as $item) {
                if (!is_array($item)) cf_json(['error' => 'Choose a valid Monzo pot.'], 422);
                $id = $item['id'] ?? null;
                $label = trim(is_string($item['label'] ?? null) ? $item['label'] : '');
                $since = $item['since'] ?? '';
                if (!is_string($id) || !isset($catalog[$id]) || isset($reserves[$id]) ||
                    ($catalog[$id]['deleted'] && !isset($state['reserved_monzo_pots'][$id])) ||
                    $label === '' || strlen($label) > 100 || !cf_date($since) || $since > $index['as_of']) {
                    cf_json(['error' => 'Choose an imported pot, a name, and a reserve start date within the recorded period.'], 422);
                }
                $reserves[$id] = ['bank_id' => $catalog[$id]['bank_id'], 'label' => $label, 'since' => $since];
            }
            $state['reserved_monzo_pots'] = $reserves;
        } elseif ($action === 'mortgage_update') {
            $id = $input['id'] ?? '';
            $terms = $input['terms'] ?? null;
            if (!is_string($id) || !isset($state['mortgages'][$id]) || !is_array($terms)) cf_json(['error' => 'Choose an existing mortgage.'], 422);
            // Accept a separate optional renewal assumption without changing the lender's current terms.
            $hasRenewal = array_key_exists('renewal_rate', $terms) || array_key_exists('renewal_until', $terms);
            $renewalRate = $terms['renewal_rate'] ?? null;
            $renewalUntil = $terms['renewal_until'] ?? '';
            unset($terms['renewal_rate'], $terms['renewal_until']);
            $fields = ['balance','balance_as_of','rate','rate_until','follow_on_rate','payment','cash_payment','payment_day','property_value','principal','settled','early_repayment_charge'];
            if (array_diff(array_keys($terms), $fields) || array_diff($fields, array_keys($terms))) cf_json(['error' => 'Enter the mortgage terms.'], 422);
            foreach (['balance','payment','cash_payment','principal','settled'] as $field) if (!cf_number($terms[$field], 0, 1e9)) cf_json(['error' => 'Enter valid mortgage amounts.'], 422);
            if (!cf_number($terms['rate'], 0, 100) || ($terms['early_repayment_charge'] !== null && !cf_number($terms['early_repayment_charge'], 0, 100))) cf_json(['error' => 'Enter valid annual and repayment charge rates.'], 422);
            if (($terms['property_value'] !== null && !cf_number($terms['property_value'], 0, 1e9)) ||
                ($terms['follow_on_rate'] !== null && !cf_number($terms['follow_on_rate'], 0, 100)) ||
                !cf_date($terms['balance_as_of']) || ($terms['rate_until'] !== '' && !cf_date($terms['rate_until'])) ||
                !is_int($terms['payment_day']) || $terms['payment_day'] < 1 || $terms['payment_day'] > 31 ||
                $terms['balance_as_of'] > (cf_read('actuals.json',[])['as_of'] ?? '')) cf_json(['error' => 'Check the mortgage dates, rates and payment day. The statement date must be within the imported bank history.'], 422);
            if ($hasRenewal) {
                if ($renewalRate === null && $renewalUntil === '') $terms['planned_renewal'] = null;
                else {
                    if (!cf_number($renewalRate, 0, 100) || !cf_date($renewalUntil) || !cf_date($terms['rate_until']) || $renewalUntil <= $terms['rate_until']) {
                        cf_json(['error' => 'Enter the renewal rate and a new fixed-rate expiry after the current deal ends.'], 422);
                    }
                    $start = (new DateTimeImmutable($terms['rate_until']))->modify('+1 day')->format('Y-m-d');
                    $existing = $state['mortgages'][$id]['planned_renewal'] ?? [];
                    $sameOffer = isset($existing['rate']) && (float) $existing['rate'] === (float) $renewalRate &&
                        ($existing['starts_on'] ?? '') === $start && ($existing['ends_on'] ?? '') === $renewalUntil;
                    $terms['planned_renewal'] = array_merge($sameOffer ? $existing : [],
                        ['rate' => $renewalRate, 'starts_on' => $start, 'ends_on' => $renewalUntil]);
                }
            }
            $state['mortgages'][$id] = array_merge($state['mortgages'][$id], $terms);
        } elseif ($action === 'add_category' || $action === 'add_salary') {
            $name = trim(is_string($input['name'] ?? null) ? $input['name'] : '');
            if ($name === '' || strlen($name) > 100) cf_json(['error' => 'Enter a name of up to 100 characters.'], 422);
            $label = $action === 'add_salary' ? 'Salary — ' . $name : $name;
            $root = $input['root'] ?? '';
            $catalog = cf_reconciliation_catalog($state);
            $parent = $action === 'add_category' ? ($input['parent_category'] ?? '') : '';
            if ($action === 'add_category') {
                if (!in_array($root, ['sales','cogs','operating','people_tax','capex','financing','other','project'], true)) cf_json(['error' => 'Choose a category type.'], 422);
                if (!is_string($parent) || ($parent !== '' && (!isset($catalog[$parent]) || $root !== $catalog[$parent]['root'] || $root === 'other' || !empty($catalog[$parent]['project']) || strpos($parent, 'salary:') === 0 || strpos($parent, 'mortgage:') === 0))) cf_json(['error' => 'Choose a parent category of the same spending type.'], 422);
            }
            foreach ($catalog as $existing) if (strcasecmp(trim($existing['label']), $label) === 0 && ($existing['parent_category'] ?? '') === $parent) cf_json(['error' => 'This category already exists. Choose it from the category list.'], 422);
            $key = substr(hash('sha256', ($parent !== '' ? $parent . "\0" : '') . strtolower($name)), 0, 20);
            if ($action === 'add_salary') $state['salary_sources'][$key] = $name;
            else $state['categories']['custom_' . $key] = ['label' => $name, 'root' => $root === 'project' ? 'other' : $root, 'project' => $root === 'project'] + ($parent !== '' ? ['parent_category' => $parent] : []);
        } else {
            $changes = $input['changes'] ?? [];
            if (!is_array($changes) || !$changes || count($changes) > 50) cf_json(['error' => 'Choose up to 50 transactions to reconcile.'], 422);
            $by_id = [];
            foreach ($changes as $change) {
                if (!is_array($change) || !is_string($change['id'] ?? null) || strlen($change['id']) > 250) cf_json(['error' => 'Invalid transaction selection.'], 422);
                $by_id[$change['id']] = $change;
            }
            $index = cf_reconciliation_index();
            if (!isset($index['reconciliation_revision'])) cf_json(['error' => 'The transaction list is being prepared. Try again shortly.'], 409);
            $catalog = cf_reconciliation_catalog($state);
            $matched = [];
            $remembered = [];
            foreach (cf_reconciliation_rows($index) as $row) {
                if (!isset($by_id[$row['id']])) continue;
                $change = $by_id[$row['id']];
                $id = $row['id'];
                $matched[$id] = true;
                $assignment = cf_reconciliation_assignment($row, $state);
                if ($assignment['status'] === 'automatic') cf_json(['error' => 'Paired account and pot transfers are already reconciled automatically.'], 422);
                if (array_key_exists('flag', $change)) {
                    if (!is_bool($change['flag'])) cf_json(['error' => 'Choose a review flag.'], 422);
                    if ($change['flag']) $state['attention'][$id] = 'Flagged for review';
                    else unset($state['attention'][$id]);
                    continue;
                }
                if (!empty($change['clear'])) {
                    if (($assignment['rule_kind'] ?? '') === 'income_attribution') unset($state['income_attributions'][$id]);
                    elseif ($assignment['status'] === 'confirmed') unset($state['transactions'][$id]);
                    elseif ($assignment['status'] === 'rule') {
                        if (($assignment['rule_kind'] ?? '') === 'loan_reimbursement') {
                            foreach ($state['mortgages'] as &$mortgage) if (($mortgage['reimbursement']['category'] ?? '') === $assignment['category']) unset($mortgage['reimbursement']['match_payee']);
                            unset($mortgage);
                        }
                        elseif (($assignment['rule_kind'] ?? '') === 'reference') unset($state['reference_rules'][($row['reconciliation_payee'] ?? '') . ':' . strtolower(trim(preg_replace('/\s+/', ' ', $row['reference'] ?? '')))]);
                        elseif (($assignment['rule_kind'] ?? '') === 'bank_account') unset($state['counterparty_rules'][$row['reconciliation_counterparty']]);
                        elseif (isset($state['account_payees'][$row['reconciliation_account_payee']])) unset($state['account_payees'][$row['reconciliation_account_payee']]);
                        elseif (isset($state['payees'][$row['reconciliation_payee']])) unset($state['payees'][$row['reconciliation_payee']]);
                        else foreach ($state['merchant_patterns'] as $pattern => $category) {
                            if (cf_reconciliation_contains($row['description'], $pattern)) { unset($state['merchant_patterns'][$pattern]); break; }
                        }
                    }
                    continue;
                }
                $category = $change['category'] ?? null;
                if (is_string($category)) $category = cf_reconciliation_category($category);
                if (!is_string($category) || (!isset($catalog[$category]) && $category !== cf_reconciliation_category($row['base_category'] ?? $row['category'])) ||
                    (strpos($category, 'salary') === 0 && $row['amount'] <= 0)) cf_json(['error' => 'Choose a valid category. Salary requires a receipt.'], 422);
                unset($state['attention'][$id]);
                if (!empty($change['remember'])) {
                    $bank_scope = ($change['remember_scope'] ?? '') === 'counterparty';
                    $reference_scope = ($change['remember_scope'] ?? '') === 'reference' || ($assignment['rule_kind'] ?? '') === 'reference';
                    $reference = strtolower(trim(preg_replace('/\s+/', ' ', $row['reference'] ?? '')));
                    if ($reference_scope && $reference === '') cf_json(['error' => 'This transaction has no payment reference to remember.'], 422);
                    if ($bank_scope && empty($row['reconciliation_counterparty'])) cf_json(['error' => 'This transaction has no bank account identifier to remember.'], 422);
                    $key = $reference_scope ? $row['reconciliation_payee'] . ':' . $reference : ($bank_scope ? $row['reconciliation_counterparty'] : (strpos($category, 'salary') === 0 ? $row['reconciliation_account_payee'] : $row['reconciliation_payee']));
                    if (isset($remembered[$key]) && $remembered[$key] !== $category) cf_json(['error' => 'Matching payee rules have conflicting categories. Save the exceptions individually.'], 422);
                    $remembered[$key] = $category;
                    if ($reference_scope) $state['reference_rules'][$key] = $category;
                    elseif ($bank_scope) $state['counterparty_rules'][$key] = array_merge($state['counterparty_rules'][$key] ?? [], ['category' => $category]);
                    elseif (strpos($category, 'salary') === 0) $state['account_payees'][$row['reconciliation_account_payee']] = $category;
                    else {
                        unset($state['account_payees'][$row['reconciliation_account_payee']]);
                        $state['payees'][$row['reconciliation_payee']] = $category;
                    }
                    unset($state['transactions'][$id], $state['income_attributions'][$id]);
                } else $state['transactions'][$id] = $category;
            }
            if (count($matched) !== count($by_id)) cf_json(['error' => 'A selected transaction is no longer in the published ledger. Reload the list.'], 409);
        }
        $state['revision']++;
        cf_write('monzo-reconciliation.json', $state);
        return ['revision' => $state['revision']];
    } finally { fclose($lock); }
}

function cf_reconciliation_api(): void
{
    cf_reconciliation_index();
    $raw = file_get_contents('php://input', false, null, 0, 65537);
    $input = json_decode($raw, true);
    if (!is_array($input) || strlen($raw) > 65536) cf_json(['error' => 'Invalid reconciliation request.'], 422);
    $action = $input['action'] ?? 'list';
    if ($action === 'list') cf_json(cf_reconciliation_list($input));
    if ($action === 'status') {
        $index = cf_reconciliation_index();
        $state = cf_reconciliation_state();
        $snapshot = cf_read('actuals.json', []);
        $worker = cf_read('monzo-reconciliation-status.json', []);
        cf_json(['revision' => $state['revision'], 'applied_revision' => $snapshot['reconciliation_revision'] ?? null, 'ready' => isset($index['reconciliation_revision']), 'worker_status' => ($worker['revision'] ?? null) === $state['revision'] ? ($worker['status'] ?? '') : '']);
    }
    if (in_array($action, ['save', 'add_category', 'add_salary', 'mortgage_update', 'reserve_pots'], true)) cf_json(cf_reconciliation_save($input));
    cf_json(['error' => 'Invalid reconciliation action.'], 422);
}
