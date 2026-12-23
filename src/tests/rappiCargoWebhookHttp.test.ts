import assert from 'node:assert/strict';
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { generateVAPIDKeys } from 'web-push';
import type { AdminOrder } from '../components/admin-next/adminClient';
import type { DeliveryQuote } from '../lib/deliveryService';
import type { Order } from '../types';
import type { CustomerTracking } from '../types/customerTracking';
import type { DispatchEvent, DispatchRun } from '../types/dispatch';
import { createThreeStoreCashFixture, expectedTripMs, testPrice, testSku, testStores } from './threeStoreCashFixture';

const secret = randomBytes(32).toString('hex');
const webPush = { ...generateVAPIDKeys(), subject: 'mailto:prueba@rdi.invalid' };
const initialUrl = 'https://cargo-tracking.rappi.com.co/eta/' + '2b'.repeat(9);
const updatedUrl = 'https://cargo-tracking.rappi.com.co/eta/' + '3c'.repeat(16);
const foreignUrl = 'https://cargo-tracking.rappi.com.co/eta/' + '4d'.repeat(16);
const fixture = await createThreeStoreCashFixture({
  respondAsCargo: true, cargoOnly: true, cargoWebhookSecret: secret, webPush, cargoCreateTrackingUrl: initialUrl,
});
const controller = new AbortController();
const suba = testStores.find(store => store.id === 'HUB_SUBA')!;
const unexpectedCode = '9031';

function assertNoDeliveryCode(...views: unknown[]) {
  const json = JSON.stringify(views);
  assert.ok(!/secretDeliveryCode|handshake_code|handshakeCode|"deliveryCode"/i.test(json), 'Una vista contiene un campo de código de entrega.');
  assert.ok(!json.includes(JSON.stringify(unexpectedCode)), 'El código de Cargo no se publica en pedidos en efectivo.');
}

async function openEvents(path: string, headers: HeadersInit) {
  const response = await fetch(fixture.origin + '/api/v1' + path, {
    headers, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
  });
  assert.equal(response.status, 200);
  return response.body!.pipeThrough(new TextDecoderStream()).getReader();
}

async function expectUpdate(reader: ReadableStreamDefaultReader<string>) {
  let event = '';
  while (!event.includes('data: changed\n\n')) {
    const next = await reader.read();
    assert.ok(!next.done, 'El canal se cerró antes de notificar el cambio');
    event += next.value;
  }
}

async function expectPush(count: number) {
  for (let attempt = 0; attempt < 40 && fixture.pushCalls().length < count; attempt++) await delay(100);
  const calls = fixture.pushCalls();
  assert.equal(calls.length, count);
  const alert = calls.at(-1)!;
  assert.equal(alert.encrypted, true);
  assert.equal(alert.authenticated, true);
  return alert;
}

