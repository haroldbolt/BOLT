import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INITIAL_ORDERS, INITIAL_STORES } from '../data/seedData';
import { buildCustomerTracking } from '../lib/customerTracking';
import { formatDeliveryClock, readDeliveryClock } from '../lib/customerTrackingTiming';
import type { ChildShipment, GPSTelemetry, Order, Store } from '../types';
import type { DispatchRun } from '../types/dispatch';

const started = Date.parse('2026-11-16T15:00:00.000Z');
// Preparation can outlast the original checkout estimate.
const confirmed = started - 30 * 60_000;
const now = started + 5 * 60_000;
const iso = (time: number) => new Date(time).toISOString();
const store: Store = {
  ...INITIAL_STORES.find((entry) => entry.id === 'HUB_SUBA')!,
  showAddressToCustomer: true,
  verificationStatus: 'VERIFIED',
  verifiedEntrance: { lat: 4.73, lng: -74.08 },
};
const fixtureOrder: Order = {
  ...structuredClone(INITIAL_ORDERS[0]),
  id: 'TRACKING-FIXTURE',
  orderNumber: 'TRACKING-FIXTURE',
  storeId: store.id,
  deliveryMode: 'TURBO',
  fulfillmentStatus: 'EN_CAMINO',
  assignmentId: 'tracking-assignment',
  tripId: 'tracking-trip',
  deliveryAddress: {
    address: 'Destino ficticio', details: '', porteriaPolicy: 'DEJAR_EN_PORTERIA',
    coordinates: { lat: 4.72, lng: -74.07 },
  },
  timestamps: { confirmedAt: iso(confirmed), prepCompletedAt: iso(started), pickedUpAt: iso(started + 60_000) },
  originalPromiseWindow: { start: iso(confirmed), end: iso(confirmed + 20 * 60_000) },
  estimatedDeliveryMinutes: 99,
  transportConfirmation: 'checkout-verified-quote',
  deliveryQuoteSnapshot: {
    quoteId: 'saved-test-quote', geographicDistanceMeters: 900, roadDistanceMeters: 1500,
    totalSeconds: 1200, estimatedMinutes: 20, configVersion: 'test', assignedStoreId: store.id,
  },
  driver: {
    id: 'tracking-driver', name: 'Repartidor de prueba', phone: '0000000000',
    vehiclePlate: 'PRUEBA', vehicleType: 'MOTO', photo: '', rating: 0,
  },
};
const run: DispatchRun = {
  id: fixtureOrder.assignmentId!, orderId: fixtureOrder.id, code: 'tracking-dispatch',
  status: 'PICKED_UP', driverId: fixtureOrder.driver!.id, pickedUpAt: started + 60_000,
  createdAt: started, attempted: [], cashDue: 0, cashCollected: 0, pinFailures: 0,
};
const point: GPSTelemetry = {
  pointId: 'point-1', orderId: fixtureOrder.id, driverId: fixtureOrder.driver!.id,
  assignmentId: fixtureOrder.assignmentId!, tripId: fixtureOrder.tripId!,
  latitude: 4.725, longitude: -74.075, accuracy: 10, batteryLevel: 55,
  timestamp: now - 5000, sequenceNumber: 1,
};
const fixture = { order: fixtureOrder, store, run, telemetry: point, now, simulation: false, maxAgeSeconds: 30 };

test('Historical Turbo orders without a trip estimate preserve their original 35-minute deadline', () => {
  const pickup = run.pickedUpAt!;
  const due = pickup + 35 * 60_000;
  const first = buildCustomerTracking(fixture);
  assert.equal(first.timing.startedAt, iso(pickup));
  assert.equal(first.timing.source, 'PHYSICAL_PICKUP');
  assert.equal(first.timing.dueAt, iso(due));
  assert.equal(first.estimatedMinutes, 35);
  const refreshed = buildCustomerTracking({ ...fixture, now: now + 30_000 });
  assert.equal(refreshed.timing.startedAt, first.timing.startedAt);
  assert.equal(refreshed.timing.dueAt, first.timing.dueAt);
  assert.deepEqual(readDeliveryClock(first.timing, pickup), {
    elapsedSeconds: 0, remainingSeconds: 2100, overdue: false,
  });
  assert.deepEqual(readDeliveryClock(refreshed.timing, due + 5000), {
    elapsedSeconds: 2105, remainingSeconds: 0, overdue: true,
  });
  for (const status of ['ENTREGADO', 'CANCELADO'] as const) {
    const endStage = status === 'ENTREGADO' ? 'deliveredAt' : 'cancelledAt';
    const finished = buildCustomerTracking({ ...fixture, now: due + 60_000, order: {
      ...fixtureOrder, fulfillmentStatus: status, timestamps: { ...fixtureOrder.timestamps, [endStage]: iso(now) },
    } });
    const elapsed = readDeliveryClock(finished.timing, due + 60_000, finished.timing.stages[endStage]);
    assert.deepEqual(elapsed, { elapsedSeconds: (now - pickup) / 1000, remainingSeconds: null, overdue: false });
  }
  assert.deepEqual(readDeliveryClock(refreshed.timing, now, null), {
    elapsedSeconds: null, remainingSeconds: null, overdue: false,
  });
  assert.equal(formatDeliveryClock(390), '06:30');
  assert.equal(formatDeliveryClock(3661), '1:01:01');
});

