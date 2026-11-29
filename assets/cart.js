class CartRemoveButton extends HTMLElement {
  constructor() {
    super();

    this.addEventListener("click", (event) => {
      event.preventDefault();
      const cartItems =
        this.closest("cart-items") || this.closest("cart-drawer-items");
      cartItems.updateQuantity(this.dataset.index, 0, event, null, null, this.dataset.key);
    });
  }
}

customElements.define("cart-remove-button", CartRemoveButton);

class CartItems extends HTMLElement {
  constructor() {
    super();
    this.lineItemStatusElement =
      document.getElementById("shopping-cart-line-item-status") ||
      document.getElementById("CartDrawer-LineItemStatus");

    const debouncedOnChange = debounce((event) => {
      this.onChange(event);
    }, ON_CHANGE_DEBOUNCE_TIMER);

    this.addEventListener("change", debouncedOnChange.bind(this));
  }

  cartUpdateUnsubscriber = undefined;

  connectedCallback() {
    // snippets/kite-recheck.liquid: Kite added or removed its gift after these rows were drawn. Redraw them from
    // the real cart (never opens the drawer); waits while a change of ours is in flight.
    this.onKiteLines = debounce(() => {
      if (this.busy) return this.onKiteLines();
      if (this.isConnected) this.renderFreshSections();
      // This element was replaced by a redraw meanwhile: hand the event to the one now on the page.
      else document.querySelector(this.localName)?.onKiteLines?.();
    }, 400);
    document.addEventListener("kite:lines-changed", this.onKiteLines);
    this.cartUpdateUnsubscriber = subscribe(
      PUB_SUB_EVENTS.cartUpdate,
      (event) => {
        if (event.source === "cart-items") {
          return;
        }
        return this.onCartUpdate();
      },
    );
  }

  disconnectedCallback() {
    document.removeEventListener("kite:lines-changed", this.onKiteLines);
    if (this.cartUpdateUnsubscriber) {
      this.cartUpdateUnsubscriber();
    }
  }

  resetQuantityInput(id) {
    const input = this.querySelector(`#Quantity-${id}`);
    input.value = input.getAttribute("value");
    this.isEnterPressed = false;
  }

  setValidity(event, index, message) {
    event.target.setCustomValidity(message);
    event.target.reportValidity();
    this.resetQuantityInput(index);
    event.target.select();
  }

  validateQuantity(event) {
    const inputValue = parseInt(event.target.value);
    const index = event.target.dataset.index;
    let message = "";

    if (inputValue < event.target.dataset.min) {
      message = window.quickOrderListStrings.min_error.replace(
        "[min]",
        event.target.dataset.min,
      );
    } else if (inputValue > parseInt(event.target.max)) {
      message = window.quickOrderListStrings.max_error.replace(
        "[max]",
        event.target.max,
      );
    } else if (inputValue % parseInt(event.target.step) !== 0) {
      message = window.quickOrderListStrings.step_error.replace(
        "[step]",
        event.target.step,
      );
    }

    if (message) {
      this.setValidity(event, index, message);
    } else {
      event.target.setCustomValidity("");
      event.target.reportValidity();
      this.updateQuantity(
        index,
        inputValue,
        event,
        document.activeElement.getAttribute("name"),
        event.target.dataset.quantityVariantId,
        event.target.dataset.key,
      );
    }
  }

  onChange(event) {
    this.validateQuantity(event);
  }

  onCartUpdate() {
    if (this.tagName === "CART-DRAWER-ITEMS") {
      return fetch(`${routes.cart_url}?section_id=cart-drawer`)
        .then((response) => response.text())
        .then((responseText) => {
          const html = new DOMParser().parseFromString(
            responseText,
            "text/html",
          );
          const selectors = ["cart-drawer-items", ".cart-drawer__footer"];
          for (const selector of selectors) {
            const targetElement = document.querySelector(selector);
            const sourceElement = html.querySelector(selector);
            if (targetElement && sourceElement) {
              targetElement.replaceWith(sourceElement);
            }
          }
        })
        .catch((e) => {
          console.error(e);
        });
    } else {
      return fetch(`${routes.cart_url}?section_id=main-cart-items`)
        .then((response) => response.text())
        .then((responseText) => {
          const html = new DOMParser().parseFromString(
            responseText,
            "text/html",
          );
          const sourceQty = html.querySelector("cart-items");
          this.innerHTML = sourceQty.innerHTML;
        })
        .catch((e) => {
          console.error(e);
        });
    }
  }

