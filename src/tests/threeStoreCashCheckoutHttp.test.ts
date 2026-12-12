/** Real HTTP checkout contract, exclusively against an empty, disposable three-store installation. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DeliveryQuote } from '../lib/deliveryService';
import type { Order, ScheduledDeliveryWindow } from '../types';
import type { CustomerTracking } from '../types/customerTracking';
import type { DispatchRun } from '../types/dispatch';
import { createThreeStoreCashFixture, expectedTripMs, testPrice, testSku, testStock, testStores } from './threeStoreCashFixture';

const fixture = await createThreeStoreCashFixture();
const { request } = fixture;
const modes = ['TURBO', 'PROGRAMADO'] as const;
const units = [{ productId: testSku, quantity: 1 }];
const customer = { name: 'Cliente de prueba RDI', email: 'cliente@rdi.invalid', phone: '0000000000', isGuest: true };
const results: { storeId: string; mode: typeof modes[number]; order: Order; key: string; body: object }[] = [];
let admin: string;

async function assertInventory() {
  for (const { id } of testStores) {
    const { items } = await request<{items: { productId: string; stock: number; reserved: number; available: number }[]}>(
      '/bolt-admin/inventory?storeId=' + id + '&query=' + testSku, { token: admin });
    const row = items.find(item => item.productId === testSku);
    assert.ok(row, id + ' sin producto de prueba');
    const expected = results.filter(row => row.storeId === id).length;
    assert.deepEqual([row.stock, row.reserved, row.available], [testStock, expected, testStock - expected], id);
  }
}

async function assertPanels() {
  const view = await request<{orders: { id: string; storeId: string; code: string; dispatches: DispatchRun[] }[]}>(
    '/admin/dispatch', { token: admin });
  assert.equal(view.orders.length, results.length);
  for (const { id } of testStores) {
    const { orders } = await request<{orders: Order[]}>('/bolt-admin/orders?storeId=' + id, { token: admin });
    const expected = results.filter(r => r.storeId === id);
    assert.deepEqual(orders.map(order => order.id).sort(), expected.map(r => r.order.id).sort());
    for (const { mode, order: recorded } of expected) {
      const order = orders.find(o => o.id === recorded.id)!;
      assert.equal(order.storeId, id);
      assert.equal(order.deliveryMode, mode);
      assert.equal(order.scheduledWindow?.slotId, recorded.scheduledWindow?.slotId);
      assert.equal(order.payment.status, 'PENDIENTE');
      const group = view.orders.find(row => row.id === order.id);
      assert.ok(group);
      assert.equal(group.storeId, id);
      assert.equal(group.code, recorded.purchaseCode);
      assert.equal(group.dispatches.length, 1);
      const [run] = group.dispatches;
      assert.equal(run.orderId, order.id);
      assert.equal(run.cashCollected, 0);
      assert.equal(run.cashDue, order.totals.total);
      assert.equal(run.external, undefined);
      const tracking = await request<CustomerTracking>('/orders/' + order.id + '/tracking', { guest: recorded.guestAccessToken });
      assert.equal(tracking.orderId, order.id);
      assert.equal(tracking.deliveryMode, mode);
      assert.equal(tracking.timing.source, mode === 'PROGRAMADO' ? 'BOOKED_WINDOW' : null);
      if (mode === 'TURBO') {
        assert.equal(tracking.timing.startedAt, null);
        assert.equal(tracking.timing.dueAt, null);
      }
      assert.equal(tracking.status, mode === 'PROGRAMADO' ? 'CONFIRMADO' : 'EN_ALISTAMIENTO');
      if (mode === 'PROGRAMADO') assert.equal(tracking.scheduledWindow?.slotId, recorded.scheduledWindow?.slotId);
    }
    const sales = await request<{summary: {collectedCOP: number}}>('/bolt-admin/sales?storeId=' + id, { token: admin });
    assert.equal(sales.summary.collectedCOP, 0);
  }
}

try {
  await fixture.start(false);
  admin = await fixture.login();
  const listed = await request<{id: string}[]>('/stores');
  assert.deepEqual(listed.map(s => s.id).sort(), testStores.map(s => s.id).sort());
  const initial = await request<Order[]>('/orders', { token: admin });
  assert.equal(initial.length, 0);
  for (const { destination, id } of testStores) {
    for (const mode of modes) {
      const q = await request<DeliveryQuote>('/delivery/quote', { body: { destination, items: units, requestedMode: mode } });
      assert.equal(q.reasonCode, 'RAPPI_CASH_UNCONFIRMED', id + ' ' + mode);
      assert.equal(q.confirmationToken, undefined);
      assert.equal(q.reviewRequestToken, undefined);
      const denied = await request<{code: string}>('/orders', { key: randomUUID(), status: 503, body: {
        deliveryAddress: destination, deliveryMode: mode, customer, items: units, paymentMethod: 'CASH_ON_DELIVERY',
      } });
      assert.equal(denied.code, 'RAPPI_CASH_UNCONFIRMED');
    }
  }
  await assertInventory();
  await assertPanels();

  await fixture.stop();
  await fixture.start(true);
  admin = await fixture.login();
  await fixture.registerFleet(admin);
  const obsoleteRequest = await request<{code: string}>('/orders', { key: randomUUID(), status: 409, body: {
    customer, items: [{ ...units[0], price: testPrice }], deliveryAddress: testStores[0].destination,
    deliveryMode: 'TURBO', paymentMethod: 'CASH_ON_DELIVERY', requestDeliveryReview: true, reviewRequestToken: 'obsolete',
  } });
  assert.equal(obsoleteRequest.code, 'QUOTE_CHANGED');
  assert.deepEqual(await request<Order[]>('/orders', { token: admin }), []);
  await assertInventory();
  for (const { destination, id } of testStores) {
    for (const mode of modes) {
      const quoteInput = { destination, items: units, requestedMode: mode };
      let quote = await request<DeliveryQuote>('/delivery/quote', { body: quoteInput });
      let selected: ScheduledDeliveryWindow | undefined;
      if (mode === 'PROGRAMADO') {
        selected = quote.scheduledSlots.filter(slot => slot.availableCapacity > 0 && !slot.cutoffPassed).at(-1);
        assert.ok(selected, id + ' sin franja verificada');
        quote = await request<DeliveryQuote>('/delivery/quote', { body: { ...quoteInput, scheduledWindow: selected } });
        assert.equal(quote.transportWindow?.slotId, selected.slotId);
      }
      assert.equal(quote.assignedStoreId, id);
      assert.equal(quote.recommendedMode, mode, id + ' ' + quote.reasonCode);
      assert.ok(quote.confirmationToken && quote.charges);
      assert.equal(quote.charges.subtotal, testPrice);
      const body = {
        customer, items: [{ ...units[0], price: testPrice }], deliveryAddress: destination, deliveryMode: mode,
        scheduledWindow: selected, confirmationToken: quote.confirmationToken, paymentMethod: 'CASH_ON_DELIVERY', tip: 0,
      };
      const invalidPayment = await request<{code: string}>('/orders', { status: 400, key: randomUUID(), body: { ...body, paymentMethod: 'WOMPI_CARD' } });
      assert.equal(invalidPayment.code, 'PAYMENT_UNAVAILABLE');
      if (selected) {
        const missing = await request<{code: string}>('/orders', { status: 400, key: randomUUID(), body: { ...body, scheduledWindow: undefined } });
        assert.equal(missing.code, 'MODE_UNAVAILABLE');
      }
      const key = randomUUID();
      const order = await request<Order>('/orders', { status: 201, key, body });
      assert.ok(order.guestAccessToken && order.purchaseCode);
      assert.equal(order.deliveryMode, mode);
      assert.equal(order.storeId, id);
      assert.equal(order.fulfillmentStatus, mode === 'PROGRAMADO' ? 'CONFIRMADO' : 'EN_ALISTAMIENTO');
      if (selected) {
        assert.equal(order.timestamps.prepStartedAt, undefined);
        await request('/bolt-admin/orders/' + order.id + '/start-preparation', { token: admin, body: {}, status: 409 });
      }
      assert.equal(order.scheduledWindow?.slotId, selected?.slotId);
      assert.equal(order.totals.total, quote.charges.total);
      assert.equal(order.payment.method, 'CASH_ON_DELIVERY');
      assert.equal(order.payment.cashToCollect, quote.charges.total);
      assert.equal(order.payment.status, 'PENDIENTE');
      assert.equal(order.payment.cashSettled, false);
      assert.equal(order.payment.transactionId, undefined);
      const replay = await request<Order>('/orders', { key, body });
      assert.equal(replay.id, order.id);
      assert.equal(replay.purchaseCode, order.purchaseCode);
      results.push({ storeId: id, mode, order, key, body });
      await assertInventory();
      console.log('PASS checkout temporal', id, mode, 'total COP', order.totals.total, 'reservas en sede', results.filter(r => r.storeId === id).length);
    }
  }
  await assertPanels();
  const [first, other] = results;
  const privateEvents = '/orders/' + first.order.id + '/events';
  await request(privateEvents, { status: 403 });
  await request(privateEvents, { guest: other.order.guestAccessToken, status: 403 });
  assert.equal(new Set(results.map(r => r.order.purchaseCode)).size, 6);
  await fixture.stop();
  await fixture.start(true);
  admin = await fixture.login();
  for (const { order, key, body } of results) {
    const replay = await request<Order>('/orders', { key, body });
    assert.equal(replay.id, order.id);
    assert.equal(replay.purchaseCode, order.purchaseCode);
  }
  await assertPanels();
  await assertInventory();
  fixture.verifyNoEgress();
  console.log('PASS 6 confirmaciones aisladas, 6 bloqueos de efectivo sin aprobación, sin dobles reservas al reintentar o reiniciar, COP 0 recaudados y cero conexiones salientes.');
} finally {
  await fixture.dispose();
}

const own = await createThreeStoreCashFixture({ ownFleetOnly: true });
try {
  const destination = testStores.find(store => store.id === 'HUB_SUBA')!.destination;
  const input = { destination, items: units, requestedMode: 'TURBO' };
  const quote = () => own.request<DeliveryQuote>('/delivery/quote', { body: input });
  await own.start(false);
  assert.equal((await quote()).reasonCode, 'PILOT_CHECKOUT_CLOSED');
  await own.stop();
  await own.start(true);
  const coordinator = await own.login();
  const panel = await own.request<{providers: {id: string; enabled: boolean}[]}>('/admin/dispatch', { token: coordinator });
  assert.equal(panel.providers.find(provider => provider.id === 'rappi')?.enabled, false);
  assert.equal((await quote()).reasonCode, 'NO_AVAILABLE_VEHICLES');
  const fleet = await own.registerFleet(coordinator);
  const approved = await quote();
  assert.equal(approved.recommendedMode, 'TURBO');
  assert.ok(approved.confirmationToken);
  const turbo = await own.request<Order>('/orders', { key: randomUUID(), status: 201, body: {
    customer, items: [{ ...units[0], price: testPrice }], deliveryAddress: destination, deliveryMode: 'TURBO',
    confirmationToken: approved.confirmationToken, paymentMethod: 'CASH_ON_DELIVERY',
  } });
  const adminOrderPath = '/bolt-admin/orders/' + turbo.id;
  const getTracking = () => own.request<CustomerTracking>('/orders/' + turbo.id + '/tracking', { guest: turbo.guestAccessToken });
  assert.equal((await getTracking()).timing.dueAt, null);
  const listed = await own.request<{orders: {id: string}[]}>('/bolt-admin/orders?storeId=HUB_SUBA', { token: coordinator });
  assert.deepEqual(listed.orders.map(order => order.id), [turbo.id]);
  await own.request(adminOrderPath + '/start-preparation', { token: coordinator, body: {} });
  assert.equal((await getTracking()).timing.startedAt, null);
  await own.request(adminOrderPath + '/ready-for-dispatch', { token: coordinator, body: {} });
  const ready = await getTracking();
  assert.ok(ready.timing.stages.prepCompletedAt);
  assert.equal(ready.timing.startedAt, null);
  assert.equal(ready.timing.dueAt, null);
  assert.equal(ready.timing.source, null);
  assert.equal(turbo.payment.status, 'PENDIENTE');
  await own.request(adminOrderPath + '/ready-for-dispatch', { token: coordinator, body: {} });
  const driver = fleet.get('HUB_SUBA');
  const dispatches = await own.request<{ orders: { id: string; dispatches: DispatchRun[] }[] }>('/admin/dispatch', { token: coordinator });
  const run = dispatches.orders.find(row => row.id === turbo.id)?.dispatches[0];
  assert.ok(driver && run);
  await own.request('/admin/dispatch/' + run.id + '/search', { token: coordinator, body: {} });
  const base = '/driver/assignments/' + run.id;
  const assigned = await own.request<{ offer: { id: string }; sellablePackages: number }>(base, { token: driver });
  await own.request(base + '/accept', { token: driver, body: { offerId: assigned.offer.id } });
  assert.equal((await getTracking()).timing.startedAt, null);
  const pickup = () => own.request(base + '/pickup', { token: driver, body: { sellablePackages: assigned.sellablePackages } });
  await pickup();
  const collected = (await getTracking()).timing;
  assert.equal(collected.source, 'PHYSICAL_PICKUP');
  assert.ok(collected.startedAt && collected.dueAt);
  assert.equal(collected.startedAt, collected.stages.pickedUpAt);
  assert.equal(Date.parse(collected.dueAt) - Date.parse(collected.startedAt), expectedTripMs(approved));
  await pickup();
  assert.equal((await getTracking()).timing.startedAt, collected.startedAt);
  await own.stop();
  await own.start(true);
  const afterRestart = await getTracking();
  assert.equal(afterRestart.timing.startedAt, collected.startedAt);
  assert.equal(afterRestart.timing.dueAt, collected.dueAt);
  own.verifyNoEgress();
  console.log('PASS checkout con flota propia y reloj del trayecto cotizado desde la recogida, conservado tras reintento y reinicio.');
} finally {
  await own.dispose();
}
