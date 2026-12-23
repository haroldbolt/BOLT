import assert from 'node:assert/strict';
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { generateVAPIDKeys } from 'web-push';
import type { AdminOrder } from '../components/admin-next/adminClient';
import type { DeliveryQuote } from '../lib/deliveryService';
import { kennedyCabanosSku } from '../lib/kennedyCheckout';
import type { Order, Product } from '../types';
import type { CustomerTracking } from '../types/customerTracking';
import type { DispatchRun } from '../types/dispatch';
import { createThreeStoreCashFixture, expectedTripMs, testStores } from './threeStoreCashFixture';

// Real server and scheduler. Only the outbound Cargo and Web Push transports are simulated.
const code = randomBytes(32).toString('base64url');
const fixture = await createThreeStoreCashFixture({
  cargoOnly: true, respondAsCargo: true, autoRequestTurbo: true,
  kennedyCode: code, kennedyPrice: 19_600, kennedyGrams: 40,
  webPush: { ...generateVAPIDKeys(), subject: 'mailto:prueba@rdi.invalid' },
});
const events = new AbortController();
const kennedy = testStores.find(store => store.id === 'HUB_KENNEDY')!;
const statusCalls = () => fixture.cargoCalls().filter(call => call.operation === 'order-status');
const bookings = () => fixture.cargoCalls().filter(call => call.operation === 'order-create').map(call => call.reference);

async function request(path: string, status: number, headers: Record<string, string> = {}, body?: unknown) {
  const response = await fetch(fixture.origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...fixture.edge, ...headers, ...(body instanceof URLSearchParams ? {} : { 'Content-Type': 'application/json' }) },
    body: body instanceof URLSearchParams ? body : JSON.stringify(body),
    redirect: 'manual', signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, status, path);
  return response;
}

async function read<T>(path: string, headers: Record<string, string>, body?: unknown, status = 200): Promise<T> {
  return (await request('/api/v1' + path, status, headers, body)).json();
}

function cookie(response: Response, name: string) {
  const value = response.headers.getSetCookie().find(line => line.startsWith('__Host-' + name + '='));
  assert.ok(value);
  return value.split(';')[0];
}

async function waitForCount(count: () => number, expected: number, seconds: number, label: string) {
  const deadline = Date.now() + seconds * 1000;
  while (count() < expected && Date.now() < deadline) await delay(100);
  assert.equal(count(), expected, label);
}

async function observe(path: string, headers: Record<string, string>) {
  const response = await fetch(fixture.origin + '/api/v1' + path, {
    headers: { ...fixture.edge, ...headers }, redirect: 'error',
    signal: AbortSignal.any([events.signal, AbortSignal.timeout(30_000)]),
  });
  assert.equal(response.status, 200);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  return async () => {
    let data = '';
    while (!data.includes('data: changed\n\n')) {
      const next = await reader.read();
      assert.ok(!next.done, 'Se cerró el canal sin avisar del cambio');
      data += next.value;
    }
    await reader.cancel();
  };
}

