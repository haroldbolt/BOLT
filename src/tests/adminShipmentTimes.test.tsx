import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ShipmentTimes } from '../components/admin-next/AdminShipmentTimes';
import { INITIAL_ORDERS } from '../data/seedData';
import { adminShipmentTimes, mergeCourierTimes } from '../lib/adminShipmentTimes';
import { boltAdminOrder } from '../lib/boltAdminRoutes';
import { DispatchService } from '../lib/dispatchService';
import type { OrdersRepository } from '../lib/ordersRepository';
import { normalizeRappiCargoStatus } from '../lib/rappiCargoProvider';
import type { ChildShipment, Order } from '../types';
import { newDispatchState, type DispatchRun } from '../types/dispatch';
import { DEFAULT_TRANSPORT_CONFIG } from '../types/transport';

const minute = 60_000;
const at = (minutes: number) => Date.parse('2025-01-02T15:00:00Z') + minutes * minute;
const iso = (minutes: number) => new Date(at(minutes)).toISOString();
const event = (core_status: string, minutes: number, order_id = 17) => ({ core_status, order_id, updated_at: iso(minutes) });
function fixture() {
  const order: Order = {
    ...structuredClone(INITIAL_ORDERS[0]), id: 'order-a', assignmentId: 'run-a', createdAt: iso(0),
    fulfillmentStatus: 'EN_CAMINO', childShipments: undefined, isSplitOrder: false, deliveryMode: 'TURBO',
    timestamps: { prepStartedAt: iso(1), prepCompletedAt: iso(6), pickedUpAt: iso(10) },
  };
  const run: DispatchRun = {
    id: 'run-a', orderId: order.id, code: 'test', status: 'PICKED_UP', createdAt: at(0), attempted: ['provider:rappi-cargo'],
    cashDue: 1000, cashCollected: 0, pinFailures: 0, providerId: 'rappi-cargo', pickedUpAt: at(10),
    external: {
      key: 'run-a', reference: 'run-a', providerId: 'rappi-cargo', cargoOrderId: '17', status: 'ASSIGNED',
      quoteId: 'quote', costCOP: 3000, startedAt: at(1), updatedAt: at(10), simulation: false,
      providerStage: 'PICKED_UP', cargoUpdatedAt: at(10),
    },
  };
  return { order, run, booking: run.external!, project: () => adminShipmentTimes(order, undefined, run, at(99)) };
}

test('Admin mide eventos de la misma entrega aunque búsqueda y preparación se solapen', () => {
  const { order, run, booking } = fixture();
  booking.courierTimes = { searchStartedAt: at(2), assignedAt: at(5), arrivedAtStore: at(8) };
  booking.providerStage = 'DELIVERED';
  booking.cargoDeliveredAt = at(19);
  booking.cargoDeliveryMatched = true;
  run.deliveredAt = at(90); // Later cash reconciliation must not lengthen the delivery.
  const { shipmentTimes } = boltAdminOrder(order, false, () => run);
  assert.deepEqual(shipmentTimes, {
    preparationMs: 5 * minute, courierSearchMs: 3 * minute, toStoreMs: 3 * minute,
    storeArrivalAt: at(8), journeyMs: 9 * minute, totalMs: 19 * minute,
  });
  assert.equal(boltAdminOrder(order, true, () => run).shipmentTimes, undefined);
  const html = renderToStaticMarkup(<ShipmentTimes times={shipmentTimes} />);
  assert.match(html, /Búsqueda de repartidor/);
  assert.match(html, /10:08/);
  assert.match(html, /19 min 0 s/);
  assert.doesNotMatch(html, /quote|run-a|90 min/);
});

function localService(order: Order, run: DispatchRun) {
  const state = newDispatchState();
  state.runs[run.id] = run;
  let writes = 0;
  const repo = {
    dispatchState: state, getOrderById: (id: string) => id === order.id ? order : undefined,
    transaction: (work: () => unknown) => { writes++; return work(); },
  } as unknown as OrdersRepository;
  const service = new DispatchService({
    repo, providers: [], stores: () => [], products: () => [], transport: () => DEFAULT_TRANSPORT_CONFIG,
    now: () => at(20), sessionEnv: {},
  });
  return { service, state, writes: () => writes };
}

test('El historial de Cargo enriquece una recogida conocida sin repetir transiciones ni mezclar órdenes', async () => {
  const { order, run, booking, project } = fixture();
  const { service, state, writes } = localService(order, run);
  const result = normalizeRappiCargoStatus({
    cargo_order_id: 17, external_order_id: run.id, state: 'on_the_route',
    order_update: [event('on_the_route', 10), event('in_store', 9, 99), event('in_store', 8),
      event('finding_courier', 2), event('in_progress', 4), event('in_progress', 7, 99)],
  }, run.id);
  await service.receiveCargoWebhook(run.id, { ...result, cargoOrderId: '99' });
  assert.equal(booking.courierTimes, undefined);
  await service.receiveCargoWebhook(run.id, result);
  await service.receiveCargoWebhook(run.id, result);
  assert.equal(writes(), 1);
  assert.deepEqual(state.events, []);
  assert.equal(project()?.toStoreMs, 4 * minute);
  assert.equal(project()?.courierSearchMs, 2 * minute);
  assert.equal(project()?.storeArrivalAt, at(8));
  assert.equal(project()?.totalMs, undefined);
});

