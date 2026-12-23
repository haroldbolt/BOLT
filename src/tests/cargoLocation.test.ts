import assert from 'node:assert/strict';
import test from 'node:test';
import { INITIAL_ORDERS } from '../data/seedData';
import type { Order } from '../types';
import { newDispatchState, type DispatchRun } from '../types/dispatch';
import { DEFAULT_TRANSPORT_CONFIG } from '../types/transport';
import { DispatchService } from '../lib/dispatchService';
import type { DispatchProvider, ProviderResult } from '../lib/dispatchProviders';
import type { OrdersRepository } from '../lib/ordersRepository';
import { normalizeRappiCargoStatus } from '../lib/rappiCargoProvider';
import { buildCustomerTracking, buildTrackingTiming } from '../lib/customerTracking';
import { CargoLocationCache, type CargoCustody } from '../lib/cargoLocation';

const time = Date.parse('2026-12-03T10:42:00-05:00');
const reference = 'synthetic-cargo-run';
const maxAge = 90;
const active: CargoCustody = {
  orderId: 'synthetic-order', runId: reference, providerId: 'rappi-cargo', simulation: false, reference,
  bookingStartedAt: time - 300_000, custodyStartedAt: time - 120_000, courierId: '17',
};
function report(timestamp = new Date(time).toISOString(), extra: Record<string, unknown> = {}) {
  return {
    external_order_id: reference, state: 'on_the_route', current_eta: 8,
    storeKeeper: {id: 17, lat: 4.71, lng: -74.08, timestamp, phone: 'private-fixture'},
    tracking_url: 'https://example.invalid/private-fixture', ...extra,
  };
}
const normalize = (payload = report()) => normalizeRappiCargoStatus(payload, reference);
const live = {status: 'LIVE', measuredAt: time, coordinates: {lat: 4.71, lng: -74.08}, etaMinutes: 8};

test('normaliza solo coordenadas y hora de la muestra con zona, sin exponer el cuerpo del proveedor', () => {
  const sample = normalize(report('2026-12-03T10:42:00.000-05:00')).cargoLocation;
  assert.deepEqual(sample, {latitude: 4.71, longitude: -74.08, measuredAt: time, etaMinutes: 8});
  for (const timestamp of ['2026-12-03T10:42:00', '2026-02-30T10:42:00Z', 'no-date', '']) {
    assert.equal(normalize(report(timestamp)).cargoLocation, undefined);
  }
  for (const [lat, lng] of [[0, 0], [91, 0], [0, -181], [Infinity, 0], [0, NaN], ['4.7', 0]]) {
    assert.equal(normalize(report(undefined, {storeKeeper: {...report().storeKeeper, lat, lng}})).cargoLocation, undefined);
  }
  assert.equal(normalize(report(undefined, {external_order_id: 'other'})).status, 'UNKNOWN');
  assert.equal(normalize(report(undefined, {state: 'delivered_to_user'})).cargoLocation, undefined);
  assert.equal(normalize(report(undefined, {current_eta: -1})).cargoLocation?.etaMinutes, undefined);
});

test('duplicados, respuestas antiguas, tiempo futuro y caducidad no fabrican movimiento ni prorrogan el GPS', () => {
  const cache = new CargoLocationCache();
  const update = (result: ProviderResult, receivedAt: number) => cache.record(active, active, result, receivedAt, maxAge);
  update(normalize(report(new Date(time + 60_000).toISOString())), time);
  update(normalize(report(new Date(active.custodyStartedAt - 1).toISOString())), time);
  assert.deepEqual(cache.view(active, time, maxAge), {status: 'UNAVAILABLE', measuredAt: null});
  update(normalize(), time);
  update(normalize(report(undefined, {state: 'finding_courier'})), time + 2);
  update(normalize(report(undefined, {state: 'in_store'})), time + 3);
  assert.deepEqual(cache.view(active, time + 3, maxAge), live);
  update(normalize(report(new Date(time - 15_000).toISOString())), time + 1);
  update(normalize(), time + 75_000);
  assert.deepEqual(cache.view(active, time + 90_000, maxAge), live);
  const expired = {status: 'STALE', measuredAt: time};
  assert.deepEqual(cache.view(active, time + 90_001, maxAge), expired);
  // An old position never reappears on replay or after a backwards wall-clock correction.
  update(normalize(), time + 100_000);
  assert.deepEqual(cache.view(active, time + 5_000, maxAge), expired);
});

