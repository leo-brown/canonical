/** One borrowing form, with type-specific content split into focused panels. */
(function (root) {
  'use strict';
  root.CanonicalBorrowingEditorTabs = {
    create({ $, getKind, termPreview, esc, money, dateName }) {
      const form = $('financing-model-form'),
        nav = document.createElement('nav'),
        panes = {};
      let active = 'terms';
      nav.className = 'borrowing-editor-tabs';
      nav.setAttribute('role', 'tablist');
      nav.setAttribute('aria-label', 'Borrowing editor');
      for (const [id, label] of [
        ['terms', 'Terms'],
        ['usage', 'Usage'],
        ['costs', 'Costs & assumptions'],
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.borrowingTab = id;
        button.id = 'borrowing-tab-' + id;
        button.textContent = label;
        button.setAttribute('role', 'tab');
        button.setAttribute('aria-controls', 'borrowing-pane-' + id);
        nav.append(button);
        const pane = document.createElement('section');
        pane.id = 'borrowing-pane-' + id;
        pane.dataset.borrowingPane = id;
        pane.setAttribute('role', 'tabpanel');
        pane.setAttribute('aria-labelledby', button.id);
        panes[id] = pane;
      }
      form.querySelector('.dialog-heading').after(nav);
      nav.after(panes.terms, panes.usage, panes.costs);
      // Move existing fields into type-specific panes, preserving them in the same form for submission.
      const move = (el, pane, kind) => {
        if (!el) return;
        if (kind) el.dataset.borrowingKind = kind;
        panes[pane].append(el);
      };
      move(form.querySelector(':scope > .financing-editor-fields'), 'terms');
      move($('borrowing-rate-hint'), 'terms');
      const targets = form.querySelector('.financing-targets');
      move(targets.nextElementSibling, 'usage', 'term');
      move(targets, 'usage', 'term');
      move($('financing-term-fields'), 'terms', 'term');
      const facility = $('financing-facility-fields');
      for (const el of [...facility.children]) {
        if (el.id === 'facility-error') {
          el.dataset.borrowingKind = 'revolving';
          form.querySelector('.editor-actions').before(el);
        } else
          move(
            el,
            el.matches('.facility-advance-terms,.facility-rate-presets,#facility-maturity')
              ? 'terms'
              : el.matches('.facility-optional,#facility-preview,#facility-interest-note,label')
                ? 'costs'
                : 'usage',
            'revolving',
          );
      }
      const monthly = document.createElement('div');
      monthly.id = 'facility-monthly-preview';
      move(monthly, 'usage', 'revolving');
      // Keep the existing three panels: advance timing in Terms, recycling in
      // Usage, and the separately negotiable redraw price in Costs.
      move(form.elements.redraw_rate.closest('label'), 'costs', 'revolving');
      for (const name of [
        'redraw_capital',
        'minimum_advance',
        'redraw_delay',
        'redraw_policy',
        'flat_cash_buffer',
      ])
        move(form.elements[name].closest('label'), 'usage', 'revolving');
      for (const el of [...$('financing-overdraft-fields').children])
        move(
          el,
          el.id === 'overdraft-terms' ? 'terms' : el.id === 'overdraft-usage' ? 'usage' : 'costs',
          'overdraft',
        );
      const standard = document.createElement('div');
      standard.id = 'borrowing-term-costs';
      move(standard, 'costs', 'term');
      function show(tab) {
        active = tab;
        for (const [id, pane] of Object.entries(panes)) pane.hidden = id !== tab;
        for (const b of nav.children) {
          const selected = b.dataset.borrowingTab === tab;
          b.setAttribute('aria-selected', String(selected));
          b.tabIndex = selected ? 0 : -1;
        }
        if (tab === 'costs' && getKind() === 'term') {
          try {
            const c = termPreview();
            standard.innerHTML =
              '<div class="sales-editor-preview">' +
              [
                ['Principal', c.principal],
                [
                  ['interest_only', 'interest_then_amortising'].includes(c.config.repayment_style)
                    ? 'Initial monthly interest'
                    : 'Monthly payment',
                  c.payment,
                ],
                ['Total interest', c.total_interest],
                ['Upfront fees', c.config.fees],
              ]
                .map(
                  ([label, value]) =>
                    '<div><span>' +
                    esc(label) +
                    '</span><strong>' +
                    money(value) +
                    '</strong></div>',
                )
                .join('') +
              '</div>' +
              (c.capital_payment !== undefined
                ? '<p class="sales-model-note">From ' +
                  esc(dateName(c.config.capital_start)) +
                  ': ' +
                  money(c.capital_payment) +
                  ' monthly capital and interest over ' +
                  c.capital_months +
                  ' payments.</p>'
                : '');
          } catch (e) {
            standard.textContent = e.message;
          }
        }
      }
      function open(kind) {
        for (const el of form.querySelectorAll('[data-borrowing-kind]')) {
          const hidden = el.dataset.borrowingKind !== kind;
          el.hidden = hidden;
          for (const input of el.querySelectorAll('input,select,textarea,button'))
            input.disabled = hidden;
        }
        nav.querySelector('[data-borrowing-tab="usage"]').textContent =
          kind === 'revolving'
            ? 'Draws & repayments'
            : kind === 'overdraft'
              ? 'Usage'
              : 'Repayments';
        show('terms');
      }
      nav.addEventListener('click', (e) => {
        const b = e.target.closest('[data-borrowing-tab]');
        if (b) show(b.dataset.borrowingTab);
      });
      nav.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
        e.preventDefault();
        const ids = ['terms', 'usage', 'costs'],
          n = (ids.indexOf(active) + (e.key === 'ArrowRight' ? 1 : 2)) % 3;
        show(ids[n]);
        nav.children[n].focus();
      });
      form.addEventListener(
        'invalid',
        (e) => {
          const pane = e.target.closest('[data-borrowing-pane]');
          if (pane) show(pane.dataset.borrowingPane);
        },
        true,
      );
      show('terms');
      return { open };
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
