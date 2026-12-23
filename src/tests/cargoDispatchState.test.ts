import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { DispatchService } from '../lib/dispatchService';
import { buildCustomerTracking } from '../lib/customerTracking';
import type { DispatchProvider } from '../lib/dispatchProviders';
import type { OrdersRepository } from '../lib/ordersRepository';
import { orderEffects } from '../lib/catalogOperations';
import { normalizeRappiCargoStatus, RappiCargoProvider } from '../lib/rappiCargoProvider';
import { newDispatchState, type DispatchRun } from '../types/dispatch';
import { DEFAULT_TRANSPORT_CONFIG } from '../types/transport';
import type { Order } from '../types';
import { INITIAL_ORDERS, INITIAL_STORES } from '../data/seedData';
import { operationalMetrics } from '../lib/operationalMetrics';
import { fixtureConfig, fixtureProduct } from './transportFixtures';

// ordersRepository initializes a default instance when the module is loaded.
const defaultDir = mkdtempSync(join(tmpdir(), 'bolt-trial-singleton-'));
const previousDir = process.env.BOLT_DATA_DIR;
process.env.BOLT_DATA_DIR = defaultDir;
const { OrdersRepository: TestRepository } = await import('../lib/ordersRepository');
if (previousDir === undefined) delete process.env.BOLT_DATA_DIR;
else process.env.BOLT_DATA_DIR = previousDir;
rmSync(defaultDir, { recursive: true, force: true });

function stateOnly(provider?: DispatchProvider, now = () => 10_000) {
  const state = newDispatchState();
  const run: DispatchRun = {
    id: 'dispatch-stable-id',
    orderId: 'reference-only',
    code: 'dispatch-public-code',
    status: 'SEARCHING',
    createdAt: 1,
    attempted: ['provider:rappi-cargo'],
    cashDue: 35_000,
    cashCollected: 0,
    pinFailures: 0,
    external: {
      key: 'dispatch-stable-id',
      reference: 'provider-reference',
      providerId: 'rappi-cargo',
      status: 'UNKNOWN',
      quoteId: 'quote',
      costCOP: 3_000,
      startedAt: 1,
      updatedAt: 1,
      simulation: false,
    },
  };
  state.runs[run.id] = run;
  const order: Order = {
    ...structuredClone(INITIAL_ORDERS[0]), id: run.orderId, assignmentId: run.id,
    fulfillmentStatus: 'LISTO_PARA_DESPACHO', childShipments: undefined,
    payment: { method: 'CASH_ON_DELIVERY', status: 'PENDIENTE', cashToCollect: run.cashDue, cashSettled: false },
  };
  const repo = {
    dispatchState: state,
    startDueScheduledPreparation: () => {},
    getOrderById: (id: string) => id === order.id ? order : undefined,
    transaction: (work: () => unknown) => work(),
  } as unknown as OrdersRepository;
  const service = new DispatchService({
    repo, stores: () => [], products: () => [], transport: () => DEFAULT_TRANSPORT_CONFIG,
    providers: provider ? [provider] : [], now,
    ...(provider?.markReady && { allowLiveProviderBooking: () => true }),
  });
  return { service, run, order, state };
}

const privateLink = 'https://cargo-tracking.rappi.com.co/eta/' + 'b'.repeat(18);
function waitingCargo(markReady?: DispatchProvider['markReady']) {
  let now = 1;
  const reads: string[] = [];
  const data = stateOnly({
    id: 'rappi-cargo', name: 'Cargo', simulation: false,
    markReady,
    capabilities: { status: true, quote: true, request: true, cancel: true, cashCollection: true },
    quote: async () => assert.fail(), request: async () => assert.fail(), cancel: async () => assert.fail(),
    status: async reference => {
      reads.push(reference);
      return normalizeRappiCargoStatus({ external_order_id: reference, cargo_order_id: '17', state: 'created' }, reference);
    },
  }, () => now);
  const { order, run } = data;
  Object.assign(order, { deliveryMode: 'TURBO', isSplitOrder: false, driver: undefined, timestamps: {},
    storeId: 'HUB_KENNEDY', kennedyAutoCargo: true, kennedyCheckoutInvite: 'fixture', automaticPreparation: true,
    items: [{ ...order.items[0], quantity: 1, requiresPrescription: false }] });
  Object.assign(run.external!, { reference: run.id, status: 'ACCEPTED', cargoOrderId: '17', cargoTrackingUrl: privateLink });
  run.reason = 'EXTERNAL_ACCEPTED_AWAITING_DRIVER';
  const tracking = () => buildCustomerTracking({ order, run, simulation: false, maxAgeSeconds: 90, authorizedBuyer: true, now });
  return { ...data, tracking, reads, advance: (ms: number) => { now += ms; } };
}

function readyPilot(markReady: NonNullable<DispatchProvider['markReady']>) {
  const fixture = waitingCargo(markReady);
  const { order, run, service, advance } = fixture;
  advance(60_000);
  order.cargoPackageCheck = true;
  order.kennedyShippingTrial = { productId: order.items[0].productId, unitPriceCOP: 11_900,
    fastPreparation: true, packageConfirmed: true };
  order.timestamps.prepCompletedAt = new Date(50_000).toISOString();
  run.external!.cargoReady = { state: 'WAITING', attempts: 0 };
  const bind = (rappiOrderId = '928', cargoReadyAt?: number) =>
    service.applyExternal(run.id, run.id, { status: 'ACCEPTED', reference: run.id,
      cargoOrderId: '17', rappiOrderId, cargoReadyAt });
  return { ...fixture, bind };
}

test('P5 espera el ID de Rappi del mismo despacho y el aviso manual no se duplica con el sondeo', async () => {
  const ids: string[] = [];
  const { service, run, bind, advance, tracking } = readyPilot(async id => {
    ids.push(id);
    return 'ACKNOWLEDGED';
  });
  await service.tick();
  assert.deepEqual(ids, [], 'el ID de Cargo por sí solo no permite avisar');
  await service.receiveCargoWebhook(run.id, { reference: run.id, cargoOrderId: '17', rappiOrderId: '801', status: 'ACCEPTED' });
  await service.notifyCargoReady(run.id);
  assert.deepEqual(ids, [], 'un webhook no elige el destino del POST');
  bind();
  await Promise.all([service.notifyCargoReady(run.id), service.notifyCargoReady(run.id), service.tick()]);
  advance(60_000);
  await service.tick();
  assert.deepEqual(ids, ['928']);
  assert.equal(run.external?.cargoReady?.state, 'ACKNOWLEDGED');
  assert.equal(run.status, 'SEARCHING');
  assert.equal(run.cashCollected, 0);
  assert.doesNotMatch(JSON.stringify(tracking()), /cargoReady|rappiOrderId|packageConfirmed/);
});