test('una consulta tardía no puede poblar otra custodia y los cambios de repartidor o cierre invalidan la anterior', () => {
  const cache = new CargoLocationCache();
  cache.record(active, active, normalize(), time, maxAge);
  const next = {...active, courierId: '18', custodyStartedAt: time};
  const reassignment = normalize(report(undefined, {storeKeeper: {...report().storeKeeper, id: 18}}));
  cache.record(active, active, reassignment, time, maxAge);
  cache.record(active, active, normalize(), time, maxAge);
  assert.equal(cache.view(active, time, maxAge).status, 'UNAVAILABLE');
  cache.record(next, next, reassignment, time, maxAge);
  cache.record(active, next, normalize(), time + 5, maxAge);
  assert.deepEqual(cache.view(next, time + 5, maxAge), live);
  for (const result of [{status: 'CANCELLED'}, {status: 'ASSIGNED', stage: 'DELIVERED'},
    {status: 'ASSIGNED', stage: 'RETURNED'}] as const) {
    cache.clear();
    cache.record(next, next, reassignment, time, maxAge);
    cache.record(next, next, {...result, reference}, time, maxAge);
    assert.equal(cache.view(next, time, maxAge).status, 'UNAVAILABLE');
  }
  cache.sweep(() => undefined, time, maxAge);
  assert.equal(cache.view(next, time, maxAge).status, 'UNAVAILABLE');
});

function fixture(readStatus: () => Promise<ProviderResult>) {
  const state = newDispatchState();
  const run: DispatchRun = {
    id: reference, orderId: active.orderId, code:'fixture', status:'PICKED_UP', createdAt: time - 600_000,
    providerId: active.providerId, pickedUpAt: active.custodyStartedAt, attempted: [], cashDue: 15_000,
    cashCollected:0, pinFailures:0, external: {
      key: reference, reference, providerId: active.providerId, status:'ASSIGNED', providerStage:'PICKED_UP',
      startedAt:active.bookingStartedAt, updatedAt:time - 1, costCOP: 0, quoteId:'test', simulation:false,
      driver:{id:active.courierId,name:'Ficticio'},
    },
  };
  const order: Order = {...structuredClone(INITIAL_ORDERS[0]), id:run.orderId, assignmentId:run.id,
    isSplitOrder:false, childShipments:undefined, fulfillmentStatus:'EN_CAMINO', deliveryMode:'TURBO'};
  state.runs[run.id] = run;
  const repo = {dispatchState: state, getOrderById: (id: string) => id === order.id ? order : undefined,
    startDueScheduledPreparation: () => {},
    transaction: (fn: () => unknown) => fn()} as unknown as OrdersRepository;
  const provider: DispatchProvider = {id: active.providerId, name:'Cargo ficticio', simulation:false,
    capabilities:{quote:false,status:true,request:false,cancel:false,cashCollection:false},
    status: readStatus, quote:async () => assert.fail(), request:async () => assert.fail(), cancel:async () => assert.fail()};
  let now = time;
  const env: NodeJS.ProcessEnv = {};
  const service = new DispatchService({repo, sessionEnv:env, now:()=>now, stores:()=>[], products:()=>[],
    transport:()=>DEFAULT_TRANSPORT_CONFIG, providers:[provider]});
  return {run, order, service, state, env, setNow:(t:number) => {now=t;}};
}

function courierStatus(state: 'in_progress' | 'in_store' | 'on_the_route', id: number, updatedAt: number) {
  return normalize(report(undefined, {
    state, cargo_order_id: '1', storeKeeper: {...report().storeKeeper, id},
    order_update: [{order_id: 1, core_status: state, updated_at: new Date(updatedAt).toISOString()}],
  }));
}

