import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { DeliveryQuote } from '../lib/deliveryService';
import type { Order, Product } from '../types';
import { kennedyCabanosSku } from '../lib/kennedyCheckout';
import { createThreeStoreCashFixture, expectedTripMs, testPrice, testStores } from './threeStoreCashFixture';

async function runKennedy(autoRequestTurbo: boolean, cancelByWebhook = false) {
const code = randomBytes(32).toString('base64url');
const settings = { autoRequestTurbo, cargoOnly: true, kennedyCode: code, respondAsCargo: true, kennedyPrice: testPrice + 1000, kennedyGrams: 1000,
  cargoWebhookSecret: randomBytes(32).toString('hex') };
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
  const { pilot } = await call('/api/v1/health').then(r => r.json());
  assert.equal(pilot.checkoutHold, 'RAPPI_CASH_UNCONFIRMED');
  assert.deepEqual(pilot.tracking, { cargoPolling: true, webhookReceiver: true, cargoMap: true, deliveryPush: false });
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
  settings.kennedyGrams = 420;
  await fixture.start(false);
  const privateListing = await listing(pilotCookie);
  assert.match(privateListing.headers.get('Cache-Control') ?? '', /private.*no-store/);
  const pack: Product = (await privateListing.json()).find((product: Product) => product.sku === kennedyCabanosSku);
  assert.equal(pack.presentation, 'Paquete de 4 unidades');
  assert.equal(pack.price, testPrice);
  assert.equal(pack.weightKg, 0.42);
  assert.equal(pack.presentaciones?.[0].transport?.weightGrams, settings.kennedyGrams);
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
  assert.equal(quoted.transportPlan?.shipments[0].productWeightGrams, settings.kennedyGrams);
  assert.ok(quoted.confirmationToken);
  assert.equal(quoted.cargoDuringPreparation, autoRequestTurbo || undefined);
  const scheduled = await quote({ ...quoteInput, requestedMode: 'PROGRAMADO' }, pilotCookie);
  assert.equal(scheduled.cargoDuringPreparation, undefined);
  const attempt = await call('/api/v1/checkout/attempt', { method: 'POST', headers: { Cookie: pilotCookie } });
  assert.equal(attempt.status, 204);
  const proof = attempt.headers.getSetCookie().find(value => value.startsWith('__Host-bolt_checkout_attempt='));
  assert.ok(proof);
  const purchase = { kennedyAutoCargo: true, customer: { name: 'Cliente Ficticio', email: 'kennedy@rdi.invalid', phone: '3000000000', isGuest: true },
    items, deliveryAddress: destination, paymentMethod: 'CASH_ON_DELIVERY', deliveryMode: 'TURBO', confirmationToken: quoted.confirmationToken };
  const key = randomUUID();
  const submit = (id: string, Cookie?: string) => json('/orders', purchase, { 'Idempotency-Key': id, ...(Cookie && { Cookie }) });
  assert.equal((await submit(randomUUID())).status, 503);
  const authorized = pilotCookie + '; ' + proof.split(';')[0];
  assert.deepEqual(fixture.cargoCalls(), []); // Neither browsing nor a public attempt contacts the carrier.
  fixture.setCargoQuote({ active: false });
  const unavailable = await submit(key, authorized);
  assert.equal(unavailable.status, 409);
  assert.equal((await unavailable.json()).code, 'KENNEDY_CARGO_UNAVAILABLE');
  assert.deepEqual(fixture.cargoCalls().map(call => call.operation), ['order-validate']);
  assert.equal((await quote(quoteInput, pilotCookie)).recommendedMode, 'TURBO');
  fixture.setCargoQuote({ estimated_price: 9033.6, eta_for_immediate_delivery: 30, service_delivery: ['IMMEDIATE_DELIVERY'] });
  const created = await submit(key, authorized);
  assert.equal(created.status, 201);
  const order: Order = await created.json();
  assert.equal(order.fulfillmentStatus, 'EN_ALISTAMIENTO');
  assert.equal(order.payment.status, 'PENDIENTE');
  assert.equal(order.items[0].quantity, 1);
  assert.equal(order.items[0].weightKg, pack.weightKg);
  assert.equal(order.totals.subtotal, pack.price);
  assert.equal(order.payment.cashToCollect, order.totals.total);
  assert.equal(order.totals.totalWeightKg, pack.weightKg);
  assert.equal(order.storeId, 'HUB_KENNEDY');
  assert.equal(order.kennedyCheckoutInvite, undefined);
  if (autoRequestTurbo) {
    for (let i=0; i<40 && !fixture.cargoCalls().some(call => call.operation === 'order-create'); i++) await delay(100);
    assert.deepEqual(fixture.cargoCalls().slice(0,4).map(call => call.operation),
      ['order-validate','order-validate','order-validate','order-create'], 'La compra debe iniciar Cargo sin una sesión de Admin');
  }
  assert.equal((await submit(key, authorized)).status, 200);
  await fixture.stop();
  await fixture.start(false);
  const secondQuote = await quote(quoteInput, pilotCookie);
  const replay = await submit(key, authorized);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).id, order.id);
  assert.equal((await submit(key, pilotCookie)).status, 409);
  assert.equal(secondQuote.recommendedMode, null);
  const second = await submit(randomUUID(), authorized);
  assert.ok([400, 409].includes(second.status));
  if (!autoRequestTurbo) assert.deepEqual(fixture.cargoCalls().map(call => call.operation), ['order-validate', 'order-validate']);

  const token = (await json('/auth/login', fixture.adminCredentials).then(r => r.json())).token;
  const adminCatalog: Product[] = await call('/api/v1/admin/catalog?q=' + kennedyCabanosSku,
    { headers: { Authorization: 'Bearer ' + token } }).then(r => r.json());
  assert.equal(adminCatalog.length, 1);
  assert.equal(adminCatalog[0].id, pack.id);
  assert.equal(adminCatalog[0].status, 'INACTIVE');
  const adminOrders = await call('/api/v1/bolt-admin/orders?storeId=HUB_KENNEDY',
    { headers: { Authorization: 'Bearer ' + token } }).then(r => r.json());
  assert.deepEqual(adminOrders.orders.map((entry: Order) => entry.id), [order.id]);
  const guestToken = order.guestAccessToken;
  assert.ok(guestToken);
  const tracking = () => call('/api/v1/orders/' + order.id + '/tracking',
    { headers: { 'X-Order-Token': guestToken } }).then(r => r.json());
  assert.equal((await tracking()).status, 'EN_ALISTAMIENTO');
  assert.equal((await tracking()).timing.startedAt, null);
  assert.equal((await call('/api/v1/orders/' + order.id + '/tracking', { headers: { Cookie: pilotCookie } })).status, 403);
  if (!autoRequestTurbo) {
    const stage = await json('/bolt-admin/orders/' + order.id + '/ready-for-dispatch', {}, { Authorization: 'Bearer ' + token });
    assert.equal(stage.status, 200);
  }
  for (let i = 0; i < 40 && !fixture.cargoCalls().some(call => call.operation === 'order-create'); i++) await delay(100);
  assert.equal(fixture.cargoCalls().filter(call => call.operation === 'order-create').length, 1);
  assert.equal(fixture.cargoCalls().filter(call => call.operation === 'order-validate').length, 3);
  const reference = fixture.cargoCalls().find(call => call.operation === 'order-create')!.reference;
  assert.ok(reference);
  const report = (event: unknown) => json('/webhooks/rappi-cargo', event, { 'X-Bolt-Cargo-Token': settings.cargoWebhookSecret });
  if (cancelByWebhook) {
    // Cargo reports a canceled dispatch, not an instruction to cancel the customer's purchase.
    const inspect = async () => {
      const res = await call('/api/v1/admin/dispatch', { headers: { Authorization: 'Bearer ' + token } });
      assert.equal(res.status, 200);
      const board = await res.json();
      const run = board.orders.find((o: {id: string}) => o.id === order.id).dispatches[0];
      const events = board.events.filter((e: {dispatchId: string, type: string}) =>
        e.dispatchId === reference && e.type === 'EXTERNAL_CANCELLED');
      return { run, events };
    };
    const created = { external_order_id: reference, cargo_order_id: '1', state: 'created' };
    const canceled = { ...created, state: 'canceled', payment_method: 'CASH', collect_cash: 1,
      order_update: [{ order_id: '1', core_status: 'canceled', updated_at: new Date().toISOString() }] };
    assert.equal((await report({ ...canceled, cargo_order_id: '2' })).status, 200);
    assert.equal((await inspect()).run.external.status, 'ACCEPTED');
    for (const event of [canceled, canceled, created]) {
      assert.equal((await report(event)).status, 200);
    }
    const { run, events } = await inspect();
    assert.equal(run.external.status, 'CANCELLED');
    assert.equal(run.cashCollected, 0);
    assert.equal(events.length, 1);
    assert.equal(events[0].actorId, 'RAPPI_CARGO_WEBHOOK');
    const buyer = await tracking();
    assert.equal(buyer.cargoStatus, 'CON_INCIDENCIA');
    assert.equal(buyer.status, 'EN_ALISTAMIENTO');
    assert.equal(buyer.timing.startedAt, null);
    assert.equal(buyer.canCancel, true);
    const canceledOrder = await json('/orders/' + order.id + '/cancel',
      { reason: 'Cancelación solicitada por el titular de la compra ficticia' },
      { 'X-Order-Token': guestToken });
    assert.equal(canceledOrder.status, 200);
    assert.equal((await report(canceled)).status, 200);
    assert.equal((await tracking()).status, 'CANCELADO');
    assert.equal((await inspect()).events.length, 1);
    assert.equal(fixture.cargoCalls().filter(call => call.operation === 'order-create').length, 1);
    fixture.verifyNoEgress();
    console.log('PASS Kennedy: un evento de cancelación por webhook, sin reactivar por duplicados ni marcar el recaudo.');
    return;
  }
  if (autoRequestTurbo) {
    const assignment = {external_order_id:reference, cargo_order_id:1, state:'in_progress',
      storeKeeper:{id:42, first_name:'Ficticio'}};
    assert.equal((await report(assignment)).status, 200);
    assert.equal((await report(assignment)).status, 200);
    const preparing = await tracking();
    assert.equal(preparing.status, 'EN_ALISTAMIENTO');
    assert.equal(preparing.timing.startedAt, null);
    assert.equal(preparing.canCancel, false);
    assert.equal(preparing.cargoLocation, undefined);
  }
  const pickupAt = new Date().toISOString();
  const pickup = { external_order_id: reference, cargo_order_id: 1, state: 'on_the_route',
    order_update: [{ order_id: 1, core_status: 'on_the_route', updated_at: pickupAt }] };
  // Cargo may report the pickup before it sends the courier and first GPS reading.
  assert.equal((await report(pickup)).status, 200);
  const moving = await tracking();
  assert.equal(moving.status, 'EN_CAMINO');
  assert.equal(moving.timing.startedAt, pickupAt);
  assert.equal(Date.parse(moving.timing.dueAt) - Date.parse(pickupAt), expectedTripMs(quoted));
  // With a known courier and no sample yet, Cargo reports unavailable. No coordinates should be shown.
  const beforeGps = autoRequestTurbo ? {status: 'UNAVAILABLE', measuredAt: null} : undefined;
  assert.deepEqual(moving.cargoLocation, beforeGps);
  const location = { ...pickup, current_eta: 3,
    storeKeeper: { id: 42, first_name: 'Ficticio', lat: 4.62, lng: -74.14, timestamp: new Date().toISOString() } };
  assert.equal((await report({ ...location, cargo_order_id: 2 })).status, 200);
  assert.deepEqual((await tracking()).cargoLocation, beforeGps);
  assert.equal((await report(location)).status, 200);
  const located = await tracking();
  assert.equal(located.cargoLocation?.status, 'LIVE');
  assert.equal(located.cargoLocation?.etaMinutes, 3);
  assert.deepEqual(located.cargoLocation.coordinates, { lat: 4.62, lng: -74.14 });
  assert.equal(located.timing.startedAt, pickupAt);
  assert.equal(fixture.cargoCalls().filter(call => call.operation === 'order-create').length, 1);
  fixture.verifyNoEgress();
  console.log(autoRequestTurbo ? 'PASS Kennedy automático: una solicitud al reservar, sin autorizar desde Admin, reloj desde recogida.' : 'PASS público cerrado, una sola compra de Kennedy, reserva persistente y Cargo simulado al marcar listo.');
} finally {
  await fixture.dispose();
}
}
await runKennedy(true, true);
await runKennedy(true);
await runKennedy(false);
