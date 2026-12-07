import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { INITIAL_ORDERS, INITIAL_STORES } from '../data/seedData';
import { captureDispatchStages, dispatchStageWebhookConfig, dispatchStageWebhookPath, startDispatchStageWebhook, verifyDispatchStageSignature } from '../lib/dispatchStageWebhook';
import { FulfillmentStorage } from '../lib/fulfillmentStorage';
import type { Order } from '../types';
import { newDispatchState, type DispatchRun, type DispatchStageEvent } from '../types/dispatch';
import { fixtureConfig, fixtureDrivers, fixtureProduct } from './transportFixtures';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bolt-demo-stage-webhook-'));
process.env.BOLT_DATA_DIR = path.join(root, 'singleton');
const { OrdersRepository } = await import('../lib/ordersRepository');
const { DispatchService } = await import('../lib/dispatchService');
after(() => fs.rmSync(root, {recursive: true, force: true}));

async function eventually(condition: () => boolean) {
  const end = Date.now() + 5000;
  while (!condition() && Date.now() < end) await delay(10);
  assert.ok(condition(), 'Se esperaba la confirmación local del webhook');
}

test('el webhook de demo solo admite un puerto local y un secreto de al menos 32 bytes', () => {
  const secret = randomBytes(32);
  const env = {BOLT_DEMO_DISPATCH_WEBHOOK_PORT: '12345', BOLT_DEMO_DISPATCH_WEBHOOK_SECRET: secret.toString('base64')};
  assert.equal(dispatchStageWebhookConfig(false, env), undefined);
  assert.equal(dispatchStageWebhookConfig(true, {}), undefined);
  assert.deepEqual(dispatchStageWebhookConfig(true, env), {port: 12345, secret});
  for (const port of ['https://example.invalid', '0', '65536', '1.5']) {
    assert.throws(() => dispatchStageWebhookConfig(true, {...env, BOLT_DEMO_DISPATCH_WEBHOOK_PORT: port}));
  }
  assert.throws(() => dispatchStageWebhookConfig(true, {...env, BOLT_DEMO_DISPATCH_WEBHOOK_SECRET: 'AAAA'}));
  const body = Buffer.from('{}');
  const sentAt = '1234';
  const header = 'sha256=' + createHmac('sha256', secret).update(sentAt + '.').update(body).digest('hex');
  assert.equal(verifyDispatchStageSignature(secret, sentAt, header, body, 1234000), true);
  assert.equal(verifyDispatchStageSignature(secret, sentAt, header, Buffer.from('{ }'), 1234000), false);
  assert.equal(verifyDispatchStageSignature(secret, sentAt, header, body, 1535000), false);
  assert.equal(verifyDispatchStageSignature(secret, sentAt, '', body, 1234000), false);
});

test('una marca de interfaz, una entrega de otra sede o un despacho ajeno no prueban la recogida', () => {
  const order = structuredClone(INITIAL_ORDERS.find(order => order.childShipments?.length)!);
  const child = order.childShipments![0];
  child.assignmentId = 'DESPACHO-FICTICIO';
  child.timestamps = {pickedUpAt: new Date().toISOString()};
  child.storeId = order.storeId;
  const state = newDispatchState();
  state.demoStageOutbox = {activatedAt: 0, events: {}};
  const run: DispatchRun = state.runs[child.assignmentId] = {
    id: child.assignmentId, orderId: order.id, shipmentId: child.shipmentId, code: '', status: 'ASSIGNED',
    attempted: [], cashDue: 0, cashCollected: 0, pinFailures: 0, createdAt: 1, pickedUpAt: 1,
  };
  const capture = () => { captureDispatchStages([order], state); return Object.values(state.demoStageOutbox!.events); };
  assert.deepEqual(capture(), [], 'la hora física no coincide');
  run.pickedUpAt = Date.parse(child.timestamps.pickedUpAt!);
  assert.deepEqual(capture(), [], 'la asignación no acredita custodia física');
  run.status = 'PICKED_UP';
  run.shipmentId = 'hermano';
  assert.deepEqual(capture(), []);
  run.shipmentId = child.shipmentId;
  run.orderId = 'otro-pedido';
  assert.deepEqual(capture(), []);
  run.orderId = order.id;
  child.storeId = 'otra-sede';
  assert.deepEqual(capture(), []);
  child.storeId = order.storeId;
  assert.equal(capture()[0]?.stage, 'picked_up');
});

