import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { DeliveryQuote } from '../lib/deliveryService';
import type { Order, Product } from '../types';
import { kennedyCabanosSku } from '../lib/kennedyCheckout';
import { createThreeStoreCashFixture, testPrice, testStores } from './threeStoreCashFixture';

const code = randomBytes(32).toString('base64url');
const settings = { kennedyCode: code, respondAsCargo: true, kennedyPrice: testPrice + 1000 };
const fixture = await createThreeStoreCashFixture(settings);
const call = (path: string, options?: RequestInit) => {
  const headers = new Headers(options?.headers);
  for (const [name, value] of Object.entries(fixture.edge)) headers.set(name, value);
  return fetch(fixture.origin + path, { ...options, headers, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
};
const json = (path: string, body: unknown, headers = {}) => call('/api/v1' + path, {
  method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers },
});
const destination = testStores.find(store => store.id === 'HUB_KENNEDY')!.destination;

try {
  await fixture.start(false);
  assert.deepEqual(await call('/api/v1/simulation/cash-review').then(r => r.json()), { enabled: false });
  assert.equal((await call('/api/v1/health').then(r => r.json())).pilot.checkoutHold, 'RAPPI_CASH_UNCONFIRMED');
  assert.deepEqual(await call('/api/v1/kennedy-checkout').then(r => r.json()), { available: true });
  const listing = (Cookie?: string) => call('/api/v1/catalog', Cookie ? { headers: { Cookie } } : undefined);
  const hasCabanos = (catalog: Product[]) => catalog.some(product => product.sku === kennedyCabanosSku);
  assert.equal(hasCabanos(await listing().then(r => r.json())), false);
  const quote = (body: unknown, Cookie?: string) => json('/delivery/quote', body, Cookie ? { Cookie } : {}).then(r => r.json() as Promise<DeliveryQuote>);
  assert.equal((await quote({ destination, requestedMode: 'TURBO' })).reasonCode, 'RAPPI_CASH_UNCONFIRMED');
  const invite = await call('/prueba-kennedy', { method: 'POST', body: new URLSearchParams({ code }) });
  assert.equal(invite.status, 303);
  const cookie = invite.headers.getSetCookie().find(value => value.startsWith('__Host-bolt-kennedy='));
  assert.ok(cookie);
  assert.ok(cookie.includes('Secure') && cookie.includes('HttpOnly') && cookie.includes('SameSite=Strict'));
  const pilotCookie = cookie.split(';')[0];
  await fixture.stop();
  settings.kennedyPrice = testPrice;
  await fixture.start(false);
  const privateListing = await listing(pilotCookie);
  assert.match(privateListing.headers.get('Cache-Control') ?? '', /private.*no-store/);
  const pack: Product = (await privateListing.json()).find((product: Product) => product.sku === kennedyCabanosSku);
  assert.equal(pack.presentation, 'Paquete de 4 unidades');
  assert.equal(pack.price, testPrice);
  assert.equal(pack.stockByStore.HUB_KENNEDY, 1);
  assert.equal(hasCabanos(await listing().then(r => r.json())), false);
  const items = [{ productId: pack.id, quantity: 1, price: testPrice }];
  const quoteInput = { destination, items, requestedMode: 'TURBO' };
  const wrongStore = testStores.find(store => store.id === 'HUB_SUBA')!.destination;
  assert.equal((await quote({ ...quoteInput, destination: wrongStore }, pilotCookie)).recommendedMode, null);
  assert.equal((await quote({ ...quoteInput, items: [{ ...items[0], quantity: 2 }] }, pilotCookie)).recommendedMode, null);
  const quoted = await quote(quoteInput, pilotCookie);
  assert.equal(quoted.assignedStoreId, 'HUB_KENNEDY');
  assert.equal(quoted.recommendedMode, 'TURBO');
  assert.ok(quoted.confirmationToken);
  const attempt = await call('/api/v1/checkout/attempt', { method: 'POST', headers: { Cookie: pilotCookie } });
  assert.equal(attempt.status, 204);
  const proof = attempt.headers.getSetCookie().find(value => value.startsWith('__Host-bolt_checkout_attempt='));
  assert.ok(proof);
  const purchase = { customer: { name: 'Cliente Ficticio', email: 'kennedy@rdi.invalid', phone: '3000000000', isGuest: true },
    items, deliveryAddress: destination, paymentMethod: 'CASH_ON_DELIVERY', deliveryMode: 'TURBO', confirmationToken: quoted.confirmationToken };
  const key = randomUUID();
  const submit = (id: string, Cookie?: string) => json('/orders', purchase, { 'Idempotency-Key': id, ...(Cookie && { Cookie }) });
  assert.equal((await submit(randomUUID())).status, 503);
  const authorized = pilotCookie + '; ' + proof.split(';')[0];
  const created = await submit(key, authorized);
  assert.equal(created.status, 201);
  const order: Order = await created.json();
  assert.equal(order.fulfillmentStatus, 'EN_ALISTAMIENTO');
  assert.equal(order.payment.status, 'PENDIENTE');
  assert.equal(order.items[0].quantity, 1);
  assert.equal(order.storeId, 'HUB_KENNEDY');
  assert.equal(order.kennedyCheckoutInvite, undefined);
  assert.equal((await submit(key, authorized)).status, 200);
  await fixture.stop();
  await fixture.start(false);
  const secondQuote = await quote(quoteInput, pilotCookie);
  assert.equal(secondQuote.recommendedMode, null);
  const second = await submit(randomUUID(), authorized);
  assert.ok([400, 409].includes(second.status));
  assert.deepEqual(fixture.cargoCalls(), []);

  const token = (await json('/auth/login', fixture.adminCredentials).then(r => r.json())).token;
  const adminCatalog: Product[] = await call('/api/v1/admin/catalog?q=' + kennedyCabanosSku,
    { headers: { Authorization: 'Bearer ' + token } }).then(r => r.json());
  assert.equal(adminCatalog.length, 1);
  assert.equal(adminCatalog[0].id, pack.id);
  assert.equal(adminCatalog[0].status, 'INACTIVE');
  const adminOrders = await call('/api/v1/bolt-admin/orders?storeId=HUB_KENNEDY',
    { headers: { Authorization: 'Bearer ' + token } }).then(r => r.json());
  assert.deepEqual(adminOrders.orders.map((entry: Order) => entry.id), [order.id]);
  assert.ok(order.guestAccessToken);
  const tracking = await call('/api/v1/orders/' + order.id + '/tracking',
    { headers: { 'X-Order-Token': order.guestAccessToken } }).then(r => r.json());
  assert.equal(tracking.status, 'EN_ALISTAMIENTO');
  const stage = await json('/bolt-admin/orders/' + order.id + '/ready-for-dispatch', {}, { Authorization: 'Bearer ' + token });
  assert.equal(stage.status, 200);
  for (let i = 0; i < 40 && !fixture.cargoCalls().some(call => call.operation === 'order-create'); i++) await delay(100);
  assert.equal(fixture.cargoCalls().filter(call => call.operation === 'order-create').length, 1);
  fixture.verifyNoEgress();
  console.log('PASS público cerrado, una sola compra de Kennedy, reserva persistente y Cargo simulado al marcar listo.');
} finally {
  await fixture.dispose();
}