test('P5 no avisa a otra sede, compras anteriores, despachos en cancelación ni paquetes ya recogidos', async () => {
  for (const reason of ['old', 'other', 'unconfirmed', 'missing', 'cancel', 'picked', 'conflict', 'remote', 'changed']) {
    let calls = 0;
    const { service, order, run, bind } = readyPilot(async () => { calls++; return 'ACKNOWLEDGED'; });
    bind();
    if (reason === 'old') delete order.kennedyShippingTrial!.fastPreparation;
    if (reason === 'other') order.storeId = 'HUB_SUBA';
    if (reason === 'unconfirmed') delete order.kennedyShippingTrial!.packageConfirmed;
    if (reason === 'missing') delete order.timestamps.prepCompletedAt;
    if (reason === 'cancel') run.external!.cancellationPending = true;
    if (reason === 'picked') run.pickedUpAt = 55_000;
    if (reason === 'conflict') bind('194');
    if (reason === 'remote') bind('928', 52_000);
    if (reason === 'changed') order.assignmentId = 'other';
    await service.notifyCargoReady(run.id);
    assert.equal(calls, 0, reason);
  }
});

test('P5 detiene el aviso si Cargo devuelve una fecha incompatible o una recogida en el historial', async () => {
  for (const facts of [{ cargoReadyAt: 24_000 }, { cargoReadyAt: 90_000 }, { cargoPickedUpAt: 54_000 }]) {
    const { service, run, bind } = readyPilot(async () => assert.fail('Aviso inesperado'));
    run.external!.startedAt = 30_000;
    bind();
    service.applyExternal(run.id, run.id, { status: 'ACCEPTED', reference: run.id,
      cargoOrderId: '17', rappiOrderId: '928', ...facts });
    await service.notifyCargoReady(run.id);
    assert.equal(run.external?.cargoReady?.state, 'CONFLICT');
    assert.equal(run.external?.cargoReady?.attempts, 0);
    assert.equal(run.external?.cargoReady?.acknowledgedAt, undefined);
  }
});

test('P5 difiere y limita los reintentos si el aviso nunca salió del servidor', async () => {
  let calls = 0;
  const { service, run, bind, advance } = readyPilot(async () => { calls++; return 'NOT_SENT'; });
  bind();
  await service.notifyCargoReady(run.id);
  assert.equal(run.external?.cargoReady?.state, 'WAITING');
  for (const wait of [5_000, 15_000, 60_000]) {
    const before = calls;
    advance(wait - 1);
    await service.tick();
    assert.equal(calls, before);
    advance(1);
    await service.tick();
    assert.equal(calls, before + 1);
  }
  advance(120_000);
  await service.tick();
  assert.equal(calls, 4);
  assert.equal(run.external?.cargoReady?.state, 'REJECTED');
});

test('P5 reconcilia una respuesta incierta mediante order_ready_at sin repetir el POST ni cambiar la entrega', async () => {
  for (const answer of ['UNKNOWN', 'REJECTED', 'timeout'] as const) {
    let calls = 0;
    const { run, service, bind, advance } = readyPilot(async () => {
      calls++;
      if (answer === 'timeout') throw Error('timeout ficticio');
      return answer;
    });
    bind();
    await service.notifyCargoReady(run.id);
    advance(90_000);
    await service.tick();
    assert.equal(run.external?.cargoReady?.state, answer === 'REJECTED' ? 'REJECTED' : 'UNKNOWN');
    bind('928', 61_000);
    await service.tick();
    assert.equal(calls, 1);
    assert.equal(run.external?.cargoReady?.state, 'ACKNOWLEDGED');
    assert.equal(run.external?.cargoReady?.acknowledgedAt, 61_000);
    assert.equal(run.status, 'SEARCHING');
    assert.equal(run.cashCollected, 0);
  }
});

test('En transferencia solo el comprador recibe el código de Cargo de su despacho y se borra al cerrar', async () => {
  const { run, order, advance, service, tracking } = waitingCargo();
  order.payment = { method: 'WOMPI_PSE', status: 'APROBADO' };
  order.fulfillmentStatus = 'EN_CAMINO';
  run.cashDue = 0;
  run.status = 'PICKED_UP';
  run.providerId = 'rappi-cargo';
  run.pickedUpAt = 2;
  advance(20);
  Object.assign(run.external!, { status: 'ASSIGNED', providerStage: 'PICKED_UP', cargoUpdatedAt: 2, cargoWebhookReceivedAt: 3 });
  const status = (handshake_code: unknown, cargo_order_id = '17', state = 'on_the_route') =>
    normalizeRappiCargoStatus({ external_order_id: run.id, cargo_order_id, state, payment_method: 'ONLINE',
      handshake_code, handoff_code: '9876', handshake_response: '6543' }, run.id);
  for (const invalid of [status('0123', '18'), status('ApiToken'), status(undefined), status(1234), status('')]) {
    await service.receiveCargoWebhook(run.id, invalid);
    assert.equal(tracking().secretDeliveryCode, undefined);
  }
  await service.receiveCargoWebhook(run.id, status('0123'));
  assert.equal(tracking().secretDeliveryCode, '0123');
  assert.equal(buildCustomerTracking({ order, run, simulation: false, maxAgeSeconds: 90 }).secretDeliveryCode, undefined);
  assert.doesNotMatch(JSON.stringify(service.customerDispatches(order.id)), /0123|cargoHandshakeCode/);
  await service.receiveCargoWebhook(run.id, status('9999'));
  assert.equal(tracking().secretDeliveryCode, '0123', 'Un aviso sin fecha no sustituye un código vigente');
  await service.receiveCargoWebhook(run.id, normalizeRappiCargoStatus({ external_order_id: run.id, cargo_order_id: 17,
    state: 'on_the_route', requires_handshake: false, handshake_code: '0123' }, run.id));
  await service.receiveCargoWebhook(run.id, status('0123'));
  assert.equal(tracking().secretDeliveryCode, undefined);
  await service.receiveCargoWebhook(run.id, status('0123', '17', 'delivered_to_user'));
  assert.equal(tracking().secretDeliveryCode, undefined);
  assert.equal(run.external?.cargoHandshakeCode, undefined);
});

test('Kennedy mantiene el mapa antes y después de preparar cuando Cargo tarda más de tres minutos en asignar', async () => {
  const { run, order, advance, service, tracking, state } = waitingCargo();
  order.fulfillmentStatus = 'EN_ALISTAMIENTO';
  for (const delta of [180_000, 1, 73_000, 900_000]) {
    advance(delta);
    if (delta === 73_000) order.fulfillmentStatus = 'LISTO_PARA_DESPACHO';
    await service.tick();
    assert.equal(run.status, 'SEARCHING');
    assert.equal(tracking().cargoTrackingUrl, privateLink);
    assert.equal(tracking().timing.startedAt, null);
    assert.equal(service.customerDispatches(order.id)[0].status, 'BUSCANDO_REPARTIDOR');
  }
  assert.equal(state.events.filter(event => event.type === 'INCIDENT').length, 0);
});

