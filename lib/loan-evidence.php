<?php
declare(strict_types=1);
/** Private, allowlisted access to original lender paperwork. */
function cf_loan_evidence(): array
{
    $data = cf_read('loan-evidence.json', ['schema_version' => 1, 'agreements' => []]);
    foreach ($data['agreements'] as &$agreement) {
        foreach ($agreement['documents'] as &$doc) {
            $doc['url'] =
                (function_exists('cf_base_path') ? cf_base_path() : '/cashflow') .
                '/?api=loan-document&agreement=' .
                rawurlencode($agreement['id']) .
                '&document=' .
                rawurlencode($doc['id']);
            unset($doc['stored_name']);
        }
        unset($doc);
    }
    unset($agreement);
    $data['loan_dates'] = cf_read('loan-dates.json', []);
    return $data;
}
function cf_loan_document($agreementId, $documentId): void
{
    if (!cf_id($agreementId) || !cf_id($documentId)) {
        cf_json(['error' => 'Document not found.'], 404);
    }
    $data = cf_read('loan-evidence.json', ['agreements' => []]);
    $match = null;
    foreach ($data['agreements'] as $agreement) {
        if ($agreement['id'] === $agreementId) {
            foreach ($agreement['documents'] as $doc) {
                if ($doc['id'] === $documentId) {
                    $match = $doc;
                    break;
                }
            }
            break;
        }
    }
    if (
        !$match ||
        !is_string($match['stored_name'] ?? null) ||
        basename($match['stored_name']) !== $match['stored_name']
    ) {
        cf_json(['error' => 'Document not found.'], 404);
    }
    $dir = realpath(CASHFLOW_STATE . '/evidence/' . $agreementId);
    $path = $dir ? realpath($dir . '/' . $match['stored_name']) : false;
    if (
        !$dir ||
        !$path ||
        strpos($path, $dir . DIRECTORY_SEPARATOR) !== 0 ||
        !is_file($path) ||
        strtolower(pathinfo($path, PATHINFO_EXTENSION)) !== 'pdf'
    ) {
        cf_json(['error' => 'Document not found.'], 404);
    }
    if (!hash_equals((string) $match['sha256'], hash_file('sha256', $path))) {
        throw new RuntimeException('Document integrity check failed.');
    }
    $fp = fopen($path, 'rb');
    if (!$fp) {
        throw new RuntimeException('Document unavailable.');
    }
    header('Content-Type: application/pdf');
    header(
        'Content-Disposition: inline; filename="' .
            preg_replace('/[^a-zA-Z0-9._-]/', '-', (string) $match['stored_name']) .
            '"',
    );
    header('Content-Length: ' . filesize($path));
    header('X-Frame-Options: DENY');
    fpassthru($fp);
    fclose($fp);
    exit();
}
