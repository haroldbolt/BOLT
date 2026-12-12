import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DeliveryQuote } from '../lib/deliveryService';
import type { Order, Product } from '../types';
import type { CustomerTracking } from '../types/customerTracking';
import { createThreeStoreCashFixture, expectedTripMs, pickupSku, testPrice, testStock, testStores } from './threeStoreCashFixture';

type Fixture = Awaited<ReturnType<typeof createThreeStoreCashFixture>>;
type Store = typeof testStores[number];
type Run = { id: string; shipmentId?: string; cashCollected: number; external?: unknown;
  offers: { id: string; driverId: string; status: string }[] };
const customer = { name: 'Prueba recogida', email: 'recogida@example.invalid', phone: '0000000000', isGuest: true };

async function reservations(app: Fixture) {
  const products = await app.request<Product[]>('/catalog?q=' + pickupSku);
  const product = products.find(item => item.id === pickupSku);
  assert.ok(product);
  return Object.fromEntries(testStores.map(s => [s.id, product.reservedStockByStore[s.id] ?? 0]));
}

async function checkout(app: Fixture, store: Store, mode: 'TURBO' | 'PROGRAMADO', quantity = 1) {
  const before = await reservations(app);
  const items = [{ productId: pickupSku, price: testPrice, quantity }];
  const input = { items, destination: store.destination, requestedMode: mode };
  let quote = await app.request<DeliveryQuote>('/delivery/quote', { body: input });
  const slot = mode === 'PROGRAMADO' ? [...quote.scheduledSlots].reverse().find(s => !s.cutoffPassed && s.availableCapacity > 0) : undefined;
  if (mode === 'PROGRAMADO') {
    assert.ok(slot);
    quote = await app.request('/delivery/quote', { body: { ...input, scheduledWindow: slot } });
  }
  assert.equal(quote.assignedStoreId, store.id);
  assert.equal(quote.recommendedMode, quantity === 2 ? 'TURBO_DIVIDIDO' : mode, quote.reasonCode);
  assert.ok(quote.confirmationToken);
  const body = { customer, items, deliveryAddress: store.destination, deliveryMode: quote.recommendedMode,
    scheduledWindow: slot, confirmationToken: quote.confirmationToken, paymentMethod: 'CASH_ON_DELIVERY' };
  const key = randomUUID();
  const order = await app.request<Order>('/orders', { key, body, status: 201 });
  assert.equal(order.storeId, store.id);
  assert.equal(order.fulfillmentStatus, mode === 'PROGRAMADO' ? 'CONFIRMADO' : 'EN_ALISTAMIENTO');
  assert.equal(Boolean(order.timestamps.prepStartedAt), mode === 'TURBO');
  assert.equal(order.scheduledWindow?.slotId, slot?.slotId);
  assert.equal(order.id, (await app.request<Order>('/orders', { key, body })).id);
  assert.deepEqual(await reservations(app), { ...before, [store.id]: before[store.id] + quantity });
  assert.equal(order.payment.cashSettled, false);
  return { ...order, tripMs: mode === 'TURBO' ? expectedTripMs(quote) : null };
}

function tracking(app: Fixture, order: Order, shipmentId?: string) {
  const selection = shipmentId ? '?shipmentId=' + encodeURIComponent(shipmentId) : '';
  return app.request<CustomerTracking>('/orders/' + order.id + '/tracking' + selection, { guest: order.guestAccessToken });
}

function waiting(snapshot: CustomerTracking, status: CustomerTracking['status']) {
  assert.equal(snapshot.status, status);
  assert.equal(snapshot.timing.startedAt, null);
  assert.equal(snapshot.timing.dueAt, null);
  assert.equal(snapshot.timing.source, null);
}

async function runs(app: Fixture, admin: string, order: Order) {
  const panel = await app.request<{ simulation: boolean; orders: { id: string; dispatches: Run[] }[] }>(
    '/admin/dispatch', { token: admin });
  assert.equal(panel.simulation, true);
  const row = panel.orders.find(candidate => candidate.id === order.id);
  assert.ok(row);
  assert.ok(row.dispatches.every(run => run.cashCollected === 0 && !run.external));
  return row.dispatches;
}