test('la cola y los recibos sobreviven el reinicio con etapas verificadas por sede y entrega', async t => {
  const dir = fs.mkdtempSync(path.join(root, 'orders-'));
  fs.writeFileSync(path.join(dir, 'persisted-orders.json'), '[]');
  fs.writeFileSync(path.join(dir, 'persisted-drivers.json'), JSON.stringify(fixtureDrivers));
  const repo = new OrdersRepository({dataDir: dir});
  const product = fixtureProduct('food-fixture', 1000);
  const store = INITIAL_STORES.find(store => store.id === 'HUB_SUBA')!;
  const service = new DispatchService({ repo, stores: () => [store], products: () => [product], transport: fixtureConfig, simulation: true });
  function purchase(id: string, split = false) {
    const seed = structuredClone(INITIAL_ORDERS[0]);
    const item = {...seed.items[0], productId: product.id, sku: product.sku, weightKg: 1, quantity: 1, requiresPrescription: false};
    const order: Order = {...seed, id, orderNumber: id, storeId: store.id, items: [{...item, quantity: split ? 2 : 1}],
      isSplitOrder: split, childShipments: undefined, assignmentId: undefined, purchaseCode: undefined,
      prescriptionReview: {status: 'NO_REQUIERE'}, fulfillmentStatus: 'CONFIRMADO', deliveryMode: 'TURBO',
      deliveryAddress: {...seed.deliveryAddress, coordinates: store.coordinates}, driver: undefined, timestamps: {},
      customer: {name: 'Cliente ficticio', email: 'fixture@example.invalid', phone: '0000', isGuest: true},
      payment: {method: 'WOMPI_CARD', status: 'APROBADO'}, createdAt: new Date().toISOString()};
    if (split) order.childShipments = [1, 2].map(index => ({
      shipmentId: id + '-' + index, shipmentIndex: index, shipmentCount: 2, parentOrderId: id, storeId: store.id,
      items: [item], weightKg: 1, weightGrams: 1000, subtotal: 10000, cashToCollect: 0, timestamps: {},
      fulfillmentStatus: 'CONFIRMADO', secretDeliveryCode: '', estimatedDeliveryMinutes: 10,
    }));
    assert.equal(service.createOrder(order, [product], store).success, true);
    return order;
  }

  purchase('historico');
  const secret = randomBytes(32);
  const received: DispatchStageEvent[] = [];
  const receiptsFile = path.join(dir, 'local-subscriber-receipts.json');
  fs.writeFileSync(receiptsFile, '{}');
  const receiver = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (req.method !== 'POST' || req.url !== dispatchStageWebhookPath ||
        !verifyDispatchStageSignature(secret, String(req.headers['x-bolt-sent-at']), String(req.headers['x-bolt-signature']), body)) {
      res.writeHead(403).end();
      return;
    }
    const event: DispatchStageEvent = JSON.parse(body.toString('utf8'));
    received.push(event);
    // The subscriber commits its effect using the event ID, even if BOLT never sees this acknowledgment.
    const receipts = JSON.parse(fs.readFileSync(receiptsFile, 'utf8'));
    if (!receipts[event.eventId]) {
      receipts[event.eventId] = event;
      fs.writeFileSync(receiptsFile, JSON.stringify(receipts));
    }
    res.writeHead(received.length === 1 ? 503 : 200).end('{"stage":"cancelled","payment":"cancelled"}');
  });
  await new Promise<void>(resolve => receiver.listen(0, '127.0.0.1', resolve));
  t.after(() => { receiver.closeAllConnections(); receiver.close(); });
  const address = receiver.address();
  assert.ok(address && typeof address !== 'string');
  const config = {port: address.port, secret};
  let stop = startDispatchStageWebhook(repo, config);
  t.after(() => stop());
  assert.equal(Object.values(repo.dispatchState.demoStageOutbox!.events).filter(Boolean).length, 0);
  assert.throws(() => repo.transaction(() => { purchase('rollback'); throw Error('rollback'); }), /rollback/);
  assert.equal(repo.getOrderById('rollback'), undefined);
  const one = purchase('individual');
  const split = purchase('dividida', true);
  const [first, second] = split.childShipments!;
  const failure = t.mock.method(FulfillmentStorage.prototype, 'commit', () => { throw Error('disk fixture'); });
  try {
    one.timestamps.prepCompletedAt = new Date().toISOString();
    assert.throws(() => repo.flush(), /disk fixture/);
    assert.equal(Object.values(repo.dispatchState.demoStageOutbox!.events).some(event => event?.stage === 'ready'), false);
  } finally {
    delete one.timestamps.prepCompletedAt;
    failure.mock.restore();
  }
  const ready = () => repo.transaction(() => repo.transitionStatus(one.id, 'LISTO_PARA_DESPACHO', {role: 'BODEGA'}));
  assert.ok(ready().success);
  assert.ok(ready().success);
  assert.ok(repo.transaction(() => repo.transitionStatus(split.id, 'LISTO_PARA_DESPACHO', {role: 'BODEGA'}, {shipmentId: second.shipmentId})).success);
  const driver = fixtureDrivers.find(driver => driver.id.includes('SUBA'))!;
  service.provision({ driver: repo.getDriverById(driver.id)!, email: 'chofer@example.invalid', password: randomBytes(24).toString('hex'), storeIds: [store.id] }, 'staff-fixture');
  service.shift(driver.id, 'START');
  service.location(driver.id, {latitude: store.coordinates.lat, longitude: store.coordinates.lng, accuracy: 5, timestamp: Date.now()});
  const run = repo.dispatchState.runs[one.assignmentId!];
  await service.search(run.id);
  assert.ok(run.offerId);
  assert.ok(service.respond(driver.id, run.offerId, 'accept').ok);
  service.pickup(driver.id, run.id, 1);
  service.pickup(driver.id, run.id, 1);

  await eventually(() => received.length > 0);
  stop();
  const reloaded = new OrdersRepository({dataDir: dir});
  stop = startDispatchStageWebhook(reloaded, config);
  await eventually(() => !Object.values(reloaded.dispatchState.demoStageOutbox!.events).some(Boolean));
  const receiptEvents: DispatchStageEvent[] = Object.values(JSON.parse(fs.readFileSync(receiptsFile, 'utf8')));
  assert.equal(received.length, 7, 'el ACK perdido provoca un solo reintento');
  assert.equal(received[0].eventId, received[1].eventId);
  const singleEvents = receiptEvents.filter(event => event.orderId === one.id);
  assert.deepEqual(singleEvents.map(event => event.stage), ['preparing', 'ready', 'picked_up']);
  assert.deepEqual(singleEvents.map(event => event.occurredAt), [one.timestamps.prepStartedAt, one.timestamps.prepCompletedAt, one.timestamps.pickedUpAt]);
  assert.equal(Date.parse(singleEvents[2].occurredAt), run.pickedUpAt);
  assert.deepEqual(receiptEvents.filter(event => event.dispatchId === first.assignmentId).map(event => event.stage), ['preparing']);
  assert.deepEqual(receiptEvents.filter(event => event.dispatchId === second.assignmentId).map(event => event.stage), ['preparing', 'ready']);
  assert.equal(receiptEvents.length, 6);
  for (const event of receiptEvents) {
    assert.equal(event.storeId, store.id);
    assert.deepEqual(Object.keys(event).sort(), ['dispatchId','eventId','occurredAt','orderId','stage','storeId', ...(event.orderId === split.id ? ['shipmentId'] : [])].sort());
    if (event.shipmentId) assert.equal(reloaded.dispatchState.runs[event.dispatchId].shipmentId, event.shipmentId);
  }
  assert.equal(reloaded.getOrderById(one.id)!.payment.status, 'APROBADO');
  assert.equal(product.reservedStockByStore![store.id], 4);
  repo.getAllOrders(); reloaded.getAllOrders();
  await delay(30);
  assert.equal(received.length, 7);
});
