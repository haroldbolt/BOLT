import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { AdminOrder } from '../components/admin-next/adminClient';
import type { DeliveryQuote } from '../lib/deliveryService';
import type { Order } from '../types';
import type { CustomerTracking } from '../types/customerTracking';
import type { DispatchRun } from '../types/dispatch';
import { createThreeStoreCashFixture, testPrice, testSku, testStores } from './threeStoreCashFixture';

const secret = randomBytes(32).toString('hex');
const fixture = await createThreeStoreCashFixture({ respondAsCargo: true, cargoOnly: true, cargoWebhookSecret: secret });
const controller = new AbortController();
const suba = testStores.find(store => store.id === 'HUB_SUBA')!;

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
  const readRun = async () => {
    const { orders } = await fixture.request<{ orders: { id: string; dispatches: DispatchRun[] }[] }>('/admin/dispatch', { token });
    return orders.find(entry => entry.id === order.id)!.dispatches[0];
  };
  const adminOrder = async () => (await fixture.request<{ order: AdminOrder }>('/bolt-admin/orders/' + order.id, { token })).order;
  const tracking = () => fixture.request<CustomerTracking>('/orders/' + order.id + '/tracking', { guest: order.guestAccessToken });
  await fixture.request('/bolt-admin/orders/' + order.id + '/ready-for-dispatch', { token, body: {} });
  let run = await readRun();
  for (let attempt = 0; attempt < 70 && run.external?.status !== 'ACCEPTED'; attempt++) {
    await delay(100);
    run = await readRun();
  }
  assert.equal(run.external?.status, 'ACCEPTED', run.reason);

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
    storeKeeper: { id: 42, first_name: 'NOMBRE-PRIVADO', phone: 'TELEFONO-PRIVADO' } };
  await send(report, 'credencial-incorrecta', 401);
  await send([], secret, 400);
  await send({ ...report, client: 'x'.repeat(530_000) }, secret, 413);
  await send({ ...report, cargo_order_id: '2' });
  await send({ ...report, external_order_id: 'despacho-ajeno' });
  assert.equal((await adminOrder()).fulfillmentStatus, 'LISTO_PARA_DESPACHO');
  assert.equal((await tracking()).status, 'LISTO_PARA_DESPACHO');

  await send(report);
  assert.equal((await adminOrder()).fulfillmentStatus, 'REPARTIDOR_ASIGNADO');
  assert.equal((await tracking()).status, 'REPARTIDOR_ASIGNADO');
  await send({ ...report, state: 'on_the_route' });
  const unclocked = await tracking();
  assert.equal(unclocked.cargoStatus, 'EN_CAMINO');
  assert.equal((await adminOrder()).cargoStatus, 'EN_CAMINO');
  assert.equal(unclocked.timing.startedAt, null);
  assert.doesNotMatch(JSON.stringify(unclocked), /NOMBRE-PRIVADO|TELEFONO-PRIVADO/);

  const pickupAt = new Date().toISOString();
  const pickup = { ...report, state: 'on_the_route',
    order_update: [{ order_id: 1, core_status: 'on_the_route', updated_at: pickupAt }] };
  await Promise.all([send(pickup), send(pickup)]);
  const clocked = await tracking();
  assert.equal(clocked.status, 'EN_CAMINO');
  assert.equal(clocked.timing.startedAt, pickupAt);
  assert.equal(Date.parse(clocked.timing.dueAt!) - Date.parse(pickupAt), 35 * 60_000);
  assert.equal((await adminOrder()).timing?.startedAt, pickupAt);
  const pin = clocked.secretDeliveryCode;
  assert.ok(pin);

  const [adminEvents, buyerEvents] = await Promise.all([
    openEvents('/bolt-admin/orders/events?storeId=' + suba.id, { Authorization: 'Bearer ' + token }),
    openEvents('/orders/' + order.id + '/events', { 'X-Order-Token': order.guestAccessToken }),
  ]);
  const delivered = { ...pickup, state: 'delivered_to_user',
    order_update: [...pickup.order_update, { order_id: '1', core_status: 'delivered_to_user', updated_at: new Date().toISOString() }],
    collect_cash: order.totals.total };
  await send(delivered);
  await Promise.all([expectUpdate(adminEvents), expectUpdate(buyerEvents)]);
  controller.abort();
  const reported = await adminOrder();
  assert.equal(reported.cargoStatus, 'ENTREGADO');
  assert.equal(reported.payment?.status, 'PENDIENTE');
  const buyer = await tracking();
  assert.equal(buyer.cargoStatus, 'ENTREGADO');
  assert.equal(buyer.cargoLocation, undefined);
  assert.equal((await readRun()).cashCollected, 0);

  await fixture.stop();
  await fixture.start(true);
  token = await fixture.login();
  await send(pickup);
  await send(delivered);
  assert.equal((await tracking()).cargoStatus, 'ENTREGADO');
  assert.equal((await adminOrder()).payment?.status, 'PENDIENTE');
  assert.equal(fixture.cargoCalls().filter(call => call.operation === 'order-create').length, 1);
  await fixture.request('/admin/dispatch/' + run.id + '/cargo/delivery', { token, status: 409,
    body: { deliveryCode: pin, collectedCOP: order.totals.total } });
  await fixture.request('/admin/dispatch/' + run.id + '/cargo/delivery', { token,
    body: { deliveryCode: pin, collectedCOP: order.totals.total, collectionReference: 'recibo-ficticio' } });
  await send(pickup);
  assert.equal((await tracking()).status, 'ENTREGADO');
  assert.equal((await adminOrder()).payment?.status, 'APROBADO');
  assert.equal((await readRun()).cashCollected, order.totals.total);
  fixture.verifyNoEgress();
  console.log('PASS webhook Cargo con autenticación, aislamiento por despacho, avisos a Admin y Cliente, reloj de recogida, reinicio y recaudo por comprobar.');
} finally {
  controller.abort();
  await fixture.dispose();
}