test('confirmation, preparation, ready and assignment do not start Turbo, nor does historical en-route status', () => {
  for (const fulfillmentStatus of ['CONFIRMADO', 'EN_ALISTAMIENTO', 'LISTO_PARA_DESPACHO', 'REPARTIDOR_ASIGNADO', 'EN_CAMINO'] as const) {
    const waiting = buildCustomerTracking({ ...fixture, run: undefined, order: {
      ...fixtureOrder, fulfillmentStatus,
      timestamps: { confirmedAt: iso(confirmed), prepStartedAt: iso(confirmed + 5000), prepCompletedAt: iso(started) },
    } });
    assert.equal(waiting.timing.startedAt, null);
    assert.equal(waiting.timing.dueAt, null);
    assert.equal(waiting.timing.source, null);
    assert.equal(readDeliveryClock(waiting.timing, now).remainingSeconds, null);
  }
  const legacy = { ...fixtureOrder, timestamps: { confirmedAt: iso(confirmed) } };
  assert.equal(buildCustomerTracking({ ...fixture, order: legacy }).timing.startedAt, iso(run.pickedUpAt!));
  assert.equal(buildCustomerTracking({ ...fixture, order: legacy, run: { ...run, id: 'other' } }).timing.startedAt, null);
});

test('Kennedy starts Turbo at pickup and uses the trip duration saved for the address', () => {
  const order = { ...fixtureOrder, kennedyCheckoutInvite: 'fixture', deliveryQuoteSnapshot: {
    ...fixtureOrder.deliveryQuoteSnapshot!, afterPickupSeconds: 600,
  } };
  const pickup = run.pickedUpAt!;
  const clock = buildCustomerTracking({ ...fixture, order });
  assert.equal(clock.timing.startedAt, iso(pickup));
  assert.equal(clock.timing.dueAt, iso(pickup + 600_000));
  assert.equal(clock.estimatedMinutes, 10);
  const withoutQuote = buildCustomerTracking({ ...fixture, order: { ...order, deliveryQuoteSnapshot: undefined } });
  assert.equal(withoutQuote.timing.startedAt, iso(pickup));
  assert.equal(withoutQuote.timing.dueAt, null);
  assert.equal(withoutQuote.estimatedMinutes, undefined);
});

test('Turbo usa el trayecto de cada dirección sin depender de la invitación de Kennedy', () => {
  for (const seconds of [600, 930]) {
    const order = { ...fixtureOrder, deliveryQuoteSnapshot: { ...fixtureOrder.deliveryQuoteSnapshot!, afterPickupSeconds: seconds } };
    const clock = buildCustomerTracking({ ...fixture, order });
    assert.equal(clock.timing.dueAt, iso(run.pickedUpAt! + seconds * 1000));
    assert.equal(clock.estimatedMinutes, Math.ceil(seconds / 60));
  }
  for (const invalid of [{ afterPickupSeconds: 0 }, { afterPickupSeconds: 2200 },
    { afterPickupSeconds: 600, assignedStoreId: 'otra-sede' }]) {
    const order = { ...fixtureOrder, deliveryQuoteSnapshot: { ...fixtureOrder.deliveryQuoteSnapshot!, ...invalid } };
    assert.equal(buildCustomerTracking({ ...fixture, order }).timing.dueAt, null);
  }
});

