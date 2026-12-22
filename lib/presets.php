<?php
declare(strict_types=1);
/** Presets supply labels and empty categories, never transactions or amounts. */
function cf_preset(?array $config = null): array {
    $name = ($config ?? cf_runtime_config())['workspace_preset'] ?? 'personal';
    if (!in_array($name, ['personal', 'work'], true)) $name = 'personal';
    return json_decode(file_get_contents(__DIR__ . '/../config/presets/' . $name . '.json'), true, 32, JSON_THROW_ON_ERROR);
}
function cf_preset_plan(array $plan, ?array $config = null): array {
    // Retain existing groups, including any referenced by saved rules, when switching presets.
    $groups = $plan['groups'] ?? [];
    $ids = array_column($groups, 'id');
    foreach (cf_preset($config)['groups'] as $group) {
        if (!in_array($group['id'], $ids, true)) $groups[] = $group;
    }
    $plan['groups'] = $groups;
    return $plan;
}