test('Un cambio directo de repartidor no hereda la asignación anterior al volver a recibir el historial', () => {
  const { order, run, booking, project } = fixture();
  order.fulfillmentStatus = 'REPARTIDOR_ASIGNADO';
  delete order.timestamps.pickedUpAt;
  run.status = 'ASSIGNED';
  delete run.pickedUpAt;
  run.assignedAt = at(3);
  delete booking.providerStage;
  booking.cargoUpdatedAt = at(4);
  booking.driver = { id: '1', name: 'First' };
  booking.courierTimes = { assignedAt: at(3), arrivedAtStore: at(4) };
  const { service } = localService(order, run);
  const result = normalizeRappiCargoStatus({
    cargo_order_id: 17, external_order_id: run.id, state: 'in_store', storeKeeper: { id: 2 },
    order_update: [event('finding_courier', 1), event('in_progress', 3), event('in_store', 4), event('in_store', 7)],
  }, run.id);
  service.applyExternal(run.id, run.id, result);
  service.applyExternal(run.id, run.id, result);
  assert.equal(project()?.storeArrivalAt, at(7));
  assert.equal(project()?.toStoreMs, undefined);
  assert.equal(project()?.courierSearchMs, undefined);
});

test('Un nuevo ciclo de búsqueda descarta la asignación y la llegada anteriores', () => {
  const { run, booking, project } = fixture();
  run.assignedAt = at(3);
  booking.driver = { id: 'driver', name: 'Test' };
  booking.courierTimes = { searchStartedAt: at(1), assignedAt: at(3), arrivedAtStore: at(4) };
  booking.courierTimes = mergeCourierTimes(booking, { searchStartedAt: at(5) }, at(10));
  booking.courierTimes = mergeCourierTimes(booking, { assignedAt: at(3), arrivedAtStore: at(4) }, at(10));
  assert.equal(project()?.courierSearchMs, undefined);
  assert.equal(project()?.storeArrivalAt, undefined);
  booking.courierTimes = mergeCourierTimes(booking, { assignedAt: at(6), arrivedAtStore: at(12) }, at(10));
  assert.equal(project()?.courierSearchMs, minute);
  assert.equal(project()?.toStoreMs, undefined);
  booking.cargoCourierConflict = true;
  assert.equal(project()?.courierSearchMs, undefined);
});

test('Sin evento fechado no fabrica tiempos de preparación, llegada a sede ni entrega', () => {
  const { order, run, booking, project } = fixture();
  order.timestamps.prepCompletedAt = iso(10);
  run.assignedAt = run.pickedUpAt;
  booking.driver = { id: 'driver', name: 'Test' };
  booking.providerStage = 'PENDING_REVIEW';
  booking.cargoArrivalReportedAt = at(12);
  run.deliveredAt = at(14);
  assert.equal(project(), undefined);
  assert.equal(renderToStaticMarkup(<ShipmentTimes times={project()} />), '');
  booking.providerStage = 'DELIVERED';
  for (const atDelivery of [undefined, at(5), at(120)]) {
    booking.cargoDeliveredAt = atDelivery;
    assert.equal(project(), undefined);
  }
  booking.cargoDeliveredAt = at(15);
  booking.reference = 'other';
  assert.equal(project(), undefined);
  booking.reference = run.id;
  booking.simulation = true;
  assert.equal(project(), undefined);
});

test('Turbo Dividido conserva cada reloj por envío sin sumar trayectos ni cruzar asignaciones', () => {
  const { order, run, booking } = fixture();
  const child = (index: number): ChildShipment => ({
    shipmentId: 'child-' + index, shipmentIndex: index, shipmentCount: 2, parentOrderId: order.id,
    assignmentId: 'run-' + index, items: order.items, weightKg: 1, weightGrams: 1000, subtotal: 500,
    cashToCollect: 500, fulfillmentStatus: 'EN_CAMINO', secretDeliveryCode: '', estimatedDeliveryMinutes: 99,
    timestamps: { prepStartedAt: iso(0), prepCompletedAt: iso(index) },
  });
  order.isSplitOrder = true;
  order.childShipments = [child(1), child(2)];
  const runs = order.childShipments.map(item => ({
    ...run, shipmentId: item.shipmentId, id: item.assignmentId!, external: {
      ...booking, key: item.assignmentId!, reference: item.assignmentId!, cargoOrderId: String(item.shipmentIndex),
    },
  }));
  const view = boltAdminOrder(order, false, id => runs.find(item => item.id === id));
  assert.equal(view.shipmentTimes, undefined);
  assert.deepEqual(view.childShipments?.map(item => item.shipmentTimes?.preparationMs), [minute, 2 * minute]);
  assert.equal(adminShipmentTimes(order, order.childShipments[1], runs[0], at(99)), undefined);
  runs[0].orderId = 'another';
  assert.equal(adminShipmentTimes(order, order.childShipments[0], runs[0], at(99)), undefined);
});
