import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { DeliveryQuote } from '../lib/deliveryService';
import type { Order, ScheduledDeliveryWindow } from '../types';
import type { CustomerTracking } from '../types/customerTracking';
import type { DispatchRun } from '../types/dispatch';
import { createThreeStoreCashFixture, expectedTripMs, testPrice, testSku, testStores } from './threeStoreCashFixture';

// The isolated adapter receives synthetic responses in-process; the fixture forbids all outgoing sockets.
const app = await createThreeStoreCashFixture({ respondAsCargo: true });
try {
  await app.start(true);
  const token = await app.login();
  const item = { productId: testSku, quantity: 1 };
  const quote = (destination: typeof testStores[number]['destination'], requestedMode: 'TURBO' | 'PROGRAMADO') =>
    app.request<DeliveryQuote>('/delivery/quote', { body: { destination, requestedMode, items: [item] } });
  const coordinator = () => app.request<{
    providers: { id: string; enabled: boolean }[];
    orders: { id: string; dispatches: DispatchRun[] }[];
  }>('/admin/dispatch', { token });
  assert.ok((await coordinator()).providers.some(p => p.id === 'rappi' && p.enabled));
  for (const { destination } of testStores) {
    for (const mode of ['TURBO', 'PROGRAMADO'] as const) {
      const result = await quote(destination, mode);
      assert.equal(result.territoryInfo?.isCovered, true);
      assert.equal(result.reasonCode, 'NO_AVAILABLE_VEHICLES', result.message);
      assert.equal(result.recommendedMode, null);
      assert.ok(!result.confirmationToken);
      assert.deepEqual(result.transportPlan?.shipments, []);
    }
  }
  assert.deepEqual((await coordinator()).orders, []);
  assert.deepEqual(app.cargoCalls(), []);

  const fleet = await app.registerFleet(token);
  const suba = testStores.find(s => s.id === 'HUB_SUBA')!;
  const local = await quote(suba.destination, 'TURBO');
  assert.equal(local.recommendedMode, 'TURBO', local.message);
  assert.ok(local.confirmationToken);
  const buy = (confirmationToken: string, email: string, scheduledWindow?: ScheduledDeliveryWindow) =>
    app.request<Order>('/orders', { key: randomUUID(), status: 201, body: {
      items: [{ ...item, price: testPrice }], deliveryAddress: suba.destination,
      deliveryMode: scheduledWindow ? 'PROGRAMADO' : 'TURBO', confirmationToken, scheduledWindow,
      customer: { name: 'Cliente Ficticio', phone: '3000000000', email, isGuest: true },
      paymentMethod: 'CASH_ON_DELIVERY',
    } });
  const created = await buy(local.confirmationToken, 'cliente@rdi.invalid');
  const scheduled = await quote(suba.destination, 'PROGRAMADO');
  const slot = scheduled.scheduledSlots.find(slot => slot.availableCapacity > 0 && !slot.cutoffPassed);
  assert.ok(slot);
  const otherQuote = await app.request<DeliveryQuote>('/delivery/quote', { body: {
    destination: suba.destination, requestedMode: 'PROGRAMADO', items: [item], scheduledWindow: slot,
  } });
  assert.ok(otherQuote.confirmationToken);
  const other = await buy(otherQuote.confirmationToken, 'otro@rdi.invalid', slot);
  assert.ok(created.guestAccessToken && other.guestAccessToken && created.guestAccessToken !== other.guestAccessToken);
  assert.equal(created.storeId, suba.id);
  assert.equal(created.fulfillmentStatus, 'EN_ALISTAMIENTO');
  assert.deepEqual(app.cargoCalls(), []);

  // The vehicle used by checkout leaves its shift before the goods are prepared.
  await app.request('/driver/shift', { token: fleet.get(suba.id), body: { action:'END' } });
  const operations = '/bolt-admin/orders/' + created.id;
  await app.request(operations + '/start-preparation', { token, body: {} });
  assert.deepEqual(app.cargoCalls(), []);
  await app.request(operations + '/ready-for-dispatch', { token, body: {} });
  const readRun = async () => (await coordinator()).orders.find(o => o.id === created.id)?.dispatches[0];
  let run = await readRun();
  for (let attempt = 0; attempt < 60 && run?.external?.status !== 'ACCEPTED'; attempt++) {
    await delay(100);
    run = await readRun();
  }
  assert.equal(run?.external?.status, 'ACCEPTED', run?.reason);
  const id = run!.id;
  assert.equal(run?.external?.key, id);
  assert.equal(run?.cashCollected, 0);
  assert.ok(!run?.driverId && !run?.deliveredAt);
  assert.ok(!run?.external?.bankReceipt);
  await app.request('/admin/dispatch/' + id + '/search', { token, body: {} });
  assert.deepEqual(app.cargoCalls().filter(call => call.operation !== 'order-status'), [
    { operation: 'order-validate' },
    { operation: 'order-create', reference: id },
  ]);
  const persisted = await app.request<Order>('/orders/' + created.id, { token });
  assert.equal(persisted.storeId, suba.id);
  assert.equal(persisted.fulfillmentStatus, 'LISTO_PARA_DESPACHO');
  assert.equal(persisted.payment.cashToCollect, created.totals.total);
  assert.equal(persisted.payment.status, 'PENDIENTE');

  const route = '/orders/' + created.id + '/tracking';
  const guestCredentials = { guest: created.guestAccessToken };
  const reconcile = () => app.request('/admin/dispatch/' + id + '/reconcile', { token, body: {} });
  const courier = { id: 7912345, first_name: 'NOMBRE-PRIVADO', phone: 'TELEFONO-PRIVADO' };
  app.setCargoStatus({ state: 'in_store', storeKeeper: courier });
  await reconcile();
  app.setCargoStatus({ state: 'on_the_route', storeKeeper: courier });
  await reconcile();
  const beforePickup = await app.request<CustomerTracking>(route, guestCredentials);
  assert.equal(beforePickup.cargoLocation, undefined);
  assert.equal(beforePickup.timing.startedAt, null, 'un aviso de Cargo no verifica una hora de recogida');
  const pickupRoute = '/admin/dispatch/' + id + '/cargo/pickup';
  await app.request(pickupRoute, { token, body: {}, status: 409 });
  await app.request(pickupRoute, { token, body: { witnessedNow: true } });
  const pickedUp = (await app.request<CustomerTracking>(route, guestCredentials)).timing;
  assert.equal(pickedUp.source, 'PHYSICAL_PICKUP');
  assert.equal(Date.parse(pickedUp.dueAt!) - Date.parse(pickedUp.startedAt!), expectedTripMs(local));
  await app.request(pickupRoute, { token, body: { witnessedNow: true } });
  assert.equal((await app.request<CustomerTracking>(route, guestCredentials)).timing.startedAt, pickedUp.startedAt);
  const timestamp = new Date().toISOString();
  const coordinates = { lat: 4.721, lng: -74.06 };
  app.setCargoStatus({
    state: 'on_the_route', storeKeeper: { ...courier, ...coordinates, timestamp }, current_eta: 8,
    tracking_url: 'https://example.invalid/ENLACE-PRIVADO',
  });
  await reconcile();
  const readsBefore = app.cargoCalls().length;
  const snapshots = await Promise.all(Array.from({ length: 20 }, () => app.request<CustomerTracking>(route, guestCredentials)));
  for (const response of snapshots) {
    assert.deepEqual(response.cargoLocation, { status: 'LIVE', measuredAt: Date.parse(timestamp), coordinates, etaMinutes: 8 });
    assert.equal(response.driver, null);
    assert.equal(response.telemetry, null);
    assert.doesNotMatch(JSON.stringify(response), /NOMBRE-PRIVADO|TELEFONO-PRIVADO|ENLACE-PRIVADO|7912345/);
  }
  assert.equal(app.cargoCalls().length, readsBefore, 'El mapa reutiliza la lectura del servidor para todos los espectadores');
  const operator = { name: 'Operador ficticio', email: 'kennedy@rdi.invalid', password: randomUUID(), storeId: 'HUB_KENNEDY' };
  await app.request('/admin/store-operators', { token, body: operator, status: 201 });
  const kennedy = await app.request<{ token: string }>('/auth/login', { body: operator });
  for (const credentials of [{}, { guest: other.guestAccessToken }, { token: kennedy.token }, { token: fleet.get('HUB_KENNEDY') }]) {
    const denied = await app.request<Record<string, unknown>>(route, { ...credentials, status: 403 });
    assert.deepEqual(Object.keys(denied).sort(), ['code', 'error']);
  }
  await app.request(route + '?shipmentId=despacho-ajeno', { ...guestCredentials, status: 404 });
  const httpResponse = await fetch(app.origin + '/api/v1' + route, { headers: { 'X-Order-Token': created.guestAccessToken } });
  assert.equal(httpResponse.headers.get('cache-control'), 'private, no-store');
  await httpResponse.arrayBuffer();
  app.setCargoStatus({ state: 'delivered_to_user', storeKeeper: courier });
  await reconcile();
  assert.equal((await app.request<CustomerTracking>(route, guestCredentials)).cargoStatus, 'EN_CAMINO');
  app.setCargoStatus({ state: 'delivered_to_user', cargo_order_id: 1, storeKeeper: courier });
  await reconcile();
  const closed = await app.request<CustomerTracking>(route, guestCredentials);
  assert.equal(closed.cargoStatus, 'ENTREGADO');
  assert.equal(closed.cargoLocation, undefined);
  assert.equal((await app.request<Order>('/orders/' + created.id, { token })).payment.status, 'PENDIENTE');
  app.verifyNoEgress();
  console.log('PASS: respaldo Cargo simulado, GPS privado tras recogida, aislamiento entre compras y roles, veinte espectadores sin sondeos extra y cierre sin recaudo.');
} finally {
  await app.dispose();
}
