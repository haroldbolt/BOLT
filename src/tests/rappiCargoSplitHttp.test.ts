import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CheckoutModal } from '../components/customer/CheckoutModal';
import type { Order } from '../types';
import type { DispatchRun } from '../types/dispatch';
import type { DeliveryQuote } from '../lib/deliveryService';
import { createThreeStoreCashFixture, testStores } from './threeStoreCashFixture';
import { fixtureProduct } from './transportFixtures';

const sack = fixtureProduct('CARGO-BULTO-FICTICIO-25KG', 25_000);
const snack = fixtureProduct('CARGO-SNACK-FICTICIO-1KG', 1_000, 'Snacks', true);
const oversize = fixtureProduct('CARGO-BULTO-FICTICIO-50KG', 50_000);
const catalog = [sack, snack, oversize];
const fixture = await createThreeStoreCashFixture({ cargoOnly: true, respondAsCargo: true, catalogProducts: catalog });
const customer = { name: 'Cliente Ficticio', phone: '3000000000', email: 'prueba@rdi.invalid', isGuest: true };
const destination = testStores.find(store => store.id === 'HUB_SUBA')!.destination;
const items = [{ productId: sack.id, quantity: 2 }, { productId: snack.id, quantity: 1 }];
const quote = (basket: typeof items, options = {}) => fixture.request<DeliveryQuote>('/delivery/quote', {
  body: { destination, items: basket, requestedMode: 'TURBO', ...options },
});

try {
  await fixture.start(true);
  let admin = await fixture.login();
  const split = await quote(items);
  assert.equal(split.recommendedMode, 'TURBO_DIVIDIDO', split.message);
  assert.equal(split.transportPlan?.shipments.length, 2);
  assert.equal(split.transportPlan?.requiresCourierAssignment, true);
  assert.ok(split.transportPlan.shipments.every(shipment => shipment.grossWeightGrams <= 50_000));
  const largeBasket = [{ productId: sack.id, quantity: 3 }];
  const fallback = await quote(largeBasket);
  assert.equal(fallback.recommendedMode, 'TURBO_DIVIDIDO', fallback.message);
  assert.equal(fallback.transportPlan?.shipments.length, 3);
  assert.equal(fallback.availableModes.turboDividido, true);
  assert.equal((await quote([{ productId: oversize.id, quantity: 1 }])).reasonCode, 'UNIT_EXCEEDS_CAPACITY');

  const slot = fallback.scheduledSlots.find(candidate => candidate.availableCapacity >= 3 && !candidate.cutoffPassed);
  assert.ok(slot);
  const scheduled = await quote(largeBasket, { requestedMode: 'PROGRAMADO', scheduledWindow: slot });
  // Render the actual server quotes. A new destination or a missing slot must block submission.
  for (const deliveryQuote of [split, scheduled]) {
    const programmed = deliveryQuote.recommendedMode === 'PROGRAMADO';
    const props = {
      isOpen: true, asPage: true, currentStore: null, onClose() {}, onOrderSuccess() {},
      customerAddress: destination.address, customerCoordinates: destination.coordinates, deliveryQuote,
      selectedScheduledWindow: programmed ? slot : undefined,
      cartItems: (programmed ? largeBasket : items).map(item => ({
        product: catalog.find(product => product.id === item.productId)!, quantity: item.quantity,
      })),
    };
    const page = renderToStaticMarkup(createElement(CheckoutModal, props));
    assert.match(page, /Por el peso de tu pedido, lo enviaremos con más de un conductor/);
    assert.doesNotMatch(page, /repartidor asignado/i);
    assert.match(page, /Cada repartidor cobrará el monto correspondiente a su entrega/);
    assert.match(page, /<button type="submit"[^>]*><span>Confirmar pedido<\/span>/);
    assert.doesNotMatch(page, /<button type="submit"[^>]* disabled=""|Con embalaje:|Flota propia|Enviar solicitud/);
    const changed = programmed ? { selectedScheduledWindow: undefined } : { customerAddress: 'Otra dirección' };
    const stale = renderToStaticMarkup(createElement(CheckoutModal, { ...props, ...changed }));
    assert.match(stale, /<button type="submit"[^>]* disabled=""/);
  }
  const scheduledOrder = await fixture.request<Order>('/orders', { key: randomUUID(), status: 201, body: {
    customer, deliveryAddress: destination, deliveryMode: 'PROGRAMADO', scheduledWindow: slot,
    items: [{ ...largeBasket[0], price: sack.price }], paymentMethod: 'CASH_ON_DELIVERY', confirmationToken: scheduled.confirmationToken,
  } });
  assert.equal(scheduledOrder.childShipments?.length, 3);
  assert.equal(scheduledOrder.fulfillmentStatus, 'CONFIRMADO');
  const afterReservation = await quote(largeBasket, { requestedMode: 'PROGRAMADO', scheduledWindow: slot });
  assert.equal(afterReservation.scheduledSlots.find(candidate => candidate.slotId === slot.slotId)?.availableCapacity, slot.availableCapacity - 3);

  const key = randomUUID();
  const body = { customer, deliveryAddress: destination, deliveryMode: 'TURBO_DIVIDIDO',
    items: items.map(item => ({ ...item, price: catalog.find(product => product.id === item.productId)!.price })),
    paymentMethod: 'CASH_ON_DELIVERY', confirmationToken: split.confirmationToken, tip: 0 };
  const order = await fixture.request<Order>('/orders', { key, body, status: 201 });
  assert.equal((await fixture.request<Order>('/orders', { key, body })).id, order.id);
  const children = order.childShipments!;
  assert.equal(children.length, 2);
  assert.equal(children.reduce((total, child) => total + child.cashToCollect, 0), order.totals.total);
  for (const item of items) {
    const quantity = children.flatMap(child => child.items).filter(i => i.productId === item.productId)
      .reduce((total, i) => total + i.quantity, 0);
    assert.equal(quantity, item.quantity);
  }
  assert.deepEqual(fixture.cargoCalls(), [], 'La cotización y la confirmación no contratan despachos');

  const readRuns = async () => (await fixture.request<{ orders: { id: string; dispatches: DispatchRun[] }[] }>('/admin/dispatch', { token: admin }))
    .orders.find(group => group.id === order.id)!.dispatches;
  const ready = (shipmentId: string) => fixture.request('/bolt-admin/orders/' + order.id + '/ready-for-dispatch', { token: admin, body: { shipmentId } });
  for (const child of children) await ready(child.shipmentId);
  let runs = await readRuns();
  for (let attempt = 0; attempt < 70 && !runs.every(run => run.external?.status === 'ACCEPTED'); attempt++) {
    await delay(100);
    runs = await readRuns();
  }
  assert.equal(runs.length, 2);
  const references = runs.map(run => run.id).sort();
  assert.equal(new Set(references).size, 2);
  for (const run of runs) {
    assert.equal(run.external?.status, 'ACCEPTED', run.reason);
    assert.equal(run.external?.reference, run.id);
    assert.equal(run.cashDue, children.find(child => child.shipmentId === run.shipmentId)!.cashToCollect);
  }
  await fixture.stop();
  await fixture.start(true);
  admin = await fixture.login();
  for (const id of references) await fixture.request('/admin/dispatch/' + id + '/search', { token: admin, body: {} });
  assert.deepEqual(fixture.cargoCalls().filter(call => call.operation === 'order-create').map(call => call.reference).sort(), references);
  fixture.verifyNoEgress();
  console.log('PASS: Turbo Dividido en efectivo, Programado para tres cargas y dos referencias Cargo simuladas sin duplicados.');
} finally {
  await fixture.dispose();
}
