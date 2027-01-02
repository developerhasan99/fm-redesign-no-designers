/**
 * Scent filter (sections/pm-scent-filter.liquid) for the product grid on the same page
 * (sections/main-collection-product-grid.liquid, toolbar "pills" or "mgx").
 * Each product <li> carries data-pm-ff (family), data-pm-oc (occasion) and data-pm-gd (gender). The first pick loads
 * the rest of the collection (window.pmCollectionGrid), then cards that do not fit get the class pm-sf-out.
 * Search and this filter take turns: using one clears the other.
 */
(() => {
  if (window.pmScentFilter) return;
  window.pmScentFilter = true;

  const KEYS = { family: 'pmFf', occasion: 'pmOc', gender: 'pmGd' };
  const norm = (value) => String(value || '').trim().toLowerCase();

  const init = (root) => {
    if (root.dataset.ready) return;
    root.dataset.ready = '1';
    const options = [...root.querySelectorAll('[data-group]')].map((el) => ({
      el,
      group: el.dataset.group,
      values: el.dataset.values.split(',').map(norm).filter(Boolean),
    }));
    // group -> picked option; no entry = all
    const picked = new Map();
    let countEl = null;
    let countText = '';

    const grid = () => document.getElementById('product-grid');
    const fits = (li, picks) =>
      [...picks].every(([group, option]) => option.values.includes(norm(li.dataset[KEYS[group]])));

    const apply = () => {
      options.forEach((option) => {
        const on = option.values.length ? picked.get(option.group) === option : !picked.has(option.group);
        option.el.setAttribute('aria-pressed', on);
      });
      const target = grid();
      if (!target) return;
      const active = picked.size > 0;
      const cards = [...target.children];
      const products = cards.filter((li) => li.dataset.pmPid);
      const loader = window.pmCollectionGrid;
      const loading = active && !!loader && !loader.isComplete() && loader.isLoading();
      cards.forEach((li) => li.classList.toggle('pm-sf-out', active && !(li.dataset.pmPid && fits(li, picked))));
      target.classList.toggle('pm-sf-loading', loading);

      // An option that would leave nothing is off, known once every product is loaded.
      const known = active && (!loader || loader.isComplete());
      options.forEach((option) => {
        const next = new Map(picked).set(option.group, option);
        option.el.disabled = known && option.values.length > 0 && !products.some((li) => fits(li, next));
      });

      // "74 products" under the search; facets.js rewrites it after a sort, so its own text is kept per element text.
      const el = document.getElementById('ProductCount');
      if (!el) return;
      if (el !== countEl || !el.dataset.pmSf) {
        countEl = el;
        countText = el.textContent.trim();
      }
      if (known) {
        el.dataset.pmSf = '1';
        const count = products.filter((li) => fits(li, picked)).length;
        el.textContent = count === 1 ? root.dataset.one : countText.replace(/\d+/, count);
      } else if (el.dataset.pmSf) {
        delete el.dataset.pmSf;
        el.textContent = countText;
      }
    };

    const update = () => {
      const loader = window.pmCollectionGrid;
      if (picked.size && loader && !loader.isComplete()) loader.loadAll().then(apply);
      apply();
    };

    root.addEventListener('click', (event) => {
      const el = event.target.closest('[data-group]');
      const option = options.find((item) => item.el === el);
      if (!option) return;
      if (!option.values.length || picked.get(option.group) === option) picked.delete(option.group);
      else picked.set(option.group, option);
      const search = document.querySelector('.pm-csearch__input');
      if (search && search.value) {
        search.value = '';
        search.dispatchEvent(new Event('input', { bubbles: true }));
      }
      update();
    });

    const listeners = new AbortController();
    const live = (handler) => (event) => (root.isConnected ? handler(event) : listeners.abort());
    const opts = { signal: listeners.signal };
    document.addEventListener(
      'input',
      live((event) => {
        if (!picked.size || !event.target.matches('.pm-csearch__input') || !event.target.value) return;
        picked.clear();
        apply();
      }),
      opts
    );
    document.addEventListener('pm:grid:append', live(apply), opts);
    document.addEventListener('pm:grid:complete', live(apply), opts);
    // Sort replaces the grid and, in the same pass, the count.
    document.addEventListener(
      'pm:grid:replace',
      live(() => {
        if (!picked.size) return;
        update();
      }),
      opts
    );
  };

  const start = () => document.querySelectorAll('[data-pm-scent-filter]').forEach(init);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
  document.addEventListener('shopify:section:load', start);
})();
