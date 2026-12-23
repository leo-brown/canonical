/** Check the household cash-buffer boundary without changing cash balances. */
'use strict';
const assert = require('node:assert/strict');
require('../assets/js/household/household.js');
const months = ['2027-01','2027-02','2027-03'], cash = [900, 500, 750];
const before = JSON.stringify(cash);
assert.deepEqual(CanonicalHousehold.summarize(months,cash,600), {buffer:600, firstBelow:'2027-02', minimumAbove:-100});
assert.equal(CanonicalHousehold.summarize(months,cash,500).firstBelow,null);
assert.equal(JSON.stringify(cash),before);
console.log('PASS: household buffer boundary and unchanged bank cash.');
