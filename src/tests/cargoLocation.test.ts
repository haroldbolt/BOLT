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
  result=normalize(report(undefined, {state:'delivered_to_user'}));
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
