<?php
declare(strict_types=1);
/** Strategy is a private, revisioned document; it never changes forecast assumptions. */
function cf_strategy(): array
{
    return cf_read('strategy.json', ['schema_version' => 1, 'revision' => 0, 'updated_at' => null, 'categories' => []]);
}
function cf_valid_strategy($data): bool
{
    if (!is_array($data) || array_diff(array_keys($data), ['revision', 'categories']) || !is_int($data['revision'] ?? null) || $data['revision'] < 0 || !is_array($data['categories'] ?? null) || array_values($data['categories']) !== $data['categories'] || count($data['categories']) > 50) return false;
    $ids = []; $count = 0;
    foreach ($data['categories'] as $category) {
        if (!is_array($category) || array_diff(array_keys($category), ['id', 'name', 'description', 'approaches']) || !cf_id($category['id'] ?? null) || isset($ids[$category['id']]) || !is_string($category['name'] ?? null) || trim($category['name']) === '' || strlen($category['name']) > 160 || !is_string($category['description'] ?? null) || strlen($category['description']) > 2000 || !is_array($category['approaches'] ?? null) || array_values($category['approaches']) !== $category['approaches']) return false;
        $ids[$category['id']] = true;
        foreach ($category['approaches'] as $approach) {
            if (++$count > 500 || !is_array($approach) || array_diff(array_keys($approach), ['id', 'name', 'description', 'status', 'scores']) || !cf_id($approach['id'] ?? null) || isset($ids[$approach['id']]) || !is_string($approach['name'] ?? null) || trim($approach['name']) === '' || strlen($approach['name']) > 160 || !is_string($approach['description'] ?? null) || strlen($approach['description']) > 2000 || !is_string($approach['status'] ?? null) || strlen($approach['status']) > 2000) return false;
            // Optional scores keep existing documents readable without a migration.
            if (array_key_exists('scores', $approach)) {
                $scores = $approach['scores'];
                if (!is_array($scores) || array_diff(array_keys($scores), ['cost', 'risk', 'business_change', 'success', 'fit'])) return false;
                foreach ($scores as $value) {
                    if ($value !== null && (!is_int($value) || $value < 1 || $value > 10)) return false;
                }
            }
            $ids[$approach['id']] = true;
        }
    }
    return true;
}
function cf_save_strategy(): void
{
    $raw = file_get_contents('php://input', false, null, 0, 262145);
    if (strlen($raw) > 262144) cf_json(['error' => 'Strategy is too large.'], 413);
    $data = json_decode($raw, true);
    if (!cf_valid_strategy($data)) cf_json(['error' => 'Check category names, descriptions and statuses. Scores must be whole numbers from 1 to 10.'], 422);
    $lock = fopen(CASHFLOW_STATE . '/strategy.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX)) throw new RuntimeException('Strategy storage unavailable.');
    try {
        $current = cf_strategy();
        if ($current['revision'] !== $data['revision']) cf_json(['error' => 'Strategy changed in another session. Your edits are still on this page; reload the saved version before merging them.'], 409);
        $next = ['schema_version' => 1, 'revision' => $current['revision'] + 1, 'updated_at' => gmdate('c'), 'categories' => $data['categories']];
        cf_write('strategy.json', $next);
    } finally { fclose($lock); }
    cf_json($next);
}