async function collect(app: Fixture, admin: string, order: Order & { tripMs: number | null }, shipmentId?: string) {
  const orderPath = '/bolt-admin/orders/' + order.id;
  const action = (suffix: string) => app.request(orderPath + suffix, { token: admin, body: { shipmentId } });
  const read = () => tracking(app, order, shipmentId);
  waiting(await read(), 'EN_ALISTAMIENTO');
  await action('/start-preparation');
  waiting(await read(), 'EN_ALISTAMIENTO');
  await action('/ready-for-dispatch');
  const ready = await read();
  waiting(ready, 'LISTO_PARA_DESPACHO');
  assert.ok(ready.timing.stages.prepCompletedAt);
  const run = (await runs(app, admin, order)).find(r => r.shipmentId === shipmentId);
  assert.ok(run);
  await app.request('/admin/dispatch/' + run.id + '/search', { token: admin, body: {} });
  const offered = (await runs(app, admin, order)).find(r => r.id === run.id)?.offers.find(o => o.status === 'PENDING');
  assert.ok(offered, 'Se esperaba una oferta de la flota de prueba en ' + order.storeId);
  const token = app.driverTokens.get(offered.driverId);
  assert.ok(token);
  const base = '/driver/assignments/' + run.id;
  await app.request(base + '/accept', { token, body: { offerId: offered.id } });
  waiting(await read(), 'REPARTIDOR_ASIGNADO');
  await app.request(base + '/arrived-hub', { token, body: {} });
  waiting(await read(), 'REPARTIDOR_ASIGNADO');
  const pickup = () => app.request(base + '/pickup', { token, body: { sellablePackages: 1 } });
  await pickup();
  const { status, timing } = await read();
  assert.equal(status, 'EN_CAMINO');
  assert.equal(timing.source, 'PHYSICAL_PICKUP');
  assert.ok(timing.startedAt && timing.dueAt);
  assert.equal(timing.startedAt, timing.stages.pickedUpAt);
  assert.equal(Date.parse(timing.dueAt) - Date.parse(timing.startedAt), order.tripMs);
  await pickup();
  const again = await read();
  assert.equal(again.timing.startedAt, timing.startedAt);
  assert.equal(again.timing.dueAt, timing.dueAt);
  return timing;
}

async function stockChecks(app: Fixture, admin: string) {
  const goodLine = { productId: pickupSku, price: testPrice, quantity: 1 };
  const baskets = [
    [goodLine, { ...goodLine, productId: pickupSku + '-SIN-SALDO' }],
    [goodLine, { ...goodLine, productId: pickupSku + '-AGOTADO' }],
    [{ ...goodLine, quantity: testStock + 1 }],
  ];
  const before = await reservations(app);
  for (const { destination } of testStores) {
    for (const items of baskets) {
      const quote = await app.request<DeliveryQuote>('/delivery/quote', { body: { items, destination, requestedMode: 'TURBO' } });
      assert.equal(quote.confirmationToken, undefined);
      assert.match(quote.reasonCode ?? quote.eligibilityStatus, /STOCK/);
      const rejected = await app.request<{ code: string }>('/orders', { key: randomUUID(), status: 400, body: {
        customer, items, deliveryAddress: destination, deliveryMode: 'TURBO', paymentMethod: 'CASH_ON_DELIVERY',
      } });
      assert.equal(rejected.code, quote.reasonCode);
    }
  }
  assert.equal((await app.request<Order[]>('/orders', { token: admin })).length, 0);
  assert.deepEqual(await reservations(app), before);
}

const stores: { id: string; turbo: boolean; programado: boolean }[] = [];
const app = await createThreeStoreCashFixture({ simulation: true, pickupReview: true });
try {
  await app.start(false);
  const admin = await app.login();
  await app.registerFleet(admin);
  await stockChecks(app, admin);
  for (const store of testStores) {
    const scheduled = await checkout(app, store, 'PROGRAMADO');
    const before = await tracking(app, scheduled);
    assert.equal(before.status, 'CONFIRMADO');
    assert.equal(before.timing.source, 'BOOKED_WINDOW');
    assert.ok(before.timing.dueAt);
    const path = '/bolt-admin/orders/' + scheduled.id;
    await app.request(path + '/start-preparation', { token: admin, body: {}, status: 409 });
    await app.request(path + '/ready-for-dispatch', { token: admin, body: {}, status: 409 });
    const after = await tracking(app, scheduled);
    assert.equal(after.status, 'CONFIRMADO');
    assert.equal(after.timing.source, 'BOOKED_WINDOW');
    assert.equal(after.timing.dueAt, before.timing.dueAt);
    assert.equal(after.scheduledWindow?.slotId, scheduled.scheduledWindow?.slotId);
    await collect(app, admin, await checkout(app, store, 'TURBO'));
    stores.push({ id: store.id, turbo: true, programado: true });
  }
} finally {
  await app.dispose();
}

const split = await createThreeStoreCashFixture({ simulation: true, pickupReview: true, splitSuba: true });
try {
  await split.start(false);
  const admin = await split.login();
  await split.registerFleet(admin);
  const suba = testStores.find(store => store.id === 'HUB_SUBA')!;
  const order = await checkout(split, suba, 'TURBO', 2);
  assert.equal(order.childShipments?.length, 2);
  const [first, second] = order.childShipments!;
  assert.notEqual(first.shipmentId, second.shipmentId);
  const firstTiming = await collect(split, admin, order, first.shipmentId);
  waiting(await tracking(split, order, second.shipmentId), 'EN_ALISTAMIENTO');
  const secondTiming = await collect(split, admin, order, second.shipmentId);
  assert.ok(Date.parse(secondTiming.startedAt!) > Date.parse(firstTiming.startedAt!));
  assert.equal((await tracking(split, order, first.shipmentId)).timing.startedAt, firstTiming.startedAt);
  assert.equal((await tracking(split, order)).timing.startedAt, null);
} finally {
  await split.dispose();
}

console.log('BOLT_PICKUP_REVIEW ' + JSON.stringify({ version: 1, stores, splitShipments: 2,
  missingStockBlocked: true, zeroStockBlocked: true, duplicatePickupPreserved: true, noEgress: true }));