  getSectionsToRender() {
    return [
      {
        id: "main-cart-items",
        section: document.getElementById("main-cart-items").dataset.id,
        selector: ".js-contents",
      },
      {
        id: "cart-icon-bubble",
        section: "cart-icon-bubble",
        selector: ".shopify-section",
      },
      {
        id: "cart-live-region-text",
        section: "cart-live-region-text",
        selector: ".shopify-section",
      },
      {
        id: "main-cart-footer",
        section: document.getElementById("main-cart-footer").dataset.id,
        selector: ".js-contents",
      },
    ];
  }

  updateQuantity(line, quantity, event, name, variantId, key) {
    this.enableLoading(line);

    // By line key, not row number: Kite inserts its gift at the top of the cart ~1 s after a change, so a row
    // number can point at another product when the request lands. `line` = the row the shopper clicked on screen.
    const body = JSON.stringify({
      ...(key ? { id: key } : { line }),
      quantity,
      sections: this.getSectionsToRender().map((section) => section.section),
      sections_url: window.location.pathname,
    });
    const eventTarget =
      event.currentTarget instanceof CartRemoveButton ? "clear" : "change";

    // Quantity the stale row showed (rendered value, not what the shopper typed): guards the key retry.
    const shownInput = key && this.keyElement(key, "input");
    const shown = shownInput ? parseInt(shownInput.getAttribute("value")) : NaN;
    this.busy = (this.busy || 0) + 1; // after every line that can throw, so it is always lowered in finally
    this.changeLine(key, body, shown)
      .then(({ parsedState, usedKey }) => {
        key = usedKey;
        let failed = false;
        let redraw = null; // the fresh redraw after an error; returned so the cart stays locked until it lands

        CartPerformance.measure(
          `${eventTarget}:paint-updated-sections"`,
          () => {
            const quantityElement =
              (key && this.keyElement(key, "input")) ||
              document.getElementById(`Quantity-${line}`) ||
              document.getElementById(`Drawer-quantity-${line}`);
            const items = document.querySelectorAll(".cart-item");
            const errorMessage =
              parsedState.errors ||
              (!parsedState.sections &&
                (parsedState.description || window.cartStrings.error));

            if (errorMessage) {
              failed = true;
              if (quantityElement)
                quantityElement.value = quantityElement.getAttribute("value");
              this.updateLiveRegions(line, errorMessage);
              // The rows on screen no longer match the cart (e.g. 400 for a line key already gone): redraw them.
              redraw = this.renderFreshSections(true).then(() => {
                const freshLine = key ? this.lineOfKey(key) : line;
                const errors =
                  document.getElementById("cart-errors") || document.getElementById("CartDrawer-CartErrors");
                if (freshLine) this.updateLiveRegions(freshLine, errorMessage);
                else if (errors) errors.textContent = errorMessage; // the row is gone: say so above the cart
                // No cartData: subscribers (goal bars, price-per-item) read the cart themselves.
                publish(PUB_SUB_EVENTS.cartUpdate, { source: "cart-items" });
              });
              return;
            }

            this.classList.toggle("is-empty", parsedState.item_count === 0);
            const cartDrawerWrapper = document.querySelector("cart-drawer");
            const cartFooter = document.getElementById("main-cart-footer");

            if (cartFooter)
              cartFooter.classList.toggle(
                "is-empty",
                parsedState.item_count === 0,
              );
            if (cartDrawerWrapper)
              cartDrawerWrapper.classList.toggle(
                "is-empty",
                parsedState.item_count === 0,
              );

            this.getSectionsToRender().forEach((section) => {
              const elementToReplace =
                document
                  .getElementById(section.id)
                  .querySelector(section.selector) ||
                document.getElementById(section.id);
              elementToReplace.innerHTML = this.getSectionInnerHTML(
                parsedState.sections[section.section],
                section.selector,
              );
            });
            // Row of this line in the fresh render (0 = no longer in the cart). Without a key: the old row number.
            const updatedLine = key
              ? parsedState.items.findIndex((item) => item.key === key) + 1
              : line;
            const updatedValue = parsedState.items[updatedLine - 1]
              ? parsedState.items[updatedLine - 1].quantity
              : undefined;
            let message = "";
            if (key) {
              // Shopify can split a line (discount on part of it) or give it a new key: compare the variant's
              // paid total with what was asked, not this one line.
              const keyVariant = parseInt(key.split(":")[0]);
              const paid = parsedState.items
                .filter(
                  (item) =>
                    item.variant_id === keyVariant &&
                    !(item.properties && item.properties._free_product),
                )
                .reduce((sum, item) => sum + item.quantity, 0);
              if (paid < parseInt(quantity)) {
                message = paid
                  ? window.cartStrings.quantityError.replace("[quantity]", paid)
                  : window.cartStrings.error;
              }
            } else if (
              items.length === parsedState.items.length &&
              updatedValue !== parseInt(quantityElement.value)
            ) {
              if (typeof updatedValue === "undefined") {
                message = window.cartStrings.error;
              } else {
                message = window.cartStrings.quantityError.replace(
                  "[quantity]",
                  updatedValue,
                );
              }
            }
            this.updateLiveRegions(updatedLine, message);

            const lineItem =
              document.getElementById(`CartItem-${updatedLine}`) ||
              document.getElementById(`CartDrawer-Item-${updatedLine}`);
            if (lineItem && lineItem.querySelector(`[name="${name}"]`)) {
              cartDrawerWrapper
                ? trapFocus(
                    cartDrawerWrapper,
                    lineItem.querySelector(`[name="${name}"]`),
                  )
                : lineItem.querySelector(`[name="${name}"]`).focus();
            } else if (parsedState.item_count === 0 && cartDrawerWrapper) {
              trapFocus(
                cartDrawerWrapper.querySelector(".drawer__inner-empty"),
                cartDrawerWrapper.querySelector("a"),
              );
            } else if (
              document.querySelector(".cart-item") &&
              cartDrawerWrapper
            ) {
              trapFocus(
                cartDrawerWrapper,
                document.querySelector(".cart-item__name"),
              );
            }
          },
        );

        CartPerformance.measureFromEvent(`${eventTarget}:user-action`, event);

        // An error response is not a cart: publishing it would hand subscribers a cart without items.
        if (!failed)
          publish(PUB_SUB_EVENTS.cartUpdate, {
            source: "cart-items",
            cartData: parsedState,
            variantId: variantId,
          });
        return redraw;
      })
      .catch(() => {
        this.querySelectorAll(".loading__spinner").forEach((overlay) =>
          overlay.classList.add("hidden"),
        );
        const errors =
          document.getElementById("cart-errors") ||
          document.getElementById("CartDrawer-CartErrors");
        errors.textContent = window.cartStrings.error;
        // The change may have reached the cart before the network failed: tell subscribers to re-read it.
        return this.renderFreshSections(true).then(() =>
          publish(PUB_SUB_EVENTS.cartUpdate, { source: "cart-items" }),
        );
      })
      .finally(() => {
        this.busy--;
        this.disableLoading(line);
      });
  }

