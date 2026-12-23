/** Edit and compare funding strategy proposals using stored criteria and ratings. */
(function (root) {
  'use strict';
  const criteria = [
    { key: 'cost', label: 'Affordability', inverted: true, hint: '10 = lowest cost' },
    { key: 'risk', label: 'Safety', inverted: true, hint: '10 = lowest risk' },
    { key: 'business_change', label: 'Minimal disruption', inverted: true, hint: '10 = least change to the business' },
    { key: 'success', label: 'Chance of success', hint: '10 = highest chance of success' },
    { key: 'fit', label: 'Good fit', hint: '10 = best fit' },
  ];
  // Keep the stored cost/risk/change scales compatible with existing documents and
  // already-open editors. Convert only at the UI boundary: 10 is always best.
  function storedRating(criterion, value) {
    if (!Number.isInteger(value) || value < 1 || value > 10) return null;
    return criterion.inverted ? 11 - value : value;
  }
  function rating(row, criterion) {
    return storedRating(criterion, row.scores?.[criterion.key]);
  }
  // Equal weighting. Missing ratings remain unscored; never invent neutral ratings.
  function score(row) {
    const values = criteria.map((criterion) => rating(row, criterion));
    if (values.some((n) => n === null)) return null;
    return values.reduce((sum, n) => sum + n, 0);
  }
  function sortedRows(categories, sort) {
    const rows = categories.flatMap((category) =>
      category.approaches.map((row) => ({ category, row, total: score(row) })),
    );
    const compare = (a, b) => a.localeCompare(b, 'en-GB', { numeric: true, sensitivity: 'base' });
    return rows.sort((a, b) => {
      if (sort.key === 'score' && (a.total === null || b.total === null))
        return (a.total === null) - (b.total === null) || compare(a.row.name, b.row.name);
      const value = sort.key === 'score' ? a.total - b.total
        : compare(sort.key === 'category' ? a.category.name : a.row.name,
          sort.key === 'category' ? b.category.name : b.row.name);
      return value * (sort.direction === 'desc' ? -1 : 1) || compare(a.row.name, b.row.name);
    });
  }
  root.CanonicalStrategyView = {
    criteria, rating, storedRating, score, sortedRows,
    create({ api, $, esc }) {
      let data = null, loading = null, version = 0, savedVersion = 0,
        saving = false, editing = null, sort = { key: 'score', direction: 'desc' };
      const dialog = $('strategy-dialog'), form = $('strategy-form'), host = $('strategy-categories');
      try {
        const saved = JSON.parse(root.sessionStorage.getItem('canonical.strategy.sort.v1'));
        if (saved && ['score', 'category', 'name'].includes(saved.key) && ['asc', 'desc'].includes(saved.direction)) sort = saved;
      } catch (_) { /* Session preferences are optional; private strategy is saved on the server. */ }
      function dirty() {
        version++;
        $('strategy-save').disabled = saving;
        $('strategy-status').textContent = 'Unsaved changes';
      }
      const find = (categoryId, rowId) => data.categories.find((c) => c.id === categoryId)?.approaches.find((a) => a.id === rowId);
      function scoreText(row) {
        const total = score(row);
        return total === null ? '<span class="strategy-unscored">Not scored</span>' : `<strong>${total}</strong><small> / 50</small>`;
      }
      function sortHeading(key, name) {
        const active = sort.key === key;
        return `<th scope="col" aria-sort="${active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}"><button type="button" class="strategy-sort" data-strategy-sort="${key}">${name}<span aria-hidden="true">${active ? (sort.direction === 'asc' ? ' ↑' : ' ↓') : ' ↕'}</span></button></th>`;
      }
      // Render the current set of proposals using the selected score and sorting state.
      function draw() {
        const rows = sortedRows(data.categories, sort);
        host.innerHTML = `<p id="strategy-score-help" class="strategy-score-help">Rate each factor from 1 to 10. Higher is always better: more affordable, safer, less disruptive, more likely to succeed and a better fit. Equally weighted, up to 50 points. Complete all five for a total.</p>
          <div class="table-scroll strategy-scroll" role="region" aria-label="Strategy approaches and scores" tabindex="0"><table class="strategy-table"><colgroup><col class="strategy-name-col"><col class="strategy-category-col">${criteria.map((c) => `<col class="strategy-rating-col strategy-${c.key}-col">`).join('')}<col class="strategy-total-col"><col class="strategy-status-col"></colgroup><thead><tr>${sortHeading('name', 'Approach')}${sortHeading('category', 'Category')}${criteria.map((c) => `<th scope="col" title="${c.hint}">${c.label}<small>10 best</small></th>`).join('')}${sortHeading('score', 'Score')}<th scope="col">Project status</th></tr></thead><tbody>${rows.map(({ category, row }) => `<tr data-strategy-row="${esc(row.id)}"><th scope="row"><button type="button" class="strategy-approach-name" data-edit-approach="${esc(row.id)}" data-category="${esc(category.id)}" aria-label="Edit ${esc(row.name)}">${esc(row.name)} <span aria-hidden="true">↗</span></button>${row.description ? `<p>${esc(row.description)}</p>` : ''}</th><td>${esc(category.name)}</td>${criteria.map((criterion) => `<td><input type="number" min="1" max="10" step="1" inputmode="numeric" placeholder="—" data-strategy-score="${criterion.key}" data-approach="${esc(row.id)}" data-category="${esc(category.id)}" value="${rating(row, criterion) ?? ''}" aria-label="${esc(criterion.label)} for ${esc(row.name)}" aria-describedby="strategy-score-help"></td>`).join('')}<td class="strategy-total" data-strategy-total="${esc(row.id)}">${scoreText(row)}</td><td><textarea rows="2" maxlength="2000" data-strategy-status="${esc(row.id)}" data-category="${esc(category.id)}" aria-label="Project status for ${esc(row.name)}" placeholder="Add a status or next step…">${esc(row.status)}</textarea></td></tr>`).join('') || '<tr><td colspan="9" class="strategy-empty">Add an approach to start comparing your options.</td></tr>'}</tbody></table></div>
          <details class="strategy-category-settings"><summary>Categories (${data.categories.length})</summary><div>${data.categories.map((c) => `<div class="strategy-category-setting"><div><strong>${esc(c.name)}</strong>${c.description ? `<p>${esc(c.description)}</p>` : ''}${!c.approaches.length ? '<small>No approaches yet</small>' : ''}</div><button type="button" data-edit-category="${esc(c.id)}">Edit category</button></div>`).join('') || '<p>Add a category to organise your approaches.</p>'}</div></details>`;
      }
      function open(kind, categoryId = null, approachId = null) {
        const category = data.categories.find((c) => c.id === categoryId),
          row = kind === 'category' ? category : category?.approaches.find((a) => a.id === approachId);
        editing = { kind, categoryId, approachId };
        $('strategy-dialog-title').textContent = (row ? 'Edit ' : 'Add ') + (kind === 'category' ? 'category' : 'approach');
        form.elements.name.value = row?.name || '';
        form.elements.description.value = row?.description || '';
        form.elements.status.value = row?.status || '';
        form.elements.category.innerHTML = data.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
        form.elements.category.disabled = kind === 'category';
        form.elements.category.value = categoryId || data.categories[0]?.id || '';
        $('strategy-category-field').hidden = kind === 'category';
        $('strategy-status-field').hidden = kind === 'category';
        dialog.showModal();
        form.elements.name.focus();
      }
      host.addEventListener('click', (event) => {
        const category = event.target.closest('[data-edit-category]'),
          approach = event.target.closest('[data-edit-approach]'),
          sortButton = event.target.closest('[data-strategy-sort]');
        if (category) open('category', category.dataset.editCategory);
        else if (approach) open('approach', approach.dataset.category, approach.dataset.editApproach);
        else if (sortButton) {
          const key = sortButton.dataset.strategySort;
          sort = { key, direction: sort.key === key ? (sort.direction === 'asc' ? 'desc' : 'asc') : key === 'score' ? 'desc' : 'asc' };
          try { root.sessionStorage.setItem('canonical.strategy.sort.v1', JSON.stringify(sort)); } catch (_) { /* Optional preference. */ }
          draw();
          host.querySelector(`[data-strategy-sort="${key}"]`).focus();
        }
      });
      host.addEventListener('input', (event) => {
        const field = event.target.closest('[data-strategy-status], [data-strategy-score]');
        if (!field) return;
        const row = find(field.dataset.category, field.dataset.strategyStatus || field.dataset.approach);
        if (!row) return;
        if (field.dataset.strategyScore) {
          if (!field.validity.valid) return;
          row.scores ??= {};
          const criterion = criteria.find((c) => c.key === field.dataset.strategyScore);
          row.scores[criterion.key] = field.value === '' ? null : storedRating(criterion, Number(field.value));
          // Do not reorder or rebuild inputs during typing: preserve keyboard focus.
          host.querySelector(`[data-strategy-total="${row.id}"]`).innerHTML = scoreText(row);
        } else row.status = field.value;
        dirty();
      });
      $('strategy-add-category').onclick = () => { if (data) open('category'); };
      $('strategy-add-approach').onclick = () => { if (data) open(data.categories.length ? 'approach' : 'category'); };
      $('strategy-close').onclick = () => dialog.close();
      form.onsubmit = (event) => {
        event.preventDefault();
        const name = form.elements.name.value.trim();
        if (!name) return;
        if (editing.kind === 'category') {
          let row = data.categories.find((c) => c.id === editing.categoryId);
          if (!row) { row = { id: 'category:' + crypto.randomUUID(), approaches: [] }; data.categories.push(row); }
          Object.assign(row, { name, description: form.elements.description.value });
        } else {
          const previous = data.categories.find((c) => c.id === editing.categoryId),
            category = data.categories.find((c) => c.id === form.elements.category.value);
          if (!category) return;
          let row = previous?.approaches.find((a) => a.id === editing.approachId);
          if (!row) { row = { id: 'approach:' + crypto.randomUUID() }; category.approaches.push(row); }
          else if (previous !== category) {
            previous.approaches = previous.approaches.filter((a) => a !== row);
            category.approaches.push(row);
          }
          Object.assign(row, { name, description: form.elements.description.value, status: form.elements.status.value });
        }
        dirty(); draw(); dialog.close();
      };
      $('strategy-save').onclick = async () => {
        if (!data || saving || version === savedVersion) return;
        const invalid = host.querySelector('input[data-strategy-score]:invalid');
        if (invalid) { invalid.reportValidity(); return; }
        saving = true;
        $('strategy-save').disabled = true;
        const submitted = version;
        $('strategy-status').textContent = 'Saving…';
        try {
          const saved = await api('strategy', { revision: data.revision, categories: structuredClone(data.categories) });
          data.revision = saved.revision; data.updated_at = saved.updated_at; savedVersion = submitted;
          $('strategy-status').textContent = version === savedVersion ? 'Strategy saved.' : 'Unsaved changes';
          if (version === savedVersion) draw();
        } catch (e) { $('strategy-status').textContent = e.message; }
        finally { saving = false; $('strategy-save').disabled = version === savedVersion; }
      };
      root.addEventListener('beforeunload', (event) => {
        if (version !== savedVersion) { event.preventDefault(); event.returnValue = ''; }
      });
      async function render() {
        if (data) { draw(); return; }
        if (loading) return loading;
        $('strategy-status').textContent = 'Loading strategy…';
        loading = (async () => {
          try {
            data = await api('strategy'); draw(); $('strategy-status').textContent = '';
            $('strategy-add-category').disabled = false; $('strategy-add-approach').disabled = false;
          } catch (e) { $('strategy-status').textContent = e.message; }
          finally { loading = null; }
        })();
        return loading;
      }
      return { render };
    },
  };
})(globalThis);