test('a legacy or pending order cannot borrow unverified start and countdown values', () => {
  const legacy = buildCustomerTracking({ ...fixture, telemetry: null, run: undefined, order: {
    ...fixtureOrder,
    transportConfirmation: undefined,
    timestamps: { confirmedAt: iso(now + 60_000) },
  } });
  assert.equal(legacy.timing.startedAt, null);
  assert.equal(legacy.timing.source, null);
  assert.equal(legacy.timing.dueAt, null);
  assert.equal(legacy.estimatedMinutes, undefined);
  assert.deepEqual(readDeliveryClock({ ...legacy.timing, dueAt: fixtureOrder.originalPromiseWindow.end }, now), {
    elapsedSeconds: null, remainingSeconds: null, overdue: false,
  });

  const unverifiableQuote = buildCustomerTracking({ ...fixture, order: {
    ...fixtureOrder, originalPromiseWindow: { ...fixtureOrder.originalPromiseWindow, end: iso(now + 999_000) },
  } });
  assert.equal(unverifiableQuote.timing.startedAt, iso(run.pickedUpAt!));
  assert.equal(unverifiableQuote.timing.dueAt, iso(run.pickedUpAt! + 35 * 60_000));

  const pending = buildCustomerTracking({ ...fixture, order: { ...fixtureOrder, fulfillmentStatus: 'PENDIENTE_CONFIRMACION' } });
  assert.equal(pending.timing.startedAt, null);
  assert.equal(pending.timing.dueAt, null);
  assert.equal(pending.locationStatus, 'NOT_IN_TRANSIT');
  assert.equal(pending.telemetry, null);
  assert.equal(pending.secretDeliveryCode, undefined);
});

test('a booked window uses its real closing time in Bogotá', () => {
  const slot = {
    slotId: '2026-11-17-HORARIO_2', date: '2026-11-17', dateLabel: '17 de noviembre',
    startTime: '14:00', endTime: '18:00', displayWindow: '14:00–18:00',
  };
  const order: Order = { ...fixtureOrder, deliveryMode: 'PROGRAMADO', scheduledWindow: slot };
  const scheduled = buildCustomerTracking({ ...fixture, order });
  assert.equal(scheduled.timing.source, 'BOOKED_WINDOW');
  assert.equal(scheduled.timing.dueAt, '2026-11-17T23:00:00.000Z');
  assert.equal(scheduled.scheduledWindow?.slotId, slot.slotId);
  const noBookingEvidence = buildCustomerTracking({ ...fixture, order: { ...order, transportConfirmation: undefined } });
  assert.equal(noBookingEvidence.timing.dueAt, null);
  assert.equal(noBookingEvidence.scheduledWindow, undefined);

  const cargoPickup = Date.parse('2026-11-17T14:05:00-05:00');
  const location = { status: 'LIVE' as const, measuredAt: cargoPickup, coordinates: { lat: 4.725, lng: -74.075 }, etaMinutes: 8 };
  const cargo = buildCustomerTracking({
    ...fixture, order: { ...order, timestamps: { ...order.timestamps, pickedUpAt: iso(cargoPickup) } },
    now: cargoPickup + 1000, getCargoLocation: () => location,
    run: { ...run, driverId: undefined, providerId: 'rappi-cargo', pickedUpAt: cargoPickup,
      external: { key: run.id, reference: run.id, providerId: 'rappi-cargo', status: 'ASSIGNED', simulation: false,
        quoteId: 'fixture', startedAt: cargoPickup - 5000, updatedAt: cargoPickup, costCOP: 0 } },
  });
  assert.deepEqual(cargo.cargoLocation, location);
  assert.equal(cargo.timing.source, 'BOOKED_WINDOW');
  assert.equal(cargo.estimatedMinutes, undefined);
});