  // POST /cart/change. A line's key changes with its discount (e.g. a bottle at 43,99 gets a new key at the
  // 2-bottle price), so a key read from rows drawn before such a change can be gone (400 "no valid id"). Then
  // retry once with the current key of the same product, only when exactly one paid line of it is in the cart and
  // it holds the quantity the stale row showed (same line, new key; not lines merged or split meanwhile).
  changeLine(key, body, shown) {
    // Shopify.routes.root, not routes.cart_change_url: on Weglot markets the latter is /sv-dk/ and redirects,
    // dropping the POST body.
    const root = (window.Shopify && Shopify.routes && Shopify.routes.root) || "/";
    const post = (payload) =>
      fetch(`${root}cart/change`, { ...fetchConfig(), ...{ body: payload } })
        .then((response) => response.text())
        .then((text) => JSON.parse(text));
    return post(body).then((parsedState) => {
      if (!key || parsedState.sections || !parsedState.status) return { parsedState, usedKey: key };
      const variant = key.split(":")[0];
      return fetch(`${root}cart.js?_=${Date.now()}`)
        .then((response) => response.json())
        .then((cart) => {
          const same = cart.items.filter(
            (item) => String(item.variant_id) === variant && !(item.properties && item.properties._free_product)
          );
          if (same.length !== 1 || same[0].key === key || same[0].quantity !== shown)
            return { parsedState, usedKey: key };
          const retryBody = JSON.stringify(Object.assign(JSON.parse(body), { id: same[0].key }));
          return post(retryBody).then((retried) => ({ parsedState: retried, usedKey: same[0].key }));
        })
        .catch(() => ({ parsedState, usedKey: key }));
    });
  }

  // Elements of one cart line by its key, inside this cart's container (drawer or cart page).
  keyElement(key, tag = "") {
    const root = document.getElementById(this.getSectionsToRender()[0].id);
    return root && root.querySelector(`${tag}[data-key="${CSS.escape(key)}"]`);
  }

  lineOfKey(key) {
    const element = this.keyElement(key);
    return element ? element.dataset.index : null;
  }

