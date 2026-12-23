import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { CustomerOrdersPage } from '../components/customer/CustomerOrdersPage';
import { customerNavigationPath, customerNavigationUrl } from '../lib/backendRequest';
import { onOrdersResume, rememberTrackingOrder, resolveTrackingOrder, selectedTrackingOrder } from '../lib/orderTrackingSelection';
import type { Order } from '../types';

const first = { id: 'FICTICIO-A', orderNumber: 'EJEMPLO-A', customer: { phone: '0000000000' },
  deliveryAddress: { address: 'Destino ficticio' } } as Order;
const second = { ...first, id: 'FICTICIO-B', orderNumber: 'EJEMPLO-B' };

test('only the selected order returns after reload, even at the same address and phone', () => {
  const history = { state: { navigation: 1 }, replaceState(state: any) { this.state = state; } };
  rememberTrackingOrder(history, first.id);
  assert.deepEqual(history.state, { navigation: 1, trackingOrderId: first.id });
  const saved = selectedTrackingOrder(structuredClone(history.state));
  assert.equal(resolveTrackingOrder([second, first], saved), first.id);
  assert.equal(resolveTrackingOrder([second], saved), undefined);
  assert.equal(resolveTrackingOrder([], saved), undefined);
  assert.equal(resolveTrackingOrder([second]), second.id);
  assert.equal(resolveTrackingOrder([second, first]), undefined);
  assert.equal(selectedTrackingOrder({ trackingOrderId: '../otra' }), undefined);
  assert.doesNotThrow(() => rememberTrackingOrder({ state: null, replaceState() { throw Error('private'); } }, first.id));
});

test('mixed or stale selections require an explicit choice from the authorized list', () => {
  for (const activeOrders of [[first, second], [second]]) {
    const html = renderToStaticMarkup(<CustomerOrdersPage activeOrders={activeOrders} loading={false}
      onSelectOrder={() => {}} onRetry={() => {}} onOpenHistory={() => {}} onContinueShopping={() => {}} />);
    assert.match(html, /Elige un pedido/);
    assert.match(html, /EJEMPLO-B/);
    assert.doesNotMatch(html, /No tienes pedidos activos|Destino ficticio|0000000000/);
  }
  for (const split of [false, true]) {
    const path = '/pedido/' + second.id;
    assert.equal(customerNavigationPath(new URL(customerNavigationUrl(path, split), 'https://cliente.invalid')), path);
  }
});

test('iOS restore, tab foreground and reconnect refresh once and stop after navigation', () => {
  const timers = new Map<number, () => void>();
  let count = 0;
  const page = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { visibilityState: 'visible' }), navigator: { onLine: true },
    setTimeout(callback: () => void) { timers.set(++count, callback); return count; },
    clearTimeout(id: number) { timers.delete(id); },
  });
  let refreshed = 0;
  const unsubscribe = onOrdersResume(() => refreshed++, page as unknown as Window & typeof globalThis);
  page.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  assert.equal(timers.size, 1);
  page.document.dispatchEvent(new Event('visibilitychange'));
  page.dispatchEvent(new Event('focus'));
  assert.equal(timers.size, 1);
  for (const run of timers.values()) run();
  assert.equal(refreshed, 1);
  page.document.visibilityState = 'hidden';
  page.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(timers.size, 0);
  page.document.visibilityState = 'visible';
  page.dispatchEvent(new Event('online'));
  assert.equal(timers.size, 1);
  unsubscribe();
  page.dispatchEvent(new Event('focus'));
  assert.equal(timers.size, 0);
});