test('GPS is restricted to fresh, accurate telemetry from the driver in custody', () => {
  const current = buildCustomerTracking(fixture);
  assert.equal(current.locationStatus, 'LIVE');
  assert.equal(current.telemetry?.latitude, point.latitude);
  assert.equal(current.telemetry?.secondsAgo, 5);
  for (const privateField of ['driverId', 'assignmentId', 'tripId', 'batteryLevel']) {
    assert.equal(Object.hasOwn(current.telemetry!, privateField), false);
  }
  const stale = buildCustomerTracking({ ...fixture, now: now + 26_000 });
  assert.equal(stale.locationStatus, 'STALE');
  assert.equal(stale.telemetry, null);
  assert.equal(stale.lastLocationAt, iso(point.timestamp));

  for (const telemetry of [
    { ...point, orderId: 'unrelated-order' }, { ...point, shipmentId: 'sibling' },
    { ...point, driverId: 'old-driver' }, { ...point, tripId: 'old-trip' },
    { ...point, assignmentId: 'old-assignment' }, { ...point, accuracy: 300 },
    { ...point, timestamp: now + 1000 }, { ...point, timestamp: run.pickedUpAt! - 1000 },
    { ...point, latitude: 0, longitude: 0 },
  ]) {
    const blocked = buildCustomerTracking({ ...fixture, telemetry });
    assert.equal(blocked.locationStatus, 'UNAVAILABLE');
    assert.equal(blocked.telemetry, null);
    assert.equal(blocked.lastLocationAt, null);
  }
  const assigned = buildCustomerTracking({ ...fixture, order: { ...fixtureOrder, fulfillmentStatus: 'REPARTIDOR_ASIGNADO' },
    run: { ...run, status: 'ASSIGNED' } });
  assert.equal(assigned.locationStatus, 'NOT_IN_TRANSIT');
  assert.equal(assigned.telemetry, null);
  assert.equal(assigned.secretDeliveryCode, undefined);
  const noCustody = buildCustomerTracking({ ...fixture, run: { ...run, status: 'ASSIGNED', pickedUpAt: undefined } });
  assert.equal(noCustody.locationStatus, 'UNAVAILABLE');
  assert.equal(noCustody.telemetry, null);

  const transfer = { from: 'prior-driver', to: run.driverId!, requestedBy: 'admin', releasedAt: now - 2000 };
  const released = buildCustomerTracking({ ...fixture, run: { ...run, transfer } });
  assert.equal(released.telemetry, null, 'released custody does not publish a driver until accepted');
  const acceptedRun = { ...run, transfer: { ...transfer, acceptedAt: now - 1000 } };
  const priorPoint = buildCustomerTracking({ ...fixture, run: acceptedRun });
  assert.equal(priorPoint.telemetry, null, 'the next custodian must send a point after accepting');
  const nextPoint = buildCustomerTracking({ ...fixture, run: acceptedRun, telemetry: { ...point, timestamp: now } });
  assert.equal(nextPoint.locationStatus, 'LIVE');
});

test('split-order selection does not expose a sibling GPS or PIN; hidden warehouses do not publish coordinates', () => {
  const child: ChildShipment = {
    ...fixtureOrder,
    parentOrderId: fixtureOrder.id, shipmentId: 'shipment-a', shipmentIndex: 1, shipmentCount: 2,
    weightKg: 1, weightGrams: 1000, subtotal: 10000, cashToCollect: 0, secretDeliveryCode: 'PIN-A',
  };
  const sibling: ChildShipment = {
    ...child, shipmentId: 'shipment-b', shipmentIndex: 2, assignmentId: 'sibling-assignment',
    tripId: 'sibling-trip', secretDeliveryCode: 'PIN-B',
  };
  const order: Order = { ...fixtureOrder, deliveryMode: 'TURBO_DIVIDIDO', isSplitOrder: true, childShipments: [child, sibling] };
  const selectedRun = { ...run, shipmentId: child.shipmentId };
  const selectedPoint = { ...point, shipmentId: child.shipmentId };
  const both = buildCustomerTracking({ ...fixture, order, run: selectedRun, telemetry: selectedPoint });
  assert.equal(both.timing.startedAt, null, 'the undifferentiated purchase cannot inherit the first shipment clock');
  assert.equal(both.timing.dueAt, null);
  const waitingSibling = buildCustomerTracking({ ...fixture, order, child: {
    ...sibling, fulfillmentStatus: 'EN_ALISTAMIENTO', timestamps: { confirmedAt: iso(confirmed) },
  } });
  assert.equal(waitingSibling.timing.startedAt, null);
  assert.equal(waitingSibling.timing.dueAt, null);
  const siblingReady = buildCustomerTracking({ ...fixture, order, child: {
    ...sibling, fulfillmentStatus: 'LISTO_PARA_DESPACHO', timestamps: { confirmedAt: iso(confirmed), prepCompletedAt: iso(now) },
  } });
  assert.equal(siblingReady.timing.startedAt, null);
  assert.equal(siblingReady.timing.dueAt, null);
  const siblingPicked = buildCustomerTracking({ ...fixture, order, child: {
    ...sibling, fulfillmentStatus: 'EN_CAMINO', timestamps: { pickedUpAt: iso(now) },
  } });
  assert.equal(siblingPicked.timing.dueAt, iso(now + 35 * 60_000));
  assert.equal(both.shipmentCount, 2);
  assert.equal(both.telemetry, null);
  assert.equal(both.secretDeliveryCode, undefined);
  assert.deepEqual(both.childShipments?.map((entry) => Object.keys(entry).sort()), [
    ['fulfillmentStatus', 'shipmentId', 'shipmentIndex'], ['fulfillmentStatus', 'shipmentId', 'shipmentIndex'],
  ]);

  const validChild = buildCustomerTracking({ ...fixture, order, child, run: selectedRun, telemetry: selectedPoint });
  assert.equal(validChild.locationStatus, 'LIVE');
  assert.equal(validChild.secretDeliveryCode, child.secretDeliveryCode);
  const wrongChild = buildCustomerTracking({ ...fixture, order, child: sibling, run: selectedRun, telemetry: selectedPoint,
    store: { ...store, showAddressToCustomer: false } });
  assert.equal(wrongChild.locationStatus, 'UNAVAILABLE');
  assert.equal(wrongChild.telemetry, null);
  assert.equal(wrongChild.origin?.coordinates, null);
  assert.equal(wrongChild.origin?.address, undefined);
  assert.equal(wrongChild.secretDeliveryCode, sibling.secretDeliveryCode);
});

