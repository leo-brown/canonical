/** Check snapshot identity rules used to avoid unnecessary forecast redraws. */
'use strict';
const assert=require('node:assert/strict'), View=require('../assets/js/workspace/view-rendering.js');
const loaded={as_of:'2025-01-02',generated_at:'2025-01-02T12:00:01Z',import_completed_at:'2025-01-02T12:00:00Z',primary_bank_id:'checking'};
assert(View.sameBankSnapshot(loaded,structuredClone(loaded)));
assert(View.sameBankSnapshot({...loaded,plexus:{synced_at:'later'}},loaded));
for(const change of [{generated_at:'2025-01-02T12:10:00Z'},{reconciliation_revision:2},{primary_bank_id:'savings'},{as_of:'2025-01-03'}]) assert.equal(View.sameBankSnapshot(loaded,{...loaded,...change}),false);
assert.equal(View.sameBankSnapshot({},{}),false);
console.log('PASS: completed-job polling retains unchanged view state and detects a new bank snapshot.');
