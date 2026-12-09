import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Order } from '../types';
import type { DispatchRun } from '../types/dispatch';
import type { DeliveryQuote } from '../lib/deliveryService';
import { createThreeStoreCashFixture, testPrice, testSku, testStores } from './threeStoreCashFixture';

const app = await createThreeStoreCashFixture({ cargoOnly: true, respondAsCargo: true });
try {
  await app.start(true);
  let token = await app.login();
  const items = [{ productId: testSku, quantity: 1 }];
  const customer = { name: 'Cliente Ficticio', phone: '3000000000', email: 'prueba@rdi.invalid', isGuest: true };
  const turboOrders: Order[] = [];
  const scheduledOrders: Order[] = [];

  for (const { id, destination } of testStores) {
    for (const mode of ['TURBO', 'PROGRAMADO'] as const) {
      const quoteRequest = { items, destination, requestedMode: mode };
      let quote = await app.request<DeliveryQuote>('/delivery/quote', { body: quoteRequest });
      const slot = mode === 'PROGRAMADO'
        ? quote.scheduledSlots.filter(candidate => !candidate.cutoffPassed && candidate.availableCapacity > 0).at(-1)
        : undefined;
      if (mode === 'PROGRAMADO') {
        assert.ok(slot);
        quote = await app.request<DeliveryQuote>('/delivery/quote', { body: { ...quoteRequest, scheduledWindow: slot } });
      }
      assert.equal(quote.assignedStoreId, id);
      assert.equal(quote.recommendedMode, mode, quote.message);
      assert.ok(quote.confirmationToken);
      const body = { items: items.map(item => ({ ...item, price: testPrice })), deliveryAddress: destination,
        customer, deliveryMode: mode, paymentMethod: 'CASH_ON_DELIVERY', confirmationToken: quote.confirmationToken, scheduledWindow: slot };
      const invalid = await app.request<{ code: string }>('/orders', {
        status: 409, key: randomUUID(), body: { ...body, customer: { ...customer, phone: '0000000000' } },
      });
      assert.equal(invalid.code, 'CARGO_SHIPMENT_UNAVAILABLE');
      const order = await app.request<Order>('/orders', { status: 201, key: randomUUID(), body });
      assert.equal(order.fulfillmentStatus, mode === 'TURBO' ? 'EN_ALISTAMIENTO' : 'CONFIRMADO');
      assert.equal(order.payment.status, 'PENDIENTE');
      assert.equal(order.payment.cashToCollect, order.totals.total);
      assert.equal(order.scheduledWindow?.slotId, slot?.slotId);
      (mode === 'TURBO' ? turboOrders : scheduledOrders).push(order);
    }
  }
  assert.deepEqual(app.cargoCalls(), [], 'Checkout y alistamiento todavía no solicitan un despacho');

  // Even available fleet drivers receive no new offers for the exclusive pilot.
  await app.registerFleet(token);
  const groupView = () => app.request<{ orders: { id: string; dispatches: DispatchRun[] }[] }>('/admin/dispatch', { token });
  const ready = (order: Order) => app.request('/bolt-admin/orders/' + order.id + '/ready-for-dispatch', { token, body: {} });
  await Promise.all(turboOrders.map(ready));
  let groups = (await groupView()).orders;
  for (let attempt = 0; attempt < 70 && groups.filter(group => group.dispatches[0]?.external?.status === 'ACCEPTED').length < turboOrders.length; attempt++) {
    await delay(100);
    groups = (await groupView()).orders;
  }
  assert.equal(groups.length, turboOrders.length + scheduledOrders.length);
  const bookedReferences = [];
  for (const order of turboOrders) {
    const [run] = groups.find(group => group.id === order.id)!.dispatches;
    assert.equal(run.external?.status, 'ACCEPTED', run.reason);
    assert.equal(run.external?.providerId, 'rappi-cargo');
    assert.equal(run.external?.reference, run.id);
    assert.equal(run.driverId, undefined);
    assert.equal(run.pickedUpAt, undefined);
    assert.equal(run.cashDue, order.totals.total);
    assert.equal(run.cashCollected, 0);
    bookedReferences.push(run.id);
    await app.request('/admin/dispatch/' + run.id + '/search', { token, body: {} });
  }
  for (const order of scheduledOrders) {
    const [run] = groups.find(group => group.id === order.id)!.dispatches;
    await app.request('/admin/dispatch/' + run.id + '/search', { token, body: {} });
    assert.equal(run.external, undefined);
  }
  await app.stop();
  await app.start(true);
  token = await app.login();
  await Promise.all(bookedReferences.map(ref => app.request('/admin/dispatch/' + ref + '/search', { token, body: {} })));
  assert.deepEqual(app.cargoCalls().filter(call => call.operation === 'order-create').map(call => call.reference).sort(), bookedReferences.sort());
  assert.equal(app.cargoCalls().filter(call => call.operation === 'order-validate').length, 3);
  app.verifyNoEgress();
  console.log('PASS: seis compras en efectivo sin depender de la flota, tres despachos Cargo sin duplicados al reiniciar y tres pedidos esperando su franja.');
} finally {
  await app.dispose();
}
