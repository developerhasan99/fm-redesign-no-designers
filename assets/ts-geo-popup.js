/* ts-geo-popup.js: location popup, part 2. Loaded by snippets/ts-geo-gate.liquid, which has the rules for who is asked
   and the memory (window.tsGeo). Native <dialog>, cookie banner first, waits for a calm
   second, focus goes back where it was.

   Switching posts the form the header country selector posts, with the language too: the country alone can land on the
   Swedish text of that store (/sv-dk). return_to comes from the address bar, so every parameter (UTMs, gclid, fbclid)
   stays byte for byte; only our own switches, ?country= and price filters in the old currency are dropped. */
(function () {
  var geo = window.tsGeo;
  if (!geo || geo.started || typeof HTMLDialogElement !== 'function' || !HTMLDialogElement.prototype.showModal) return;
  geo.started = true;

  var html = document.documentElement;
  var STORES = {
    SE: { lang: 'sv', currency: 'SEK' },
    DK: { lang: 'da', currency: 'DKK' },
    FI: { lang: 'fi', currency: 'EUR' }
  };
  // Whole sentences per language, so no country name is ever put into a sentence it does not fit (Finnish inflects it).
  // Visitors from SE / DK / FI read their own language, everybody else English.
  var TEXT = {
    sv: {
      from: 'Vi ser att du besöker oss från Sverige',
      line: 'Handla i din lokala valuta SEK kr och på ditt språk',
      go: 'Fortsätt till Sverige',
      stay: 'Stanna på den här sidan',
      other: 'Välj ett annat land',
      pick: 'Välj land',
      names: { SE: 'Sverige', DK: 'Danmark', FI: 'Finland' },
      back: 'Tillbaka',
      close: 'Stäng',
      busy: 'Ett ögonblick...'
    },
    da: {
      from: 'Vi kan se, at du besøger os fra Danmark',
      line: 'Shop i din lokale valuta DKK kr. og på dit eget sprog',
      go: 'Fortsæt til Danmark',
      stay: 'Bliv på denne side',
      langHeading: 'Siden findes også på dansk',
      langLine: 'Du ser lige nu den svenske version',
      langGo: 'Fortsæt på dansk',
      langStay: 'Bliv på svensk',
      other: 'Vælg et andet land',
      pick: 'Vælg land',
      names: { SE: 'Sverige', DK: 'Danmark', FI: 'Finland' },
      back: 'Tilbage',
      close: 'Luk',
      busy: 'Et øjeblik...'
    },
    fi: {
      from: 'Huomasimme, että selaat sivustoa Suomesta',
      line: 'Osta omassa valuutassasi EUR € ja omalla kielelläsi',
      go: 'Jatka Suomen kauppaan',
      stay: 'Pysy tällä sivustolla',
      langHeading: 'Sivu on saatavilla myös suomeksi',
      langLine: 'Selaat nyt ruotsinkielistä versiota',
      langGo: 'Jatka suomeksi',
      langStay: 'Jatka ruotsiksi',
      other: 'Valitse toinen maa',
      pick: 'Valitse maa',
      names: { SE: 'Ruotsi', DK: 'Tanska', FI: 'Suomi' },
      back: 'Takaisin',
      close: 'Sulje',
      busy: 'Hetkinen...'
    },
    en: {
      from: "We notice you're visiting from [country]",
      noName: 'Choose your store',
      line: "Choose the store you'd like to shop in",
      stay: 'Stay on current site',
      names: { SE: 'Sweden', DK: 'Denmark', FI: 'Finland' },
      close: 'Close',
      busy: 'One moment...'
    }
  };
  // English country names that need "the" inside a sentence.
  var THE = ['US', 'GB', 'NL', 'AE', 'PH', 'BS', 'MV', 'GM', 'DO', 'CF', 'KM', 'MH', 'SC', 'SB', 'CD', 'CG', 'FO', 'KY'];
  var FLAGS = {
    SE: '<path fill="#006aa7" d="M0 0h48v32H0z"/><path fill="#fecc00" d="M15 0h6v32h-6zM0 13h48v6H0z"/>',
    DK: '<path fill="#c8102e" d="M0 0h48v32H0z"/><path fill="#fff" d="M15 0h5v32h-5zM0 13.5h48v5H0z"/>',
    FI: '<path fill="#fff" d="M0 0h48v32H0z"/><path fill="#003580" d="M13 0h8v32h-8zM0 12h48v8H0z"/>'
  };

  function log() {
    if (geo.test) console.info.apply(console, ['[location popup]'].concat([].slice.call(arguments)));
  }
  function track(action, country) {
    try {
      window.Shopify.analytics.publish('ts_location_popup', {
        action: action,
        detected: country || null,
        page: geo.page.lang + '-' + geo.page.country.toLowerCase(),
        test: !!geo.test
      });
    } catch (e) {}
  }
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  function button(className, text, onClick) {
    var node = el('button', className, text);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }
  function flag(country) {
    if (FLAGS[country]) {
      var holder = el('div');
      holder.innerHTML = '<svg class="ts-geo__flag" viewBox="0 0 48 32" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">' + FLAGS[country] + '</svg>';
      return holder.firstChild;
    }
    var image = el('img', 'ts-geo__flag');
    image.alt = '';
    image.width = 48;
    image.height = 32;
    image.addEventListener('error', function () { image.remove(); });
    image.src = 'https://cdn.shopify.com/static/images/flags/' + country.toLowerCase() + '.svg';
    return image;
  }
  function countryName(country) {
    try {
      var name = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' }).of(country);
      return name ? (THE.indexOf(country) > -1 ? 'the ' : '') + name : '';
    } catch (e) {
      return '';
    }
  }

  // Edits the raw query string, so every other parameter stays byte for byte (URLSearchParams would re-encode it).
  function keptSearch() {
    var kept = location.search.replace(/^\?/, '').split('&').filter(function (part) {
      var name = part.split('=')[0];
      try { name = decodeURIComponent(name); } catch (e) {}
      return part && !/^(country|geo|geo_test|filter\.v\.price\..*)$/i.test(name);
    });
    return kept.length ? '?' + kept.join('&') : '';
  }
  function switchTo(country) {
    var search = keptSearch();
    // With no query in return_to Shopify takes the query from the Referer (this address bar), so clean that too; with no
    // Referer at all a return_to without '?' is a 404, so the '?' stays.
    if (search !== location.search) {
      try { history.replaceState(history.state, '', location.pathname + search + location.hash); } catch (e) {}
    }
    var form = el('form');
    form.method = 'post';
    form.action = ((window.Shopify && Shopify.routes && Shopify.routes.root) || '/') + 'localization';
    form.hidden = true;
    form.setAttribute('data-ts-geo', '');
    var fields = {
      form_type: 'localization',
      utf8: '✓',
      _method: 'put',
      country_code: country,
      language_code: STORES[country].lang,
      return_to: location.pathname + (search || '?')
    };
    Object.keys(fields).forEach(function (name) {
      var input = el('input');
      input.type = 'hidden';
      input.name = name;
      input.value = fields[name];
      form.appendChild(input);
    });
    document.body.appendChild(form);
    form.submit();
  }

  function show(country, kind) {
    var text = TEXT[STORES[country] ? STORES[country].lang : 'en'];
    var before = document.activeElement;
    // Taps already on their way when the box appears (sticky add to cart, cookie banner) don't count.
    var armedAt = performance.now() + 600;
    var done = false;
    var pressedOnBackdrop = false;

    var dialog = el('dialog', 'ts-geo');
    dialog.lang = STORES[country] ? STORES[country].lang : 'en';
    dialog.tabIndex = -1;
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'ts-geo-heading');
    dialog.setAttribute('data-wg-notranslate', '');

    function cleanUp() {
      done = true;
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', onPageShow);
      html.classList.remove('ts-geo-open');
      // A newsletter popup may have fired meanwhile: give the visitor a breather first.
      html.classList.add('ts-geo-cooldown');
      setTimeout(function () { html.classList.remove('ts-geo-cooldown'); }, 8000);
      if (dialog.open) dialog.close();
      dialog.remove();
      if (before && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
    }
    function onStorage(event) {
      if (event.key === 'ts_geo' && !done) cleanUp();
    }
    // Back after a switch can restore this page from the back/forward cache with the box still busy.
    function onPageShow(event) {
      if (event.persisted) cleanUp();
    }
    function record(status, about) {
      geo.save(status, about);
      track(status, about);
      log(status, about);
    }
    function ready() {
      return !done && performance.now() >= armedAt;
    }
    function closeWith(status, about) {
      if (!ready()) return;
      record(status, about || country);
      cleanUp();
    }
    function go(status, target, pressed) {
      if (!ready()) return;
      done = true;
      record(status, target);
      dialog.querySelectorAll('button').forEach(function (node) { node.setAttribute('aria-disabled', 'true'); });
      pressed.textContent = text.busy;
      dialog.querySelector('[role="status"]').textContent = text.busy;
      switchTo(target);
      // The switch was stopped (browser Stop, aborted request): don't leave a box nobody can close.
      setTimeout(function () { if (dialog.isConnected) cleanUp(); }, 10000);
    }

    function storeRows() {
      return Object.keys(STORES).map(function (code) {
        var row = button('ts-geo__btn ts-geo__store', '', function () {
          if (geo.page.country === code && geo.page.lang === STORES[code].lang) closeWith('manual', code);
          else go('manual', code, row);
        });
        row.appendChild(flag(code));
        row.appendChild(el('span', '', text.names[code]));
        row.appendChild(el('span', 'ts-geo__cur', STORES[code].currency));
        return row;
      });
    }
    function draw(view) {
      var panel = el('div', 'ts-geo__panel');
      var actions = el('div', 'ts-geo__actions');
      var name = countryName(country);
      var heading;
      var line = '';
      if (view === 'pick') {
        heading = text.pick;
        storeRows().forEach(function (row) { actions.appendChild(row); });
        actions.appendChild(button('ts-geo__btn', text.back, function () { draw(kind); }));
      } else {
        panel.appendChild(flag(country));
        if (view === 'list') {
          heading = name ? text.from.replace('[country]', function () { return name; }) : text.noName;
          line = text.line;
          storeRows().forEach(function (row) { actions.appendChild(row); });
        } else {
          heading = view === 'lang' ? text.langHeading : text.from;
          line = view === 'lang' ? text.langLine : text.line;
          var main = button('ts-geo__btn ts-geo__btn--go', view === 'lang' ? text.langGo : text.go, function () { go('go', country, main); });
          actions.appendChild(main);
        }
        actions.appendChild(button('ts-geo__btn', view === 'lang' ? text.langStay : text.stay, function () { closeWith('stay'); }));
      }
      var title = el('h2', 'ts-geo__heading', heading);
      title.id = 'ts-geo-heading';
      title.tabIndex = -1;
      panel.appendChild(title);
      if (line) panel.appendChild(el('p', 'ts-geo__line', line));
      panel.appendChild(actions);
      if (view === 'store' || view === 'lang') {
        panel.appendChild(button('ts-geo__link', text.other, function () { if (!done) draw('pick'); }));
      }
      var close = button('ts-geo__close', '', function () { closeWith('close'); });
      close.setAttribute('aria-label', text.close);
      close.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M2 2l12 12M14 2L2 14"/></svg>';
      panel.appendChild(close);
      var status = el('p', 'visually-hidden');
      status.setAttribute('role', 'status');
      panel.appendChild(status);
      dialog.replaceChildren(panel);
      if (dialog.open) title.focus({ preventScroll: true });
    }

    draw(kind);
    // Esc, and the back gesture on Android.
    dialog.addEventListener('cancel', function (event) {
      event.preventDefault();
      closeWith('close');
    });
    // Chrome closes the dialog on a second Esc even when cancel is prevented.
    dialog.addEventListener('close', function () {
      if (done) return;
      record('close', country);
      cleanUp();
    });
    // Backdrop: the click must also have started there, so selecting text and releasing outside is not an answer.
    dialog.addEventListener('pointerdown', function (event) { pressedOnBackdrop = event.target === dialog; });
    dialog.addEventListener('click', function (event) {
      if (event.target === dialog && pressedOnBackdrop) closeWith('close');
      pressedOnBackdrop = false;
    });
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', onPageShow);

    document.body.appendChild(dialog);
    html.classList.add('ts-geo-open');
    dialog.showModal();
    dialog.focus({ preventScroll: true });
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { dialog.classList.add('is-visible'); });
    });
    track('shown', country);
    log('shown', kind, country);
  }

  function isShown(node) {
    return !!node && node.offsetHeight > 0 && getComputedStyle(node).visibility !== 'hidden';
  }
  function bannerShowing() {
    return isShown(document.getElementById('shopify-pc__banner')) || isShown(document.getElementById('shopify-pc__prefs'));
  }
  // Shopify says the banner is due but its script hasn't put it on screen yet (slow connection).
  function bannerDue() {
    try {
      return !!window.Shopify.customerPrivacy.shouldShowBanner();
    } catch (e) {
      return false;
    }
  }
  // The visitor is busy: ask on the next page. Every theme drawer and bundle builder locks the page or is listed here.
  // A newsletter form (Wiz, Klaviyo) only counts once the visitor is typing in it.
  function pageBusy() {
    return !!document.querySelector(
      'cart-drawer.active, localization-form [aria-expanded="true"], #Details-menu-drawer-container[open], details-modal details[open], dialog[open], #PmSearch:not([hidden]), body.overflow-hidden, body[style*="overflow: hidden"], html.pm-search-open, html.fmx-fc-lock, html.mgx-fc-lock, html.sq-scroll-lock, form[data-ts-geo]'
    ) || !!(document.activeElement && document.activeElement.closest('#myModal, form.klaviyo-form'));
  }

  function schedule(country, kind) {
    var stored = function () { try { return localStorage.getItem('ts_geo'); } catch (e) { return null; } };
    var atStart = stored();
    var lastInput = 0;
    ['pointerdown', 'touchstart', 'keydown', 'wheel', 'scroll'].forEach(function (type) {
      window.addEventListener(type, function () { lastInput = performance.now(); }, { capture: true, passive: true });
    });
    var attempt = function (startedAt) {
      if (stored() !== atStart) return log('answered in another tab');
      if (pageBusy()) return log('page busy, asking on the next page');
      if (bannerShowing()) {
        log('cookie banner first');
        document.addEventListener('visitorConsentCollected', function () {
          setTimeout(function () { attempt(performance.now()); }, 800);
        }, { once: true });
        return;
      }
      if (bannerDue() && performance.now() - startedAt < 5000) {
        setTimeout(function () { attempt(startedAt); }, 250);
        return;
      }
      // Wait for a calm second, so a tap meant for the page doesn't land on the box.
      if (performance.now() - lastInput < 1000) {
        if (performance.now() - startedAt > 10000) return log('visitor kept interacting, asking on the next page');
        setTimeout(function () { attempt(startedAt); }, 250);
        return;
      }
      show(country, kind);
    };
    var start = function () {
      if (document.visibilityState === 'hidden') {
        document.addEventListener('visibilitychange', start, { once: true });
        return;
      }
      setTimeout(function () { attempt(performance.now()); }, geo.delay);
    };
    var css = el('link');
    css.rel = 'stylesheet';
    css.href = geo.css;
    css.addEventListener('load', start);
    document.head.appendChild(css);
  }

  function decide(country) {
    if (!country) return log('location unknown');
    var kind = geo.ask(country);
    if (!kind || geo.answered(country)) return log('nothing to ask', country);
    schedule(country, kind);
  }

  if (geo.seen) return decide(geo.seen);
  // No country in the page's headers (never on the Swedish store, the gate stops there): ask Shopify.
  var root = (window.Shopify && Shopify.routes && Shopify.routes.root) || '/';
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, 4000);
  fetch(root + 'browsing_context_suggestions.json?country%5Benabled%5D=true', {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    signal: controller.signal
  })
    .then(function (response) { return response.ok ? response.json() : null; })
    .then(function (data) {
      var found = data && data.detected_values && data.detected_values.country;
      var code = String((found && found.handle) || '').toUpperCase();
      return /^[A-Z]{2}$/.test(code) && code !== 'XX' ? code : '';
    })
    .catch(function () { return ''; })
    .then(function (code) {
      clearTimeout(timer);
      decide(code);
    });
})();
