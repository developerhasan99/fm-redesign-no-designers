/**
 * Search = price comparator, Divain style (sections/pm-search-overlay.liquid, contract scratchpad srch/CONTRACT2.md).
 *
 * - Opens from any [data-pm-search-open] (header field .pm-hsearch, the search page field): one capture-phase click
 *   listener on the document. Triggers are <a href="/search">, so without JS (or with a modifier key) they still lead
 *   to the search page; data-pm-search-query opens with that text. Desktop: centred modal, phones: full screen (CSS).
 *   Esc, the X and the backdrop ([data-pm-search-close]) close it, so does the phone's back button (history entry;
 *   step B has a second one, so back from step B returns to step A); focus returns to the opener and the query is kept
 *   for the next open.
 * - Step A ([data-pm-search-find]): scents come from /collections/all?view=pm-search-index (snippets/pm-search-index.liquid),
 *   fetched once on first intent and kept in sessionStorage for 30 minutes; typing scores them with window.pmSearchCore
 *   (assets/pm-search-core.js), no network. The dropdown lists designer perfumes (name, house, gender pill) only where
 *   pmFrag shows its price list today (Swedish page + SEK), then "Våra dofter": our scents matched by title, number or
 *   family. Off that gate: only our scents with the full scoring, nothing designer printed. Last line: "view all"
 *   (/search?q=). Up / Down + Enter pick a row; Enter without a pick opens /search?q=.
 * - A perfume row opens step B: window.pmCompare.show(compareEl, { ourIds, priceIds, gender, name, house })
 *   (assets/pm-compare.js) renders into [data-pm-search-compare]; its "Sök igen" fires pm:compare:back, which returns
 *   to step A with the query kept. A scent row opens the product page. Closing always resets to step A.
 * - An add to cart from step B (pm:frag:added) closes the overlay so the cart drawer shows.
 * - Fires pm:search:open / pm:search:close on document and sets html.pm-search-open while open. Every text comes from
 *   the [data-pm-search-text] elements in the section (Weglot translates them with the page).
 *
 * window.pmSearch = { open(opener?, query?), close(), loadIndex(), rank(list, query, keepAll?) }
 */
