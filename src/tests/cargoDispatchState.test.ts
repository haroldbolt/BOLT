import assert from 'node:assert/strict';
import test from 'node:test';
import { DispatchService } from '../lib/dispatchService';
import type { DispatchProvider } from '../lib/dispatchProviders';
import type { OrdersRepository } from '../lib/ordersRepository';
import { newDispatchState, type DispatchRun } from '../types/dispatch';
import { DEFAULT_TRANSPORT_CONFIG } from '../types/transport';
import type { Order } from '../types';
import { INITIAL_ORDERS, INITIAL_STORES } from '../data/seedData';
import { operationalMetrics } from '../lib/operationalMetrics';
import { fixtureConfig, fixtureProduct } from './transportFixtures';

function stateOnly(provider?: DispatchProvider) {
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
    getOrderById: (id: string) => id === order.id ? order : undefined,
    transaction: (work: () => unknown) => work(),
  } as unknown as OrdersRepository;
  const service = new DispatchService({
    repo, stores: () => [], products: () => [], transport: () => DEFAULT_TRANSPORT_CONFIG,
    providers: provider ? [provider] : [], now: () => 10_000,
  });
  return { service, run, order };
}

test('Cargo reporta entrega sin registrar recaudo ni cambiar el estado de la compra', () => {
  const { service, run, order } = stateOnly();
  service.applyExternal(run.id, 'otra-referencia', { status: 'ASSIGNED', stage: 'DELIVERED' });
  assert.equal(run.external?.providerStage, undefined);
  service.applyExternal(run.id, run.id, { status: 'ACCEPTED', stage: 'DELIVERED' });
  service.applyExternal(run.id, run.id, { status: 'CANCELLED' });
  assert.equal(run.external?.providerStage, 'DELIVERED');
  assert.notEqual(run.external?.status, 'CANCELLED');
  assert.equal(run.cashCollected, 0);
  assert.equal(run.deliveredAt, undefined);
  assert.throws(() => service.confirmCargoDelivery(run.id, '1234', 35_000, '', 'coord'), /comprobante/);
  assert.throws(() => service.recordCargoSettlement(run.id, 'recibo-aislado', 35_000, 0, 'coord'), /liquidación verificada/);
  assert.equal(order.fulfillmentStatus, 'LISTO_PARA_DESPACHO');
  assert.equal(order.payment.cashToCollect, 35_000);
  assert.equal(order.payment.cashSettled, false);
  assert.equal(run.external?.bankReceipt, undefined);
  assert.equal(operationalMetrics({orders:[order],runs:[run],demo:false}).cash.verifiedCollectedCOP, null);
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