  // Redraw this cart from a fresh Section Rendering read (no cart write): after a failed change, or after Kite
  // changed the lines. Same path as the page, so a translated page gets translated sections.
  renderFreshSections(reloadOnFail = false) {
    const sections = this.getSectionsToRender();
    // Cart writes counted by kite-recheck: one landing while this read is in flight makes the read stale.
    const writes = () => window.__kiteRecheck && window.__kiteRecheck.writes;
    const seq = writes();
    const redraw = fetch(
      `${window.location.pathname}?sections=${sections.map((section) => section.section).join(",")}&_=${Date.now()}`
    )
      .then((response) => {
        if (!response.ok) throw new Error(`sections ${response.status}`);
        return response.json();
      })
      .then((html) => {
        if (writes() !== seq) return this.renderFreshSections(reloadOnFail); // read again after that write
        sections.forEach((section) => {
          const container = document.getElementById(section.id);
          if (!container || !html[section.section]) return;
          (container.querySelector(section.selector) || container).innerHTML =
            this.getSectionInnerHTML(html[section.section], section.selector);
        });
        const empty = !document.querySelector(`#${sections[0].id} .cart-item`);
        [
          this,
          document.querySelector("cart-drawer"),
          document.getElementById("main-cart-footer"),
        ].forEach((element) => element && element.classList.toggle("is-empty", empty));
      })
      .catch((e) => {
        console.error(e);
        // Cart page after a failed change: a reload is the only way left to show the real cart (the drawer is
        // redrawn on next open). Not after a Kite redraw: a stale row there recovers on its next tap.
        if (reloadOnFail && this.tagName === "CART-ITEMS") window.location.reload();
      });
    return redraw;
  }

  updateLiveRegions(line, message) {
    const lineItemError =
      document.getElementById(`Line-item-error-${line}`) ||
      document.getElementById(`CartDrawer-LineItemError-${line}`);
    if (lineItemError)
      lineItemError.querySelector(".cart-item__error-text").textContent =
        message;

    this.lineItemStatusElement.setAttribute("aria-hidden", true);

    const cartStatus =
      document.getElementById("cart-live-region-text") ||
      document.getElementById("CartDrawer-LiveRegionText");
    cartStatus.setAttribute("aria-hidden", false);

    setTimeout(() => {
      cartStatus.setAttribute("aria-hidden", true);
    }, 1000);
  }

  getSectionInnerHTML(html, selector) {
    return new DOMParser()
      .parseFromString(html, "text/html")
      .querySelector(selector).innerHTML;
  }

  enableLoading(line) {
    const mainCartItems =
      document.getElementById("main-cart-items") ||
      document.getElementById("CartDrawer-CartItems");
    mainCartItems.classList.add("cart__items--disabled");

    const cartItemElements = this.querySelectorAll(
      `#CartItem-${line} .loading__spinner`,
    );
    const cartDrawerItemElements = this.querySelectorAll(
      `#CartDrawer-Item-${line} .loading__spinner`,
    );

    [...cartItemElements, ...cartDrawerItemElements].forEach((overlay) =>
      overlay.classList.remove("hidden"),
    );

    document.activeElement.blur();
    this.lineItemStatusElement.setAttribute("aria-hidden", false);
  }

  disableLoading(line) {
    const mainCartItems =
      document.getElementById("main-cart-items") ||
      document.getElementById("CartDrawer-CartItems");
    mainCartItems.classList.remove("cart__items--disabled");

    const cartItemElements = this.querySelectorAll(
      `#CartItem-${line} .loading__spinner`,
    );
    const cartDrawerItemElements = this.querySelectorAll(
      `#CartDrawer-Item-${line} .loading__spinner`,
    );

    cartItemElements.forEach((overlay) => overlay.classList.add("hidden"));
    cartDrawerItemElements.forEach((overlay) =>
      overlay.classList.add("hidden"),
    );
  }
}

customElements.define("cart-items", CartItems);

if (!customElements.get("cart-note")) {
  customElements.define(
    "cart-note",
    class CartNote extends HTMLElement {
      constructor() {
        super();

        this.addEventListener(
          "input",
          debounce((event) => {
            const body = JSON.stringify({ note: event.target.value });
            fetch(`${routes.cart_update_url}`, {
              ...fetchConfig(),
              ...{ body },
            }).then(() =>
              CartPerformance.measureFromEvent(
                "note-update:user-action",
                event,
              ),
            );
          }, ON_CHANGE_DEBOUNCE_TIMER),
        );
      }
    },
  );
}