test('el vehículo procede del repartidor de Cargo, no de BIKE ni de campos privados', () => {
  const assignment = (transport_media_type: unknown) => normalize(report(undefined, {
    state: 'in_progress', cargo_order_id: 1, vehicle_type: 'BIKE', transport_media_type: 'motorbike',
    storeKeeper: { ...report().storeKeeper, first_name: 'Lina', transport_media_type,
      phone: 'reservado', email: 'reservado', photo: 'reservado', plate: 'reservado', color: 'reservado' },
  }));
  for (const type of ['motorbike', 'bicycle', 'car', 'cargo_van', 'truck']) {
    const status = assignment(' ' + type.toUpperCase() + ' ');
    assert.deepEqual(status.driver, { id: '17', firstName: 'Lina', name: 'Lina', vehicleType: type });
    assert.equal(status.cargoLocation, undefined);
    assert.doesNotMatch(JSON.stringify(status), /reservado/);
  }
  for (const value of [undefined, null, 'BIKE', 'neither', 'moto', '<script>', { type: 'car' }]) {
    assert.equal(assignment(value).driver?.vehicleType, undefined);
  }
});

test('una asignación posterior sustituye el perfil completo sin mezclar vehículos ni nombres', async () => {
  const f = fixture(async () => ({status: 'UNKNOWN'}));
  const e = f.run.external!;
  Object.assign(e, {providerStage: undefined, cargoOrderId: '1', cargoUpdatedAt: time - 5000});
  Object.assign(f.run, {status: 'ASSIGNED', assignedAt: time - 5000, pickedUpAt: undefined});
  f.order.fulfillmentStatus = 'REPARTIDOR_ASIGNADO';
  const update = (id: number, at: number, profile: Record<string, unknown>) => f.service.receiveCargoWebhook(reference,
    normalize(report(undefined, {state: 'in_progress', cargo_order_id: '1', storeKeeper: {id, ...profile},
      order_update: [{order_id: 1, core_status: 'in_progress', updated_at: new Date(at).toISOString()}]})));
  await update(17, time - 5000, {first_name: 'Lina', transport_media_type: 'motorbike'});
  assert.equal(e.driver?.vehicleType, 'motorbike');
  assert.equal(e.driver?.firstName, 'Lina');
  await update(18, time - 4000, {first_name: 'Marta'});
  assert.equal(e.driver?.vehicleType, undefined);
  assert.equal(e.driver?.firstName, 'Marta');
  await update(17, time - 5000, {first_name: 'Lina', transport_media_type: 'motorbike'});
  await update(18, time - 4000, {transport_media_type: 'bicycle'});
  assert.deepEqual(e.driver, {id: '18', name: 'Marta', firstName: 'Marta', vehicleType: 'bicycle'});
  assert.equal(f.run.pickedUpAt, undefined);
});

test('un webhook repetido completa el perfil, pero un conflicto en ruta bloquea identidad y GPS', async () => {
  const f = fixture(async () => ({status: 'UNKNOWN'}));
  const e = f.run.external!;
  e.cargoOrderId = '1';
  f.env.BOLT_CARGO_TRACKING_MAP_ENABLED = '1';
  const route = courierStatus('on_the_route', 17, active.custodyStartedAt);
  await f.service.receiveCargoWebhook(reference, route);
  const complete = {...route, driver: {...route.driver!, firstName: 'Sara', vehicleType: 'motorbike' as const}};
  await f.service.receiveCargoWebhook(reference, complete);
  assert.equal(e.driver?.firstName, 'Sara');
  assert.equal(e.driver?.vehicleType, 'motorbike');
  assert.deepEqual(f.service.getCargoLocation(f.order.id), live);
  await f.service.receiveCargoWebhook(reference, {...route, driver: {id: '18', name: 'Otra'}, cargoLocation: undefined});
  await f.service.receiveCargoWebhook(reference, complete);
  assert.equal(e.driver?.id, '17');
  assert.equal(e.driver?.firstName, undefined);
  assert.equal(e.driver?.vehicleType, undefined);
  assert.equal(f.service.getCargoLocation(f.order.id)?.status, 'UNAVAILABLE');
});