test('el sondeo repara solo la falsa incidencia de espera para la misma reserva, una sola vez', async () => {
  for (const reason of ['EXTERNAL_PENDING_RECONCILIATION', 'EXTERNAL_ACCEPTED_AWAITING_DRIVER']) {
    const { run, advance, service, tracking, reads, state } = waitingCargo();
    run.status = 'INCIDENT';
    run.reason = reason;
    advance(360_000);
    assert.equal(tracking().cargoTrackingUrl, undefined);
    await service.tick();
    await service.tick();
    assert.equal(run.status, 'SEARCHING');
    assert.equal(tracking().cargoTrackingUrl, privateLink);
    assert.equal(tracking().timing.startedAt, null);
    assert.equal(run.cashCollected, 0);
    assert.deepEqual(reads, [run.id]);
    assert.equal(state.events.filter(e => e.type === 'CARGO_SEARCH_RECOVERED').length, 1);
  }
});

test('una consulta no borra incidentes independientes ni confirma una reserva ajena o en cancelación', async () => {
  for (const kind of ['incident', 'cancel', 'wrong', 'missing', 'other-order', 'custody', 'stale']) {
    const { run, service, advance, tracking } = waitingCargo();
    run.status = 'INCIDENT';
    const cause = kind === 'incident' ? 'DRIVER_INCIDENT' : 'EXTERNAL_PENDING_RECONCILIATION';
    run.reason = cause;
    advance(480_000);
    if (kind === 'cancel') run.external!.cancellationPending = true;
    if (kind === 'custody') run.pickedUpAt = 63;
    if (kind === 'stale') run.external!.cargoUpdatedAt = 80;
    for (let i = 0; i < 2; i++) service.applyExternal(run.id, run.id, { status: 'ACCEPTED',
      reference: kind === 'other-order' ? 'another' : run.id, cargoUpdatedAt: 55,
      cargoOrderId: kind === 'wrong' ? '9' : kind === 'missing' ? undefined : '17' });
    assert.equal(run.status, 'INCIDENT');
    assert.equal(run.reason, cause);
    assert.equal(tracking().cargoTrackingUrl, undefined);
  }
  for (const status of ['REQUESTING', 'UNKNOWN', 'ACCEPTED'] as const) {
    const { run, service, advance } = waitingCargo();
    run.external!.status = status;
    delete run.external!.cargoOrderId;
    advance(180_001);
    service.reconcile = async () => {};
    await service.tick();
    assert.equal(run.status, 'INCIDENT');
  }
});

test('Cargo reporta entrega sin registrar recaudo ni cambiar el estado de la compra', () => {
  const { service, run, order } = stateOnly();
  service.applyExternal(run.id, 'otra-referencia', { status: 'ASSIGNED', stage: 'DELIVERED' });
  assert.equal(run.external?.providerStage, undefined);
  Object.assign(run.external!, { reference: run.id, cargoOrderId: '17' });
  for (const result of [{ reference: run.id }, { cargoOrderId: '17' }, { reference: 'other', cargoOrderId: '17' }]) {
    service.applyExternal(run.id, run.id, { ...result, status: 'ASSIGNED', stage: 'DELIVERED' });
    assert.equal(run.external?.providerStage, undefined);
  }
  service.applyExternal(run.id, run.id, { reference: run.id, cargoOrderId: '17', status: 'ASSIGNED', stage: 'DELIVERED' });
  service.applyExternal(run.id, run.id, { status: 'CANCELLED' });
  assert.equal(run.external?.providerStage, 'DELIVERED');
  assert.notEqual(run.external?.status, 'CANCELLED');
  assert.equal(run.cashCollected, 0);
  assert.equal(run.deliveredAt, undefined);
  assert.throws(() => service.confirmCargoDelivery(run.id, 35_000, '', 'coord'), /comprobante/);
  assert.throws(() => service.recordCargoSettlement(run.id, 'recibo-aislado', 35_000, 0, 'coord'), /liquidación verificada/);
  assert.equal(order.fulfillmentStatus, 'LISTO_PARA_DESPACHO');
  assert.equal(order.payment.cashToCollect, 35_000);
  assert.equal(order.payment.cashSettled, false);
  assert.equal(run.external?.bankReceipt, undefined);
  assert.equal(operationalMetrics({orders:[order],runs:[run],demo:false}).cash.verifiedCollectedCOP, null);
});

test('Una corrección de Cargo que prohíbe recaudar bloquea la conciliación incluso con comprobante', async () => {
  const { run, service } = waitingCargo();
  const status = { external_order_id: run.id, cargo_order_id: 17, state: 'delivered_to_user' };
  await service.receiveCargoWebhook(run.id, normalizeRappiCargoStatus(status, run.id));
  assert.equal(run.external?.providerStage, 'DELIVERED');
  assert.equal(run.external?.cashCollectionIndicated, undefined);
  await service.receiveCargoWebhook(run.id, normalizeRappiCargoStatus({ ...status, collect_cash: 0 }, run.id));
  assert.equal(run.external?.cashCollectionIndicated, false);
  assert.throws(() => service.confirmCargoDelivery(run.id, run.cashDue, 'recibo-ficticio', 'coord'),
    { code: 'CARGO_PROOF_PENDING' });
  assert.equal(run.cashCollected, 0);
});

function previousCargoIncident(stage: 'FAILED' | 'DELIVERED' = 'FAILED', provider?: DispatchProvider) {
  const fixture = stateOnly(provider);
  const { run, order } = fixture;
  order.isSplitOrder = false;
  order.fulfillmentStatus = 'EN_CAMINO';
  order.timestamps = { ...order.timestamps, pickedUpAt: new Date(3000).toISOString() };
  run.status = 'INCIDENT';
  run.reason = 'EXTERNAL_PROVIDER_' + stage + '_REQUIRES_RECONCILIATION';
  run.providerId = 'rappi-cargo';
  run.pickedUpAt = 3000;
  Object.assign(run.external!, {
    reference: run.id, status: 'ASSIGNED', cargoOrderId: '17', cargoUpdatedAt: 8000, providerStage: stage,
    pickupEvidence: { pickedUpAt: order.timestamps.pickedUpAt, sourceReference: 'RAPPI_CARGO:17' },
  });
  const update = { reference: run.id, status: 'ASSIGNED' as const, stage: 'PENDING_REVIEW' as const,
    cargoOrderId: '17', cargoUpdatedAt: 8000 };
  return { ...fixture, update };
}