const courier = { id: 'private-id', name: 'private-name', firstName: 'María Paula', phone: 'private-phone' };
const booking: NonNullable<DispatchRun['external']> = {
  key: run.id, reference: run.id, providerId: 'rappi-cargo', status: 'ASSIGNED', simulation: false,
  cargoOrderId: 'private-cargo-id', quoteId: 'private-quote', startedAt: started, updatedAt: now, costCOP: 0, driver: courier,
};
const assigned: DispatchRun = {
  ...run, driverId: undefined, providerId: booking.providerId, external: booking,
  status: 'ASSIGNED', assignedAt: started + 1000, pickedUpAt: undefined,
};

const cargoTrackingUrl = 'https://cargo-tracking.rappi.com.co/eta/' + 'a'.repeat(18);
test('Cargo usa únicamente el código del proveedor para la transferencia aprobada del comprador en ruta', () => {
  const order: Order = { ...fixtureOrder, driver: undefined, secretDeliveryCode: '9999',
    payment: { method: 'WOMPI_BANCOLOMBIA', status: 'APROBADO' } };
  const external: NonNullable<DispatchRun['external']> = { ...booking, providerStage: 'PICKED_UP', cargoHandshakeCode: '0023' };
  const picked: DispatchRun = { ...assigned, status: 'PICKED_UP', pickedUpAt: run.pickedUpAt, external };
  const buyer = { ...fixture, order, authorizedBuyer: true, run: picked };
  assert.equal(buildCustomerTracking(buyer).secretDeliveryCode, '0023');
  for (const payment of [
    { method: 'CASH_ON_DELIVERY', status: 'PENDIENTE' }, { method: 'CASH_ON_DELIVERY', status: 'APROBADO' },
    { method: 'WOMPI_PSE', status: 'PENDIENTE' }, { method: 'WOMPI_PSE', status: 'REEMBOLSADO' },
    { method: 'WOMPI_CARD', status: 'APROBADO' },
  ] satisfies Order['payment'][]) {
    assert.equal(buildCustomerTracking({ ...buyer, order: { ...order, payment } }).secretDeliveryCode, undefined);
  }
  for (const changes of [
    { authorizedBuyer: false }, { run: assigned }, { run: { ...picked, orderId: 'other' } },
    { run: { ...picked, cashDue: 10 } }, { run: { ...picked, pickedUpAt: undefined } },
    ...([{ cargoHandshakeCode: undefined }, { cargoHandshakeCode: 'ApiToken' }, { reference: 'wrong' },
      { providerStage: 'PENDING_REVIEW' }, { providerStage: 'DELIVERED' }, { cancellationPending: true },
    ] satisfies Partial<typeof external>[]).map(fields => ({ run: { ...picked, external: { ...external, ...fields } } })),
  ]) assert.equal(buildCustomerTracking({ ...buyer, ...changes }).secretDeliveryCode, undefined);
});