test('una nueva búsqueda confirmada retira al repartidor anterior y solo una asignación posterior restaura el perfil', async () => {
  const f = fixture(async () => ({status: 'UNKNOWN'}));
  const e = f.run.external!;
  Object.assign(e, {providerStage: undefined, cargoOrderId: '1', cargoUpdatedAt: time - 5000,
    driver: {id: '17', name: 'Lina', firstName: 'Lina', vehicleType: 'bicycle'}});
  Object.assign(f.run, {status: 'ASSIGNED', assignedAt: time - 5000, pickedUpAt: undefined});
  f.order.fulfillmentStatus = 'REPARTIDOR_ASIGNADO';
  f.order.timestamps = { assignedAt: new Date(time - 5000).toISOString() };
  const snapshot = () => buildCustomerTracking({order: f.order, run: f.run, now: time,
    authorizedBuyer: true, maxAgeSeconds: 90, simulation: false});
  const sendSearch = (at?: number, cargoId = '1') => f.service.receiveCargoWebhook(reference, normalizeRappiCargoStatus({
    external_order_id: reference, cargo_order_id: cargoId, state: 'finding_courier',
    order_update: at ? [{order_id: cargoId, core_status: 'finding_courier', updated_at: new Date(at).toISOString()}] : [],
  }, reference));
  await sendSearch();
  await sendSearch(time - 5000);
  await sendSearch(time - 4000, '2');
  assert.equal(snapshot().cargoPhase, 'ASSIGNED');
  assert.equal(snapshot().cargoCourierVehicleType, 'bicycle');
  await sendSearch(time - 4000);
  await f.service.receiveCargoWebhook(reference, courierStatus('in_progress', 17, time - 5000));
  await f.service.receiveCargoWebhook(reference, {...courierStatus('in_progress', 17, time), cargoUpdatedAt: undefined});
  const waiting = snapshot();
  assert.equal(waiting.cargoPhase, 'SEARCHING');
  assert.equal(waiting.status, 'EN_ALISTAMIENTO');
  assert.equal(waiting.timing.stages.assignedAt, null);
  assert.equal(buildTrackingTiming(f.order, undefined, time, f.run).stages.assignedAt, null);
  assert.equal(f.order.fulfillmentStatus, 'REPARTIDOR_ASIGNADO');
  assert.equal(f.order.timestamps.assignedAt, new Date(time - 5000).toISOString());
  assert.equal(f.run.status, 'ASSIGNED');
  f.order.timestamps.prepCompletedAt = new Date(time - 3000).toISOString();
  assert.equal(snapshot().status, 'LISTO_PARA_DESPACHO');
  assert.equal(waiting.cargoCourierVehicleType, undefined);
  assert.equal(waiting.cargoCourierFirstName, undefined);
  const [dispatch] = f.service.customerDispatches(f.order.id);
  assert.equal(dispatch.driverConfirmed, false);
  assert.equal(dispatch.provider, undefined);
  assert.equal(dispatch.status, 'BUSCANDO_REPARTIDOR');
  assert.equal(dispatch.pickupEstimate, undefined);
  await f.service.receiveCargoWebhook(reference, {...courierStatus('in_progress', 18, time - 2000),
    driver: {id: '18', name: 'Juan', firstName: 'Juan', vehicleType: 'motorbike'}});
  assert.equal(snapshot().cargoPhase, 'ASSIGNED');
  assert.equal(snapshot().cargoCourierFirstName, 'Juan');
  assert.equal(snapshot().timing.stages.assignedAt, new Date(time - 2000).toISOString());
  assert.equal(f.order.timestamps.assignedAt, new Date(time - 5000).toISOString());
  assert.equal(snapshot().cargoCourierVehicleType, 'motorbike');
  assert.equal(f.service.customerDispatches(f.order.id)[0].driverConfirmed, true);
  assert.equal(f.run.pickedUpAt, undefined);
});

test('un sondeo anterior a la recogida no bloquea el GPS confirmado por el webhook', async () => {
  let complete!: (result: ProviderResult) => void;
  const f = fixture(() => new Promise(resolve => { complete = resolve; }));
  f.env.BOLT_CARGO_TRACKING_MAP_ENABLED = '1';
  f.run.external!.cargoOrderId = '1';
  const pending = f.service.reconcile(reference);
  await f.service.receiveCargoWebhook(reference, courierStatus('on_the_route', 17, active.custodyStartedAt));
  assert.deepEqual(f.service.getCargoLocation(f.order.id), live);
  complete({...courierStatus('in_store', 18, active.custodyStartedAt - 1_000), cargoUpdatedAt: undefined});
  await pending;
  assert.deepEqual(f.service.getCargoLocation(f.order.id), live);
  f.setNow(time + 5_000);
  await f.service.receiveCargoWebhook(reference,
    normalize(report(new Date(time + 5_000).toISOString(), {cargo_order_id: '1', current_eta: 3})));
  assert.deepEqual(f.service.getCargoLocation(f.order.id), {...live, measuredAt: time + 5_000, etaMinutes: 3});
});