test('al arrancar, el sondeo recupera el fallo antiguo consultando una sola vez la reserva original', async () => {
  for (const stage of ['FAILED', 'DELIVERED'] as const) {
    const requests: string[] = [];
    const reported = stage === 'FAILED' ? 'pending_review' : 'delivered_to_user';
    const { service, run, order, state } = previousCargoIncident(stage, {
      id: 'rappi-cargo', name: 'Rappi Cargo', simulation: false,
      capabilities: { status: true, quote: true, request: true, cancel: true, cashCollection: true },
      quote: async () => assert.fail('cotización inesperada'),
      request: async () => assert.fail('creación inesperada'),
      cancel: async () => assert.fail('cancelación inesperada'),
      status: async reference => {
        requests.push(reference);
        return normalizeRappiCargoStatus({ external_order_id: reference, state: reported, cargo_order_id: '17',
          collect_cash: 1, delivered_at: new Date(8000).toISOString(), order_update: [
            { order_id: 17, core_status: 'on_the_route', updated_at: new Date(3000).toISOString() },
            { order_id: 17, core_status: reported, updated_at: new Date(8000).toISOString() },
          ] }, reference);
      },
    });
    await service.tick();
    await service.tick();
    assert.deepEqual(requests, [run.id]);
    assert.equal(run.status, 'PICKED_UP');
    assert.equal(run.external?.providerStage, stage === 'FAILED' ? 'PENDING_REVIEW' : 'DELIVERED');
    assert.equal(state.events.filter(e => e.type === 'CARGO_CLOSING_STATE_RECOVERED').length, 1);
    assert.equal(run.external?.cargoWebhookReceivedAt, undefined);
    assert.equal(order.payment.status, 'PENDIENTE');
    assert.equal(run.cashCollected, 0);
  }
});

test('Cargo 3 recupera la revisión guardada a la misma hora una sola vez sin recaudar', async () => {
  const { service, run, order, state, update } = previousCargoIncident();
  service.applyExternal(run.id, run.id, update);
  assert.equal(run.external?.providerStage, 'PENDING_REVIEW');
  const at = new Date(8000).toISOString();
  const result = normalizeRappiCargoStatus({
    external_order_id: run.id, cargo_order_id: '17', state: 'pending_review', order_status_id: 3,
    delivered_at: at, collect_cash: 1, order_update: [
      { order_id: 17, core_status: 'on_the_route', updated_at: new Date(3000).toISOString() },
      { order_id: 17, core_status: 'pending_review', updated_at: at },
    ],
  }, run.id);
  await service.receiveCargoWebhook(run.id, { ...result, cargoOrderId: '18' });
  assert.equal(run.external?.providerStage, 'PENDING_REVIEW');
  await service.receiveCargoWebhook(run.id, result);
  await service.receiveCargoWebhook(run.id, result);
  assert.equal(run.external?.providerStage, 'DELIVERED');
  assert.equal(run.external?.cargoDeliveredAt, 8000);
  assert.equal(state.events.filter(event => event.type === 'EXTERNAL_PROVIDER_DELIVERED').length, 1);
  assert.equal(run.cashCollected, 0);
  assert.equal(order.payment.status, 'PENDIENTE');
  assert.equal(order.payment.cashSettled, false);
});

test('una revisión mal clasificada se recupera por consulta sin cobrar ni repetir la recogida', async () => {
  const { service, run, order, update } = previousCargoIncident();
  for (const malformed of [{ cargoUpdatedAt: 7000 }, { cargoOrderId: '18' }, { cargoUpdatedAt: undefined },
    { reference: 'ajena' }, { cargoOrderId: undefined }]) {
    service.applyExternal(run.id, run.id, { ...update, ...malformed });
    assert.equal(run.status, 'INCIDENT');
    assert.equal(run.external?.providerStage, 'FAILED');
  }
  service.applyExternal(run.id, run.id, update);
  assert.equal(run.status, 'PICKED_UP');
  assert.equal(run.external?.providerStage, 'PENDING_REVIEW');
  assert.equal(run.external?.cargoWebhookReceivedAt, undefined);
  await service.receiveCargoWebhook(run.id, update);
  await service.receiveCargoWebhook(run.id, update);
  assert.equal(run.external?.cargoWebhookReceivedAt, 10_000);
  assert.throws(() => service.confirmCargoDelivery(run.id, run.cashDue, 'sin-verificar', 'coord'), /comprobante/);
  service.applyExternal(run.id, run.id, { ...update, stage: 'PICKED_UP', cargoUpdatedAt: 8100 });
  assert.equal(run.external?.providerStage, 'PENDING_REVIEW');
  service.applyExternal(run.id, run.id, { ...update, stage: 'DELIVERED', cargoUpdatedAt: 8500 });
  service.applyExternal(run.id, run.id, { ...update, cargoUpdatedAt: 8800 });
  assert.equal(run.external?.providerStage, 'DELIVERED');
  assert.equal(run.pickedUpAt, 3000);
  assert.equal(run.cashCollected, 0);
  assert.equal(order.payment.status, 'PENDIENTE');
  assert.equal(order.payment.cashSettled, false);
});

test('un cierre posterior ya guardado recupera la custodia sin exigir un segundo comprobante de recogida', async () => {
  const { service, run, update } = previousCargoIncident('DELIVERED');
  delete run.external!.pickupEvidence;
  await service.receiveCargoWebhook(run.id, { ...update, stage: 'DELIVERED' });
  assert.equal(run.status, 'PICKED_UP');
  assert.equal(run.external?.providerStage, 'DELIVERED');
  assert.equal(run.cashCollected, 0);
});

test('una revisión no altera incidencias independientes, devoluciones ni custodia sin acreditar', () => {
  for (const change of ['reason', 'cancel', 'other', 'no-time', 'returned']) {
    const { service, run, order, update } = previousCargoIncident();
    if (change === 'reason') run.reason = 'DRIVER_INCIDENT';
    if (change === 'cancel') run.external!.cancellationPending = true;
    if (change === 'other') order.assignmentId = 'otra-asignacion';
    if (change === 'no-time') run.pickedUpAt = undefined;
    if (change === 'returned') run.external!.providerStage = 'RETURNED';
    service.applyExternal(run.id, run.id, update);
    assert.equal(run.status, 'INCIDENT');
    assert.notEqual(run.external?.providerStage, 'PENDING_REVIEW');
    assert.equal(run.cashCollected, 0);
  }
  for (const stage of ['FAILED', 'RETURNED'] as const) {
    const { service, run, update } = previousCargoIncident();
    service.applyExternal(run.id, run.id, update);
    service.applyExternal(run.id, run.id, { ...update, stage, cargoUpdatedAt: 9000 });
    assert.equal(run.status, 'INCIDENT');
    assert.equal(run.external?.providerStage, stage);
  }
});