try {
  await fixture.start(false);
  const { pilot } = await read<{ pilot: { checkoutHold: string; tracking: Record<string, boolean> } }>('/health', {});
  assert.equal(pilot.checkoutHold, 'RAPPI_CASH_UNCONFIRMED');
  assert.deepEqual(pilot.tracking, { cargoPolling: true, webhookReceiver: false, cargoMap: true, deliveryPush: true });
  const Cookie = cookie(await request('/prueba-kennedy', 303, {}, new URLSearchParams({ code })), 'bolt-kennedy');
  const pack = (await read<Product[]>('/catalog', { Cookie })).find(product => product.sku === kennedyCabanosSku)!;
  const items = [{ productId: pack.id, quantity: 1, price: pack.price }];
  const quote = await read<DeliveryQuote>('/delivery/quote', { Cookie }, {
    destination: kennedy.destination, requestedMode: 'TURBO', items,
  });
  assert.equal(quote.cargoDuringPreparation, true);
  const proof = cookie(await request('/api/v1/checkout/attempt', 204, { Cookie }, {}), 'bolt_checkout_attempt');
  const courier = { id: 42, first_name: 'Ficticio Segundo', last_name: 'ApellidoReservado', transport_media_type: 'motorbike' };
  const trackingUrl = 'https://cargo-tracking.rappi.com.co/eta/' + '1a'.repeat(16);
  // Cargo can send an unsolicited handshake code. It must not reach either cash order view.
  const assignment = { cargo_order_id: '1', state: 'in_progress', storeKeeper: courier, handshake_code: '8043' };
  const assertNoDeliveryCode = (...views: unknown[]) => {
    const json = JSON.stringify(views);
    assert.ok(!/secretDeliveryCode|handshake_code|handshakeCode|"deliveryCode"/i.test(json), 'Una vista contiene un campo de código de entrega.');
    assert.ok(!json.includes(JSON.stringify(assignment.handshake_code)), 'El código de Cargo no se publica en pedidos en efectivo.');
  };
  // This fixture's order-create omitted the URL. Only order-status can supply it.
  fixture.setCargoStatus({ ...assignment, tracking_url: trackingUrl });
  assert.deepEqual(bookings(), [], 'Cotizar no debe iniciar una búsqueda de repartidor.');
  const headers = { Cookie: Cookie + '; ' + proof, 'Idempotency-Key': randomUUID() };
  const body = {
    items, deliveryAddress: kennedy.destination, deliveryMode: 'TURBO', paymentMethod: 'CASH_ON_DELIVERY',
    confirmationToken: quote.confirmationToken,
    customer: { name: 'Cliente Ficticio', email: 'prueba@rdi.invalid', phone: '3000000000', isGuest: true },
  };
  const order = await read<Order>('/orders', headers, body, 201);
  assert.equal(order.fulfillmentStatus, 'EN_ALISTAMIENTO');
  assert.ok(order.guestAccessToken);
  assert.equal((await read<Order>('/orders', headers, body)).id, order.id);
  const guest = { 'X-Order-Token': order.guestAccessToken };
  const path = '/orders/' + order.id;
  const point = createECDH('prime256v1');
  await request('/api/v1' + path + '/delivery-push', 204, guest, {
    endpoint: 'https://fcm.googleapis.com/fcm/send/bolt-fixture',
    keys: { p256dh: point.generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  });

  // Do not open Admin or read tracking until the server has polled on its own.
  await waitForCount(() => statusCalls().length, 1, 12, 'Primera consulta automática');
  assert.deepEqual(bookings(), [statusCalls()[0].reference], 'Se debe consultar el único despacho creado al confirmar.');
  const token = (await read<{ token: string }>('/auth/login', {}, fixture.adminCredentials)).token;
  const staff = { Authorization: 'Bearer ' + token };
  const tracking = async () => {
    const snapshot = await read<CustomerTracking>(path + '/tracking', guest);
    assertNoDeliveryCode(snapshot);
    return snapshot;
  };
  const admin = async () => (await read<{ order: AdminOrder }>('/bolt-admin' + path, staff)).order;
  const dispatch = async () => {
    const board = await read<{ orders: { id: string; dispatches: DispatchRun[] }[] }>('/admin/dispatch', staff);
    return board.orders.find(entry => entry.id === order.id)!.dispatches[0];
  };
  const assigned = await dispatch();
  assert.equal(assigned.external?.status, 'ASSIGNED', assigned.reason);
  const [waiting, preparing] = await Promise.all([tracking(), admin()]);
  assertNoDeliveryCode(order, assigned, preparing);
  assert.equal(waiting.status, 'EN_ALISTAMIENTO');
  assert.equal(waiting.cargoPhase, 'ASSIGNED');
  assert.equal(waiting.cargoCourierVehicleType, 'motorbike');
  assert.equal(preparing.fulfillmentStatus, waiting.status);
  assert.deepEqual(bookings(), [assigned.id]);
  assert.equal(preparing.dispatch?.id, assigned.id);
  assert.deepEqual(waiting.dispatches?.map(run => run.id), [assigned.id]);
  assert.equal(waiting.cargoTrackingUrl, trackingUrl);
  assert.doesNotMatch(JSON.stringify([order, assigned, preparing]), /cargo-tracking\.rappi|cargoTrackingUrl|tracking_url/);
  assert.equal(waiting.dispatches?.[0].driverConfirmed, true);
  assert.equal(waiting.cargoCourierFirstName, 'Ficticio');
  assert.equal(preparing.dispatch?.driverName, 'Ficticio');
  assert.doesNotMatch(JSON.stringify([waiting, preparing]), /Segundo|ApellidoReservado/);
  assert.equal(waiting.timing.startedAt, null);
  assert.equal(preparing.dispatch?.status, 'ASSIGNED');
  assert.equal(preparing.timing?.startedAt, null);
  const changes = () => Promise.all([
    observe('/bolt-admin/orders/events?storeId=' + kennedy.id, staff),
    observe(path + '/events', guest),
  ]);
  const readyEvents = await changes();
  const markReady = () => read('/bolt-admin' + path + '/ready-for-dispatch', staff, { packageConfirmed: true });
  await Promise.all([markReady(), markReady()]);
  await Promise.all(readyEvents.map(readChange => readChange()));
  const [readyBuyer, readyAdmin, readyRun] = await Promise.all([tracking(), admin(), dispatch()]);
  assert.ok(readyBuyer.timing.stages.prepCompletedAt);
  assert.equal(readyBuyer.cargoPhase, 'ASSIGNED');
  assert.equal(readyBuyer.cargoCourierVehicleType, waiting.cargoCourierVehicleType);
  assert.equal(readyAdmin.timing?.stages.prepCompletedAt, readyBuyer.timing.stages.prepCompletedAt);
  assert.equal(readyAdmin.fulfillmentStatus, readyBuyer.status);
  assert.equal(readyRun.id, assigned.id);
  assert.equal(readyRun.assignedAt, assigned.assignedAt);
  assert.equal(readyRun.external?.status, 'ASSIGNED');
  assert.equal(readyAdmin.dispatch?.id, assigned.id);
  assert.equal(readyAdmin.dispatch?.driverName, preparing.dispatch?.driverName);
  assert.equal(readyBuyer.cargoCourierFirstName, waiting.cargoCourierFirstName);
  assert.equal(readyBuyer.cargoTrackingUrl, trackingUrl);
  assert.deepEqual(readyBuyer.dispatches?.map(run => run.id), [assigned.id]);
  assert.equal(readyBuyer.timing.startedAt, null);
  assert.equal(readyAdmin.timing?.startedAt, null);
  assertNoDeliveryCode(readyAdmin, readyRun);
  assert.deepEqual(bookings(), [assigned.id]);
  console.log('PASS Kennedy conserva el despacho al repetir la confirmación y marcarlo preparado, sin iniciar el reloj.');

  const pickedUp = new Date().toISOString();
  const history = [{ order_id: 1, core_status: 'on_the_route', updated_at: pickedUp }];
  const approach = (eta: number) => ({
    ...assignment, state: 'on_the_route', current_eta: eta, order_update: history,
    storeKeeper: { ...courier, ...kennedy.destination.coordinates, timestamp: new Date().toISOString() },
  });
  const nextPoll = async (status: Record<string, unknown>) => {
    const expected = statusCalls().length + 1;
    fixture.setCargoStatus(status);
    await waitForCount(() => statusCalls().length, expected, 25, 'Sondeo ' + expected);
  };
  const expectPush = async (expected: number) => {
    await waitForCount(() => fixture.pushCalls().length, expected, 6, 'Aviso ' + expected);
    const push = fixture.pushCalls().at(-1)!;
    assert.ok(push.encrypted && push.authenticated);
    return push.ttl;
  };

  // A short journey can already be inside the three-minute window at pickup.
  await nextPoll(approach(3));
  const first = await tracking();
  assert.equal(first.status, 'EN_CAMINO');
  assert.equal(first.cargoPhase, 'PICKED_UP');
  assert.equal(first.cargoCourierVehicleType, 'motorbike');
  assert.equal(first.secretDeliveryCode, undefined);
  const enRouteAdmin = await admin();
  assertNoDeliveryCode(enRouteAdmin, await dispatch(), await read<Order>(path, guest));
  assert.equal(first.cargoTrackingUrl, trackingUrl, 'Omitir el enlace en otro sondeo no invalida el primero.');
  assert.equal(first.cargoCourierFirstName, 'Ficticio');
  assert.equal(first.timing.startedAt, pickedUp);
  assert.equal(Date.parse(first.timing.dueAt!) - Date.parse(pickedUp), expectedTripMs(quote));
  assert.equal(enRouteAdmin.timing?.startedAt, pickedUp);
  assert.equal(first.cargoLocation?.status, 'LIVE', 'La primera consulta con recogida debe conservar su GPS');
  assert.deepEqual(first.cargoLocation.coordinates, kennedy.destination.coordinates);
  assert.equal(first.cargoLocation.etaMinutes, 3);
  assert.ok((await expectPush(1)) <= 45);

  await nextPoll(approach(1));
  assert.equal((await tracking()).cargoLocation?.etaMinutes, 1);
  assert.ok((await expectPush(2)) <= 30);
  await nextPoll({ ...approach(0), state: 'arrive' });
  assert.ok((await tracking()).cargoMilestones?.arrivedAt);
  assert.ok((await expectPush(3)) <= 120);
  // An incomplete report must keep polling even if it contains a delivery date.
  const reviewAt = new Date().toISOString();
  const reviewHistory = [...history, { order_id: 1, core_status: 'pending_review', updated_at: reviewAt }];
  await nextPoll({ ...assignment, state: 'pending_review', delivered_at: reviewAt, collect_cash: 1,
    payment_method: 'CASH', order_update: reviewHistory });
  const [inReview, reviewing, reviewingRun, summary] = await Promise.all([
    tracking(), admin(), dispatch(), read<Order>(path, guest),
  ]);
  assert.equal(inReview.cargoStatus, 'PENDIENTE_REVISION');
  assert.equal(inReview.cargoPhase, undefined);
  assert.equal(inReview.cargoCourierVehicleType, undefined);
  assert.equal(inReview.cargoTrackingUrl, undefined);
  assert.equal(summary.cargoStatus, 'PENDIENTE_REVISION');
  assert.equal(reviewing.cargoStatus, 'PENDIENTE_REVISION');
  assert.equal(inReview.secretDeliveryCode, undefined);
  assertNoDeliveryCode(reviewing, reviewingRun, summary);
  assert.equal(inReview.cargoLocation, undefined);
  assert.equal(inReview.locationStatus, 'NOT_IN_TRANSIT');
  assert.equal(reviewingRun.external?.cargoWebhookReceivedAt, undefined);
  assert.equal(reviewingRun.status, 'PICKED_UP');
  assert.equal(reviewingRun.cashCollected, 0);
  assert.equal(reviewing.payment?.status, 'PENDIENTE');
  assert.equal(fixture.pushCalls().length, 3);
  const [adminEvent, guestEvent] = await changes();
  // The same order can finish at status 3 without a later delivered_to_user event.
  await nextPoll({ ...assignment, state: 'pending_review', order_status_id: 3, state_detail: 'pending_review',
    delivered_at: reviewAt, collect_cash: 1, payment_method: 'CASH', order_update: reviewHistory });
  await Promise.all([adminEvent(), guestEvent()]);
  events.abort();
  assert.ok((await expectPush(4)) > 120);
  const completed = await tracking();
  assert.equal(completed.cargoStatus, 'ENTREGADO');
  assert.equal(completed.cargoPhase, undefined);
  assert.equal(completed.cargoCourierVehicleType, undefined);
  assert.equal(completed.secretDeliveryCode, undefined);
  assert.equal(completed.cargoMilestones?.deliveredAt, Date.parse(reviewAt));
  assert.equal(completed.timing.stages.deliveredAt, reviewAt);
  assert.equal(completed.cargoTrackingUrl, undefined);
  assert.equal(completed.cargoLocation, undefined);
  const reported = await admin();
  assert.equal(reported.cargoStatus, 'ENTREGADO');
  assert.equal(reported.timing?.stages.deliveredAt, reviewAt);
  assert.equal(reported.shipmentTimes?.journeyMs, Date.parse(reviewAt) - Date.parse(pickedUp));
  assert.equal(completed.cargoCourierFirstName, undefined);
  assert.equal(reported.dispatch?.driverName, undefined);
  assert.equal(reported.payment?.status, 'PENDIENTE');
  const closedRun = await dispatch();
  const closedSummary = await read<Order>(path, guest);
  assertNoDeliveryCode(reported, closedRun, closedSummary);
  assert.equal(closedRun.cashCollected, 0);
  assert.equal(closedRun.external?.bankReceipt, undefined);
  assert.equal(closedSummary.payment.cashSettled, false);
  const polls = statusCalls().length;
  assert.equal(polls, 6);
  await delay(17_000);
  assert.equal(statusCalls().length, polls, 'No se debe seguir consultando tras la entrega');
  assert.ok(statusCalls().every(call => call.reference === assigned.id));
  assert.deepEqual(bookings(), [assigned.id]);
  assert.ok(!fixture.cargoCalls().some(call => call.operation === 'order-cancel'));
  assert.equal(fixture.pushCalls().length, 4);
  fixture.verifyNoEgress();
  console.log('PASS Kennedy: solo sondeo, GPS en la recogida, cuatro avisos y entrega en Cliente y Admin sin duplicar ni cobrar.');
} finally {
  events.abort();
  await fixture.dispose();
}