test('el primer sondeo que identifica al repartidor tras la recogida conserva su muestra y ETA', async () => {
  const f = fixture(async () => courierStatus('on_the_route', 17, active.custodyStartedAt));
  f.env.BOLT_CARGO_TRACKING_MAP_ENABLED = '1';
  f.run.external!.cargoOrderId = '1';
  delete f.run.external!.driver;
  assert.equal(f.service.getCargoLocation(f.order.id), undefined);
  await f.service.reconcile(reference);
  assert.deepEqual(f.service.getCargoLocation(f.order.id), live);
  assert.equal(f.run.pickedUpAt, active.custodyStartedAt);
  await f.service.receiveCargoWebhook(reference, courierStatus('on_the_route', 18, time));
  assert.equal(f.state.runs[reference].external?.driver?.id, active.courierId);
  assert.equal(f.service.getCargoLocation(f.order.id)?.status, 'UNAVAILABLE');
});

test('antes de recoger, solo una asignación posterior del mismo servicio puede cambiar el repartidor', async () => {
  const f = fixture(async () => courierStatus('in_store', 18, time - 1_000));
  f.order.fulfillmentStatus = 'REPARTIDOR_ASIGNADO';
  f.run.status = 'ASSIGNED';
  f.run.pickedUpAt = undefined;
  const booking = f.run.external!;
  booking.providerStage = undefined;
  booking.cargoOrderId = '1';
  booking.cargoUpdatedAt = time - 5_000;
  await f.service.receiveCargoWebhook(reference, courierStatus('in_progress', 18, booking.cargoUpdatedAt));
  await f.service.receiveCargoWebhook(reference, {...courierStatus('in_progress', 18, time - 2_000), cargoOrderId: '2'});
  assert.equal(booking.driver?.id, '17');
  await f.service.reconcile(reference);
  assert.equal(booking.driver?.id, '18');
  await f.service.receiveCargoWebhook(reference, courierStatus('in_progress', 17, time - 3_000));
  assert.equal(booking.driver?.id, '18');
  assert.equal(f.run.pickedUpAt, undefined);
  assert.equal(f.run.cashCollected, 0);
});

test('un aviso de recogida con otro conductor sin hora oculta el nombre sin transferir la custodia', async () => {
  const f = fixture(async () => ({status:'UNKNOWN'}));
  const booking = f.run.external!;
  booking.driver!.firstName = 'Anterior';
  booking.cargoOrderId = '1';
  booking.providerStage = undefined;
  f.run.status = 'ASSIGNED';
  f.run.pickedUpAt = undefined;
  f.order.fulfillmentStatus = 'REPARTIDOR_ASIGNADO';
  const unknownTime = normalize(report(undefined, {cargo_order_id: '1', storeKeeper:{id:18,first_name:'Nuevo'}}));
  await f.service.receiveCargoWebhook(reference, unknownTime);
  assert.equal(booking.driver?.id, active.courierId);
  assert.equal(booking.driver?.firstName, undefined);
  assert.equal(f.run.pickedUpAt, undefined);
});