test('respuesta desconocida se reconcilia por la referencia estable de BOLT', async () => {
  const references: string[] = [];
  const provider: DispatchProvider = {
    id: 'rappi-cargo', name: 'Rappi Cargo', simulation: false,
    capabilities: { status: true, quote: true, request: true, cancel: true, cashCollection: true },
    quote: async () => null,
    request: async () => assert.fail('La conciliación no debe volver a solicitar un repartidor'),
    status: async reference => { references.push(reference); return { status: 'UNKNOWN' }; },
    cancel: async () => assert.fail('La conciliación no debe cancelar un despacho'),
  };
  const { service, run } = stateOnly(provider);
  await Promise.all([service.reconcile(run.id), service.reconcile(run.id)]);
  assert.deepEqual(references, [run.id]);
  assert.equal(run.external?.status, 'UNKNOWN');
});

test('Cargo exclusivo solicita Programado dentro de su franja y consulta el mismo despacho si la creación es incierta', async () => {
  const opensAt = Date.parse('2026-12-09T10:00:00-05:00');
  let now = opensAt - 1;
  let deliveryEtaSeconds = 7200;
  const calls: string[] = [];
  const state = newDispatchState();
  const store = INITIAL_STORES.find(candidate => candidate.id === 'HUB_SUBA')!;
  const vehicle = { ...fixtureConfig().vehicles.find(candidate => candidate.storeIds.includes(store.id))!, scheduledSlots: [] };
  const product = fixtureProduct('pedido-programado-fixture', 1000);
  const order: Order = {
    ...structuredClone(INITIAL_ORDERS[0]),
    id: 'orden-programada-fixture', storeId: store.id, assignmentId: 'despacho-programado-fixture',
    createdAt: '2026-12-08T10:00:00-05:00', timestamps: { confirmedAt: '2026-12-08T10:00:00-05:00' },
    fulfillmentStatus: 'LISTO_PARA_DESPACHO', deliveryMode: 'PROGRAMADO', estimatedDeliveryMinutes: 30,
    transportConfirmation: 'cupo-fixture', childShipments: undefined,
    scheduledWindow: { slotId: 'fixture', date: '2026-12-09', startTime: '10:00', endTime: '11:00' } as Order['scheduledWindow'],
    items: [{ ...INITIAL_ORDERS[0].items[0], productId: product.id, price: 10_000, quantity: 1, requiresPrescription: false }],
    payment: { method: 'CASH_ON_DELIVERY', status: 'PENDIENTE', cashToCollect: 10_000, cashSettled: false },
  };
  const repo = {
    dispatchState: state,
    getOrderById: (id: string) => id === order.id ? order : undefined,
    transaction: (work: () => unknown) => work(),
  } as unknown as OrdersRepository;
  const provider: DispatchProvider = {
    id: 'rappi-cargo', name: 'Rappi Cargo', simulation: false,
    capabilities: { status: true, quote: true, request: true, cancel: true, cashCollection: true },
    vehicleFor: () => vehicle,
    quote: async input => {
      assert.equal(input.mode, 'PROGRAMADO');
      calls.push('quote');
      return {
        id: 'cotizacion-fixture', providerId: 'rappi-cargo', expiresAt: now + 5000, costCOP: 3000,
        estimate: { kind: 'GEOGRAPHIC', meters: 1000, source: 'fixture', observedAt: now },
        deliveryEtaSeconds, vehicle, canCollectCash: true, simulation: false,
      };
    },
    request: async ({ idempotencyKey, cashCOP }) => {
      assert.equal(cashCOP, 10_000);
      calls.push('create:' + idempotencyKey);
      return { status: 'UNKNOWN', reference: idempotencyKey };
    },
    status: async reference => {
      calls.push('status:' + reference);
      return { status: 'ACCEPTED', reference };
    },
    cancel: async () => assert.fail('El servicio está en conciliación'),
  };
  const service = new DispatchService({
    repo, stores: () => [store], products: () => [product], transport: () => DEFAULT_TRANSPORT_CONFIG,
    providers: [provider], externalBudgetCOP: 5000, cargoOnly: true, now: () => now,
  });
  service.registerOrder(order);
  const id = order.assignmentId!;
  await service.search(id);
  assert.deepEqual(calls, []);
  now = opensAt;
  await service.search(id);
  assert.deepEqual(calls, ['quote']);
  deliveryEtaSeconds = 480;
  await Promise.all([service.search(id), service.search(id)]);
  const run = state.runs[id];
  assert.equal(run.external?.status, 'UNKNOWN');
  await service.search(id);
  await service.reconcile(id);
  assert.deepEqual(calls, ['quote', 'quote', 'create:' + id, 'status:' + id]);
  assert.equal(run.external?.status, 'ACCEPTED');
  assert.equal(run.pickedUpAt, undefined);
  assert.equal(run.cashCollected, 0);
  assert.equal(order.fulfillmentStatus, 'LISTO_PARA_DESPACHO');
});

// Synthetic private checkout. Use the durable repository so a new service can
// exercise recovery without any network, staff accounts or customer details.
function trialFixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'bolt-trial-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = INITIAL_STORES.find(s => s.id === 'HUB_KENNEDY')!;
  const product = fixtureProduct('simulated-single-item', 40);
  const reference = 'trial-dispatch';
  const initial: Order = {
    ...structuredClone(INITIAL_ORDERS[0]), id: 'trial-purchase', orderNumber: 'TEST', assignmentId: reference,
    kennedyAutoCargo: true, kennedyCheckoutInvite: 'fixture-invitation', cargoTrialState: 'PENDING',
    storeId: store.id, deliveryMode: 'TURBO', childShipments: undefined, isSplitOrder: false,
    automaticPreparation: true, fulfillmentStatus: 'EN_ALISTAMIENTO', timestamps: {}, statusHistory: [],
    items: [{ ...INITIAL_ORDERS[0].items[0], productId: product.id, sku: product.sku,
      price: 10_000, quantity: 1, requiresPrescription: false }],
    payment: { method: 'CASH_ON_DELIVERY', status: 'PENDIENTE', cashToCollect: 10_000, cashSettled: false },
    customer: { name: 'Cliente Ficticio', phone: '3000000000', email: 'fixture@example.invalid', isGuest: true },
    deliveryAddress: { ...INITIAL_ORDERS[0].deliveryAddress, address: 'Dirección ficticia', municipality: 'Bogotá',
      coordinates: { lat: 4.61, lng: -74.12 } },
  };
  writeFileSync(join(dir, 'persisted-orders.json'), JSON.stringify([initial]));
  const carrier = { external_order_id: reference, cargo_order_id: '17' };
  const calls: string[] = [];
  const payloads: Record<string, unknown>[] = [];
  const replies = {
    quote: true, create: true,
    status: () => Response.json({ ...carrier, state: calls.includes('order-cancel') ? 'canceled' : 'created' }),
    cancel: async () => Response.json({ successfull: true }, { status: 201 }),
  };
  const provider = new RappiCargoProvider({
    token: 'fake-test-token', env: {}, maxCashCOP: 50_000,
    sites: { HUB_KENNEDY: { pickingPointId: 123, vehicleType: 'BIKE',
      vehicle: fixtureConfig().vehicles.find(v => v.storeIds.includes(store.id))! } },
    fetch: async (url, init) => {
      const endpoint = String(url).split('/').at(-2)!;
      calls.push(endpoint);
      payloads.push(JSON.parse(String(init?.body)));
      if (endpoint === 'order-validate') return Response.json({ active: replies.quote, estimated_price: 3500,
        eta_for_immediate_delivery: 8, trip_distance: 1, service_delivery: 'IMMEDIATE_DELIVERY' });
      if (endpoint === 'order-create') return replies.create ? Response.json(carrier, { status: 201 }) : new Response(null, { status: 503 });
      if (endpoint === 'order-status') return replies.status();
      if (endpoint === 'order-cancel') return replies.cancel();
      throw Error('Unexpected provider operation');
    },
  });
  function load() {
    const repo = new TestRepository({ dataDir: dir });
    const service = new DispatchService({ repo, stores: () => [store], products: () => [product],
      transport: () => DEFAULT_TRANSPORT_CONFIG, providers: [provider], sessionEnv: {},
      allowLiveProviderBooking: () => true, externalBudgetCOP: 5_000 });
    const order = repo.getOrderById(initial.id)!;
    if (!repo.dispatchState.runs[reference]) repo.transaction(() => service.registerOrder(order));
    return { service, order, run: repo.dispatchState.runs[reference] };
  }
  return { ...load(), load, reference, provider, replies, carrier, calls, payloads };
}

