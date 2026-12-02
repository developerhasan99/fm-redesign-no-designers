/**
 * Search step B: the price comparison (window.pmCompare). Contract: CONTRACT2.md (search = Divain price comparator).
 * Rendered into [data-pm-search-compare] by sections/pm-search-overlay.liquid + assets/pm-search.js.
 *
 * API:
 *   show(el, { ourIds, priceIds, gender, name, house, fallbacks }) -> Promise<bool>
 *     ourIds    our scents made after the picked perfume (pinned first, add to cart)
 *     priceIds  pmFrag.detect() priceIds: the picked perfume first, then its scent family
 *     gender    'man' | 'woman' | 'unisex' | ''
 *     fallbacks [{ id, title, url, image, price, available }] from the search index, one per ourIds entry: our row
 *               when the feed failed or lacks that id (no size, no add button, only "Se produkten").
 *     Resolves true when at least one row was rendered. A newer show() / clear() on the same element wins.
 *   clear(el)  empties + hides el, cancels a pending render. Sort / view stay for the page's lifetime.
 *
 * Data: window.pmFrag.loadFeed() (price feed + shop offers). Shop rows only where pmFrag shows its price list
 * (pmFrag.priceAllowed: SEK + Swedish page); otherwise our rows + fine print only.
 * Events: 'pm:compare:back' (bubbles) on el from "Sök igen"; 'pm:frag:added' (detail { id }) on document after an
 * add to cart, like pmFrag's size buttons (pm-search.js closes the panel so the cart drawer shows).
 * Texts: #PmSearch [data-pm-search-text="<key>"] (Weglot-translated page text), Swedish fallbacks below.
 * Safe to load twice.
 */
