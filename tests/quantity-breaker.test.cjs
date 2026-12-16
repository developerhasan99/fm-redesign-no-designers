const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync('snippets/quantity-breaker.liquid', 'utf8');
const store = { selectedSize: '200ml', picks: [], selectedTierKey: 'single' };
for (const name of ['matchVariant', 'variantFor', 'inStock', 'selectSize', 'selectTier', 'tierPrice', 'tierCompare', 'prepareSubmit']) {
  const method = source.match(new RegExp(`${name}: function \\([^]*?\\n      }`));
  assert.ok(method, `${name} exists`);
  store[name] = vm.runInNewContext(`({${method[0]}})`, {
    document: { getElementById: () => null },
  })[name];
}

const available = { id: 200, available: true, price: 10000 };
const perfume = { variants: { '50ml': { id: 50, available: true } } };
const gel = { variants: { '200ml': available } };

test('200 ml picks never fall back to a perfume size', () => {
  assert.equal(store.variantFor(gel), available);
  assert.equal(store.inStock(gel), true);
  assert.equal(store.variantFor(perfume), null);
  assert.equal(store.inStock(perfume), false);
});

test('size changes reject sold-out variants and clear incompatible picks', () => {
  store.variants = { '200ml': available, '100ml': { id: 100, available: false } };
  store.picks = [gel, perfume];
  store.selectSize('100ml');
  assert.equal(store.selectedSize, '200ml');
  store.selectSize('200ml');
  assert.equal(store.selectedVariantId, 200);
  assert.equal(store.picks[1], null);
});

test('tier changes resize picks and calculate the existing bundle price', () => {
  store.selectedTier = { total: 6, pay: 4 };
  store.unit = available;
  store.unitCompare = 12000;
  store.selectTier('t3');
  assert.equal(store.picks.length, 6);
  assert.equal(store.tierPrice(store.selectedTier), 40000);
  assert.equal(store.tierCompare(store.selectedTier), 72000);
  store.selectedTier = { total: 1, pay: 1 };
  store.selectTier('t1');
  assert.equal(store.picks.length, 1);
});

test('submission blocks incomplete picks and uses the items array when complete', () => {
  let blocked = 0;
  let opened = 0;
  const input = { disabled: false };
  const event = { preventDefault: () => blocked++, stopPropagation() {}, target: { querySelector: () => input } };
  store.openModal = () => opened++;
  store.isComplete = false;
  store.prepareSubmit(event);
  assert.equal(blocked, 1);
  assert.equal(opened, 1);
  assert.equal(input.disabled, false);
  store.isComplete = true;
  store.prepareSubmit(event);
  assert.equal(input.disabled, true);
});
