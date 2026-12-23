import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { DeliveryWebPush } from '../lib/deliveryWebPush';
import type { CargoLocationView } from '../lib/cargoLocation';
import type { OrdersRepository } from '../lib/ordersRepository';
import type { Order } from '../types';
import { newDispatchState, type DispatchRun } from '../types/dispatch';

test('Web Push descarta estimaciones vencidas y envíos fuera de orden, y conserva el avance al reiniciar', async () => {
  let now = 10_000;
  const state = newDispatchState();
  const order = { id: 'pedido-fixture', fulfillmentStatus: 'EN_CAMINO', deliveryMode: 'TURBO',
    assignmentId: 'despacho-fixture', timestamps: {} } as Order;
  const run: DispatchRun = {
    id: order.assignmentId!, orderId: order.id, code: 'fixture', status: 'PICKED_UP',
    external: { key: order.assignmentId!, providerId: 'rappi-cargo', status: 'ASSIGNED', quoteId: 'fixture',
      costCOP: 2000, startedAt: 1000, updatedAt: 2000, providerStage: 'PICKED_UP', simulation: false },
    cashCollected: 0, cashDue: 25000, attempted: [], createdAt: 1000, pinFailures: 0,
  };
  state.runs[run.id] = run;
  const repo = {
    dispatchState: state, getOrderById: (id: string) => id === order.id ? order : undefined,
    transaction: (work: () => unknown) => work(),
  } as unknown as OrdersRepository;
  const key = createECDH('prime256v1');
  const subscription = {
    endpoint: 'https://web.push.apple.com/solo-prueba', keys: {
      p256dh: key.generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url'),
    },
  };
  let position: CargoLocationView = { status: 'STALE', measuredAt: now, etaMinutes: 1 };
  const attempts: string[] = [];
  let result: number | undefined;
  const start = () => new DeliveryWebPush(repo, () => position, async (_device, alert) => {
    attempts.push(alert.title);
    if (result) throw { statusCode: result };
  }, () => now);
  let worker = start();
  assert.equal(worker.subscribe(order.id, subscription), true);
  await worker.tick();
  assert.deepEqual(attempts, []);
  now += 60_000;
  position = { status: 'LIVE', measuredAt: now - 60_000, etaMinutes: 3 };
  await worker.tick();
  assert.deepEqual(attempts, []);
  position = { status: 'LIVE', measuredAt: now, etaMinutes: 1 };
  result = 503;
  await worker.tick();
  assert.deepEqual(attempts, ['Estamos a 1 minuto aproximadamente']);

  now += 1000;
  position = { status: 'LIVE', measuredAt: now, etaMinutes: 3 };
  worker = start();
  await worker.tick();
  assert.equal(attempts.length, 1);

  now += 15_000;
  result = undefined;
  position = { status: 'LIVE', measuredAt: now, etaMinutes: 0.8 };
  await Promise.all([worker.tick(), worker.tick()]);
  assert.equal(attempts.length, 2);
  now += 1000;
  run.external!.cargoArrivalReportedAt = now;
  await worker.tick();
  assert.equal(attempts.at(-1), 'Ya llegamos');
  now += 1000;
  run.external!.updatedAt = now;
  run.external!.providerStage = 'DELIVERED';
  // Reconciling a historical closure must not send a fresh delivery alert.
  run.external!.cargoDeliveredAt = now;
  now += 601_000;
  run.external!.updatedAt = now;
  await worker.tick();
  assert.equal(attempts.length, 3);
  delete run.external!.cargoDeliveredAt;
  result = 410;
  await worker.tick();
  assert.equal(attempts.at(-1), 'Pedido entregado');
  assert.equal(worker.subscribe('pedido-ajeno', subscription), false);
  assert.deepEqual(state.deliveryPush, {});
  await start().tick();
  assert.equal(attempts.length, 4);
  assert.equal(run.cashCollected, 0);
});

test('el service worker muestra el aviso sin una pestaña abierta y solo abre la ruta del pedido', async () => {
  const handlers = new Map<string, (event: any) => void>();
  const shown: [string, { data: { path: string } }][] = [];
  const opened: string[] = [];
  runInNewContext(readFileSync(new URL('../../public/delivery-push-worker.js', import.meta.url), 'utf8'), {
    URL, self: {
      addEventListener: (type: string, handler: (event: any) => void) => handlers.set(type, handler),
      location: { origin: 'https://bolt.example.test' },
      registration: { showNotification: (...args: typeof shown[number]) => shown.push(args) },
      clients: { matchAll: async () => [], openWindow: async (url: string) => opened.push(url) },
    },
  });
  let work: Promise<unknown> | undefined;
  const waitUntil = (promise: Promise<unknown>) => { work = promise; };
  handlers.get('push')!({
    data: { json: () => ({ title: 'Ya llegamos', body: 'Abre Bolt Cliente.', path: '/pedido/fixture', tag: 'bolt-fixture-3' }) },
    waitUntil,
  });
  await work;
  assert.equal(shown[0][0], 'Ya llegamos');
  const click = (path: string) => handlers.get('notificationclick')!({
    notification: { data: { path }, close() {} }, waitUntil,
  });
  click(shown[0][1].data.path);
  await work;
  click('https://example.invalid');
  assert.deepEqual(opened, ['https://bolt.example.test/pedido/fixture']);
});
