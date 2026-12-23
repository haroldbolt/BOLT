import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { Minus, Plus, ShoppingBag } from 'lucide-react';
import { ProductCompareModal } from '../components/customer/ProductCompareModal';
import { GuestCartStore, productReference, resolveGuestCart } from '../lib/guestCart';
import { saleVariant } from '../lib/variantCommerce';
import type { Product } from '../types';

const stock = { stockByStore: { HUB_SUBA: 3 }, reservedStockByStore: { HUB_SUBA: 1 } };
const small = { ...stock, varianteId: 'small', sku: 'A', nombre: '1 kg', price: 12000, bodegaIds: ['HUB_SUBA'] };
const item = { ...stock, id: 'fixture', price: 12000, name: 'Prueba', brand: 'Prueba',
  presentation: '1 kg', weightKg: 1, presentaciones: [small] } as unknown as Product;

function controls(product: Product, cart: GuestCartStore) {
  const actions = new Map<unknown, React.ButtonHTMLAttributes<HTMLButtonElement>>();
  const items = resolveGuestCart(cart.getSnapshot().references, [product]).items;
  let closed = false;
  let requested: Product | undefined;
  const view = ProductCompareModal({
    isOpen: true, compareProducts: [product], selectedStoreId: 'HUB_SUBA',
    cartQuantities: Object.fromEntries(items.map(i => [i.product.id, i.quantity])),
    onClose() { closed = true; }, onClearAll() {}, onRemoveProduct() {},
    onAddToCart(p) { requested = p; },
    onUpdateQuantity(p, n) { cart.setQuantity(productReference(p, n), n); },
  });
  function visit(node: React.ReactNode) {
    React.Children.forEach(node, el => {
      if (!React.isValidElement<React.ButtonHTMLAttributes<HTMLButtonElement>>(el)) return;
      if (el.type === 'button') {
        const icon = React.Children.toArray(el.props.children)[0];
        if (React.isValidElement(icon)) actions.set(icon.type, el.props);
      } else visit(el.props.children);
    });
  }
  visit(view as React.ReactNode);
  return { actions, click(icon: unknown) {
    const button = actions.get(icon);
    assert.ok(button?.onClick && !button.disabled);
    button.onClick({} as React.MouseEvent<HTMLButtonElement>);
    return { closed, requested };
  }};
}

test('Comparador de Suba actualiza y elimina la referencia exacta en el carrito', () => {
  const cart = new GuestCartStore();
  cart.add(saleVariant(item));
  controls(item, cart).click(Plus);
  assert.deepEqual(cart.getSnapshot().references, [{ productId: 'fixture', variantId: 'small', quantity: 2 }]);
  assert.equal(controls(item, cart).actions.get(Plus)?.disabled, true);
  controls(item, cart).click(Minus);
  controls(item, cart).click(Minus);
  assert.deepEqual(cart.getSnapshot().references, []);
});

test('Comparar varios tamaños abre el selector sin cambiar la primera línea del carrito', () => {
  const multi = { ...item, presentaciones: [small, { ...small, varianteId: 'large', nombre: '3 kg', sku: 'B' }] } as unknown as Product;
  const cart = new GuestCartStore();
  cart.add(saleVariant(multi));
  cart.add(saleVariant(multi, 'large'));
  const before = cart.getSnapshot();
  const view = controls(multi, cart);
  assert.equal(view.actions.has(Minus), false);
  assert.deepEqual(view.click(ShoppingBag), { closed: true, requested: multi });
  assert.equal(cart.getSnapshot(), before);
});
