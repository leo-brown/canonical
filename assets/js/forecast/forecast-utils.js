/** Shared date and currency arithmetic for pure forecast calculations. */
(function (root, factory) {
  'use strict';
  const common = typeof module === 'object' && module.exports;
  const api = factory();
  if (common) module.exports = api;
  else root.CanonicalForecastUtils = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const round = (amount) => Math.round((amount + Number.EPSILON) * 100) / 100;

  // Cashflow accumulation uses signed integer pennies. Keep this symmetric
  // conversion distinct from display rounding, including its existing limit.
  function cents(amount) {
    if (!Number.isFinite(amount) || Math.abs(amount) > 9e12) {
      throw new RangeError('Forecast amounts are too large. Check the amount and growth rate.');
    }
    return Math.round((Math.abs(amount) + Number.EPSILON) * 100) * Math.sign(amount);
  }

  // Cache calendar facts only, never money or mutable planning assumptions.
  // A bounded cache also covers loan anchors with different days in one month.
  const monthIndices = new Map(),
    monthEnds = new Map();
  // Use a continuous calendar-month number for comparisons and offsets.
  function monthIndex(date) {
    const month = date.slice(0, 7),
      cached = monthIndices.get(month);
    if (cached !== undefined) return cached;
    const value = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
    if (monthIndices.size >= 256) monthIndices.clear();
    monthIndices.set(month, value);
    return value;
  }

  function monthAdd(date, count) {
    const index = monthIndex(date) + count;
    return (
      String(Math.floor(index / 12)).padStart(4, '0') +
      '-' +
      String((index % 12) + 1).padStart(2, '0')
    );
  }

  // Clamp each requested payment day to that month's end; callers retain the
  // original anchor day so a February clamp cannot drift later instalments.
  function dayInMonth(month, day) {
    const key = month.slice(0, 7);
    let max = monthEnds.get(key);
    if (max === undefined) {
      max = new Date(
        Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0),
      ).getUTCDate();
      if (monthEnds.size >= 256) monthEnds.clear();
      monthEnds.set(key, max);
    }
    return month + '-' + String(Math.min(day, max)).padStart(2, '0');
  }

  function addDays(date, count) {
    const day = new Date(date + 'T12:00:00Z');
    day.setUTCDate(day.getUTCDate() + count);
    return day.toISOString().slice(0, 10);
  }

  return { round, cents, monthIndex, monthAdd, dayInMonth, addDays };
});
