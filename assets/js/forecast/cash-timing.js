/** Calendar, collection and supplier due-date helpers for the dated cash ledger. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalCashTiming = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const dayOffsets = new Map();
  const add = (date, days) => {
    // Pure calendar arithmetic repeats across customer invoices. Holiday and
    // payment-policy results are deliberately not cached: those can change.
    const key = typeof days === 'number' ? date + ':' + days : null;
    const cached = key === null ? undefined : dayOffsets.get(key);
    if (cached !== undefined) return cached;
    const d = new Date(date + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    const result = d.toISOString().slice(0, 10);
    if (key !== null) {
      if (dayOffsets.size >= 512) dayOffsets.clear();
      dayOffsets.set(key, result);
    }
    return result;
  };
  function weekday(date) {
    while ([0, 6].includes(new Date(date + 'T12:00:00Z').getUTCDay())) date = add(date, 1);
    return date;
  }
  function monthDay(month, day) {
    const [y, m] = month.split('-').map(Number),
      last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return month + '-' + String(Math.min(day, last)).padStart(2, '0');
  }
  function collection(invoiceDate, config) {
    if (!config) return invoiceDate;
    const target = monthDay(invoiceDate.slice(0, 7), config.collection_day),
      notice = add(invoiceDate, config.notice_days),
      date = target > notice ? target : notice;
    return config.weekend_roll ? weekday(date) : date;
  }
  // England and Wales bank holidays. Exceptional one-off holidays remain estimates.
  const holidays = new Map();
  // Construct the calendar used for dated collection and supplier-payment adjustments.
  function bankHolidays(year) {
    if (holidays.has(year)) return holidays.get(year);
    const dates = new Set(),
      day = (n) => year + '-' + n;
    const observed = (date) => {
      date = weekday(date);
      while (dates.has(date)) date = weekday(add(date, 1));
      dates.add(date);
    };
    observed(day('01-01'));
    const a = year % 19,
      b = Math.floor(year / 100),
      c = year % 100,
      d = Math.floor(b / 4),
      e = b % 4,
      f = Math.floor((b + 8) / 25),
      g = Math.floor((b - f + 1) / 3),
      h = (19 * a + b - d - g + 15) % 30,
      i = Math.floor(c / 4),
      k = c % 4,
      l = (32 + 2 * e + 2 * i - h - k) % 7,
      m = Math.floor((a + 11 * h + 22 * l) / 451),
      month = Math.floor((h + l - 7 * m + 114) / 31),
      date = ((h + l - 7 * m + 114) % 31) + 1,
      easter = year + '-' + String(month).padStart(2, '0') + '-' + String(date).padStart(2, '0');
    dates.add(add(easter, -2));
    dates.add(add(easter, 1));
    for (const [month, last] of [
      ['05', false],
      ['05', true],
      ['08', true],
    ]) {
      let date = last ? monthDay(year + '-' + month, 31) : year + '-' + month + '-01';
      while (new Date(date + 'T12:00:00Z').getUTCDay() !== 1) date = add(date, last ? -1 : 1);
      dates.add(date);
    }
    dates.add(day('12-25'));
    dates.add(day('12-26'));
    for (const date of [day('12-25'), day('12-26')])
      if ([0, 6].includes(new Date(date + 'T12:00:00Z').getUTCDay())) observed(add(date, 1));
    holidays.set(year, dates);
    return dates;
  }
  function businessDay(date) {
    return (
      ![0, 6].includes(new Date(date + 'T12:00:00Z').getUTCDay()) &&
      !bankHolidays(Number(date.slice(0, 4))).has(date)
    );
  }
  function businessRoll(date) {
    while (!businessDay(date)) date = add(date, 1);
    return date;
  }
  function businessDays(date, days) {
    const step = Math.sign(days);
    for (let n = Math.abs(days); n; ) {
      date = add(date, step);
      if (businessDay(date)) n--;
    }
    return date;
  }
  // The saved collection day is the normal bank payout target. Late invoice
  // terms move the charge and its payout together; cash enters DD on charge.
  function receipt(invoiceDate, due, config) {
    if (!config) return { date: due || invoiceDate, payout_date: due || invoiceDate };
    const payout = businessRoll(collection(invoiceDate, config)),
      normal = businessDays(payout, -2),
      notice = add(invoiceDate, config.notice_days || 0),
      date = businessRoll([normal, due || invoiceDate, notice].sort().at(-1));
    return { date, payout_date: businessDays(date, 2) };
  }
  // Translate supplier credit terms into the corresponding contractual payment date.
  function supplierDue(date, terms) {
    if (!terms) return date;
    const days = terms.days || 0;
    if (terms.type === 'OFCURRENTMONTH') return monthDay(date.slice(0, 7), Math.max(1, days));
    if (terms.type === 'OFFOLLOWINGMONTH') {
      const d = new Date(date.slice(0, 7) + '-01T12:00:00Z');
      d.setUTCMonth(d.getUTCMonth() + 1);
      return monthDay(d.toISOString().slice(0, 7), Math.max(1, days));
    }
    return add(
      ['DAYSAFTERBILLMONTH', 'DAYSAFTERINVOICEMONTH'].includes(terms.type)
        ? monthDay(date.slice(0, 7), 31)
        : date,
      days,
    );
  }
  function payment(bill, policy = {}, cachedTerms) {
    const due =
      bill.due || (bill.date ? supplierDue(bill.date, policy.terms || cachedTerms) : null);
    if (!due) return null;
    const date = add(due, policy.delay_days || 0);
    return policy.weekend_roll ? weekday(date) : date;
  }
  return {
    add,
    weekday,
    monthDay,
    collection,
    supplierDue,
    payment,
    bankHolidays,
    businessDay,
    businessRoll,
    businessDays,
    receipt,
  };
});