(() => {
  if (window.pmSearch) return;

  // v8: comparator build (perfume rows from inspiration / brand / g); older cached copies are dropped.
  const INDEX_KEY = 'pmSearchIndex:v8';
  const QUERY_KEY = 'pmSearchQuery:v1';
  const INDEX_TTL = 30 * 60 * 1000;
  const PERFUME_LIMIT = 8;
  const SCENT_LIMIT = 5; // with perfume rows above; alone (off the gate) PERFUME_LIMIT
  const GENDERS = /^(man|woman|unisex)$/;

  const designMode = () => !!(window.Shopify && window.Shopify.designMode);
  const getRoot = () => document.querySelector('[data-pm-search]');
  const fill = (template, values) =>
    String(template || '').replace(/\[(count|query)\]/g, (_, key) => (key in values ? values[key] : ''));
  const escapeHtml = (value) =>
    String(value == null ? '' : value).replace(
      /[&<>"']/g,
      (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
    );
  const store = (method, key, value) => {
    try {
      return method === 'get' ? window.sessionStorage.getItem(key) : window.sessionStorage.setItem(key, value);
    } catch (e) {
      return null;
    }
  };

  const state = {
    open: false,
    pushed: false, // our history entry is (or should be) on top
    restored: false, // opened because the page loaded on our history entry (reload, no bfcache)
    skipPop: 0,
    opener: null,
    prevOverflow: '',
    query: '',
    hits: [], // dropdown rows: { kind: 'perfume', name, house, g, ids } | { kind: 'scent', item }
    active: -1,
    step: 'find', // 'find' (step A) | 'compare' (step B)
    cmpPushed: false, // step B's own history entry ({ pmSearch, cmp }) is on top, above ours
    cmpPerfume: null, // the perfume step B shows (or last showed), for a forward step back onto its entry
    cmpSeq: 0,
  };

  // ---------- elements ----------
  let ui = null;
  const getUi = () => {
    const root = getRoot();
    if (!root) return null;
    if (ui && ui.root === root) return ui;
    const text = {};
    root.querySelectorAll('[data-pm-search-text]').forEach((el) => {
      text[el.dataset.pmSearchText] = el.textContent.trim();
    });
    ui = {
      root,
      input: root.querySelector('.pm-search__input'),
      clear: root.querySelector('[data-pm-search-clear]'),
      scroll: root.querySelector('[data-pm-search-scroll]'),
      find: root.querySelector('[data-pm-search-find]'),
      compare: root.querySelector('[data-pm-search-compare]'),
      results: root.querySelector('[data-pm-search-results]'),
      msg: root.querySelector('[data-pm-search-msg]'),
      list: root.querySelector('[data-pm-search-list]'),
      modal: root.querySelector('.pm-search__modal'),
      all: root.querySelector('[data-pm-search-all]'),
      status: root.querySelector('[data-pm-search-status]'),
      text,
    };
    if (!ui.input || !ui.list || !ui.results || !ui.msg || !ui.all) {
      ui = null;
      return null;
    }
    bind(ui);
    return ui;
  };

  // ---------- index ----------
  let items = null;
  let loading = null;
  let failed = false;

  // The index carries formatted prices, so a cached copy is only valid for the same currency, language
  // and market.
  const cacheKey = (url) => {
    const shop = window.Shopify || {};
    const currency = (shop.currency && shop.currency.active) || '';
    return [url, currency, shop.locale || '', shop.country || ''].join('|');
  };

  const readCache = (key) => {
    try {
      const data = JSON.parse(store('get', INDEX_KEY) || 'null');
      if (data && data.k === key && Array.isArray(data.items) && Date.now() - data.t < INDEX_TTL && (!data.items.length || 'g' in data.items[0])) {
        return data.items;
      }
    } catch (e) {}
    return null;
  };

  const onIndexSettled = () => {
    if (state.open && ui && ui.input.value.trim()) render();
  };

  const loadIndex = () => {
    if (items) return Promise.resolve(items);
    if (loading) return loading;
    if (failed) return Promise.reject(new Error('pm-search: index failed'));
    const root = getRoot();
    const url = root && root.dataset.indexUrl;
    if (!url) return Promise.reject(new Error('pm-search: no index url'));
    const key = cacheKey(url);
    const cached = readCache(key);
    if (cached) {
      items = cached;
      onIndexSettled();
      return Promise.resolve(items);
    }
    loading = fetch(url, { credentials: 'same-origin' })
      .then((response) => {
        if (!response.ok) throw new Error(`pm-search: index HTTP ${response.status}`);
        return response.text();
      })
      .then((body) => {
        const data = JSON.parse(body);
        if (!data || !Array.isArray(data.items)) throw new Error('pm-search: unexpected index');
        // Cached before any scoring, so the memoised haystacks (item._hay) never go into storage. An index without the
        // gender field is an older render still served right after a theme update: use it, but don't keep it 30 min.
        const current = !data.items.length || 'g' in data.items[0];
        if (current) store('set', INDEX_KEY, JSON.stringify({ t: Date.now(), k: key, items: data.items }));
        items = data.items;
        loading = null;
        onIndexSettled();
        return items;
      })
      .catch((error) => {
        loading = null;
        failed = true;
        onIndexSettled();
        throw error;
      });
    return loading;
  };

  const prefetch = () => {
    if (items || loading) return;
    loadIndex().catch(() => {});
  };

  // ---------- rendering ----------
  const viewAllUrl = (shown) => {
    const base = (ui && ui.root.dataset.searchUrl) || '/search';
    return `${base}?q=${encodeURIComponent(shown)}&type=product,page`; // no blog articles in search
  };

  const setStatus = (line) => {
    if (ui && ui.status && ui.status.textContent !== line) ui.status.textContent = line;
  };

  const setActive = (index, scroll) => {
    if (!ui) return;
    const rows = ui.list.querySelectorAll('.pm-search__opt');
    const previous = rows[state.active];
    if (previous) {
      previous.classList.remove('is-active');
      previous.setAttribute('aria-selected', 'false');
    }
    state.active = index >= 0 && index < rows.length ? index : -1;
    const row = rows[state.active];
    if (row) {
      row.classList.add('is-active');
      row.setAttribute('aria-selected', 'true');
      ui.input.setAttribute('aria-activedescendant', row.id);
      if (scroll) row.scrollIntoView({ block: 'nearest' });
    } else {
      ui.input.removeAttribute('aria-activedescendant');
    }
  };

  const firstFamily = (family) => {
    const value = Array.isArray(family) ? family[0] : String(family == null ? '' : family).split(',')[0];
    return String(value == null ? '' : value).trim();
  };

  // pmFrag's lang() check: the scent family is Swedish store data that Weglot does not translate when inserted by
  // script, so the DA / FI / NO pages print the scent row without it, as pmFrag's hero does.
  const swedishPage = () => {
    if (window.pmFrag && typeof window.pmFrag.lang === 'function') return window.pmFrag.lang() === 'sv';
    let code = '';
    try {
      if (window.Weglot && typeof window.Weglot.getCurrentLang === 'function') code = window.Weglot.getCurrentLang() || '';
    } catch (e) {}
    if (!code) code = document.documentElement.getAttribute('lang') || 'sv';
    return String(code).toLowerCase().startsWith('sv');
  };

  // The comparator gate = where pmFrag shows its price list today (pmFrag.priceAllowed: SEK + Swedish page), checked
  // against the shop currency so it is known before the price feed loads. No pmFrag on the page: no comparator.
  const comparatorOn = () => {
    const frag = window.pmFrag;
    if (!frag || typeof frag.priceAllowed !== 'function') return false;
    const shop = window.Shopify || {};
    return frag.priceAllowed({ cur: (shop.currency && shop.currency.active) || '' });
  };

  const genderHtml = (g) => {
    const label = GENDERS.test(g || '') ? ui.text[g] : '';
    return label ? `<span class="pm-search__gender pm-search__gender--${g}">${escapeHtml(label)}</span>` : '';
  };

  // One dropdown row (contract "Suggestion rows"). Perfume: designer name + house (gate only). Scent: our title +
  // "Inspirerad av <d>" (d = the brand-free name, never shown for masked houses: item.m) or its scent family.
  const optionHtml = (row, index) => {
    let name = '';
    let sub = '';
    let g = '';
    if (row.kind === 'perfume') {
      ({ name, house: sub, g } = row);
    } else {
      const { item } = row;
      name = item.title;
      g = item.g;
      sub = !item.m && item.d ? `${ui.text.inspired || ''} ${item.d}`.trim() : swedishPage() ? firstFamily(item.family) : '';
    }
    return (
      `<li class="pm-search__opt" id="${ui.list.id}-opt-${index}" role="option" aria-selected="false" data-index="${index}" data-kind="${row.kind}">` +
      `<span class="pm-search__opt-text"><span class="pm-search__opt-name">${escapeHtml(name)}</span>` +
      (sub ? `<span class="pm-search__opt-sub">${escapeHtml(sub)}</span>` : '') +
      `</span>${genderHtml(g)}</li>`
    );
  };

  const showRows = (html) => {
    ui.list.innerHTML = html;
    state.active = -1;
    ui.input.setAttribute('aria-expanded', html ? 'true' : 'false');
    ui.input.removeAttribute('aria-activedescendant');
  };

  // window.pmFrag.detect fields. Designer words come from inspiration / brand, or from the match-only k / kb of a
  // masked scent. family = custom.fragrance_family, scents = only the scent tags.
  const fragFields = (item) => ({
    id: item.id,
    title: item.title,
    name: item.inspiration || item.k,
    brand: item.brand || item.kb,
    family: item.family,
    scents: (Array.isArray(item.tags) ? item.tags : []).filter((tag) => /^scent:/i.test(String(tag))),
  });
  let collator = null;
  try {
    collator = new Intl.Collator('sv');
  } catch (e) {}
  const compareText = (x, y) => (collator ? collator.compare(x, y) : x < y ? -1 : x > y ? 1 : 0);
  const byName = (a, b) => compareText(String((a && (a.d || a.title)) || ''), String((b && (b.d || b.title)) || ''));

  // Sorts scents by scoreOf(item) (0 = no match, dropped unless keepAll), then by name.
  const sortScored = (list, scoreOf, keepAll) => {
    if (!Array.isArray(list)) return [];
    const scored = [];
    list.forEach((item, order) => {
      const points = scoreOf(item);
      if (points > 0 || keepAll) scored.push([points, order, item]);
    });
    scored.sort((a, b) => b[0] - a[0] || byName(a[2], b[2]) || a[1] - b[1]);
    return scored.map((entry) => entry[2]);
  };

  // The full scoring (designer words included); shared with the results page via window.pmSearch.rank. keepAll:
  // scents that do not match stay in, last.
  const rank = (list, query, keepAll) => {
    const core = window.pmSearchCore;
    return core ? sortScored(list, (item) => core.score(item, query), keepAll) : [];
  };

  const wordStarts = (folded, terms) => terms.every((term) => ` ${folded}`.includes(` ${term}`));

  // Our scents by their own words only (title, scent number, scent family), for the "Våra dofter" rows under the
  // perfume rows: designer words are what the perfume rows are for. Same points as pmSearchCore.score.
  const ownScore = (item, query) => {
    const core = window.pmSearchCore;
    const number = String(item.number == null ? '' : item.number).replace(/^0+(?=\d)/, '');
    let points;
    if (query.terms.length === 1 && /^\d+$/.test(query.terms[0]) && number && query.terms[0] === number) {
      points = 1000;
    } else {
      if (!item._own) item._own = core.buildHay(item.title, item.family, '', item.family);
      if (!core.matches(item._own, query)) return 0;
      points = wordStarts(core.fold(item.title), query.terms) ? 500 : 100;
    }
    if (item.bestseller) points += 20;
    if (item.available === false) points -= 50;
    return Math.max(points, 1);
  };

  // Designer perfumes in the index: one per name (inspiration, or k of a scent whose designer search masks), with
  // the ids of every scent of ours made after it (available ones first). Built once per index.
  let perfumes = null;
  const perfumeList = () => {
    if (perfumes && perfumes.src === items) return perfumes.list;
    const core = window.pmSearchCore;
    const byKey = new Map();
    items.forEach((item) => {
      const name = String(item.inspiration || item.k || '').trim();
      if (!name || item.id == null) return;
      const key = core.fold(name);
      let entry = byKey.get(key);
      if (!entry) {
        const house = String(item.brand || item.kb || '').trim();
        entry = {
          kind: 'perfume',
          name,
          house,
          g: item.g || '',
          ids: [],
          soldOut: [],
          folded: key,
          hay: core.buildHay(name, house, '', ''),
          houseHay: core.buildHay(house, '', '', ''),
        };
        byKey.set(key, entry);
      }
      const id = String(item.id);
      if (!entry.ids.includes(id) && !entry.soldOut.includes(id)) (item.available === false ? entry.soldOut : entry.ids).push(id);
    });
    const list = [...byKey.values()];
    list.forEach((entry) => {
      entry.ids = entry.ids.concat(entry.soldOut);
      delete entry.soldOut;
    });
    perfumes = { src: items, list };
    return list;
  };

  // Perfume rows (contract Behaviour 2): name + house through the matcher (folding, word starts, synonyms, so "creed"
  // lists the whole house). Name starts with the query > a word of the name does > house match > the rest; then A-Z.
  const findPerfumes = (query) => {
    const core = window.pmSearchCore;
    const joined = query.terms.join(' ');
    const scored = [];
    perfumeList().forEach((entry) => {
      if (!core.matches(entry.hay, query)) return;
      let tier = 3;
      if (entry.folded.startsWith(joined)) tier = 0;
      else if (wordStarts(entry.folded, query.terms)) tier = 1;
      else if (core.matches(entry.houseHay, query)) tier = 2;
      scored.push([tier, entry]);
    });
    scored.sort((a, b) => a[0] - b[0] || compareText(a[1].name, b[1].name));
    return scored.slice(0, PERFUME_LIMIT).map((entry) => entry[1]);
  };

  const viewAllText = (shown, total, plain) => {
    const one = total === 1;
    const template = plain
      ? (one && ui.text.viewOnePlain) || ui.text.viewAllPlain || ui.text.viewAll
      : (one && ui.text.viewOne) || ui.text.viewAll;
    return fill(template, { query: plain ? '' : shown, count: total }).replace(/\s{2,}/g, ' ').trim();
  };

  function render() {
    if (!getUi()) return;
    const raw = ui.input.value;
    const shown = raw.trim();
    state.query = raw;
    store('set', QUERY_KEY, raw);
    if (ui.clear) ui.clear.hidden = !raw;
    const core = window.pmSearchCore;
    const query = core ? core.parseQuery(raw) : { terms: shown ? [shown] : [], compact: '' };
    state.hits = [];

    if (!query.terms.length) {
      ui.results.hidden = true;
      showRows('');
      setStatus('');
      return;
    }

    ui.results.hidden = false;
    ui.all.href = viewAllUrl(shown);

    // The index failed (or the matcher is missing): only the way to the full results page.
    if (!core || (!items && failed)) {
      showRows('');
      ui.msg.hidden = true;
      ui.all.textContent = fill(ui.text.viewAll, { query: shown, count: '' }).replace(/\s{2,}/g, ' ');
      ui.all.hidden = false;
      setStatus('');
      return;
    }

    if (!items) {
      // The results page works without the index, so its link is there while the scents load.
      showRows('');
      ui.msg.textContent = ui.text.loading || '';
      ui.msg.hidden = false;
      ui.all.textContent = fill(ui.text.viewAll, { query: shown, count: '' }).replace(/\s{2,}/g, ' ');
      ui.all.hidden = false;
      setStatus(ui.text.loading || '');
      prefetch();
      return;
    }

    // On the gate: designer perfumes first, then "Våra dofter" (our own words only). Off it: our scents with the
    // full scoring (designer words still find them through the hidden index fields), nothing designer printed.
    const gate = comparatorOn();
    const perfumeRows = gate ? findPerfumes(query) : [];
    const all = rank(items, query); // what /search?q= shows: the view-all count
    const scents = gate ? sortScored(items, (item) => ownScore(item, query)) : all;
    const scentRows = scents.slice(0, perfumeRows.length ? SCENT_LIMIT : PERFUME_LIMIT).map((item) => ({ kind: 'scent', item }));
    state.hits = perfumeRows.concat(scentRows);

    if (!state.hits.length) {
      showRows('');
      ui.all.hidden = true;
      const line = fill(ui.text.empty, { query: shown });
      ui.msg.textContent = line;
      ui.msg.hidden = false;
      setStatus(line);
      return;
    }

    // Off the gate, a query that reached a scent only through its hidden designer words: say these are the most
    // accurate matches and keep the query out of the link, so the panel never prints that name back.
    const designer = !gate && !!core.designerHit && scentRows.some((row) => core.designerHit(row.item, query));
    ui.msg.textContent = designer ? ui.text.notice || '' : '';
    ui.msg.hidden = !ui.msg.textContent;
    ui.all.textContent = viewAllText(shown, all.length, designer);
    ui.all.hidden = !all.length;

    const group =
      perfumeRows.length && scentRows.length && ui.text.group
        ? `<li class="pm-search__group" role="presentation">${escapeHtml(ui.text.group)}</li>`
        : '';
    showRows(
      perfumeRows.map(optionHtml).join('') + group + scentRows.map((row, i) => optionHtml(row, perfumeRows.length + i)).join('')
    );
    setStatus(fill(ui.text.count, { count: state.hits.length }));
  }

  // ---------- steps ----------
  // Step B (contract Behaviour 3). ourIds = our scents made after the perfume; priceIds = pmFrag.detect's 'perfume'
  // list for its name (the searched perfume first, then its family), with our first scent in front when detect
  // picked a different hero; [ourIds[0]] when detect finds nothing. The alternatives after the first id keep to the
  // perfume's gender (unisex, or no gender, on either side fits), so a men's perfume lists no women's scents.
  const itemById = (id) => items.find((item) => String(item.id) === id);
  const genderFits = (a, b) => !a || a === 'unisex' || !b || b === 'unisex' || a === b;
  const priceIdsFor = (perfume) => {
    const ourIds = perfume.ids;
    const frag = window.pmFrag;
    let ids = [];
    try {
      const result = frag && typeof frag.detect === 'function' ? frag.detect(items, perfume.name, fragFields) : null;
      if (result && result.mode === 'perfume' && Array.isArray(result.priceIds)) ids = result.priceIds.map(String);
    } catch (e) {}
    const list = !ids.length
      ? [ourIds[0]]
      : ourIds.includes(ids[0])
        ? ids
        : [ourIds[0]].concat(ids.filter((id) => id !== ourIds[0]));
    const kept = list.filter((id, i) => {
      if (i === 0) return true;
      const item = itemById(id);
      return genderFits(perfume.g, item && item.g);
    });
    return topUp(kept, perfume.g);
  };

  // The gender filter can leave few alternatives (Divain lists ~8-9): fill up to PRICE_LIMIT with other scents that
  // fit the gender and have a designer name (the price feed's scope), same scent family first, each group ordered by
  // most shared scent: tags with the searched scent, then available first. detect's own picks keep their order.
  const PRICE_LIMIT = 10;
  const scentTags = (item) =>
    new Set((Array.isArray(item && item.tags) ? item.tags : []).filter((tag) => /^scent:/i.test(String(tag))).map((tag) => String(tag).toLowerCase()));
  const topUp = (kept, gender) => {
    if (kept.length >= PRICE_LIMIT) return kept.slice(0, PRICE_LIMIT);
    const hero = itemById(kept[0]);
    if (!hero) return kept;
    const frag = window.pmFrag;
    const familyKey = frag && typeof frag.familyKey === 'function' ? frag.familyKey : () => '';
    const heroFamily = familyKey(hero.family);
    const heroTags = scentTags(hero);
    const taken = new Set(kept);
    const pool = items
      .filter((item) => {
        const id = String(item.id);
        return !taken.has(id) && genderFits(gender, item.g) && String(item.inspiration || item.k || '').trim();
      })
      .map((item, order) => {
        let shared = 0;
        scentTags(item).forEach((tag) => {
          if (heroTags.has(tag)) shared += 1;
        });
        return { id: String(item.id), same: !!heroFamily && familyKey(item.family) === heroFamily, shared, soldOut: item.available === false, order };
      })
      .sort((a, b) => b.same - a.same || b.shared - a.shared || a.soldOut - b.soldOut || a.order - b.order);
    return kept.concat(pool.slice(0, PRICE_LIMIT - kept.length).map((entry) => entry.id));
  };

  const warn = (error) => {
    if (window.console) console.warn('pm-search compare', error);
  };

  // fromHistory: a forward step onto step B's own entry, which is already there (no new entry).
  const showCompare = (perfume, fromHistory) => {
    const compare = window.pmCompare;
    if (!ui.compare || !compare || typeof compare.show !== 'function') {
      // No step B on this page (pm-compare.js missing): the page of our scent made after it.
      const first = itemById(perfume.ids[0]);
      go(first && first.url);
      return;
    }
    const ourIds = perfume.ids.slice();
    const options = {
      ourIds,
      priceIds: priceIdsFor(perfume),
      gender: perfume.g,
      name: perfume.name,
      house: perfume.house,
      // Our rows when the price feed fails or lacks a scent ("Se produkten" only), from the index.
      fallbacks: ourIds.map((id) => {
        const item = itemById(id) || {};
        return { id, title: item.title, url: item.url, image: item.image, price: item.price, available: item.available };
      }),
    };
    state.step = 'compare';
    state.cmpPerfume = perfume;
    if (ui.find) ui.find.hidden = true;
    ui.compare.hidden = false;
    if (ui.scroll) ui.scroll.scrollTop = 0;
    // Step B gets its own history entry, so the phone's back button returns to step A instead of closing.
    if (!fromHistory && state.pushed && !state.cmpPushed && !designMode()) {
      try {
        window.history.pushState({ pmSearch: true, cmp: true }, '');
        state.cmpPushed = true;
      } catch (e) {}
    }
    state.cmpSeq += 1;
    const seq = state.cmpSeq;
    let done;
    try {
      done = Promise.resolve(compare.show(ui.compare, options));
    } catch (error) {
      warn(error);
      done = Promise.resolve(false);
    }
    // The input is hidden now; focus goes to the comparison, so Tab and Esc keep working inside the dialog. After
    // show(), which fills it at once: Dawn hides an empty section (section:empty), and a hidden one takes no focus.
    if (!ui.compare.hasAttribute('tabindex')) ui.compare.setAttribute('tabindex', '-1');
    ui.compare.focus({ preventScroll: true });
    // Once rendered: on "Sök igen", not a focus ring around the whole comparison (unless the shopper moved on).
    done.catch(warn).then(() => {
      if (!state.open || !ui || state.step !== 'compare' || seq !== state.cmpSeq) return;
      const active = document.activeElement;
      if (active !== ui.compare && active !== ui.modal && ui.root.contains(active)) return;
      const back = ui.compare.querySelector('[data-pm-cmp-back]');
      if (back) back.focus({ preventScroll: true });
    });
  };

  // Leaving step B inside the overlay ("Sök igen", a note pill): step off its history entry without closing.
  const popCompareEntry = () => {
    if (!state.cmpPushed) return;
    state.cmpPushed = false;
    const entry = window.history.state;
    if (entry && entry.cmp) {
      state.skipPop += 1;
      window.history.back();
    }
  };

  const focusInput = () => {
    ui.input.focus({ preventScroll: true });
    try {
      const end = ui.input.value.length;
      ui.input.setSelectionRange(end, end);
    } catch (e) {}
  };

  // Back to step A (query untouched). focus: put the caret in the field.
  const showFind = (focus) => {
    if (!ui) return;
    if (state.step === 'compare') {
      state.step = 'find';
      const compare = window.pmCompare;
      if (ui.compare) {
        if (compare && typeof compare.clear === 'function') {
          try {
            compare.clear(ui.compare);
          } catch (e) {}
        }
        ui.compare.hidden = true;
      }
      if (ui.find) ui.find.hidden = false;
      if (ui.scroll) ui.scroll.scrollTop = 0;
    }
    if (focus) focusInput();
  };

  const pick = (index) => {
    const row = state.hits[index];
    if (!row) return;
    if (row.kind === 'perfume') showCompare(row);
    else go(row.item.url);
  };

  const go = (url) => {
    if (url) window.location.assign(url);
  };

  // ---------- open / close ----------
  // The phone menu (Dawn's header-drawer) closes first, so its focus trap and scroll lock are gone before
  // the overlay takes over.
  const closeHeaderDrawer = () => {
    document.querySelectorAll('header-drawer, menu-drawer').forEach((drawer) => {
      const details = drawer.querySelector('details');
      if (!details || !details.hasAttribute('open')) return;
      const summary = details.querySelector('summary');
      try {
        drawer.closeMenuDrawer(new CustomEvent('pm:search:open'), summary);
      } catch (e) {
        details.classList.remove('menu-opening');
        details.removeAttribute('open');
        document.body.classList.remove('overflow-hidden-tablet', 'overflow-hidden-desktop', 'overflow-hidden-mobile');
      }
      if (summary) summary.setAttribute('aria-expanded', 'false');
    });
  };

  // A trigger inside a closed menu cannot take focus; the caller then tries the next target.
  const focusBack = (el) => {
    if (!el || !el.isConnected || typeof el.focus !== 'function') return false;
    el.focus({ preventScroll: true });
    return document.activeElement === el;
  };

  const open = (opener, options = {}) => {
    if (!getUi()) return false;
    if (typeof options.query === 'string') ui.input.value = options.query;
    if (state.open) {
      if (typeof options.query === 'string') render();
      if (options.focus !== false) ui.input.focus({ preventScroll: true });
      return true;
    }
    closeHeaderDrawer();
    state.opener = opener || (document.activeElement !== document.body ? document.activeElement : null);
    state.open = true;
    ui.root.hidden = false;
    state.prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.classList.add('pm-search-open');
    showFind(false);
    if (!ui.input.value && state.query) ui.input.value = state.query;
    // Focus in the same tap, so the phone keyboard comes up (iOS ignores focus() after a delay).
    if (options.focus !== false) focusInput();
    // A failed index is tried again on every open; reset first, so a kept query shows the loading line
    // instead of the failure state while it loads.
    if (failed) failed = false;
    prefetch();
    render();
    if (options.fromHistory) {
      state.pushed = true;
    } else if (!designMode()) {
      try {
        window.history.pushState({ pmSearch: true }, '');
        state.pushed = true;
      } catch (e) {
        state.pushed = false;
      }
    }
    window.requestAnimationFrame(() => {
      if (state.open && ui) ui.root.classList.add('is-visible');
    });
    // On the document, not the overlay: Esc and the Tab trap also work when focus fell onto the page (a click on
    // plain text in the modal leaves it on <body>).
    document.addEventListener('keydown', onDocKeydown, true);
    document.dispatchEvent(new CustomEvent('pm:search:open'));
    return true;
  };

  const close = (options = {}) => {
    if (!state.open) return;
    state.open = false;
    document.removeEventListener('keydown', onDocKeydown, true);
    if (ui) {
      ui.root.classList.remove('is-visible');
      ui.root.hidden = true;
      showFind(false);
    }
    document.body.style.overflow = state.prevOverflow;
    document.documentElement.classList.remove('pm-search-open');

    const entry = window.history.state;
    const onOurEntry = !!(entry && entry.pmSearch);
    if (!options.fromHistory && state.pushed && onOurEntry) {
      if (state.restored) {
        // The page was reloaded on our entry, so the entry below belongs to an older document and going
        // back would reload the page: mark this entry as "closed" instead.
        // shortcut: closing from step B after such a reload leaves our base entry under it (one extra back
        // press reopens the search); fine while reloads inside the overlay are rare.
        try {
          window.history.replaceState(null, '');
        } catch (e) {}
      } else {
        // From step B: off its entry and ours in one traversal (one popstate to skip).
        state.skipPop += 1;
        window.history.go(state.cmpPushed && entry.cmp ? -2 : -1);
      }
    }
    state.pushed = false;
    state.cmpPushed = false;
    state.restored = false;

    if (!options.keepFocus) {
      const opener = state.opener;
      if (!focusBack(opener)) {
        // Opened from the phone menu, which is closed now: back to the menu button.
        const drawer = opener && opener.closest && opener.closest('header-drawer, menu-drawer');
        focusBack(drawer && drawer.querySelector('summary'));
      }
    }
    state.opener = null;
    document.dispatchEvent(new CustomEvent('pm:search:close'));
  };

  // ---------- events inside the overlay ----------
  const focusables = (root) =>
    [...root.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), [tabindex]')].filter(
      (el) => el.tabIndex > -1 && el.getClientRects().length > 0
    );

  const onInputKeydown = (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const count = state.hits.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!count) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      let next = state.active + step;
      if (next >= count) next = 0;
      if (next < 0) next = count - 1;
      setActive(next, true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (state.hits[state.active]) pick(state.active);
      else if (ui.input.value.trim()) go(viewAllUrl(ui.input.value.trim()));
    }
  };

  // Capture phase on the document while the overlay is open (added in open(), removed in close()).
  function onDocKeydown(event) {
    if (!state.open || !ui) return;
    if (event.key === 'Escape' || event.key === 'Esc') {
      if (event.isComposing) return;
      // Also stops type="search" from clearing the field: the query is kept for the next open.
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Tab') {
      const list = focusables(ui.root);
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      const current = document.activeElement;
      // The modal itself (tabindex -1, focused by a click on its blank space) has nothing before it in the dialog.
      const outside = !ui.root.contains(current);
      if (event.shiftKey && (current === first || outside || current === ui.modal)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (current === last || outside)) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  // A press that started in the modal and ended on the backdrop clicks on their common ancestor, not the backdrop,
  // so only a real backdrop click closes.
  const onRootClick = (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    if (target.closest('[data-pm-search-close]')) {
      event.preventDefault();
      close();
      return;
    }
    if (target.closest('[data-pm-search-clear]')) {
      event.preventDefault();
      ui.input.value = '';
      render();
      ui.input.focus({ preventScroll: true });
      return;
    }
    // A scent family / note pill, also the "explore by note" pills in step B: back to step A with that word typed.
    const term = target.closest('[data-pm-search-term]');
    if (term) {
      event.preventDefault();
      if (state.step === 'compare') popCompareEntry();
      showFind(false);
      ui.input.value = term.dataset.pmSearchTerm || term.textContent.trim();
      render();
      focusInput();
      return;
    }
    const option = target.closest('.pm-search__opt');
    if (option && ui.list.contains(option)) {
      event.preventDefault();
      pick(Number(option.dataset.index));
      return;
    }
    // A click on the field around the input puts the caret in it.
    if (target.closest('.pm-search__field') && target !== ui.input) ui.input.focus({ preventScroll: true });
  };

  function bind(refs) {
    if (refs.root.dataset.pmSearchReady) return;
    refs.root.dataset.pmSearchReady = '1';
    refs.input.addEventListener('input', render);
    refs.input.addEventListener('keydown', onInputKeydown);
    refs.root.addEventListener('click', onRootClick);
    // pm-compare.js "Sök igen": back to step A (and off step B's history entry), query kept, caret in the field.
    refs.root.addEventListener('pm:compare:back', () => {
      popCompareEntry();
      showFind(true);
      render();
    });
    // A press on a row keeps the focus (and the phone keyboard) in the field.
    refs.list.addEventListener('mousedown', (event) => event.preventDefault());
  }

  // ---------- page-level listeners ----------
  document.addEventListener(
    'click',
    (event) => {
      const target = event.target;
      const trigger = target && target.closest && target.closest('[data-pm-search-open]');
      if (!trigger) return;
      // Modified clicks open /search in a new tab, as the link says.
      if (event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (!getUi()) return;
      event.preventDefault();
      // Dawn's details-modal closes on any body click; the overlay is not one of them.
      event.stopPropagation();
      const query = trigger.hasAttribute('data-pm-search-query') ? trigger.getAttribute('data-pm-search-query') : undefined;
      open(trigger, { query });
    },
    true
  );

  // A field that only opens the search (the FUEL_06 finder band, readonly): Enter, Space or a typed character opens
  // it from the keyboard too, and the character becomes the start of the query.
  document.addEventListener(
    'keydown',
    (event) => {
      const target = event.target;
      if (!target || target.tagName !== 'INPUT' || !target.hasAttribute('data-pm-search-open')) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      const typed = event.key && event.key.length === 1 && event.key !== ' ' ? event.key : '';
      if (!typed && event.key !== 'Enter' && event.key !== ' ') return;
      if (!getUi()) return;
      event.preventDefault();
      event.stopPropagation();
      open(target, typed ? { query: typed } : {});
    },
    true
  );

  // Start loading the index as soon as a shopper is about to open the search.
  const onIntent = (event) => {
    if (items || loading) return;
    const target = event.target;
    if (target && target.closest && target.closest('[data-pm-search-open]')) prefetch();
  };
  document.addEventListener('pointerenter', onIntent, { capture: true, passive: true });
  document.addEventListener('touchstart', onIntent, { capture: true, passive: true });
  document.addEventListener('focusin', onIntent, true);

  // Focus that lands outside the open overlay comes back: to the field in step A, to the comparison in step B
  // (the field is hidden there).
  document.addEventListener('focusin', (event) => {
    if (!state.open || !ui || designMode()) return;
    if (!(event.target instanceof Node) || ui.root.contains(event.target)) return;
    const target = state.step === 'compare' && ui.compare ? ui.compare : ui.input;
    target.focus({ preventScroll: true });
  });

  // Steps onto or off our own entry only open or close the overlay; other popstate listeners (Dawn's
  // facets.js on collections, loaded after this file) must not see them.
  window.addEventListener('popstate', (event) => {
    if (state.skipPop > 0) {
      state.skipPop -= 1;
      event.stopImmediatePropagation();
      return;
    }
    const entry = event.state;
    if (entry && entry.pmSearch) {
      if (!state.open) open(null, { fromHistory: true, focus: false });
      if (state.open && entry.cmp) {
        // Forward onto step B's entry: show that perfume again.
        state.cmpPushed = true;
        if (state.step !== 'compare' && state.cmpPerfume && items) showCompare(state.cmpPerfume, true);
      } else if (state.open) {
        // Back from step B onto our base entry: step A, the overlay stays open.
        state.cmpPushed = false;
        if (state.step === 'compare') {
          showFind(true);
          render();
        }
      }
      event.stopImmediatePropagation();
    } else if (state.open) {
      close({ fromHistory: true });
      event.stopImmediatePropagation();
    }
  });

  // The matcher and the Fragrantica engine can arrive after this file.
  document.addEventListener('pm:search-core:ready', () => {
    if (state.open && ui && ui.input.value.trim()) render();
  });
  document.addEventListener('pm:frag:ready', () => {
    if (state.open && ui && ui.input.value.trim()) render();
  });

  // Something was added to the cart from the overlay (step B, pm-compare.js, or pmFrag): the cart drawer opens under
  // it, so the overlay closes (back to step A). Focus stays in the drawer; when the drawer closes it goes back to
  // what opened the overlay (the add button gg-core recorded is hidden by then).
  const closeForCart = () => {
    if (!state.open) return;
    const opener = state.opener;
    const drawer = document.querySelector('cart-drawer');
    close({ keepFocus: true });
    if (drawer && opener && opener.isConnected && typeof drawer.setActiveElement === 'function') drawer.setActiveElement(opener);
  };
  document.addEventListener('pm:frag:added', closeForCart);

  // ---------- theme editor ----------
  const holdsOverlay = (node) => !!(node && node.querySelector && node.querySelector('[data-pm-search]'));

  document.addEventListener('shopify:section:unload', (event) => {
    if (!holdsOverlay(event.target)) return;
    if (state.open) close({ fromHistory: true, keepFocus: true });
    ui = null;
  });

  document.addEventListener('shopify:section:load', (event) => {
    if (!holdsOverlay(event.target)) return;
    const wasOpen = state.open;
    if (wasOpen) {
      state.open = false;
      document.body.style.overflow = state.prevOverflow;
      document.documentElement.classList.remove('pm-search-open');
    }
    ui = null;
    if (!getUi()) return;
    if (state.query) ui.input.value = state.query;
    // No focus: the merchant is typing in the editor's sidebar.
    if (wasOpen) open(null, { fromHistory: true, focus: false });
  });

  document.addEventListener('shopify:section:select', (event) => {
    if (holdsOverlay(event.target)) open(null, { focus: false });
  });

  document.addEventListener('shopify:section:deselect', (event) => {
    if (holdsOverlay(event.target)) close({ fromHistory: true, keepFocus: true });
  });

  document.addEventListener('shopify:block:select', (event) => {
    const block = event.target;
    if (!block || !block.closest || !block.closest('[data-pm-search]')) return;
    if (state.open && ui && ui.input.value) {
      // Show the "before typing" screen, where the blocks are.
      ui.input.value = '';
      render();
    }
    open(null, { focus: false });
    if (block.scrollIntoView) block.scrollIntoView({ block: 'nearest' });
  });

  // ---------- start ----------
  const start = () => {
    if (!getUi()) return;
    // The page was reloaded (or restored without bfcache) on our history entry: show the overlay again
    // with the last query, so the next back press closes it as expected.
    const entry = window.history.state;
    if (entry && entry.pmSearch && !designMode() && !state.open) {
      // Reloaded on step B's entry: the page shows step A, so the entry becomes our base entry.
      if (entry.cmp) {
        try {
          window.history.replaceState({ pmSearch: true }, '');
        } catch (e) {}
      }
      state.query = store('get', QUERY_KEY) || '';
      if (open(null, { fromHistory: true, focus: false })) state.restored = true;
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  window.pmSearch = {
    open: (opener, query) => open(opener || null, { query }),
    close: () => close(),
    loadIndex,
    rank,
  };

  // A field tapped before this script loaded (caught by the inline script in sections/pm-search-overlay.liquid).
  const pending = window.pmSearchPending;
  if (pending) {
    window.pmSearchPending = null;
    open(pending.isConnected ? pending : null, {});
  }
})();