(() => {
  if (window.pmCompare) return;

  const FALLBACK = {
    shop: 'TryScent',
    cmpTitle: 'Prisjämförelse',
    cmpBack: 'Sök igen',
    cmpNotes: 'Din sökning har översatts till doftnoter:',
    cmpReco: 'Vi rekommenderar prisalternativ inom samma doftuniversum.',
    sortLabel: 'Sortera:',
    sortCheap: 'Billigast',
    sortDear: 'Dyrast',
    sortMl: 'kr/ml',
    viewList: 'Lista',
    viewGrid: 'Rutnät',
    ours: 'Sponsrad länk',
    oursName: 'MagyX {number}',
    per100: 'kr/100ml',
    add: 'Lägg i varukorgen',
    added: 'Tillagd i varukorgen',
    soldOut: 'Slutsåld',
    viewProduct: 'Se produkten',
    go: 'Se hos {shop}',
    lastPrice: 'Senaste pris: {date}',
    fine:
      'Priserna är hämtade från respektive butiks webbplats det datum som visas. Endast vägledande: kontrollera slutpriset i butiken innan du köper.',
    notesLabel: 'Utforska alternativ efter doftnot',
    loading: 'Laddar…',
    man: 'Herr',
    woman: 'Dam',
    unisex: 'Unisex',
  };
  const SORTS = ['cheap', 'dear', 'ml'];
  const VIEWS = ['list', 'grid'];
  const SHOP_ROWS_MAX = 10;
  // Sort + view survive "Sök igen" (clear + a new show) while the page lives.
  const prefs = { sort: 'cheap', view: 'list' };

  const texts = () => {
    const found = {};
    const root = document.getElementById('PmSearch') || document;
    root.querySelectorAll('[data-pm-search-text]').forEach((node) => {
      const value = node.textContent.trim();
      if (value) found[node.getAttribute('data-pm-search-text')] = value;
    });
    return { ...FALLBACK, ...found };
  };
  const fill = (template, values) =>
    String(template == null ? '' : template).replace(/\{(\w+)\}/g, (match, key) => (key in values ? String(values[key]) : match));
  const escapeHtml = (value) =>
    String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

  // ---------- pmFrag (assets/pm-frag.js) ----------
  const fragReady = () => {
    if (window.pmFrag) return Promise.resolve(window.pmFrag);
    return new Promise((resolve) => {
      const done = () => resolve(window.pmFrag || null);
      document.addEventListener('pm:frag:ready', done, { once: true });
      setTimeout(done, 4000);
    });
  };

  // Same formats as pm-frag.js's price list: "1 299,00 kr", per ml "17,32 kr/ml".
  let sekFormat = null;
  try {
    sekFormat = new Intl.NumberFormat('sv-SE', { style: 'currency', currency: 'SEK' });
  } catch (e) {}
  const sek = (amount) => (sekFormat ? sekFormat.format(amount) : `${Number(amount).toFixed(2).replace('.', ',')} kr`);
  // Price per 100 ml, number only ("429,98"); the unit ("kr/100ml") is page text.
  let unitFormat = null;
  try {
    unitFormat = new Intl.NumberFormat('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  } catch (e) {}
  const per100 = (amountPerMl, text) => {
    const value = Number(amountPerMl) * 100;
    if (!(value > 0)) return '';
    return `${unitFormat ? unitFormat.format(value) : value.toFixed(2).replace('.', ',')} ${text.per100}`;
  };
  // "15 nov. 14:03"
  let dateFormat = null;
  try {
    dateFormat = new Intl.DateTimeFormat('sv-SE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  } catch (e) {}
  const dateText = (iso) => {
    const date = new Date(iso);
    if (!iso || Number.isNaN(date.getTime())) return '';
    return dateFormat ? dateFormat.format(date) : String(iso).slice(0, 16).replace('T', ' ');
  };

  // Shop offers, filtered exactly like pm-frag.js offersOf().
  const perMl = (offer) => (offer.ml > 0 ? offer.p / offer.ml : 0);
  const validOffer = (offer) =>
    offer && Number(offer.p) > 0 && Number(offer.ml) > 0 && /^https:\/\//.test(String(offer.u || '')) && String(offer.r || '').trim();
  const offersOf = (entry) => {
    const list = entry && entry.o && entry.o.x && Array.isArray(entry.o.x.offers) ? entry.o.x.offers : [];
    return list.filter(validOffer).map((offer) => ({ ...offer, p: Number(offer.p), ml: Number(offer.ml) }));
  };
  const bestOffer = (offers, sort) => {
    const list = offers.slice();
    if (sort === 'dear') list.sort((a, b) => b.p - a.p || perMl(a) - perMl(b));
    else if (sort === 'ml') list.sort((a, b) => perMl(a) - perMl(b) || a.p - b.p);
    else list.sort((a, b) => a.p - b.p || perMl(a) - perMl(b));
    return list[0];
  };

  // Feed prices are formatted strings ("2,69 kr", "€12,99"): number for comparing only.
  const toNumber = (value) => {
    let text = String(value == null ? '' : value).replace(/[^\d,.]/g, '');
    if (text.includes(',') && text.includes('.')) {
      text = text.lastIndexOf(',') > text.lastIndexOf('.') ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
    } else {
      text = text.replace(',', '.');
    }
    const number = parseFloat(text);
    return Number.isFinite(number) ? number : 0;
  };
  // Our size to show (Divain's own row): the 50 ml variant, available one first; no 50 ml = the smallest size,
  // available ones first. Feed order is kept between equals (the first 50 ml entry is the current one).
  const pickVariant = (entry) => {
    const variants = (entry.v || [])
      .filter((v) => Array.isArray(v) && v[0] && v[1])
      .map((v) => ({ id: v[0], ml: Number(v[1]), price: v[2], perMl: v[3], available: v[4] !== false }))
      .map((v) => ({ ...v, unit: toNumber(v.perMl) || (v.ml ? toNumber(v.price) / v.ml : 0) }));
    if (!variants.length) return null;
    const fifty = variants.filter((v) => v.ml === 50);
    const pool = fifty.length ? fifty : variants;
    const live = pool.some((v) => v.available) ? pool.filter((v) => v.available) : pool;
    return live.reduce((best, v) => (v.ml < best.ml ? v : best), live[0]);
  };
  // "Ananas Rök - No. 288" -> "288" (leading zeros dropped); '' when the title has no number. Danish titles say
  // "Nr. 288", Finnish ones "Nro 288".
  const scentNumber = (title) => {
    const match = String(title || '').match(/No\.?\s*0*(\d+)/i) || String(title || '').match(/\bNro?\.?\s*0*(\d+)/i);
    return match ? match[1] : '';
  };
  const productHref = (url, variantId) => `${url}${String(url).includes('?') ? '&' : '?'}variant=${variantId}`;

  // ---------- icons ----------
  const svg = (body, size = 16) =>
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
  const ICON_BACK = svg('<path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/>');
  const ICON_INFO = svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>', 14);
  const ICON_LIST = svg('<path d="M5 7h14"/><path d="M5 12h14"/><path d="M5 17h14"/>');
  const ICON_GRID = svg('<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>');
  const ICON_BOTTLE = svg('<path d="M10 3h4v3h-4z"/><path d="M9 6h6l1 3v10a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V9z"/><path d="M8 13h8"/>', 24);

  // ---------- html ----------
  const genderHtml = (gender, text) =>
    ['man', 'woman', 'unisex'].includes(gender) && text[gender]
      ? `<span class="pm-search__gender pm-search__gender--${gender}">${escapeHtml(text[gender])}</span>`
      : '';

  // Our row, 1:1 with Divain's own row: shop, tag, "MagyX <n>", "Senaste pris: <now>", 50 ml price + per 100 ml.
  const oursRowHtml = (entry, text, frag) => {
    const variant = pickVariant(entry);
    const href = variant ? productHref(entry.u, variant.id) : entry.u;
    const add = variant
      ? `<button type="button" class="pm-cmp__btn" data-pm-cmp-add="${escapeHtml(variant.id)}" data-pm-cmp-href="${escapeHtml(href)}"${
          variant.available ? '' : ' disabled'
        }>${escapeHtml(variant.available ? text.add : text.soldOut)}</button>`
      : '';
    const number = scentNumber(entry.t);
    const name = number ? fill(text.oursName, { number }) : entry.t;
    // Swedish month names: only on Swedish pages (Weglot can't translate text built here).
    const date = dateFormat && frag.lang() === 'sv' ? dateFormat.format(new Date()) : '';
    // The feed price is in the page currency; the per 100 ml unit text says "kr", so only next to a kr price.
    const perMlExact = variant ? toNumber(variant.price) / variant.ml || variant.unit : 0;
    const unit = variant && /kr/i.test(String(variant.price)) ? per100(perMlExact, text) : '';
    return (
      `<li class="pm-cmp__row pm-cmp__row--ours" data-pm-cmp-href="${escapeHtml(href)}">` +
      `<span class="pm-cmp__media">` +
      (entry.img ? `<img src="${escapeHtml(entry.img)}" alt="" width="104" height="104" loading="lazy" decoding="async">` : ICON_BOTTLE) +
      `</span>` +
      `<span class="pm-cmp__main"><span class="pm-cmp__shop">${escapeHtml(text.shop)} <span class="pm-cmp__tag">${escapeHtml(text.ours)}</span></span>` +
      `<span class="pm-cmp__name">${escapeHtml(name)}</span>` +
      (date ? `<span class="pm-cmp__date">${escapeHtml(fill(text.lastPrice, { date }))}</span>` : '') +
      `</span>` +
      `<span class="pm-cmp__side">` +
      (variant
        ? priceHtml(variant.price, variant.ml, unit)
        : '') +
      `<span class="pm-cmp__actions">${add}<a class="pm-cmp__link" href="${escapeHtml(href)}">${escapeHtml(text.viewProduct)}</a></span>` +
      `</span></li>`
    );
  };

  // Price block: "50 ml - 214,99 kr" on one line, the per 100 ml price under it.
  const priceHtml = (price, ml, unit) =>
    `<span class="pm-cmp__price">${ml ? `<span class="pm-cmp__ml">${escapeHtml(ml)} ml - </span>` : ''}${escapeHtml(price)}</span>` +
    (unit ? `<small class="pm-cmp__size">${escapeHtml(unit)}</small>` : '');

  // Our row from the search index when the feed has no entry for it: price as given, link only.
  const safeUrl = (value) => (/^(\/(?!\/)|https:\/\/)/.test(String(value || '')) ? String(value) : '');
  const fallbackRowHtml = (fb, text) => {
    const href = safeUrl(fb.url);
    const image = /^(https:)?\/\//.test(String(fb.image || '')) ? fb.image : '';
    const number = scentNumber(fb.title);
    return (
      `<li class="pm-cmp__row pm-cmp__row--ours"${href ? ` data-pm-cmp-href="${escapeHtml(href)}"` : ''}>` +
      `<span class="pm-cmp__media${image ? '' : ' pm-cmp__media--empty'}">` +
      (image ? `<img src="${escapeHtml(image)}" alt="" width="104" height="104" loading="lazy" decoding="async">` : ICON_BOTTLE) +
      `</span>` +
      `<span class="pm-cmp__main"><span class="pm-cmp__shop">${escapeHtml(text.shop)} <span class="pm-cmp__tag">${escapeHtml(text.ours)}</span></span>` +
      `<span class="pm-cmp__name">${escapeHtml(number ? fill(text.oursName, { number }) : fb.title)}</span></span>` +
      `<span class="pm-cmp__side">` +
      (fb.price ? `<span class="pm-cmp__price">${escapeHtml(fb.price)}</span>` : '') +
      (href ? `<span class="pm-cmp__actions"><a class="pm-cmp__link" href="${escapeHtml(href)}">${escapeHtml(text.viewProduct)}</a></span>` : '') +
      `</span></li>`
    );
  };

  // "<house> · <name>" (Divain: "Creed — Aventus"; no em dashes in store copy), name alone when it already carries
  // its house: pmFrag.originalName's phrase matching decides ("Black Orchid Tom Ford", "Emporio Armani She").
  const shopName = (original, frag) => {
    const name = String((original && original.n) || '').trim();
    const house = String((original && original.b) || '').trim();
    if (!house || !name) return name || house;
    return frag.originalName(original) === name ? name : `${house} · ${name}`;
  };

  // Image: the blurred designer bottle of the original this offer is for. No fallback to our own bottle: next to a
  // shop's price it would read as our scent sold there.
  const httpsUrl = (value) => (/^https:\/\//.test(String(value || '')) ? String(value) : '');
  const shopRowHtml = (row, offer, text, frag) => {
    const image = httpsUrl(row.entry.di);
    const date = dateText(offer.at);
    const pml = perMl(offer);
    const unit = per100(pml, text);
    return (
      `<li class="pm-cmp__row${row.pinned ? ' pm-cmp__row--searched' : ''}">` +
      `<span class="pm-cmp__media${image ? '' : ' pm-cmp__media--empty'}">` +
      (image ? `<img src="${escapeHtml(image)}" alt="" width="104" height="104" loading="lazy" decoding="async">` : ICON_BOTTLE) +
      `</span>` +
      `<span class="pm-cmp__main"><span class="pm-cmp__shop">${escapeHtml(offer.r)}</span>` +
      `<span class="pm-cmp__name">${escapeHtml(shopName(row.entry.o, frag))}</span>` +
      (date ? `<span class="pm-cmp__date">${escapeHtml(fill(text.lastPrice, { date }))}</span>` : '') +
      `</span>` +
      `<span class="pm-cmp__side">${priceHtml(sek(offer.p), offer.ml, unit)}` +
      `<a class="pm-cmp__btn" href="${escapeHtml(offer.u)}" target="_blank" rel="noopener nofollow">${escapeHtml(fill(text.go, { shop: offer.r }))}</a>` +
      `</span></li>`
    );
  };

  // Our rows, then the searched perfume's shop row, then the family sorted by the current sort, capped after sorting.
  const listHtml = (state) => {
    const { text, frag } = state;
    const sort = prefs.sort;
    const ours = state.ours.map((item) => (item.fallback ? fallbackRowHtml(item.fallback, text) : oursRowHtml(item, text, frag)));
    const withBest = state.shops.map((row) => ({ row, offer: bestOffer(row.offers, sort) }));
    const pinned = withBest.filter((item) => item.row.pinned);
    const rest = withBest.filter((item) => !item.row.pinned);
    rest.sort((a, b) => {
      if (sort === 'dear') return b.offer.p - a.offer.p;
      if (sort === 'ml') return perMl(a.offer) - perMl(b.offer) || a.offer.p - b.offer.p;
      return a.offer.p - b.offer.p;
    });
    const shops = pinned.concat(rest).slice(0, SHOP_ROWS_MAX);
    return ours.concat(shops.map((item) => shopRowHtml(item.row, item.offer, text, frag))).join('');
  };

  const barHtml = (state) => {
    const { text } = state;
    const { sort, view } = prefs;
    const sortButton = (key, label) =>
      `<button type="button" class="pm-cmp__sort${sort === key ? ' is-active' : ''}" data-pm-cmp-sort="${key}" aria-pressed="${sort === key}">${escapeHtml(label)}</button>`;
    const viewButton = (key, label, icon) =>
      `<button type="button" class="pm-cmp__view${view === key ? ' is-active' : ''}" data-pm-cmp-view="${key}" aria-pressed="${view === key}" aria-label="${escapeHtml(label)}">${icon}</button>`;
    return (
      `<div class="pm-cmp__bar"><span class="pm-cmp__sortlabel">${escapeHtml(text.sortLabel)}</span>` +
      sortButton('cheap', text.sortCheap) +
      sortButton('dear', text.sortDear) +
      sortButton('ml', text.sortMl) +
      `<span class="pm-cmp__views">${viewButton('list', text.viewList, ICON_LIST)}${viewButton('grid', text.viewGrid, ICON_GRID)}</span>` +
      `</div>`
    );
  };

  const notesHtml = (text) => {
    const source = document.querySelector('#PmSearch [data-pm-search-note-terms]') || document.querySelector('[data-pm-search-note-terms]');
    const buttons = source ? [...source.querySelectorAll('button')] : [];
    if (!buttons.length) return '';
    const holder = document.createElement('div');
    buttons.forEach((button) => {
      const copy = button.cloneNode(true);
      copy.removeAttribute('id');
      copy.hidden = false;
      copy.type = 'button';
      copy.classList.add('pm-cmp__note');
      holder.appendChild(copy);
    });
    return `<p class="pm-cmp__label">${escapeHtml(text.notesLabel)}</p><div class="pm-cmp__notes">${holder.innerHTML}</div>`;
  };

  const pageHtml = (state) => {
    const { text, frag, opts, gated } = state;
    const head =
      `<div class="pm-cmp__head">` +
      `<h3 class="pm-cmp__title"><span>${escapeHtml(text.cmpTitle)}</span> ${genderHtml(opts.gender, text)}</h3>` +
      `<button type="button" class="pm-cmp__back" data-pm-cmp-back>${ICON_BACK}<span>${escapeHtml(text.cmpBack)}</span></button>` +
      `</div>`;
    // Notes are Swedish store data (not translated by Weglot when inserted by script): Swedish page only.
    let info = '';
    if (gated && frag.lang() === 'sv') {
      const withNotes = state.ours.find((entry) => Array.isArray(entry.nt) && entry.nt.length);
      if (withNotes) {
        info =
          `<div class="pm-cmp__info"><p><span class="pm-cmp__i">${ICON_INFO}</span><b>${escapeHtml(text.cmpNotes)}</b> ${escapeHtml(withNotes.nt.join(', '))}</p>` +
          `<p>${escapeHtml(text.cmpReco)}</p></div>`;
      }
    }
    const shops = state.shops.length > 0;
    const fragText = shops ? frag.texts() : null;
    const compliance = fragText && fragText.priceIntro ? `<p class="pm-cmp__fine">${escapeHtml(fragText.priceIntro)}</p>` : '';
    const how =
      fragText && fragText.how && fragText.how.length
        ? `<details class="pm-cmp__how"><summary>${escapeHtml(fragText.priceHowTitle)}</summary><div>${fragText.how
            .map((line) => `<p>${escapeHtml(line)}</p>`)
            .join('')}</div></details>`
        : '';
    return (
      `<div class="pm-cmp">` +
      head +
      info +
      (shops ? barHtml(state) : '') +
      `<ul class="pm-cmp__list" data-view="${prefs.view}" data-pm-cmp-list>${listHtml(state)}</ul>` +
      (shops ? `<p class="pm-cmp__fine">${escapeHtml(text.fine)}</p>` : '') +
      compliance +
      (gated ? notesHtml(text) : '') +
      how +
      `</div>`
    );
  };

  // ---------- add to cart (same path as pm-frag.js size buttons: assets/gg-core.js GG.addItems) ----------
  let ggLoading = null;
  const loadGG = () => {
    if (window.GG && typeof window.GG.addItems === 'function') return Promise.resolve(window.GG);
    if (ggLoading) return ggLoading;
    const node = document.querySelector('[data-pm-gg-core]');
    const src = node ? node.getAttribute('data-pm-gg-core') : '';
    if (!src) return Promise.reject(new Error('no gg-core'));
    ggLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = () => (window.GG && typeof window.GG.addItems === 'function' ? resolve(window.GG) : reject(new Error('GG missing')));
      script.onerror = () => reject(new Error('gg-core failed'));
      document.head.appendChild(script);
    });
    ggLoading.catch(() => {
      ggLoading = null;
    });
    return ggLoading;
  };

  const addToCart = (button, state) => {
    if (button.disabled || button.getAttribute('aria-busy') === 'true') return;
    const id = Number(button.getAttribute('data-pm-cmp-add'));
    const href = button.getAttribute('data-pm-cmp-href') || '';
    if (!id) return;
    const label = button.textContent;
    button.setAttribute('aria-busy', 'true');
    button.classList.add('is-busy');
    loadGG()
      .then((GG) => GG.addItems([{ id, quantity: 1 }]))
      .then(() => {
        button.removeAttribute('aria-busy');
        button.classList.remove('is-busy');
        button.classList.add('is-added');
        button.textContent = (state && state.text.added) || FALLBACK.added;
        document.dispatchEvent(new CustomEvent('pm:frag:added', { detail: { id } }));
        setTimeout(() => {
          button.classList.remove('is-added');
          button.textContent = label;
        }, 2500);
      })
      .catch(() => {
        button.removeAttribute('aria-busy');
        button.classList.remove('is-busy');
        // Sold out, an app in the way, or no helper: the product page with this size chosen.
        if (href) window.location.href = href;
      });
  };

  // ---------- state + events ----------
  const states = new WeakMap();
  const bound = new WeakSet();
  let tokenSeq = 0;

  const setPressed = (el, selector, attr, value) => {
    el.querySelectorAll(selector).forEach((button) => {
      const on = button.getAttribute(attr) === value;
      button.classList.toggle('is-active', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  };

  const bind = (el) => {
    if (bound.has(el)) return;
    bound.add(el);
    el.addEventListener('click', (event) => {
      const target = event.target && event.target.closest ? event.target.closest('[data-pm-cmp-back],[data-pm-cmp-sort],[data-pm-cmp-view],[data-pm-cmp-add]') : null;
      // Our own row: a tap anywhere on it (picture, name, price) opens the product page, like "Se produkten".
      if (!target) {
        const row = event.target && event.target.closest ? event.target.closest('li[data-pm-cmp-href]') : null;
        if (row && el.contains(row) && !event.target.closest('a,button')) window.location.href = row.getAttribute('data-pm-cmp-href');
        return;
      }
      if (!el.contains(target)) return;
      const state = states.get(el);
      if (target.hasAttribute('data-pm-cmp-back')) {
        event.preventDefault();
        el.dispatchEvent(new CustomEvent('pm:compare:back', { bubbles: true }));
        return;
      }
      if (target.hasAttribute('data-pm-cmp-add')) {
        event.preventDefault();
        addToCart(target, state);
        return;
      }
      if (!state || !state.rendered) return;
      const list = el.querySelector('[data-pm-cmp-list]');
      if (target.hasAttribute('data-pm-cmp-sort')) {
        const sort = target.getAttribute('data-pm-cmp-sort');
        if (!SORTS.includes(sort)) return;
        prefs.sort = sort;
        setPressed(el, '[data-pm-cmp-sort]', 'data-pm-cmp-sort', sort);
        if (list) list.innerHTML = listHtml(state);
        return;
      }
      const view = target.getAttribute('data-pm-cmp-view');
      if (!VIEWS.includes(view)) return;
      prefs.view = view;
      setPressed(el, '[data-pm-cmp-view]', 'data-pm-cmp-view', view);
      if (list) list.setAttribute('data-view', view);
    });
  };

  const show = (el, options) => {
    if (!el) return Promise.resolve(false);
    bind(el);
    const opts = options || {};
    tokenSeq += 1;
    const token = tokenSeq;
    const state = {
      token,
      opts,
      text: texts(),
      frag: null,
      gated: false,
      ours: [],
      shops: [],
      rendered: false,
    };
    states.set(el, state);
    el.hidden = false;
    el.setAttribute('aria-busy', 'true');
    el.innerHTML = `<p class="pm-cmp__loading">${escapeHtml(state.text.loading)}</p>`;

    return fragReady()
      .then((frag) => (frag ? frag.loadFeed().then((data) => ({ frag, data })) : { frag: null, data: null }))
      .catch(() => ({ frag: window.pmFrag || null, data: null }))
      .then(({ frag, data }) => {
        if (states.get(el) !== state || state.token !== token) return false;
        const products = data && data.p ? data.p : {};
        const ourIds = (Array.isArray(opts.ourIds) ? opts.ourIds : []).map(String);
        const priceIds = (Array.isArray(opts.priceIds) ? opts.priceIds : []).map(String);
        state.frag = frag || {
          lang: () => 'sv',
          texts: () => ({}),
          originalName: (o) => String((o && o.n) || ''),
          fold: (s) => String(s || '').toLowerCase(),
        };
        const fallbacks = Array.isArray(opts.fallbacks) ? opts.fallbacks.filter((fb) => fb && typeof fb === 'object') : [];
        const fallbackOf = (id, i) => fallbacks.find((fb) => String(fb.id) === id) || (fallbacks[i] && fallbacks[i].id == null ? fallbacks[i] : null);
        state.ours = ourIds
          .map((id, i) => {
            if (ourIds.indexOf(id) !== i) return null;
            if (products[id]) return products[id];
            const fb = fallbackOf(id, i);
            return fb && fb.title ? { fallback: fb } : null;
          })
          .filter(Boolean);
        state.gated = !!(frag && data && frag.priceAllowed(data));
        if (state.gated) {
          const seen = new Set();
          priceIds.forEach((id, index) => {
            const entry = products[id];
            if (!entry || !entry.o || !entry.o.n) return;
            const key = frag.fold(frag.originalName(entry.o));
            if (seen.has(key)) return;
            const offers = offersOf(entry);
            if (!offers.length) return;
            seen.add(key);
            state.shops.push({ id, entry, offers, pinned: index === 0 });
          });
        }
        const name = [opts.house, opts.name].filter(Boolean).join(' ');
        el.innerHTML = pageHtml(state);
        el.removeAttribute('aria-busy');
        if (name) el.setAttribute('aria-label', `${state.text.cmpTitle}: ${name}`);
        state.rendered = true;
        return state.ours.length + state.shops.length > 0;
      });
  };

  const clear = (el) => {
    if (!el) return;
    tokenSeq += 1;
    states.delete(el);
    el.innerHTML = '';
    el.hidden = true;
    el.removeAttribute('aria-busy');
    el.removeAttribute('aria-label');
  };

  window.pmCompare = { show, clear };
})();
