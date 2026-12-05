/* tb-goal-line.js: goal line in the top bar (snippets/tb-goal-line.liquid). Display only: it adds no discount, no
   gift and no cart property. The discount comes from the discount codes, the gifts from the gift app (Ribbon, which
   replaced Kite; Kite still read where Ribbon is absent).

   The sentence speaks only about the discount steps (the BFCM offer: "Lägg till 1 flaska till och få 30% RABATT").
   The track carries one plain marker per discount step, no values, from the section setting ("2:25, 4:30, 6:35,
   8:40"). Markers are spaced evenly; the fill follows the bottles between them (5 bottles: halfway from the 4 to the
   6 marker) and is full at the last step; a marker turns red when the cart has its bottles. The gift app's goals
   (Kite) are not on the track: they count cart value, not bottles, so they would not line up with the steps.

   Bottles: every bottle line, any size, 1 each; lines with _bundle_items count the bottles they carry; "5X 100ml"
   boxes count 5; Kite's gift lines (_free_product) never count. First from the page (the cart lines Liquid wrote
   into the line), then /cart.js on every cart update (Dawn pubsub) and on a back/forward cache return.

   Crossing a discount step on a cart update shows "[pct] RABATT upplåst" for ~3 s, then the next step. When the
   cart drawer opens over the line (phones, and most desktops), the change waits and plays when the shopper closes
   the drawer. Tapping the line opens the cart drawer, or the cart page where there is no drawer.

   Scrolling back up shows the sticky header again but not the top bar: a copy of the line (makeStrip) hangs under
   the header while it is shown, and hides when the header hides or the page is back at the top. */