test('only the verified buyer can see the active shipment link', () => {
  const external = { ...booking, cargoTrackingUrl };
  const order: Order = { ...fixtureOrder, driver: undefined, fulfillmentStatus: 'EN_ALISTAMIENTO', timestamps: { confirmedAt: iso(confirmed) } };
  const evidence = { ...fixture, order, run: { ...assigned, external } };
  assert.equal(buildCustomerTracking(evidence).cargoTrackingUrl, undefined);
  const buyer = { ...evidence, authorizedBuyer: true };
  assert.equal(buildCustomerTracking(buyer).cargoTrackingUrl, cargoTrackingUrl);
  for (const changes of [
    { simulation: true }, { authorizedBuyer: false }, { order: { ...order, fulfillmentStatus: 'CANCELADO' as const } },
    { run: { ...buyer.run, releaseRequested: true } }, { run: { ...buyer.run, orderId: 'other' } },
    ...([{ reference: 'wrong' }, { key: 'wrong' }, { simulation: true }, { cargoOrderId: undefined },
      { cancellationPending: true }, { status: 'CANCELLED' }, { status: 'REJECTED' }, { providerStage: 'FAILED' },
      { providerStage: 'PENDING_REVIEW' }, { providerStage: 'DELIVERED' }, { providerStage: 'RETURNED' },
      { cargoTrackingUrl: 'https://invalid.example/eta/' + 'b'.repeat(18) },
    ] satisfies Partial<typeof booking>[]).map(fields => ({ run: { ...assigned, external: { ...external, ...fields } } })),
  ]) {
    assert.equal(buildCustomerTracking({ ...buyer, ...changes }).cargoTrackingUrl, undefined);
  }
});

test('confirmed Cargo assignment shows only a safe first name during preparation without starting Turbo', () => {
  const order: Order = { ...fixtureOrder, driver: undefined, fulfillmentStatus: 'EN_ALISTAMIENTO', timestamps: { confirmedAt: iso(confirmed) } };
  const evidence = { ...fixture, order, run: assigned };
  const result = buildCustomerTracking(evidence);
  assert.equal(result.cargoCourierFirstName, 'María');
  assert.equal(result.driver, null);
  assert.equal(result.timing.startedAt, null);
  assert.doesNotMatch(JSON.stringify(result), /private-|Paula/);
  for (const firstName of [undefined, '', 'NOMBRE-PRIVADO', 'Nombre 3000000000', 'Nombre@example.org', '<nombre>', 'Juan\nOtro']) {
    const external = { ...booking, driver: { ...courier, firstName } };
    assert.equal(buildCustomerTracking({ ...evidence, run: { ...assigned, external } }).cargoCourierFirstName, undefined);
  }
  for (const changes of [
    { assignedAt: undefined }, { assignedAt: now + 1 }, { releaseRequested: true }, { status: 'INCIDENT' as const },
    { id: 'another' }, { driverId: 'own-driver' }, { transfer: { from: 'old', to: 'new', requestedBy: 'fixture' } },
    ...([{ reference: 'another' }, { cancellationPending: true }, { cargoOrderId: undefined }, { simulation: true },
      { driver: undefined }, { status: 'ACCEPTED' }, { providerStage: 'PICKED_UP' }, { providerStage: 'FAILED' },
    ] satisfies Partial<typeof booking>[]).map(fields => ({ external: { ...booking, ...fields } })),
  ]) {
    assert.equal(buildCustomerTracking({ ...evidence, run: { ...assigned, ...changes } }).cargoCourierFirstName, undefined);
  }
});

