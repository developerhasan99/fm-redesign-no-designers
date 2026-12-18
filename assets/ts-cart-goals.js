/* ts-cart-goals.js: cart goals bar on collection grids (snippets/ts-cart-goals.liquid). Display only.
   Goals = Ribbon's tiers (gifts + free shipping, cart value) for this currency, read from #ribbon-config the
   same way as the Bundle & Save builder (sections/pm-bundle-save.liquid readGoals): the old Kite note follows,
   reading it, so the settings object is the source; it is there ~1-3 s after load, so the bar retries for ~12 s.
   Fill = cart total (/cart.js total_price), refreshed on every cart update (Dawn pubsub: card add to cart, drawer). */
(function () {
  if (window.tsCartGoalsReady) return;
  window.tsCartGoalsReady = true;

  function readGoals(market) {
    // Ribbon's tiers (its app embed prints #ribbon-config on every page): amount as Ribbon counts it in the cart,
    // the tier's pinned price for this currency, else base x Shopify's rate. Gifts and free shipping only.
    // shortcut: Ribbon's login / customer-tag eligibility is not mirrored; mirror it if a tier ever uses it.
    var rb = null;
    try { rb = JSON.parse((document.getElementById('ribbon-config') || {}).textContent || 'null'); } catch (e) { rb = null; }
    var ctx = window.RibbonContext || {};
    var elig = (rb && rb.eligibility) || {};
    var codes = (elig.countries && elig.countries.codes) || [];
    var now = Date.now();
    if (!rb || rb.enabled === false || rb.progress === 'quantity' || !Array.isArray(rb.tiers)) return [];
    if ((rb.startsAt && now < Date.parse(rb.startsAt)) || (rb.endsAt && now >= Date.parse(rb.endsAt))) return [];
    if (codes.length && ctx.country && (elig.countries.mode === 'exclude') === (codes.indexOf(ctx.country) >= 0)) return [];
    var cur = ctx.currency || (window.Shopify && window.Shopify.currency && window.Shopify.currency.active);
    var rate = Number(ctx.rate) || parseFloat(window.Shopify && window.Shopify.currency && window.Shopify.currency.rate) || 1;
    var out = [];
    rb.tiers.forEach(function (t) {
      var type = t && t.reward && t.reward.type;
      if (type !== 'gift' && type !== 'free_shipping') return;
      var pin = t.thresholds && t.thresholds[cur];
      var amount = pin != null ? Number(pin) : Number(t.threshold) * rate;
      if (amount > 0) out.push({ amount: Math.round(amount * 100), ship: type === 'free_shipping' });
    });
    return out.sort(function (a, b) { return a.amount - b.amount; });
  }

  function init(root) {
    if (root.dataset.started) return;
    root.dataset.started = '1';
    var market = root.dataset.market || '';
    var goals = [];
    var total = 0;
    var fill = root.querySelector('.ts-goals__fill');
    var track = root.querySelector('.ts-goals__track');
    var labels = root.querySelector('.ts-goals__labels');
    var lines = root.querySelectorAll('[data-line]');

    // Whole currency units in the shop's own format (the server renders "0 kr" / "€0" / "0 kr." for this market)
    function money(cents) {
      var whole = Math.ceil((Number(cents) || 0) / 100);
      return (root.dataset.money || '0').replace(/\d+(?:[.,]\d+)?/, String(whole));
    }

    function clone(sel) {
      var src = root.querySelector('.ts-goals__src ' + sel);
      return src ? src.cloneNode(true) : document.createElement('span');
    }

    function build() {
      track.querySelectorAll('.ts-goals__node').forEach(function (n) { n.remove(); });
      labels.textContent = '';
      goals.forEach(function (g, i) {
        var left = ((i + 1) / goals.length) * 100 + '%';
        var kind = g.ship ? 'ship' : 'gift';

        var node = document.createElement('span');
        node.className = 'ts-goals__node';
        node.style.left = left;
        var icon = clone('[data-icon="' + kind + '"]');
        icon.removeAttribute('data-icon');
        icon.className = 'ts-goals__icon';
        node.appendChild(icon);
        track.appendChild(node);

        var label = document.createElement('div');
        label.className = 'ts-goals__label' + (i === goals.length - 1 ? ' is-last' : '');
        label.style.left = left;
        var amount = document.createElement('div');
        amount.className = 'ts-goals__amount';
        amount.textContent = money(g.amount);
        var reward = clone('[data-reward="' + kind + '"]');
        reward.removeAttribute('data-reward');
        reward.className = 'ts-goals__reward';
        label.appendChild(amount);
        label.appendChild(reward);
        labels.appendChild(label);
      });
    }

    function percent() {
      if (!goals.length || total <= 0) return 0;
      var step = 100 / goals.length;
      var prev = 0;
      for (var i = 0; i < goals.length; i++) {
        if (total < goals[i].amount) return Math.round((i * step + ((total - prev) / (goals[i].amount - prev)) * step) * 10) / 10;
        prev = goals[i].amount;
      }
      return 100;
    }

    function render() {
      var next = null;
      for (var i = 0; i < goals.length; i++) {
        if (goals[i].amount > total) { next = goals[i]; break; }
      }
      fill.style.width = percent() + '%';
      track.querySelectorAll('.ts-goals__node').forEach(function (n, i) {
        n.classList.toggle('is-reached', total >= goals[i].amount);
      });
      labels.querySelectorAll('.ts-goals__label').forEach(function (l, i) {
        l.classList.toggle('is-reached', total >= goals[i].amount);
      });
      var show = next ? (next.ship ? 'ship' : 'gift') : 'done';
      lines.forEach(function (line) { line.hidden = line.dataset.line !== show; });
      root.classList.toggle('is-done', !next);
      if (next) {
        var left = money(Math.ceil((next.amount - total) / 100) * 100);
        root.querySelectorAll('[data-left]').forEach(function (el) { el.textContent = left; });
      }
    }

    function applyCart(c) {
      total = ((c && c.total_price) || 0) - giftWrapCents(c);
      render();
    }

    function refreshCart() {
      var base = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
      fetch(base + 'cart.js', { headers: { Accept: 'application/json' } })
        .then(function (r) { return r.json(); })
        .then(applyCart)
        .catch(function () {});
    }

    function start(tries) {
      if (!root.isConnected) return;
      goals = readGoals(market);
      if (!goals.length) {
        if (tries < 24) setTimeout(function () { start(tries + 1); }, 500);
        return;
      }
      build();
      render();
      root.hidden = false;
      refreshCart();
      if (typeof subscribe === 'function' && typeof PUB_SUB_EVENTS !== 'undefined') {
        subscribe(PUB_SUB_EVENTS.cartUpdate, function (e) {
          if (!root.isConnected) return;
          // The drawer publishes the whole cart; an add publishes only the added line, so fetch the cart then.
          if (e && e.cartData && typeof e.cartData.total_price === 'number' && e.cartData.items) applyCart(e.cartData);
          else refreshCart();
        });
      }
      window.addEventListener('pageshow', function (e) { if (e.persisted) refreshCart(); });
    }

    start(0);
  }

  function startAll() { document.querySelectorAll('[data-ts-goals]').forEach(init); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startAll);
  else startAll();
  document.addEventListener('shopify:section:load', startAll);
})();