(function () {
  if (window.tbGoalReady) return;
  window.tbGoalReady = true;

  var FLASH = 3000;
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // "2:25, 4:30, 6:35, 8:40" -> [{ n: 2, pct: 25 }, ...], sorted, one per bottle count.
  function parseSteps(text) {
    var seen = {};
    return String(text || '').split(',').map(function (part) {
      var m = /^\s*(\d+)\s*:\s*(\d+(?:[.,]\d+)?)\s*%?\s*$/.exec(part);
      return m ? { n: parseInt(m[1], 10), pct: parseFloat(m[2].replace(',', '.')) } : null;
    }).filter(function (s) {
      if (!s || s.n < 1 || !(s.pct > 0) || seen[s.n]) return false;
      seen[s.n] = true;
      return true;
    }).sort(function (a, b) { return a.n - b.n; });
  }

  function bottlesIn(items) {
    var count = 0;
    (items || []).forEach(function (it) {
      var p = it.properties || {};
      var gift = p._free_product;
      if (gift !== undefined && gift !== null && gift !== '' && String(gift) !== 'false') return;
      var q = Number(it.quantity) || 0;
      if (p._bundle_items) {
        count += String(p._bundle_items).split(',').filter(function (x) { return x.trim(); }).length * q;
        return;
      }
      var text = [it.variant_title, it.product_title, it.title].join(' ');
      var box = /(\d+)\s*[x×]\s*\d+\s*ml/i.exec(text);
      if (box) count += parseInt(box[1], 10) * q;
      else if (/\d\s*ml\b/i.test(text)) count += q;
    });
    return count;
  }

  // Goal source "Kite goals": Kite's progress bar goals (cart value) for this market, read from window.gfg.settings
  // like assets/ts-cart-goals.js. Kite empties #kite-app-data after reading it, so the settings object is the source.
  function readKiteGoals(market) {
    var data = window.gfg && window.gfg.settings && window.gfg.settings.consolidatedCombinedDiscount ? window.gfg.settings : null;
    if (!data) {
      var el = document.getElementById('kite-app-data');
      try { data = el && el.textContent ? JSON.parse(el.textContent) : null; } catch (e) { data = null; }
    }
    if (!data) return [];
    var rate = parseFloat(window.Shopify && window.Shopify.currency && window.Shopify.currency.rate) || 1;
    var out = [];
    (data.consolidatedCombinedDiscount || []).forEach(function (c) {
      if (!c || c.isEnabled === false || !/^CONSOLIDATED_/.test(c.discountFunctionType || '')) return;
      ((c.segmentsData && c.segmentsData.segmentsList) || []).forEach(function (s) {
        var r = ((s.buyXRulesData && s.buyXRulesData.rulesList) || [])[0];
        if (!r || !/subtotal/i.test(r.ruleType || '')) return;
        var rv = r.ruleValue || {};
        var amount = parseFloat(rv.qualifierValue) * rate;
        (rv.marketValues || []).forEach(function (m) {
          if (m && m.handle === market && parseFloat(m.value) > 0) amount = parseFloat(m.value);
        });
        if (!(amount > 0)) return;
        out.push({ amount: Math.round(amount * 100), ship: s.goalType !== 'FREE_GIFT' });
      });
    });
    return out.sort(function (a, b) { return a.amount - b.amount; });
  }

  function cartValue(cart) {
    var wrap = typeof window.giftWrapCents === 'function' ? window.giftWrapCents(cart) : 0;
    return Math.max(0, ((cart && cart.total_price) || 0) - (wrap || 0));
  }

  // Goal source "Kite goals" on a store where the Ribbon app replaced Kite: Ribbon's tiers from #ribbon-config, read
  // with Ribbon's own rules (assets/ribbon.js of its app embed) so the line matches Ribbon's cart bar: threshold =
  // the pinned amount for this currency or base x RibbonContext.rate; progress = original line prices ("after":
  // final line prices) of every line that is not a Ribbon gift (_ribbon_gift). Not eligible (dates, login, tags,
  // countries), disabled or counting quantity: no goals. Returns { goals, value(cart) } or null when Ribbon is absent.
  function readRibbon() {
    var el = document.getElementById('ribbon-config');
    if (!el) return null;
    var c = null;
    try { c = JSON.parse(el.textContent); } catch (e) { c = null; }
    var none = { goals: [], value: cartValue };
    if (!c || c.version !== 1 || c.enabled === false || !Array.isArray(c.tiers) || c.progress === 'quantity') return none;
    var ctx = window.RibbonContext || {};
    var customer = ctx.customer || {};
    var e = c.eligibility || {};
    var now = Date.now();
    if (c.startsAt && now < Date.parse(c.startsAt)) return none;
    if (c.endsAt && now >= Date.parse(c.endsAt)) return none;
    if (e.loggedIn && !customer.loggedIn) return none;
    if (e.tags && e.tags.length) {
      var mine = (customer.tags || []).map(function (x) { return String(x).toLowerCase(); });
      if (!e.tags.some(function (x) { return mine.indexOf(String(x).toLowerCase()) >= 0; })) return none;
    }
    var codes = (e.countries && e.countries.codes) || [];
    if (codes.length && ctx.country && (e.countries.mode === 'exclude') === (codes.indexOf(ctx.country) >= 0)) return none;
    var currency = ctx.currency || (window.Shopify && window.Shopify.currency && window.Shopify.currency.active);
    var rate = Number(ctx.rate) || 1;
    var goals = c.tiers.map(function (t) {
      var pinned = t.thresholds && t.thresholds[currency];
      var major = pinned != null ? Number(pinned) : Number(t.threshold) * rate;
      return { amount: Math.round(major * 100), ship: !!(t.reward && t.reward.type === 'free_shipping') };
    }).filter(function (g) { return g.amount > 0; }).sort(function (a, b) { return a.amount - b.amount; });
    return {
      goals: goals,
      value: function (cart) {
        var sum = 0;
        ((cart && cart.items) || []).forEach(function (i) {
          if (i.properties && i.properties._ribbon_gift) return;
          sum += c.basis === 'after' && i.final_line_price != null ? i.final_line_price : i.original_line_price || 0;
        });
        return sum;
      }
    };
  }

  function init(root) {
    if (root.dataset.started) return;
    root.dataset.started = '1';

    var kite = root.dataset.source === 'kite';
    if (kite) return initKite(root);

    var text = root.querySelector('[data-tg-text]');
    var fill = root.querySelector('[data-tg-fill]');
    var marksEl = root.querySelector('[data-tg-marks]');
    // Pages Weglot translated (da / fi / no): the texts come from the "Goal line, other languages" fields, one line
    // each in the order below. Weglot does not translate what this script writes. Without all 7 lines: no line.
    var own = null;
    var lang = (document.documentElement.getAttribute('data-wg-translated') || '').slice(0, 2).toLowerCase();
    if (lang && lang !== 'sv') {
      var names = ['empty', 'step', 'unlocked', 'done', 'pct', 'one', 'many'];
      var all = {};
      try { all = JSON.parse(root.querySelector('[data-tg-i18n]').textContent); } catch (e) { all = {}; }
      var lines = String(all[lang] || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
      if (lines.length < names.length) {
        root.remove();
        return;
      }
      own = {};
      names.forEach(function (n, i) { own[n] = lines[i]; });
    }
    var src = function (attr, name) {
      if (own) return own[name] || '';
      var el = root.querySelector('.tb-goal__src [' + attr + '="' + name + '"]');
      return el ? el.textContent.trim() : '';
    };
    var steps = parseSteps(root.dataset.steps);
    var items = [];
    try { items = JSON.parse(root.querySelector('[data-tg-items]').textContent); } catch (e) { items = []; }
    var bottles = bottlesIn(items);
    var marks = [];
    var reachedSteps = null;
    var flashing = false;
    var flashTimer = 0;
    var painted = false;
    var lineKey = '';

    function pct(value) { return String(Math.round(value * 10) / 10).replace('.', ',') + '%'; }
    function bottleWord(n) { return n + ' ' + src('data-tg-word', n === 1 ? 'one' : 'many'); }
    function capital(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

    function build() {
      marks = steps.map(function (s) { return { step: s }; });
      marksEl.textContent = '';
      marks.forEach(function (m, i) {
        var el = document.createElement('span');
        el.className = 'tb-goal__mark';
        el.style.setProperty('--p', String((i + 1) / marks.length));
        m.el = el;
        marksEl.appendChild(el);
      });
    }

    function fillPercent() {
      if (!marks.length || !bottles) return 0;
      var prev = 0;
      for (var i = 0; i < marks.length; i++) {
        var at = marks[i].step.n;
        if (bottles < at) return ((i + (bottles - prev) / (at - prev)) / marks.length) * 100;
        prev = at;
      }
      return 100;
    }

    // The sentence: the next discount step, or the top discount once every step is reached.
    // { template, values } so the numbers can stand out: [pct] red and bold, [n] bold.
    function message() {
      var next = null;
      for (var i = 0; i < steps.length; i++) if (bottles < steps[i].n) { next = steps[i]; break; }
      if (!next) return { done: true, next: null, template: src('data-tg-msg', 'done'), values: { pct: pct(steps.length ? steps[steps.length - 1].pct : 0) } };
      var name = bottles === 0 ? 'empty' : 'step';
      return { done: false, next: next, template: src('data-tg-msg', name), values: { n: bottleWord(next.n - bottles), pct: pct(next.pct) } };
    }

    // Writes a template with its [n] / [pct] parts as their own elements (built as nodes, never as HTML).
    function writeLine(template, values) {
      var keyNow = template + '|' + (values.n || '') + '|' + (values.pct || '');
      if (keyNow === lineKey) return;
      lineKey = keyNow;
      text.textContent = '';
      template.split(/(\[n\]|\[pct\])/).forEach(function (part, i) {
        if (!part) return;
        var token = /^\[(n|pct)\]$/.exec(part);
        if (!token) {
          text.appendChild(document.createTextNode(i === 0 ? capital(part) : part));
          return;
        }
        var b = document.createElement('b');
        b.className = token[1] === 'pct' ? 'tb-goal__hot' : 'tb-goal__num';
        b.textContent = values[token[1]] || '';
        text.appendChild(b);
      });
    }

    // The cart drawer opens on an add. Where it covers the line (phones, and the right-hand countdown half on most
    // desktops), a change that arrives while it is open waits and plays when the shopper closes it and sees the line
    // again. Where the line stays in view beside the drawer, it updates at once and matches the cart beside it.
    var drawer = document.querySelector('cart-drawer');
    var drawerCovers = function () {
      if (!drawer || !drawer.classList.contains('active')) return false;
      var panel = drawer.querySelector('.drawer__inner') || drawer;
      var width = panel.offsetWidth;
      var a = root.querySelector('.tb-goal__icon').getBoundingClientRect();
      var b = root.querySelector('.tb-goal__body').getBoundingClientRect();
      var middle = (a.left + b.right) / 2;
      return width > 0 && middle >= document.documentElement.clientWidth - width;
    };
    var waiting = false;
    if (drawer) {
      new MutationObserver(function () {
        if (waiting && !drawerCovers()) {
          waiting = false;
          render(true);
        }
      }).observe(drawer, { attributes: true, attributeFilter: ['class'] });
    }

    function render(animate) {
      if (animate && drawerCovers()) {
        waiting = true;
        return;
      }
      // The fill sweeps in from empty on the first draw (two frames, so the transition has a start), then follows.
      var to = fillPercent();
      var width = to >= 100 ? '100%' : to <= 0 ? '0px' : 'calc(' + to / 100 + ' * (100% - 12px) + 6px)';
      if (!painted && !reduceMotion && to > 0) {
        requestAnimationFrame(function () { requestAnimationFrame(function () { fill.style.width = width; }); });
      } else {
        fill.style.width = width;
      }
      painted = true;

      var msg = message();
      root.classList.toggle('is-done', msg.done);

      // Markers: reached (red, check), the next discount step's marker pulses, a marker reached by this cart
      // update pops with a ring burst.
      marks.forEach(function (m) {
        var on = bottles >= m.step.n;
        var was = m.el.classList.contains('is-reached');
        m.el.classList.toggle('is-reached', on);
        m.el.classList.toggle('is-next', !!(msg.next && m.step === msg.next));
        if (animate && on && !was && !reduceMotion) {
          m.el.classList.remove('is-pop');
          void m.el.offsetWidth;
          m.el.classList.add('is-pop');
          setTimeout(function () { m.el.classList.remove('is-pop'); }, 800);
        }
      });

      // Discount steps reached now; a step newly crossed by this cart update is announced first.
      var now = steps.filter(function (s) { return bottles >= s.n; });
      var fresh = animate && reachedSteps ? now.filter(function (s) { return reachedSteps.indexOf(s.n) < 0; }) : [];
      reachedSteps = now.map(function (s) { return s.n; });

      if (fresh.length && !reduceMotion) {
        var top = fresh[fresh.length - 1];
        flashing = true;
        root.classList.remove('is-flash');
        void text.offsetWidth;
        root.classList.add('is-flash');
        writeLine(src('data-tg-msg', 'unlocked').replace('[rewards]', src('data-tg-label', 'pct')), { pct: pct(top.pct) });
        clearTimeout(flashTimer);
        flashTimer = setTimeout(function () {
          flashing = false;
          root.classList.remove('is-flash');
          render(false);
        }, FLASH);
        return;
      }
      if (flashing) return;
      writeLine(msg.template, msg.values);
    }

    function applyCart(cart, animate) {
      if (!cart || typeof cart.total_price !== 'number' || !cart.items) return;
      bottles = bottlesIn(cart.items);
      render(animate);
    }

    function refreshCart(animate) {
      var base = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
      fetch(base + 'cart.js', { headers: { Accept: 'application/json' } })
        .then(function (r) { return r.json(); })
        .then(function (c) { applyCart(c, animate); })
        .catch(function () {});
    }

    function openCart(event) {
      event.preventDefault();
      event.stopPropagation();
      var d = document.querySelector('cart-drawer');
      if (d && typeof d.open === 'function' && !/\/cart\/?$/.test(location.pathname)) d.open(root);
      else window.location.href = root.dataset.cartUrl || '/cart';
    }

    // The line sits inside the bar's link: a click here opens the cart and never follows that link
    // (middle click included).
    root.addEventListener('click', openCart);
    root.addEventListener('auxclick', function (event) { event.preventDefault(); event.stopPropagation(); });
    root.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') openCart(event);
    });

    build();
    render(false);
    root.classList.add('is-ready');

    if (typeof subscribe === 'function' && typeof PUB_SUB_EVENTS !== 'undefined') {
      subscribe(PUB_SUB_EVENTS.cartUpdate, function (e) {
        if (!root.isConnected) return;
        // The drawer publishes the whole cart; an add publishes only the added line, so fetch the cart then.
        if (e && e.cartData && typeof e.cartData.total_price === 'number' && e.cartData.items) applyCart(e.cartData, true);
        else refreshCart(true);
      });
    }
    window.addEventListener('pageshow', function (e) { if (e.persisted) refreshCart(false); });

    if (!root.hasAttribute('data-tg-sticky')) makeStrip(root);
  }

  // Goal source "Kite goals": markers = Kite's goals for this market (evenly spaced, like the bottle steps), fill =
  // cart value between them, sentence = the next goal's line from the page (gift / free shipping) with the amount
  // still needed, or the "done" line. Waits up to ~12 s for Kite's settings; a market without goals gets no line.
  function initKite(root) {
    var fill = root.querySelector('[data-tg-fill]');
    var marksEl = root.querySelector('[data-tg-marks]');
    var lines = root.querySelectorAll('[data-kline]');
    var market = root.dataset.market || '';
    var goals = [];
    var valueOf = cartValue;
    var marks = [];
    var total = 0;
    var painted = false;

    // Whole currency units in the shop's own format (the server renders "0 kr" / "€0" for this market)
    function money(cents) {
      var whole = Math.ceil((Number(cents) || 0) / 100);
      return (root.dataset.money || '0').replace(/\d+(?:[.,]\d+)?/, String(whole));
    }

    function build() {
      marksEl.textContent = '';
      marks = goals.map(function (g, i) {
        var el = document.createElement('span');
        el.className = 'tb-goal__mark';
        el.style.setProperty('--p', String((i + 1) / goals.length));
        marksEl.appendChild(el);
        return { goal: g, el: el };
      });
    }

    function fillPercent() {
      if (!goals.length || total <= 0) return 0;
      var prev = 0;
      for (var i = 0; i < goals.length; i++) {
        var at = goals[i].amount;
        if (total < at) return ((i + (total - prev) / (at - prev)) / goals.length) * 100;
        prev = at;
      }
      return 100;
    }

    function render(animate) {
      var to = fillPercent();
      var width = to >= 100 ? '100%' : to <= 0 ? '0px' : 'calc(' + to / 100 + ' * (100% - 12px) + 6px)';
      if (!painted && !reduceMotion && to > 0) {
        requestAnimationFrame(function () { requestAnimationFrame(function () { fill.style.width = width; }); });
      } else {
        fill.style.width = width;
      }
      painted = true;

      var next = null;
      for (var i = 0; i < goals.length; i++) if (goals[i].amount > total) { next = goals[i]; break; }
      root.classList.toggle('is-done', !next);

      marks.forEach(function (m) {
        var on = total >= m.goal.amount;
        var was = m.el.classList.contains('is-reached');
        m.el.classList.toggle('is-reached', on);
        m.el.classList.toggle('is-next', m.goal === next);
        if (animate && on && !was && !reduceMotion) {
          m.el.classList.remove('is-pop');
          void m.el.offsetWidth;
          m.el.classList.add('is-pop');
          setTimeout(function () { m.el.classList.remove('is-pop'); }, 800);
        }
      });

      var show = next ? (next.ship ? 'ship' : 'gift') : 'done';
      lines.forEach(function (line) { line.hidden = line.dataset.kline !== show; });
      if (next) {
        var left = money(Math.ceil((next.amount - total) / 100) * 100);
        root.querySelectorAll('[data-left]').forEach(function (el) { el.textContent = left; });
      }
    }

    function applyCart(cart, animate) {
      if (!cart || typeof cart.total_price !== 'number') return;
      total = valueOf(cart);
      render(animate);
    }

    function refreshCart(animate) {
      var base = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
      return fetch(base + 'cart.js', { headers: { Accept: 'application/json' } })
        .then(function (r) { return r.json(); })
        .then(function (c) { applyCart(c, animate); })
        .catch(function () {});
    }

    function openCart(event) {
      event.preventDefault();
      event.stopPropagation();
      var d = document.querySelector('cart-drawer');
      if (d && typeof d.open === 'function' && !/\/cart\/?$/.test(location.pathname)) d.open(root);
      else window.location.href = root.dataset.cartUrl || '/cart';
    }

    function start(tries) {
      if (!root.isConnected) return;
      var ribbon = readRibbon();
      if (ribbon) {
        goals = ribbon.goals;
        valueOf = ribbon.value;
        if (!goals.length) return root.remove();
      } else {
        goals = readKiteGoals(market);
      }
      if (!goals.length) {
        if (tries < 24) setTimeout(function () { start(tries + 1); }, 500);
        else root.remove();
        return;
      }
      build();
      render(false);
      refreshCart(false).then(function () { root.classList.add('is-ready'); });

      root.addEventListener('click', openCart);
      root.addEventListener('auxclick', function (event) { event.preventDefault(); event.stopPropagation(); });
      root.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') openCart(event);
      });
      if (typeof subscribe === 'function' && typeof PUB_SUB_EVENTS !== 'undefined') {
        subscribe(PUB_SUB_EVENTS.cartUpdate, function (e) {
          if (!root.isConnected) return;
          // The drawer publishes the whole cart; an add publishes only the added line, so fetch the cart then.
          if (e && e.cartData && typeof e.cartData.total_price === 'number' && e.cartData.items) applyCart(e.cartData, true);
          else refreshCart(true);
        });
      }
      window.addEventListener('pageshow', function (e) { if (e.persisted) refreshCart(false); });

      if (!root.hasAttribute('data-tg-sticky')) makeStrip(root);
    }

    start(0);
  }

  // Scrolling back up brings the header back, while the top bar stays scrolled away. A copy of the line hangs
  // under the header while it is shown again (tb-goal-line.css). It takes no room, so nothing on the page moves;
  // --tg-strip-h lets the collection filter bar sit under it.
  function makeStrip(root) {
    var header = document.querySelector('.section-header');
    if (!header || !header.querySelector('sticky-header') || header.querySelector('.tb-goal-strip')) return;
    var strip = document.createElement('div');
    strip.className = 'tb-goal-strip';
    strip.setAttribute('style', root.getAttribute('style') || '');
    var copy = root.cloneNode(true);
    copy.removeAttribute('data-started');
    copy.setAttribute('data-tg-sticky', '');
    copy.classList.remove('is-ready', 'is-flash', 'is-done');
    var copyText = copy.querySelector('[data-tg-text]');
    if (copyText) {
      copyText.textContent = '';
      copyText.removeAttribute('aria-live');
    }
    var copyFill = copy.querySelector('[data-tg-fill]');
    if (copyFill) copyFill.removeAttribute('style');
    var copyMarks = copy.querySelector('[data-tg-marks]');
    if (copyMarks) copyMarks.innerHTML = '';
    strip.appendChild(copy);
    header.appendChild(strip);

    var doc = document.documentElement;
    doc.classList.add('tg-has-strip');
    var setHeight = function () { doc.style.setProperty('--tg-strip-h', strip.offsetHeight + 'px'); };
    setHeight();
    if ('ResizeObserver' in window) new ResizeObserver(setHeight).observe(strip);
    init(copy);
  }

  function startAll() { document.querySelectorAll('[data-tb-goal]').forEach(init); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startAll);
  else startAll();
  document.addEventListener('shopify:section:load', startAll);
})();
