/** Per-account views of the same personal cash forecast; never adds a cash movement. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalAccountBalances = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const cents = (value) => Math.round(value * 100);
  function accounts(actuals) {
    if (actuals?.workspace_preset !== 'personal' || actuals.provider !== 'monzo' || !actuals.account_cash_history) return [];
    return (actuals.cash_accounts || []).filter(account => account.current !== false && account.id && Number.isFinite(account.balance));
  }
  function firstMonth(actuals) {
    const first = actuals.months[0];
    const periods = accounts(actuals).flatMap(account => Object.keys(actuals.account_cash_history[account.id]?.months || {}));
    return [first, ...periods].sort()[0];
  }
  // Apply the combined-history coverage boundary consistently to values used in shared charts.
  function combined(actuals, model, values = model.closing) {
    if (!accounts(actuals).length) return values;
    const first = actuals.monzo_history_from?.slice(0, 7) || actuals.months[0];
    return values.map((value, i) => model.months[i] < first ? null : value);
  }
  function closing(actuals, model) {
    const list = accounts(actuals);
    if (!list.length) return [];
    const primary = list.find(account => account.id === actuals.primary_bank_id) || list[0];
    const nonPrimaryCash = list.filter(account => account.id !== primary.id).reduce((sum, account) => sum + cents(account.balance), 0);
    const currentMonth = actuals.as_of.slice(0, 7);
    return list.map(account => ({
      id: account.id,
      name: account.name,
      values: model.months.map((month, index) => {
        if (month < currentMonth) {
          const history = actuals.account_cash_history[account.id];
          const balance = history?.months?.[month]?.closing;
          if (Number.isFinite(balance)) return balance;
          if (history?.zero_before_opening && month < history.from.slice(0, 7)) return 0;
          return null;
        }
        // Canonical's personal forecast directs projected cash to the main account.
        // Other bank balances remain at their last recorded positions, matching Ledger.
        if (account.id !== primary.id) return account.balance;
        return (cents(model.closing[index]) - nonPrimaryCash) / 100;
      }),
    }));
  }
  // Project protected pot balances separately, so existing cash is only allocated once.
  function reserved(actuals, model) {
    const reserves = actuals?.reserved_cash || [];
    const currentMonth = actuals.as_of.slice(0, 7);
    return model.months.map(month => {
      const values = reserves.map(reserve => {
        if (month >= currentMonth) return reserve.balance;
        if (month < reserve.since.slice(0, 7)) return 0;
        return reserve.history?.[month] ?? null;
      });
      if (values.some(value => !Number.isFinite(value))) return null;
      return values.reduce((sum, value) => sum + cents(value), 0) / 100;
    });
  }
  function cashPosition(actuals, model) {
    const reserves = actuals.reserved_cash || [];
    const total = combined(actuals, model);
    const held = reserved(actuals, model);
    const heldNow = reserves.reduce((sum, item) => sum + cents(item.balance), 0);
    return {
      total, reserved: held, reserves, hasReserves: reserves.length > 0, reservedNow: heldNow / 100,
      availableNow: (cents(actuals.cash) - heldNow) / 100,
      available: total.map((value, i) => Number.isFinite(value) && Number.isFinite(held[i])
        ? (cents(value) - cents(held[i])) / 100 : null),
    };
  }
  function available(actuals, model) {
    return cashPosition(actuals, model).available;
  }
  function closingRows(actuals, model) {
    const rows = closing(actuals, model);
    if (rows.length !== 1) rows.push({ id: 'total', name: rows.length ? 'Total closing cash' : 'Closing cash', values: combined(actuals, model) });
    if (actuals?.reserved_cash?.length) {
      const cash = cashPosition(actuals, model);
      rows.push(
        { id: 'reserved', name: 'Reserved cash (included in total)', values: cash.reserved },
        { id: 'available', name: 'Available household cash', values: cash.available },
      );
    }
    return rows;
  }
  return { accounts, firstMonth, combined, closing, closingRows, reserved, available, cashPosition };
});