test('veinte lectores autorizados comparten una consulta de estado; actualizar no llama a Cargo ni mueve efectivo', async () => {
  let calls = 0;
  let result = normalize();
  const f = fixture(async () => {calls++; return result;});
  const read = () => f.service.getCargoLocation(f.order.id);
  await f.service.reconcile(reference);
  assert.equal(read(), undefined);
  f.env.BOLT_CARGO_TRACKING_MAP_ENABLED='1';
  await Promise.all(Array.from({length:20}, () => f.service.reconcile(reference)));
  assert.equal(calls,2);
  for (let i=0; i<20; i++) assert.deepEqual(read(), live);
  assert.equal(calls,2);
  assert.equal(f.service.getCargoLocation('foreign-order'),undefined);
  assert.equal(f.service.getCargoLocation(f.order.id, 'foreign-shipment'),undefined);
  const primary = {...f.order, shipmentId:'1', assignmentId:reference};
  const sibling = {...primary, shipmentId:'2', assignmentId:'different-run'};
  f.order.isSplitOrder=true;
  f.order.childShipments=[primary, sibling] as unknown as Order['childShipments'];
  f.run.shipmentId='1';
  assert.equal(read(),undefined);
  assert.equal(f.service.getCargoLocation(f.order.id, '2'),undefined);
  assert.equal(f.service.getCargoLocation(f.order.id, '1')?.status,'UNAVAILABLE');
  await f.service.reconcile(reference);
  assert.deepEqual(f.service.getCargoLocation(f.order.id, '1'),live);
  f.env.BOLT_CARGO_TRACKING_MAP_ENABLED='0';
  assert.equal(f.service.getCargoLocation(f.order.id, '1'),undefined);
  f.env.BOLT_CARGO_TRACKING_MAP_ENABLED='1';
  assert.equal(f.service.getCargoLocation(f.order.id, '1')?.status,'UNAVAILABLE');
  result=normalize(report(undefined, {state:'delivered_to_user', cargo_order_id: 1}));
  await f.service.reconcile(reference);
  assert.equal(f.service.getCargoLocation(f.order.id, '1'),undefined);
  assert.equal(f.run.cashCollected,0);
  assert.equal(f.run.status,'PICKED_UP');
  assert.equal(f.run.external?.providerStage,'DELIVERED');
});

test('una respuesta de una consulta en vuelo no reactiva posición después del cierre ni la reasignación', async () => {
  let complete!: (result: ProviderResult) => void;
  const f = fixture(() => new Promise(resolve => {complete=resolve;}));
  f.env.BOLT_CARGO_TRACKING_MAP_ENABLED='1';
  const pending = f.service.reconcile(reference);
  f.run.status = 'DELIVERED';
  f.order.fulfillmentStatus = 'ENTREGADO';
  complete(normalize());
  await pending;
  assert.equal(f.service.getCargoLocation(f.order.id), undefined);
});

test('una lectura de la reserva anterior no modifica una nueva aunque comparta clave y despacho', async () => {
  let complete!: (result: ProviderResult) => void;
  const f = fixture(() => new Promise(resolve => { complete = resolve; }));
  f.env.BOLT_CARGO_TRACKING_MAP_ENABLED = '1';
  const pending = f.service.reconcile(reference);
  f.run.external!.startedAt += 1;
  const updatedAt = f.run.external!.updatedAt;
  complete(normalize(report(undefined, {state: 'delivered_to_user'})));
  await pending;
  assert.equal(f.run.external!.updatedAt, updatedAt);
  assert.equal(f.run.external!.providerStage, 'PICKED_UP');
  assert.deepEqual(f.service.getCargoLocation(f.order.id), {status: 'UNAVAILABLE', measuredAt: null});
});

test('el sondeo automático espacia los fallos sin impedir lecturas del mapa', async () => {
  let calls = 0;
  let failing = true;
  const f = fixture(async () => { calls++; return failing ? {status: 'UNKNOWN'} : normalize(); });
  f.env.BOLT_CARGO_TRACKING_MAP_ENABLED = '1';
  await f.service.tick();
  f.setNow(time + 15_000);
  await f.service.tick();
  assert.equal(calls, 1);
  f.setNow(time + 30_000);
  await f.service.tick();
  assert.equal(calls, 2);
  f.setNow(time + 89_999);
  await f.service.tick();
  assert.equal(calls, 2);
  failing = false;
  f.setNow(time + 90_000);
  await f.service.tick();
  assert.equal(calls, 3);
  assert.deepEqual(f.service.getCargoLocation(f.order.id), live);
  f.setNow(time + 105_000);
  await f.service.tick();
  assert.equal(calls, 4);
  assert.equal(f.service.getCargoLocation(f.order.id)?.status, 'STALE');
});