test('prueba de Kennedy verifica Cargo, cancela una sola vez y libera inventario sin cobrar', async t => {
  const { service, order, run, reference, calls, payloads, load } = trialFixture(t);
  await Promise.all([service.search(reference), service.search(reference)]);
  assert.deepEqual(calls, ['order-validate', 'order-create', 'order-status', 'order-cancel', 'order-status']);
  assert.deepEqual(payloads[3], { external_order_id: reference, partner_cancelation_reason: 'CANCELED_BY_END_USER' });
  assert.equal(order.cargoTrialState, 'CANCELLED');
  assert.equal(order.fulfillmentStatus, 'CANCELADO');
  assert.equal(run.status, 'CANCELLED');
  assert.equal(run.cashCollected, 0);
  assert.equal(order.payment.cashToCollect, 0);
  assert.equal(order.payment.status, 'PENDIENTE');
  assert.deepEqual(Object.values(orderEffects([order])), [{ sold: 0, reserved: 0 }]);
  const restarted = load();
  await restarted.service.tick();
  await restarted.service.search(reference);
  await assert.rejects(restarted.service.cancelExternal(reference, 'staff'), /propia cancelación/);
  assert.throws(() => restarted.service.restart(reference, 'staff'), /repetir/);
  assert.throws(() => restarted.service.confirmCargoPickup(reference, 'staff'), /recogida manual/);
  assert.equal(restarted.order.cargoTrialState, 'CANCELLED');
  assert.equal(calls.length, 5);
});

test('la prueba espera un estado cancelable sin consumir el único intento ni perder visibilidad', async t => {
  const { service, order, run, reference, replies, carrier, calls, load } = trialFixture(t);
  let state = 'finding_courier';
  replies.status = () => Response.json({ ...carrier, state });
  replies.cancel = async () => {
    if (state !== 'in_store') return Response.json({ type: 'ValidationError' }, { status: 400 });
    state = 'canceled';
    return Response.json({ successfull: true }, { status: 201 });
  };
  await service.search(reference);
  assert.equal(order.cargoTrialState, 'PENDING');
  assert.equal(service.trialCargoNumber(order), carrier.cargo_order_id);
  assert.deepEqual(Object.values(orderEffects([order])), [{ sold: 0, reserved: 1 }]);
  run.external!.startedAt -= 600_000;
  await service.tick();
  assert.equal(run.status, 'INCIDENT');
  for (state of ['scheduled', 'schedule']) await service.reconcile(reference);
  assert.equal(calls.includes('order-cancel'), false);
  const restarted = load();
  state = 'in_store';
  await restarted.service.tick();
  assert.equal(restarted.order.cargoTrialState, 'CANCELLED');
  assert.equal(calls.filter(call => call === 'order-create').length, 1);
  assert.equal(calls.filter(call => call === 'order-cancel').length, 1);
});

test('si la recogida ocurre durante la espera, la prueba queda en revisión y no intenta cancelar', async t => {
  const { service, order, reference, replies, carrier, calls } = trialFixture(t);
  replies.status = () => Response.json({ ...carrier, state: 'finding_courier' });
  await service.search(reference);
  replies.status = () => Response.json({ ...carrier, state: 'on_the_route' });
  await service.reconcile(reference);
  replies.status = () => Response.json({ ...carrier, state: 'in_store' });
  await service.reconcile(reference);
  assert.equal(order.cargoTrialState, 'REVIEW');
  assert.equal(calls.includes('order-cancel'), false);
});

test('un rechazo después de solicitar la cancelación queda en revisión y no repite el envío', async t => {
  const { service, order, reference, replies, carrier, calls } = trialFixture(t);
  replies.status = () => Response.json({ ...carrier, state: 'created' });
  replies.cancel = async () => Response.json({ type: 'ValidationError' }, { status: 400 });
  await service.search(reference);
  await service.reconcile(reference);
  assert.equal(order.cargoTrialState, 'REVIEW');
  assert.equal(calls.filter(call => call === 'order-cancel').length, 1);
});

test('lecturas inconcluyentes y ajenas no autorizan el POST, una lectura válida posterior sí', async t => {
  const { service, order, reference, replies, carrier, calls } = trialFixture(t);
  replies.create = false;
  replies.status = () => new Response(null, { status: 503 });
  await service.search(reference);
  assert.equal(order.cargoTrialState, 'PENDING');
  assert.equal(order.fulfillmentStatus, 'EN_ALISTAMIENTO');
  replies.status = () => Response.json({ ...carrier, external_order_id: 'other', state: 'created' });
  await service.reconcile(reference);
  assert.equal(calls.includes('order-cancel'), false);
  replies.status = () => Response.json({ ...carrier, state: calls.includes('order-cancel') ? 'canceled' : 'in_progress',
    storeKeeper: { id: 7, first_name: 'Persona' } });
  await Promise.all([service.reconcile(reference), service.reconcile(reference)]);
  assert.equal(order.cargoTrialState, 'CANCELLED');
  assert.equal(calls.filter(call => call === 'order-create').length, 1);
  assert.equal(calls.filter(call => call === 'order-cancel').length, 1);
});