test('la fase de Cargo y el vehículo activo requieren un comprador y una reserva coherente, sin depender del enlace', () => {
  const order: Order = { ...fixtureOrder, driver: undefined, fulfillmentStatus: 'EN_ALISTAMIENTO', timestamps: { confirmedAt: iso(confirmed) } };
  const external = { ...booking, driver: { ...courier, firstName: undefined, vehicleType: 'motorbike' as const } };
  const buyer = { ...fixture, order, run: { ...assigned, external }, authorizedBuyer: true, cargoMapEnabled: false };
  const result = buildCustomerTracking(buyer);
  assert.equal(result.cargoPhase, 'ASSIGNED');
  assert.equal(result.cargoCourierVehicleType, 'motorbike');
  assert.equal(result.cargoCourierFirstName, undefined);
  assert.equal(result.cargoTrackingUrl, undefined);
  assert.equal(result.timing.startedAt, null);
  assert.doesNotMatch(JSON.stringify(result), /private-/);
  const searching: DispatchRun = { ...assigned, status: 'SEARCHING', assignedAt: undefined,
    external: { ...booking, status: 'ACCEPTED', driver: undefined } };
  assert.equal(buildCustomerTracking({ ...buyer, run: searching }).cargoPhase, 'SEARCHING');
  const picked: DispatchRun = { ...buyer.run, status: 'PICKED_UP', pickedUpAt: run.pickedUpAt,
    external: { ...external, providerStage: 'PICKED_UP' } };
  const route = buildCustomerTracking({ ...buyer, order: fixtureOrder, run: picked });
  assert.equal(route.cargoPhase, 'PICKED_UP');
  assert.equal(route.cargoCourierVehicleType, 'motorbike');
  for (const changes of [
    { authorizedBuyer: false }, { simulation: true }, { order: { ...order, demoCustomerCheckout: true as const } },
    { run: { ...assigned, status: 'SEARCHING' as const, external } }, { run: picked },
    { run: { ...buyer.run, releaseRequested: true } }, { run: { ...buyer.run, orderId: 'other' } },
    ...([{ reference: 'other' }, { cancellationPending: true }, { status: 'ACCEPTED' },
      { driver: undefined }, { providerStage: 'DELIVERED' }, { cargoCourierConflict: true },
    ] satisfies Partial<typeof booking>[]).map(fields => ({ run: { ...assigned, external: { ...external, ...fields } } })),
  ]) {
    const hidden = buildCustomerTracking({ ...buyer, ...changes });
    assert.equal(hidden.cargoPhase, undefined);
    assert.equal(hidden.cargoCourierVehicleType, undefined);
  }
});

test('external GPS and courier are read from the selected Cargo shipment only and never projected as fleet telemetry', () => {
  const externalRun: DispatchRun = { ...assigned, shipmentId: 'cargo-child', status: 'PICKED_UP',
    pickedUpAt: run.pickedUpAt, external: { ...booking, cargoTrackingUrl, providerStage: 'PICKED_UP' } };
  const child: ChildShipment = {...fixtureOrder, parentOrderId:fixtureOrder.id, shipmentId:'cargo-child', shipmentIndex:1,
    shipmentCount:2,weightKg:1,weightGrams:1000,subtotal:0,cashToCollect:0,secretDeliveryCode:'fixture-only'};
  const sibling = {...child,shipmentId:'sibling',shipmentIndex:2,assignmentId:'own-assignment'};
  const order: Order = {...fixtureOrder,deliveryMode:'TURBO_DIVIDIDO',isSplitOrder:true,childShipments:[child,sibling]};
  const reads: (string | undefined)[][] = [];
  const location = {status:'LIVE' as const,measuredAt:now,coordinates:{lat:4.71,lng:-74.06},etaMinutes:8};
  const getCargoLocation = (orderId: string, shipmentId?: string) => {
    reads.push([orderId, shipmentId]);
    return location;
  };
  const evidence = {...fixture,order,child,run:externalRun,getCargoLocation,authorizedBuyer:true};
  const result = buildCustomerTracking(evidence);
  assert.equal(result.cargoTrackingUrl, cargoTrackingUrl);
  assert.deepEqual(result.cargoLocation, location);
  assert.equal(result.cargoCourierFirstName, 'María');
  assert.equal(result.telemetry, null);
  assert.equal(result.driver, null);
  assert.doesNotMatch(JSON.stringify(result), /private-|Paula/);
  for (const changes of [
    {child:undefined}, {child:sibling}, {run}, {run:{...externalRun,orderId:'other-order'}},
    {child:{...child,parentOrderId:'other-order'}}, {child:{...child,fulfillmentStatus:'ENTREGADO' as const}},
    {order:{...order,deliveryMode:'PROGRAMADO' as const}},
  ]) {
    const hidden = buildCustomerTracking({...evidence,...changes});
    assert.equal(hidden.cargoTrackingUrl, undefined);
    assert.equal(hidden.cargoLocation, undefined);
    assert.equal(hidden.cargoCourierFirstName, undefined);
  }
  assert.deepEqual(reads, [[order.id, child.shipmentId]]);
  for (const providerStage of ['DELIVERED', 'FAILED', 'RETURNED', undefined] as const) {
    const updated = { ...externalRun, external: { ...booking, providerStage } };
    assert.equal(buildCustomerTracking({ ...evidence, run: updated }).cargoCourierFirstName, undefined);
  }
});