try {
  await fixture.start(true);
  let token = await fixture.login();
  const items = [{ productId: testSku, quantity: 1 }];
  const quote = await fixture.request<DeliveryQuote>('/delivery/quote', {
    body: { destination: suba.destination, requestedMode: 'TURBO', items },
  });
  assert.ok(quote.confirmationToken);
  const order = await fixture.request<Order>('/orders', {
    status: 201, key: randomUUID(), body: {
      items: items.map(item => ({ ...item, price: testPrice })),
      deliveryAddress: suba.destination, deliveryMode: 'TURBO', paymentMethod: 'CASH_ON_DELIVERY',
      confirmationToken: quote.confirmationToken,
      customer: { name: 'Cliente Ficticio', email: 'cargo-prueba@rdi.invalid', phone: '3000000000', isGuest: true },
    },
  });
  assert.ok(order.guestAccessToken);
  const pushRoute = '/orders/' + order.id + '/delivery-push';
  const key = await fixture.request<{ publicKey: string }>(pushRoute, { guest: order.guestAccessToken });
  assert.deepEqual(key, { publicKey: webPush.publicKey });
  const point = createECDH('prime256v1');
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/bolt-fixture',
    keys: { p256dh: point.generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  };
  await fixture.request(pushRoute, { body: subscription, status: 403 });
  await fixture.request(pushRoute, { guest: order.guestAccessToken, status: 409,
    body: { ...subscription, endpoint: 'https://localhost/fixture' } });
  const enrolled = await fetch(fixture.origin + '/api/v1' + pushRoute, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Order-Token': order.guestAccessToken },
    body: JSON.stringify(subscription) });
  assert.equal(enrolled.status, 204);
  const readBoard = () => fixture.request<{
    orders: { id: string; dispatches: DispatchRun[] }[];
    events: DispatchEvent[];
  }>('/admin/dispatch', { token });
  const readRun = async () => (await readBoard()).orders.find(entry => entry.id === order.id)!.dispatches[0];
  const adminOrder = async () => (await fixture.request<{ order: AdminOrder }>('/bolt-admin/orders/' + order.id, { token })).order;
  const trackingRoute = '/orders/' + order.id + '/tracking';
  const tracking = async () => {
    const snapshot = await fixture.request<CustomerTracking>(trackingRoute, { guest: order.guestAccessToken });
    assertNoDeliveryCode(snapshot);
    return snapshot;
  };
  const detail = () => fixture.request<Order>('/orders/' + order.id, { guest: order.guestAccessToken });
  await fixture.request('/bolt-admin/orders/' + order.id + '/ready-for-dispatch', { token, body: {} });
  let run = await readRun();
  for (let attempt = 0; attempt < 70 && run.external?.status !== 'ACCEPTED'; attempt++) {
    await delay(100);
    run = await readRun();
  }
  assert.equal(run.external?.status, 'ACCEPTED', run.reason);
  assert.equal(run.external?.cargoWebhookReceivedAt, undefined);
  const accepted = await fetch(fixture.origin + '/api/v1' + trackingRoute, {
    headers: { 'X-Order-Token': order.guestAccessToken }, redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers.get('cache-control'), 'private, no-store');
  const acceptedBuyer = await accepted.json();
  assert.equal(acceptedBuyer.cargoTrackingUrl, initialUrl, 'El comprador puede seguir una reserva aceptada antes de asignar repartidor.');
  assert.equal(acceptedBuyer.cargoPhase, 'SEARCHING');
  const otherViews = await Promise.all([
    readBoard(), adminOrder(), fixture.request('/bolt-admin/orders?storeId=' + suba.id, { token }),
    detail(),
    fixture.request(trackingRoute, { token }), fixture.request(trackingRoute, { status: 403 }),
    fixture.request(trackingRoute, { guest: randomUUID(), status: 403 }),
  ]);
  assert.doesNotMatch(JSON.stringify(otherViews), /cargo-tracking\.rappi|cargoTrackingUrl|tracking_url/);
  assertNoDeliveryCode(order, acceptedBuyer, otherViews);

  const send = async (payload: unknown, authorization = secret, expected = 200) => {
    const response = await fetch(fixture.origin + '/api/v1/webhooks/rappi-cargo', {
      method: 'POST', signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/json', 'X-Bolt-Cargo-Token': authorization },
      body: JSON.stringify(payload),
    });
    assert.equal(response.status, expected);
    assert.equal(await response.text(), '');
  };
  const report = { external_order_id: run.id, cargo_order_id: '1', state: 'in_progress',
    requires_handshake: true, handshake_code: unexpectedCode,
    storeKeeper: { id: 42, first_name: 'Ficticio', last_name: 'NOMBRE-PRIVADO', phone: 'TELEFONO-PRIVADO' } };
  await send(report, 'credencial-incorrecta', 401);
  await send([], secret, 400);
  await send({ ...report, client: 'x'.repeat(530_000) }, secret, 413);
  await send({ ...report, cargo_order_id: '2', tracking_url: foreignUrl });
  await send({ ...report, external_order_id: 'despacho-ajeno', tracking_url: foreignUrl });
  await send({ ...report, state: 'estado_desconocido' });
  await send({ ...report, tracking_url: foreignUrl, order_update: [
    { order_id: 1, core_status: report.state, updated_at: '2000-01-01T00:00:00.000Z' },
  ] });
  assert.equal((await readRun()).external?.cargoWebhookReceivedAt, undefined);
  assert.equal((await adminOrder()).fulfillmentStatus, 'LISTO_PARA_DESPACHO');
  assert.equal((await tracking()).status, 'LISTO_PARA_DESPACHO');
  assert.equal((await tracking()).cargoTrackingUrl, initialUrl);

  const sentAt = Date.now();
  await send({ ...report, tracking_url: initialUrl.replace('.com.co/', '.com.co.invalid/'),
    order_update: [
      { order_id: 1, core_status: report.state, updated_at: new Date(sentAt).toISOString() },
      { order_id: 1, core_status: 'finding_courier', updated_at: new Date(run.external.startedAt).toISOString() },
    ] });
  const firstReceipt = (await readRun()).external?.cargoWebhookReceivedAt;
  assert.ok(firstReceipt && Number.isSafeInteger(firstReceipt) && firstReceipt >= sentAt && firstReceipt <= Date.now());
  await send(report);
  assert.equal((await readRun()).external?.cargoWebhookReceivedAt, firstReceipt);
  assert.equal((await adminOrder()).fulfillmentStatus, 'REPARTIDOR_ASIGNADO');
  assert.equal((await tracking()).status, 'REPARTIDOR_ASIGNADO');
  assert.equal((await tracking()).cargoTrackingUrl, initialUrl);
  assert.equal((await tracking()).cargoCourierVehicleType, undefined);
  // The vehicle may arrive on a separate callback without a new status or timestamp.
  const vehicleEvents = await openEvents('/orders/' + order.id + '/events', { 'X-Order-Token': order.guestAccessToken });
  await send({ ...report, storeKeeper: { ...report.storeKeeper, transport_media_type: 'MOTORBIKE' } });
  const assigned = await tracking();
  assert.equal(assigned.cargoPhase, 'ASSIGNED');
  assert.equal(assigned.cargoCourierVehicleType, 'motorbike');
  assert.equal(assigned.timing.startedAt, null);
  await expectUpdate(vehicleEvents);
  await vehicleEvents.cancel();
  const atStore = Date.now();
  await send({ ...report, state: 'in_store',
    order_update: [{ order_id: 1, core_status: 'in_store', updated_at: new Date(atStore).toISOString() }] });
  const atStoreAdmin = await adminOrder();
  assert.equal(atStoreAdmin.shipmentTimes?.courierSearchMs, sentAt - run.external.startedAt);
  assert.equal(atStoreAdmin.shipmentTimes?.storeArrivalAt, atStore);
  assert.equal(atStoreAdmin.shipmentTimes?.toStoreMs, atStore - sentAt);
  assert.equal(atStoreAdmin.timing?.startedAt, null);
  assert.equal((await tracking()).cargoMilestones?.arrivedAt, undefined, 'Llegar a la sede no significa llegar al cliente.');
  await send({ ...report, state: 'on_the_route', tracking_url: foreignUrl });
  const unclocked = await tracking();
  assert.equal(unclocked.cargoStatus, 'EN_CAMINO');
  assert.equal((await adminOrder()).cargoStatus, 'EN_CAMINO');
  assert.equal(unclocked.timing.startedAt, null);
  assert.equal(unclocked.cargoTrackingUrl, initialUrl, 'Un cambio de enlace sin fecha no reemplaza el enlace de creación.');
  assert.doesNotMatch(JSON.stringify(unclocked), /NOMBRE-PRIVADO|TELEFONO-PRIVADO/);

  const pickupAt = new Date().toISOString();
  const pickup = { ...report, state: 'on_the_route',
    order_update: [{ order_id: 1, core_status: 'on_the_route', updated_at: pickupAt }] };
  const rotated = { ...pickup, tracking_url: updatedUrl };
  await Promise.all([send(rotated), send(rotated)]);
  await send({ ...pickup, tracking_url: foreignUrl }); // Same timestamp cannot replace the verified URL.
  const clocked = await tracking();
  assert.equal(clocked.status, 'EN_CAMINO');
  assert.equal(clocked.cargoPhase, 'PICKED_UP');
  assert.equal(clocked.cargoCourierVehicleType, 'motorbike');
  assert.equal(clocked.cargoTrackingUrl, updatedUrl);
  assert.equal(clocked.cargoCourierFirstName, 'Ficticio');
  assert.doesNotMatch(JSON.stringify(clocked), /cargoWebhookReceivedAt|NOMBRE-PRIVADO|TELEFONO-PRIVADO/);
  assert.equal(clocked.timing.startedAt, pickupAt);
  assert.equal(Date.parse(clocked.timing.dueAt!) - Date.parse(pickupAt), expectedTripMs(quote));
  const enRouteAdmin = await adminOrder();
  assert.equal(enRouteAdmin.timing?.startedAt, pickupAt);
  assert.equal(clocked.secretDeliveryCode, undefined, 'El cliente de Cargo en efectivo no recibe PIN en tránsito.');
  assertNoDeliveryCode(await detail(), enRouteAdmin, await readBoard());
  await fixture.stop();
  await fixture.start(true);
  token = await fixture.login();
  assert.equal((await tracking()).cargoTrackingUrl, updatedUrl, 'El reinicio debe conservar el enlace vigente del despacho.');
  const approach = (eta: number) => ({
    ...pickup, current_eta: eta,
    storeKeeper: { ...pickup.storeKeeper, lat: 4.74, lng: -74.07, timestamp: new Date().toISOString() },
  });
  await send(approach(3));
  assert.equal((await tracking()).cargoLocation?.etaMinutes, 3);
  assert.ok((await expectPush(1)).ttl <= 45);
  await send(approach(1));
  assert.ok((await expectPush(2)).ttl <= 30);
  await send({ ...pickup, state: 'arrive' });
  assert.ok((await expectPush(3)).ttl <= 120);
  assert.ok((await tracking()).cargoMilestones?.arrivedAt);

  const providerEvents = async () => (await readBoard()).events
    .filter(event => event.dispatchId === run.id && event.type.startsWith('EXTERNAL_PROVIDER_'))
    .map(event => [event.type, event.actorId]);
  const guestToken = order.guestAccessToken;
  const orderEvents = () => Promise.all([
    openEvents('/bolt-admin/orders/events?storeId=' + suba.id, { Authorization: 'Bearer ' + token }),
    openEvents('/orders/' + order.id + '/events', { 'X-Order-Token': guestToken }),
  ]);
  // Cargo can include a delivery timestamp and a cash instruction while the order is still under review.
  const reviewAt = new Date().toISOString();
  const review = { ...rotated, state: 'pending_review', delivered_at: reviewAt, collect_cash: 1,
    order_update: [...pickup.order_update, { order_id: '1', core_status: 'pending_review', updated_at: reviewAt }] };
  const reviewEvents = await orderEvents();
  await Promise.all([send(review), send(review)]);
  await Promise.all(reviewEvents.map(expectUpdate));
  await send(approach(1)); // An older route update with a fresh GPS reading must not reopen the trip.
  await send({ ...pickup, state: 'arrive' });
  const [reviewAdmin, reviewBuyer, reviewing] = await Promise.all([adminOrder(), tracking(), readRun()]);
  assert.equal(reviewAdmin.cargoStatus, 'PENDIENTE_REVISION');
  assert.equal(reviewAdmin.dispatch?.cargoWebhookReceivedAt, firstReceipt);
  assert.equal(reviewBuyer.cargoStatus, 'PENDIENTE_REVISION');
  assert.equal(reviewBuyer.cargoMilestones?.deliveredAt, undefined);
  assert.equal(reviewBuyer.cargoLocation, undefined);
  assert.equal(reviewBuyer.cargoTrackingUrl, undefined);
  assert.equal(reviewBuyer.cargoCourierFirstName, undefined);
  assert.equal(reviewBuyer.cargoCourierVehicleType, undefined);
  assert.equal(reviewBuyer.cargoPhase, undefined);
  assert.equal(reviewAdmin.shipmentTimes?.journeyMs, undefined);
  assert.equal(reviewBuyer.secretDeliveryCode, undefined);
  assertNoDeliveryCode(reviewAdmin, reviewing);
  assert.equal(reviewBuyer.canCancel, false);
  assert.equal(reviewAdmin.payment?.status, 'PENDIENTE');
  assert.equal(reviewing.external?.providerStage, 'PENDING_REVIEW');
  assert.equal(reviewing.external?.cargoWebhookReceivedAt, firstReceipt);
  assert.notEqual(reviewing.status, 'INCIDENT');
  assert.equal(reviewing.cashCollected, 0);
  const reviewTransitions = [
    ['EXTERNAL_PROVIDER_PICKED_UP', 'RAPPI_CARGO_WEBHOOK'],
    ['EXTERNAL_PROVIDER_PENDING_REVIEW', 'RAPPI_CARGO_WEBHOOK'],
  ];
  assert.deepEqual(await providerEvents(), reviewTransitions);
  const closeDelivery = (body: { collectedCOP?: number; collectionReference?: string }, status = 200) =>
    fixture.request<{ code?: string; ok?: boolean }>('/admin/dispatch/' + run.id + '/cargo/delivery', { token, status, body });
  const receipt = { collectedCOP: order.totals.total, collectionReference: 'recibo-ficticio' };
  assert.equal((await closeDelivery(receipt, 409)).code, 'CARGO_PROOF_PENDING');
  assert.equal((await readRun()).cashCollected, 0);
  await delay(1200); // Allow at least one notification worker tick before the final callback.
  assert.equal(fixture.pushCalls().length, 3, 'Una revisión no debe generar un aviso de entrega');

  const [adminEvents, buyerEvents] = await orderEvents();
  const deliveredAt = Date.now();
  const delivered = { ...rotated, state: 'delivered_to_user',
    order_update: [...review.order_update, { order_id: '1', core_status: 'delivered_to_user', updated_at: new Date(deliveredAt).toISOString() }],
    delivered_at: reviewAt, collect_cash: 1 };
  await Promise.all([send(delivered), send(delivered)]);
  assert.ok((await expectPush(4)).ttl > 120);
  await Promise.all([expectUpdate(adminEvents), expectUpdate(buyerEvents)]);
  controller.abort();
  const reported = await adminOrder();
  assert.equal(reported.cargoStatus, 'ENTREGADO');
  assert.equal(reported.shipmentTimes?.storeArrivalAt, atStore);
  assert.equal(reported.shipmentTimes?.journeyMs, deliveredAt - Date.parse(pickupAt));
  assert.equal(reported.shipmentTimes?.totalMs, deliveredAt - Date.parse(order.createdAt));
  assert.equal(reported.payment?.status, 'PENDIENTE');
  const buyer = await tracking();
  assert.equal(buyer.cargoStatus, 'ENTREGADO');
  assert.equal(buyer.cargoPhase, undefined);
  assert.equal(buyer.cargoCourierVehicleType, undefined);
  assert.equal(buyer.secretDeliveryCode, undefined);
  assertNoDeliveryCode(reported, await detail(), await readBoard());
  assert.equal(buyer.cargoLocation, undefined);
  assert.equal(buyer.cargoTrackingUrl, undefined);
  assert.equal((await readRun()).cashCollected, 0);

  await fixture.stop();
  await fixture.start(true);
  token = await fixture.login();
  await send(pickup);
  await send(review);
  await send(delivered);
  assert.equal((await tracking()).cargoStatus, 'ENTREGADO');
  assert.equal((await tracking()).cargoTrackingUrl, undefined);
  assert.equal((await adminOrder()).payment?.status, 'PENDIENTE');
  assert.equal((await readRun()).external?.cargoWebhookReceivedAt, firstReceipt);
  assert.deepEqual(await providerEvents(), [...reviewTransitions, ['EXTERNAL_PROVIDER_DELIVERED', 'RAPPI_CARGO_WEBHOOK']]);
  assert.equal(fixture.cargoCalls().filter(call => call.operation === 'order-create').length, 1);
  assert.equal((await closeDelivery({ collectedCOP: receipt.collectedCOP }, 409)).code, 'CARGO_PROOF_PENDING');
  assert.equal((await closeDelivery({ collectionReference: receipt.collectionReference }, 400)).code, 'CASH_MISMATCH');
  assert.equal((await closeDelivery({ ...receipt, collectedCOP: receipt.collectedCOP - 1 }, 400)).code, 'CASH_MISMATCH');
  assert.equal((await readRun()).cashCollected, 0);
  assert.equal((await detail()).payment.status, 'PENDIENTE');
  assert.equal((await closeDelivery(receipt)).ok, true);
  await send(pickup);
  assert.equal((await tracking()).status, 'ENTREGADO');
  assert.equal((await tracking()).secretDeliveryCode, undefined);
  const paid = await adminOrder();
  assert.equal(paid.payment?.status, 'APROBADO');
  assert.deepEqual(paid.shipmentTimes, reported.shipmentTimes, 'La conciliación posterior no debe alargar el trayecto.');
  const [closedRun, closedOrder] = await Promise.all([readRun(), detail()]);
  assert.equal(closedRun.cashCollected, order.totals.total);
  assert.equal(closedRun.external?.cashCollectionReference, receipt.collectionReference);
  assert.equal(closedRun.external?.bankReceipt, undefined);
  assert.equal(closedOrder.payment.cashToCollect, 0);
  assert.equal(closedOrder.payment.cashSettled, false, 'El comprobante de recaudo no liquida el dinero en el banco.');
  assertNoDeliveryCode(closedRun, closedOrder);
  await delay(1200);
  assert.equal(fixture.pushCalls().length, 4);
  assert.equal(new Set(fixture.pushCalls().map(alert => alert.topic)).size, 1);
  fixture.verifyNoEgress();
  console.log('PASS webhook Cargo, cuatro avisos Web Push cifrados, reinicio sin duplicados y recaudo por comprobar.');
} finally {
  controller.abort();
  await fixture.dispose();
}