test('tras un POST incierto y reinicio se conserva la reserva hasta confirmar el mismo ID, sin otro POST', async t => {
  const { service, order, reference, replies, carrier, calls, load } = trialFixture(t);
  replies.cancel = async () => { throw Error('Simulated timeout'); };
  replies.status = () => Response.json({ ...carrier, state: 'created' });
  await service.search(reference);
  assert.equal(order.cargoTrialState, 'REVIEW');
  assert.equal(order.payment.cashToCollect, 10_000);
  assert.deepEqual(Object.values(orderEffects([order])), [{ sold: 0, reserved: 1 }]);
  const restarted = load();
  await restarted.service.tick();
  await restarted.service.receiveCargoWebhook(reference, { reference, cargoOrderId: '18', status: 'CANCELLED' });
  assert.equal(restarted.order.cargoTrialState, 'REVIEW');
  for (let i = 0; i < 2; i++)
    await restarted.service.receiveCargoWebhook(reference, { reference, cargoOrderId: '17', status: 'CANCELLED' });
  assert.equal(restarted.order.cargoTrialState, 'CANCELLED');
  assert.equal(restarted.order.statusHistory?.length, 1);
  assert.equal(calls.filter(call => call === 'order-cancel').length, 1);
});

test('custodia reportada mientras Cargo cancela impide liberar stock y conserva el seguimiento', async t => {
  const { service, order, run, reference, replies } = trialFixture(t);
  replies.cancel = async () => {
    await service.receiveCargoWebhook(reference, { reference, cargoOrderId: '17', status: 'ASSIGNED',
      stage: 'PICKED_UP', cargoPickedUpAt: Date.now(), driver: { id: '7', name: 'Ficticio' } });
    return Response.json({ successfull: true }, { status: 201 });
  };
  await service.search(reference);
  assert.equal(order.cargoTrialState, 'REVIEW');
  assert.equal(run.external?.providerStage, 'PICKED_UP');
  assert.equal(order.fulfillmentStatus, 'EN_CAMINO');
  assert.equal(run.cashCollected, 0);
  assert.equal(order.payment.cashToCollect, 10_000);
});

test('sin oferta o rechazo local se libera inventario sin atribuir una cancelación a Cargo', async t => {
  for (const rejected of [false, true]) {
    const { service, order, reference, replies, provider, calls } = trialFixture(t);
    if (!rejected) replies.quote = false;
    else provider.request = async () => ({ status: 'REJECTED', reference });
    await service.search(reference);
    await service.tick();
    assert.equal(order.cargoTrialState, 'REVIEW');
    assert.equal(order.fulfillmentStatus, 'CANCELADO');
    assert.equal(order.payment.cashToCollect, 0);
    assert.deepEqual(calls, ['order-validate']);
  }
});

test('una invitación privada sin marca de prueba conserva el flujo normal', async t => {
  const { service, order, reference, calls } = trialFixture(t);
  delete order.cargoTrialState;
  await service.search(reference);
  await service.reconcile(reference);
  assert.equal(order.fulfillmentStatus, 'EN_ALISTAMIENTO');
  assert.deepEqual(calls, ['order-validate', 'order-create', 'order-status']);
});

test('la intención ya es durable al enviar la cancelación y otro proceso solo consulta', async t => {
  const { service, order, reference, replies, calls, load } = trialFixture(t);
  let persisted: Order['cargoTrialState'];
  replies.cancel = async () => {
    const recovered = load();
    persisted = recovered.order.cargoTrialState;
    await recovered.service.reconcile(reference);
    return Response.json({ successfull: true }, { status: 201 });
  };
  await service.search(reference);
  assert.equal(persisted, 'REQUESTED');
  assert.equal(calls.filter(call => call === 'order-cancel').length, 1);
  assert.equal(order.cargoTrialState, 'CANCELLED');
});

test('no cancela otro ID ni libera stock si hay custodia en el historial, aun con reportes incompletos posteriores', async t => {
  const { service, order, reference, replies, calls, carrier } = trialFixture(t);
  replies.status = () => Response.json({ ...carrier, cargo_order_id: '18', state: 'created' });
  await service.search(reference);
  assert.equal(calls.includes('order-cancel'), false);
  assert.equal(order.cargoTrialState, 'PENDING');
  replies.status = () => Response.json({ ...carrier, state: 'canceled', order_update: [
    { order_id: 17, core_status: 'on_the_route', updated_at: new Date().toISOString() },
  ] });
  await service.reconcile(reference);
  await service.receiveCargoWebhook(reference, { reference, cargoOrderId: '17', status: 'CANCELLED' });
  assert.equal(order.cargoTrialState, 'REVIEW');
  assert.equal(order.fulfillmentStatus, 'EN_ALISTAMIENTO');
  assert.equal(order.payment.cashToCollect, 10_000);
  assert.equal(calls.includes('order-cancel'), false);
});

test('la marca sola no autoriza la prueba desde otra sede, modalidad, cantidad o sin invitación', async t => {
  for (const mutate of [
    (order: Order) => { order.storeId = 'HUB_SUBA'; },
    (order: Order) => { order.deliveryMode = 'PROGRAMADO'; },
    (order: Order) => { order.items[0].quantity = 2; },
    (order: Order) => { order.items[0].requiresPrescription = true; },
    (order: Order) => { delete order.kennedyCheckoutInvite; },
    (order: Order) => { delete order.kennedyAutoCargo; },
  ]) {
    const { service, order, reference, calls } = trialFixture(t);
    mutate(order);
    await service.search(reference);
    assert.deepEqual(calls, []);
  }
});

function privateCancellationFixture(t: TestContext) {
  const fixture = trialFixture(t);
  const { order, run, reference, carrier, replies } = fixture;
  delete order.cargoTrialState;
  order.kennedyShippingTrial = { productId: order.items[0].productId, unitPriceCOP: 11_900, fastPreparation: true, packageConfirmed: true };
  order.cargoPackageCheck = true;
  order.fulfillmentStatus = 'REPARTIDOR_ASIGNADO';
  order.totals.total = order.items[0].price = order.payment.cashToCollect = run.cashDue = 1_000;
  run.status = 'ASSIGNED';
  run.providerId = 'rappi-cargo';
  const at = Date.now() - 30_000;
  const cancelledAt = new Date(at).toISOString();
  run.searchStartedAt = at - 300_000;
  run.assignedAt = at - 60_000;
  run.external = { providerId: 'rappi-cargo', key: reference, reference, cargoOrderId: '17',
    status: 'ASSIGNED', simulation: false, costCOP: 3_000, quoteId: 'q', startedAt: at - 300_000,
    driver: { id: '3', name: 'Ficticio' }, cargoTrackingUrl: 'https://cargo-tracking.rappi.com.co/eta/' + 'ab'.repeat(9),
    cargoReady: { state: 'ACKNOWLEDGED', attempts: 1, rappiOrderId: '81' }, updatedAt: run.assignedAt };
  const payload = { ...carrier, state: 'canceled', state_detail: 'canceled', order_status_id: 14,
    rappi_order_id: 81, cancelation_reason: 'cancel_by_user', cancelled_at: cancelledAt, delivered_at: null,
    order_update: [{ order_id: 17, core_status: 'canceled', updated_at: cancelledAt }] };
  replies.status = () => Response.json(payload);
  return { ...fixture, payload };
}

