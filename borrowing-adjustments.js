/** Documented borrowing allocations over an unchanged Xero cash snapshot.
 * A funding receipt can move between lender rows, but is never received twice.
 */
(function (root, factory) {
  'use strict';
  const node = typeof module === 'object' && module.exports,
    api = factory(node ? require('./loan-math.js') : root.CanonicalLoanMath);
  if (node) module.exports = api;
  else root.CanonicalBorrowingAdjustments = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (loanMath) {
  'use strict';
  const cents = (n) => {
    if (!Number.isFinite(n) || Math.abs(n) > 1e12) throw Error('An allocation amount is invalid.');
    return Math.sign(n) * Math.round((Math.abs(n) + Number.EPSILON) * 100);
  };
  const pounds = (n) => n / 100,
    sourceOf = (e) => e.source || e.source_feed,
    idPattern = /^[A-Za-z0-9:._-]{1,100}$/;
  function addHistory(history, month, change) {
    const next = cents(history[month] || 0) + change;
    if (next) history[month] = pounds(next);
    else delete history[month];
  }
  function issue(config, reason) {
    return {
      id: config.id || 'borrowing-allocation',
      name: config.name || 'Borrowing allocation',
      amount: Number.isFinite(config.amount) ? config.amount : null,
      reason,
    };
  }
  function ownerIds(node, loans) {
    return [
      ...new Set(
        loans
          .filter((loan) =>
            node.loan_family
              ? loan.name === node.loan_family
              : loan.line_id === node.id || loan.line_id === 'loan:' + node.id.replace(/^drawdown:/, ''),
          )
          .map((loan) => loan.line_id),
      ),
    ];
  }
  function terms(rule) {
    return rule
      ? {
          anchor: rule.anchor,
          end: rule.end,
          loan: rule.loan && { rate: rule.loan.rate, term: rule.loan.term, payment: rule.loan.payment },
        }
      : null;
  }
  function dateAt(anchor, offset) {
    const [year, month, day] = anchor.split('-').map(Number),
      date = new Date(Date.UTC(year, month - 1 + offset, 1, 12)),
      last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, last));
    return date.toISOString().slice(0, 10);
  }
  // Reconstruct the original contractual repayment schedule for matching against documented cash.
  function originalSchedule(rule, amount) {
    if (!loanMath || !rule?.loan || !/^20\d{2}-\d{2}-\d{2}$/.test(rule.anchor || ''))
      throw Error('Original loan terms are missing for repayment matching.');
    const l = rule.loan;
    if (
      !Number.isInteger(l.term) ||
      l.term < 1 ||
      l.term > 600 ||
      !Number.isFinite(l.rate) ||
      l.rate < 0 ||
      l.rate > 100
    )
      throw Error('Original loan terms are invalid for repayment matching.');
    const scheduled = [];
    let balance = cents(amount),
      planned = cents(l.payment > 0 ? l.payment : loanMath.payment(amount, l.rate, l.term));
    for (let i = 0; i < l.term && balance > 0; i++) {
      const date = dateAt(rule.anchor, i);
      if (rule.end && date > rule.end) break;
      const interest = Math.round((balance * l.rate) / 1200),
        payment = i === l.term - 1 ? balance + interest : Math.min(planned, balance + interest),
        principal = payment - interest;
      balance -= principal;
      scheduled.push({
        date,
        payment: pounds(payment),
        interest: pounds(interest),
        principal: pounds(principal),
        balance: pounds(balance),
      });
    }
    return scheduled;
  }
  // Validate and allocate documented borrowing events on a derived snapshot; preserve the imported cash source.
  function apply(snapshot, plan) {
    const configs = plan.borrowing_adjustments || [],
      previous = snapshot.borrowingAdjustmentInfo,
      originalRules = {};
    for (const config of Array.isArray(configs) ? configs : []) {
      const rule = plan.rules?.[config.target_loan_id],
        generated = previous?.rule_overrides?.[config.target_loan_id];
      originalRules[config.target_loan_id] = JSON.parse(
        JSON.stringify(
          generated && JSON.stringify(terms(generated)) === JSON.stringify(terms(rule))
            ? previous.originalRules[config.target_loan_id]
            : rule || {},
        ),
      );
    }
    const signature = JSON.stringify({
      configs,
      terms: Object.fromEntries(Object.entries(originalRules).map(([id, rule]) => [id, terms(rule)])),
    });
    if (previous?.signature === signature) return snapshot;
    // These references point to the original, immutable arrays, never to this
    // effective snapshot, so reapplying a changed plan has no object cycle.
    const rawLoans = previous?.rawLoans || snapshot.loans || [],
      rawNodes = previous?.rawNodes || snapshot.nodes || [];
    let loans = rawLoans.map((loan) => ({ ...loan })),
      nodes = rawNodes.slice();
    const info = {
        active: false,
        adjustments: [],
        issues: [],
        signature,
        rawLoans,
        rawNodes,
        originalRules,
        rule_overrides: {},
      },
      used = new Set(),
      reservedJournals = new Set();
    if (!Array.isArray(configs)) {
      info.issues.push({
        id: 'borrowing-allocation',
        name: 'Borrowing allocations',
        amount: null,
        reason: 'The borrowing-allocation list is invalid.',
      });
      return { ...snapshot, loans, nodes, borrowingAdjustmentInfo: info };
    }
    for (const config of configs) {
      const detail = {
        id: config.id,
        name: config.name,
        note: config.note || '',
        amount: config.amount,
        status: config.enabled ? 'pending' : 'disabled',
        allocations: [],
        source_transactions: [],
        journals: [],
      };
      info.adjustments.push(detail);
      if (!config.enabled) continue;
      try {
        if (
          !idPattern.test(config.id || '') ||
          !idPattern.test(config.source_loan_id || '') ||
          !idPattern.test(config.target_loan_id || '') ||
          config.source_loan_id === config.target_loan_id ||
          !(config.amount > 0) ||
          !/^20\d{2}-\d{2}-\d{2}$/.test(config.effective_date || '')
        )
          throw Error('Check the borrowing-allocation IDs, amount and date.');
        if (config.effective_date > snapshot.as_of) {
          detail.status = 'not yet effective';
          continue;
        }
        const allowed = new Set([
            config.source_loan_id,
            config.target_loan_id,
            ...(config.allowed_ledger_ids || []),
          ]),
          targetRaw = rawLoans.find((loan) => loan.line_id === config.target_loan_id),
          required = config.source_transactions;
        if (!Array.isArray(required) || !required.length)
          throw Error('The original funding transactions have not been identified.');
        const fundingId = 'drawdown:adjustment:' + config.id;
        if (!idPattern.test(fundingId)) throw Error('The borrowing-allocation ID is too long.');
        if (rawNodes.some((node) => node.id === fundingId))
          throw Error('The allocated funding row conflicts with an existing Xero row.');
        const matches = [],
          allocation = new Map(),
          requiredIds = new Set();
        let total = 0;
        for (const expected of required) {
          const key = expected.source + ':' + expected.source_id;
          if (
            expected.source !== 'BankTransactions' ||
            !expected.source_id ||
            requiredIds.has(key) ||
            used.has(key) ||
            !(expected.amount > 0)
          )
            throw Error('A funding source is invalid, duplicated or used by another allocation.');
          requiredIds.add(key);
          const candidates = [];
          for (let ni = 0; ni < rawNodes.length; ni++)
            for (const [ei, event] of (rawNodes[ni].cash_events || []).entries())
              if (sourceOf(event) === expected.source && event.source_id === expected.source_id)
                candidates.push({ ni, ei, event, node: rawNodes[ni] });
          if (candidates.length !== 1)
            throw Error(
              candidates.length
                ? 'A funding transaction appears in more than one source row.'
                : 'A specified funding transaction is missing from the retained Xero snapshot.',
            );
          const found = candidates[0];
          if (
            found.event.date !== expected.date ||
            cents(found.event.amount) !== cents(expected.amount) ||
            found.event.date > snapshot.as_of ||
            found.event.date < config.effective_date
          )
            throw Error(
              'A funding transaction date or amount has changed; review the allocation against Xero.',
            );
          if (
            found.event.liability_amount !== undefined &&
            cents(found.event.liability_amount) !== cents(found.event.amount)
          )
            throw Error(
              'A funding receipt is only partly posted to the loan ledger; review the allocation before transferring its full cash amount.',
            );
          const owners = ownerIds(found.node, rawLoans);
          if (owners.length !== 1 || !allowed.has(owners[0]))
            throw Error(
              'A funding transaction is no longer coded to the source DLA or an explicitly allowed loan ledger.',
            );
          const owner = owners[0],
            amount = cents(expected.amount);
          allocation.set(owner, (allocation.get(owner) || 0) + amount);
          total += amount;
          matches.push({ ...found, owner, key, amount });
        }
        if (total !== cents(config.amount))
          throw Error('The specified funding receipts do not add up to the allocation amount.');
        // Only explicit stable destination IDs qualify. Unrelated DLA journals are
        // ignored. Independent manual-journal evidence may move the receipt's owner
        // after the original bank transaction was recorded, without moving cash.
        const destinations = new Set([config.target_loan_id, ...(config.allowed_ledger_ids || [])]),
          journals = [],
          journalIds = new Set();
        const transfers = (snapshot.loan_transfers || [])
          .filter(
            (t) =>
              t.date >= config.effective_date &&
              t.date <= snapshot.as_of &&
              ((t.from_id === config.source_loan_id && destinations.has(t.to_id)) ||
                (t.to_id === config.source_loan_id && destinations.has(t.from_id))),
          )
          .sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
        for (const transfer of transfers) {
          if (
            !transfer.id ||
            journalIds.has(transfer.id) ||
            reservedJournals.has(transfer.id) ||
            !(transfer.amount > 0) ||
            transfer.from_id === transfer.to_id
          )
            throw Error('Reclassification journal evidence is duplicated or ambiguous.');
          journalIds.add(transfer.id);
          if (transfer.ambiguous)
            throw Error('A multi-account reclassification journal cannot be allocated safely.');
          if (
            !rawLoans.some((loan) => loan.line_id === transfer.from_id) ||
            !rawLoans.some((loan) => loan.line_id === transfer.to_id)
          )
            throw Error(
              'A reclassification journal refers to a loan ledger missing from the balance snapshot.',
            );
          const amount = cents(transfer.amount),
            remaining = allocation.get(transfer.from_id) || 0;
          if (amount > remaining)
            throw Error(
              'Reclassification journals exceed the funding still allocated to that source; review before applying the split.',
            );
          allocation.set(transfer.from_id, remaining - amount);
          allocation.set(transfer.to_id, (allocation.get(transfer.to_id) || 0) + amount);
          journals.push({ ...transfer });
        }
        if (targetRaw && cents(targetRaw.balance) !== 0 && !(allocation.get(config.target_loan_id) > 0))
          throw Error(
            'The target already has a Xero balance, but the identified receipts and journal evidence do not explain it. Review before adding another balance.',
          );
        const repayments = [],
          repaymentReview = [];
        let schedule = [],
          capitalPaid = 0,
          interestPaid = 0;
        const originalRule = originalRules[config.target_loan_id];
        try {
          schedule = originalSchedule(originalRule, config.amount);
        } catch (error) {
          repaymentReview.push({ reason: error.message });
        }
        const earlyCutoff = new Date(snapshot.as_of + 'T12:00:00Z');
        earlyCutoff.setUTCDate(earlyCutoff.getUTCDate() + 5);
        for (const due of schedule.filter((row) => row.date <= earlyCutoff.toISOString().slice(0, 10))) {
          const candidates = [];
          for (let ni = 0; ni < rawNodes.length; ni++)
            for (const [ei, event] of (rawNodes[ni].cash_events || []).entries()) {
              const key = sourceOf(event) + ':' + event.source_id;
              if (
                sourceOf(event) !== 'BankTransactions' ||
                !event.source_id ||
                event.date > snapshot.as_of ||
                used.has(key) ||
                cents(event.amount) !== -cents(due.payment) ||
                Math.abs(new Date(event.date + 'T12:00:00Z') - new Date(due.date + 'T12:00:00Z')) >
                  5 * 86400000
              )
                continue;
              const owners = ownerIds(rawNodes[ni], rawLoans);
              if (owners.length === 1 && allowed.has(owners[0]))
                candidates.push({
                  ni,
                  ei,
                  event,
                  node: rawNodes[ni],
                  owner: owners[0],
                  key,
                  amount: cents(due.payment),
                  due,
                });
            }
          if (candidates.length !== 1) {
            if (candidates.length || due.date <= snapshot.as_of)
              repaymentReview.push({
                date: due.date,
                reason: candidates.length
                  ? 'More than one payment matches the scheduled date and amount.'
                  : 'No unique bank payment matches the scheduled date and amount.',
              });
            continue;
          }
          const match = candidates[0],
            posted =
              match.event.liability_amount === undefined
                ? -match.amount
                : cents(match.event.liability_amount);
          if (posted > 0 || -posted > match.amount)
            throw Error('A repayment has invalid posted loan-liability metadata.');
          match.liability_restored = -posted;
          if (match.event.liability_amount === undefined && match.owner !== config.source_loan_id)
            repaymentReview.push({
              date: due.date,
              reason:
                'The lender-coded payment has no posted principal/interest split; its full legacy loan posting is provisional pending cached liability metadata.',
            });
          repayments.push(match);
          capitalPaid += cents(due.principal);
          interestPaid += match.liability_restored - cents(due.principal);
        }
        const nextLoans = loans.map((loan) => ({ ...loan }));
        for (const [owner, amount] of allocation) {
          if (!amount) continue;
          const at = nextLoans.findIndex((loan) => loan.line_id === owner);
          if (at < 0) throw Error('The original funding ledger has no recorded signed balance.');
          const old = nextLoans[at],
            raw = rawLoans.find((loan) => loan.line_id === owner),
            adjusted = cents(old.balance) - amount;
          nextLoans[at] = {
            ...old,
            balance: pounds(adjusted),
            xero_balance: raw.balance,
            adjusted: true,
            borrowing_adjustment_ids: [...(old.borrowing_adjustment_ids || []), config.id],
          };
          detail.allocations.push({
            loan_id: owner,
            name: old.name,
            raw_balance: raw.balance,
            removed: pounds(amount),
            adjusted_balance: pounds(adjusted),
          });
        }
        for (const payment of repayments) {
          const at = nextLoans.findIndex((loan) => loan.line_id === payment.owner),
            old = nextLoans[at],
            raw = rawLoans.find((loan) => loan.line_id === payment.owner);
          nextLoans[at] = {
            ...old,
            balance: pounds(cents(old.balance) + payment.liability_restored),
            xero_balance: raw.balance,
            adjusted: true,
            borrowing_adjustment_ids: [...new Set([...(old.borrowing_adjustment_ids || []), config.id])],
          };
        }
        const targetAt = nextLoans.findIndex((loan) => loan.line_id === config.target_loan_id),
          target =
            targetAt < 0
              ? { name: config.name, line_id: config.target_loan_id, balance: 0 }
              : nextLoans[targetAt];
        const targetRecord = {
          ...target,
          name: config.name,
          balance: pounds(Math.max(0, cents(target.balance) + total - capitalPaid)),
          xero_balance: targetRaw?.balance || 0,
          adjusted: true,
          borrowing_adjustment_ids: [...new Set([...(target.borrowing_adjustment_ids || []), config.id])],
        };
        if (targetAt < 0) nextLoans.push(targetRecord);
        else nextLoans[targetAt] = targetRecord;
        const nextNodes = nodes.slice(),
          changed = new Map();
        const funding = {
          id: fundingId,
          parent: 'financing:funding',
          kind: 'line',
          label: config.name,
          loan_family: config.name,
          history: {},
          cash_events: [],
          transactions: matches.length,
          borrowing_adjustment_id: config.id,
          suggestion: {
            frequency: 'excluded',
            base: 0,
            sign: 1,
            growth: 0,
            anchor: config.effective_date,
            confidence: 'Existing Xero funding reclassified; no new cash receipt',
          },
        };
        const repaymentRow = {
          id: 'repayment:adjustment:' + config.id,
          parent: 'financing:loans',
          kind: 'line',
          label: config.name + ' · recorded repayments',
          loan_family: config.name,
          history: {},
          cash_events: [],
          transactions: repayments.length,
          borrowing_adjustment_id: config.id,
          suggestion: {
            frequency: 'excluded',
            base: 0,
            sign: -1,
            growth: 0,
            anchor: config.effective_date,
            confidence: 'Existing Xero repayments reclassified; no new cash payment',
          },
        };
        if (rawNodes.some((node) => node.id === repaymentRow.id))
          throw Error('The allocated repayment row conflicts with an existing Xero row.');
        for (const match of [...matches, ...repayments]) {
          let donor = changed.get(match.ni);
          if (!donor) {
            const existing = nextNodes[match.ni];
            donor = {
              ...existing,
              history: { ...existing.history },
              cash_events: [...(existing.cash_events || [])],
            };
            changed.set(match.ni, donor);
            nextNodes[match.ni] = donor;
          }
          const amount = cents(match.event.amount),
            eventIndex = donor.cash_events.findIndex(
              (e) =>
                sourceOf(e) === sourceOf(match.event) &&
                e.source_id === match.event.source_id &&
                e.date === match.event.date &&
                cents(e.amount) === amount,
            );
          if (eventIndex < 0) throw Error('A funding or repayment cash event was already allocated.');
          donor.cash_events.splice(eventIndex, 1);
          addHistory(donor.history, match.event.date.slice(0, 7), -amount);
          donor.transactions = Math.max(0, (donor.transactions || 0) - 1);
          const destination = amount > 0 ? funding : repaymentRow;
          destination.cash_events.push({
            ...match.event,
            borrowing_adjustment_id: config.id,
            original_loan_family: match.node.loan_family,
          });
          addHistory(destination.history, match.event.date.slice(0, 7), amount);
        }
        if (!nextNodes.some((node) => node.id === 'financing'))
          nextNodes.push({ id: 'financing', parent: null, label: 'Financing', kind: 'group' });
        if (!nextNodes.some((node) => node.id === 'financing:funding'))
          nextNodes.push({
            id: 'financing:funding',
            parent: 'financing',
            label: 'Loan drawdowns',
            kind: 'group',
          });
        if (repayments.length && !nextNodes.some((node) => node.id === 'financing:loans'))
          nextNodes.push({
            id: 'financing:loans',
            parent: 'financing',
            label: 'Loan repayments',
            kind: 'group',
          });
        if (repayments.length) nextNodes.push(repaymentRow);
        nextNodes.push(funding);
        loans = nextLoans;
        nodes = nextNodes;
        for (const match of [...matches, ...repayments]) used.add(match.key);
        for (const journal of journals) reservedJournals.add(journal.id);
        if (schedule.length) {
          const paidDates = new Set(repayments.map((payment) => payment.due.date)),
            future = schedule.filter((row) => row.date > snapshot.as_of && !paidDates.has(row.date)),
            next = future[0]?.date;
          info.rule_overrides[config.target_loan_id] = {
            ...originalRule,
            frequency: future.length && targetRecord.balance > 0 ? 'loan' : 'excluded',
            anchor: next || originalRule.anchor,
            loan: { ...originalRule.loan, balance: targetRecord.balance, term: Math.max(1, future.length) },
          };
          targetRecord.repayment_terms = {
            balance: targetRecord.balance,
            remaining_payments: future.length,
            anchor: next || null,
            original_final_date: schedule.at(-1).date,
          };
          if (!future.length && targetRecord.balance > 0)
            repaymentReview.push({
              reason:
                'The final agreement date has passed with principal still unverified as paid; no new repayment term has been invented.',
            });
        }
        detail.status = 'applied';
        detail.allocations = detail.allocations.map((a) => ({
          ...a,
          adjusted_balance: loans.find((l) => l.line_id === a.loan_id).balance,
        }));
        detail.source_transactions = matches.map((m) => ({
          source: sourceOf(m.event),
          source_id: m.event.source_id,
          date: m.event.date,
          amount: pounds(m.amount),
          ledger_loan_id: m.owner,
        }));
        detail.journals = journals;
        detail.target = {
          loan_id: config.target_loan_id,
          name: config.name,
          raw_balance: targetRaw?.balance || 0,
          adjusted_balance: targetRecord.balance,
        };
        detail.repayments = repayments.map((m) => ({
          source: sourceOf(m.event),
          source_id: m.event.source_id,
          date: m.event.date,
          scheduled_date: m.due.date,
          amount: pounds(m.amount),
          principal: m.due.principal,
          interest: m.due.interest,
          liability_restored: pounds(m.liability_restored),
          liability_amount_basis: m.event.liability_amount_basis || 'legacy full loan posting',
          ledger_loan_id: m.owner,
        }));
        detail.principal_repaid = pounds(capitalPaid);
        detail.interest_reclassified = pounds(interestPaid);
        detail.repayment_review = repaymentReview;
        detail.funding_row_id = fundingId;
        info.active = true;
        if (repaymentReview.length)
          info.issues.push(
            issue(
              config,
              'Repayment evidence needs review: ' +
                repaymentReview.map((r) => (r.date ? r.date + ': ' : '') + r.reason).join(' '),
            ),
          );
        if (config.terms_provisional || config.rate_inferred)
          info.issues.push(
            issue(
              config,
              'Repayment terms remain provisional: the entered dates imply 35 standard payments plus a final payment; the rate and final pennies are model-derived pending the agreement.',
            ),
          );
      } catch (error) {
        detail.status = 'review';
        detail.allocations = [];
        detail.reason = error.message;
        info.issues.push(issue(config, error.message));
      }
    }
    return { ...snapshot, loans, nodes, borrowingAdjustmentInfo: info };
  }
  function records(snapshot, plan) {
    return apply(snapshot, plan).loans || [];
  }
  return { apply, records };
});