for (const method of ['CASH_ON_DELIVERY', 'KENNEDY_TRIAL_TRANSFER'] as const) {
  for (const source of ['webhook', 'poll', 'restart']) {
    test('cancelación privada de Kennedy antes de recoger cierra Cliente y Admin una vez por ' + source + ' · ' + method, async t => {
      const { service, order, run, load, reference, calls, payload } = privateCancellationFixture(t);
      if (method === 'KENNEDY_TRIAL_TRANSFER') {
        order.payment.method = method;
        order.kennedyShippingTrial!.assumedTransfer = true;
        order.payment.cashToCollect = run.cashDue = 0;
        Object.assign(order.totals, { subtotal: 1_000, discount: 0, tip: 0, shipping: 0, serviceFee: 0 });
        run.external!.cargoHandshakeCode = '7112';
      }
      const cancellation = normalizeRappiCargoStatus(payload, reference);
      if (source === 'webhook') {
        await service.receiveCargoWebhook(reference, cancellation);
        await service.receiveCargoWebhook(reference, cancellation);
      } else if (source === 'poll') {
        await service.tick();
      } else {
        // Older installations retained a cancelled booking after the search expired.
        service.applyExternal(reference, reference, {status: 'CANCELLED', reference, cargoOrderId: '17'});
        assert.equal(run.external?.status, 'CANCELLED');
        assert.notEqual(order.fulfillmentStatus, 'CANCELADO');
        await load().service.tick();
      }
      const restored = load();
      await restored.service.tick();
      await restored.service.receiveCargoWebhook(reference, cancellation);
      const tracking = buildCustomerTracking({ order: restored.order, run: restored.run, simulation: false,
        authorizedBuyer: true, maxAgeSeconds: 30 });
      assert.equal(tracking.cargoStatus ?? tracking.status, 'CANCELADO');
      assert.equal(tracking.cargoTrackingUrl, undefined);
      assert.equal(tracking.cargoPhase, undefined);
      assert.equal(tracking.timing.stages.cancelledAt, payload.cancelled_at);
      assert.equal(restored.service.customerMessage(order.id), undefined);
      assert.equal(restored.order.fulfillmentStatus, 'CANCELADO');
      assert.equal(restored.run.status, 'CANCELLED');
      assert.equal(restored.order.statusHistory?.filter(entry => entry.newStatus === 'CANCELADO').length, 1);
      if (source !== 'restart') assert.deepEqual(restored.order.statusHistory?.map(entry => entry.newStatus), ['CANCELADO']);
      assert.equal(restored.run.external?.driver, undefined);
      assert.equal(restored.run.external?.cargoHandshakeCode, undefined);
      assert.equal(restored.order.payment.method, method);
      assert.equal(restored.order.payment.status, 'PENDIENTE');
      assert.equal(restored.order.payment.transactionId, undefined);
      assert.equal(restored.order.payment.cashToCollect, 0);
      assert.equal(restored.order.payment.cashSettled, false);
      assert.equal(restored.order.physicalReturnPending, true);
      assert.deepEqual(Object.values(orderEffects([restored.order])), [{ sold: 0, reserved: 1 }]);
      assert.deepEqual(calls, source === 'webhook' ? [] : ['order-status']);
    });
  }
}

test('un aviso completo recupera una cancelación parcial sin esperar ni reservar otro viaje', async t => {
  const { service, run, order, reference, calls, payload } = privateCancellationFixture(t);
  service.applyExternal(reference, reference, {status: 'CANCELLED', reference, cargoOrderId: '17'});
  await service.search(reference);
  assert.match(service.customerMessage(order.id)!, /canceló el despacho/);
  await service.receiveCargoWebhook(reference, normalizeRappiCargoStatus(payload, reference));
  assert.ok(run.external?.cargoWebhookReceivedAt);
  assert.equal(order.fulfillmentStatus, 'CANCELADO');
  assert.deepEqual(calls, []);
});

test('una cancelación sin prueba suficiente no cancela la compra ni repite el despacho', async t => {
  for (const change of [
    { state: 'canceled_by_automation' }, { cancelation_reason: 'cancel_by_fraud' },
    { state_detail: 'failed_delivery' }, { order_status_id: 3 }, { order_update: [] },
    { delivered_at: new Date().toISOString() }, { cancelled_at: null }, { rappi_order_id: 82 },
    { order_update: [{ order_id: 17, core_status: 'on_the_route', updated_at: new Date(Date.now() - 45_000).toISOString() }] },
  ]) {
    const { service, order, run, calls, replies, reference, payload } = privateCancellationFixture(t);
    replies.status = () => Response.json({ ...payload, ...change });
    await service.reconcile(reference);
    await service.tick();
    await service.search(reference);
    assert.notEqual(order.fulfillmentStatus, 'CANCELADO');
    assert.equal(run.external?.status, 'rappi_order_id' in change ? 'ASSIGNED' : 'CANCELLED');
    assert.equal(order.payment.cashToCollect, 1_000);
    assert.deepEqual(calls, ['order-status']);
  }
});

test('respeta la custodia, el recaudo, otras reservas, pedidos públicos e incidencias independientes', async t => {
  for (const guard of ['pickup', 'collection', 'transaction', 'public', 'other', 'incident', 'stale']) {
    const { service, order, run, calls, reference, payload } = privateCancellationFixture(t);
    if (guard === 'pickup') order.timestamps.pickedUpAt = new Date().toISOString();
    if (guard === 'collection') run.cashCollected = 1_000;
    if (guard === 'transaction') order.payment.transactionId = 'ficticio';
    if (guard === 'public') delete order.kennedyCheckoutInvite;
    if (guard === 'other') run.external!.cargoOrderId = '18';
    if (guard === 'incident') run.status = 'INCIDENT';
    if (guard === 'stale') run.external!.cargoUpdatedAt = Date.now();
    await service.receiveCargoWebhook(reference, normalizeRappiCargoStatus(payload, reference));
    assert.notEqual(order.fulfillmentStatus, 'CANCELADO', guard);
    assert.equal(order.payment.cashToCollect, 1_000);
    assert.deepEqual(calls, []);
  }
});
