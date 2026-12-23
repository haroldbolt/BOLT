import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { DeliveryQuote } from '../lib/deliveryService';
import type { Order } from '../types';
import type { DispatchRun } from '../types/dispatch';
import { createThreeStoreCashFixture, testPrice, testSku, testStores } from './threeStoreCashFixture';

// Real HTTP and storage in a disposable installation. Only the local guard answers Cargo.
const code = randomBytes(32).toString('base64url');
const app = await createThreeStoreCashFixture({
  kennedyCode: code, ownerTrial: true, autoRequestTurbo: true, cargoOnly: true, respondAsCargo: true,
});
const { destination } = testStores.find(store => store.id === 'HUB_KENNEDY')!;
const items = [{ productId: testSku, quantity: 1, price: testPrice }];
const customer = { name: 'Cliente Ficticio', email: 'prueba@rdi.invalid', phone: '3000000000', isGuest: true };
const call = (path: string, options: RequestInit) => fetch(app.origin + path, {
  ...options, headers: { ...app.edge, ...options.headers }, redirect: 'manual', signal: AbortSignal.timeout(10_000),
});
async function api<T>(route: string, headers: Record<string, string>, body?: unknown, status = 200): Promise<T> {
  const response = await call('/api/v1' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, status, [route, data.code].filter(Boolean).join(' '));
  if (route === '/orders' && status === 201) {
    const cleared = response.headers.getSetCookie().some(cookie => cookie.startsWith('__Host-bolt-kennedy=;'));
    assert.equal(cleared, !!data.cargoTrialState);
  }
  return data;
}
async function attempt(invitation?: string) {
  const res = await call('/api/v1/checkout/attempt', { method: 'POST', headers: invitation ? { Cookie: invitation } : {} });
  assert.equal(res.status, 204);
  const proof = res.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-bolt_checkout_attempt='));
  assert.ok(proof);
  return proof.split(';')[0];
}
async function inventory(reserved: number) {
  const { token } = await api<{ token: string }>('/auth/login', {}, app.adminCredentials);
  const headers = { Authorization: 'Bearer ' + token };
  type Row = { productId: string; stock: number; reserved: number; available: number };
  const { items } = await api<{ items: Row[] }>('/bolt-admin/inventory?storeId=HUB_KENNEDY&query=' + testSku, headers);
  const row = items.find(item => item.productId === testSku);
  assert.ok(row);
  assert.deepEqual([row.stock, row.reserved, row.available], [1, reserved, 1 - reserved]);
  return headers;
}
const quote = (Cookie: string) => api<DeliveryQuote>('/delivery/quote', { Cookie }, { destination, items, requestedMode: 'TURBO' });
const submit = <T = Order>(Cookie: string, body: object, status: number, key: string = randomUUID()) =>
  api<T>('/orders', { Cookie, 'Idempotency-Key': key }, body, status);
const rejected = async (cookie: string, body: object, status: number, expected: string) =>
  assert.equal((await submit<{ code: string }>(cookie, body, status)).code, expected);
const read = (order: Order) => api<Order>('/orders/' + order.id, { 'X-Order-Token': order.guestAccessToken! });

try {
  await app.start(true);
  await inventory(0);
  const publicCookie = await attempt();
  const normalQuote = await quote(publicCookie);
  assert.equal(normalQuote.cargoOwnerTest, undefined);
  assert.ok(normalQuote.confirmationToken);
  const redeem = () => call('/prueba-kennedy', { method: 'POST', body: new URLSearchParams({ code }) });
  const invite = await redeem();
  assert.equal(invite.status, 303);
  const issued = invite.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-bolt-kennedy='));
  assert.ok(issued);
  const invitation = issued.split(';')[0];
  const ownerProof = await attempt(invitation);
  const ownerCookie = invitation + '; ' + ownerProof;
  const trialQuote = await quote(ownerCookie);
  assert.equal(trialQuote.assignedStoreId, 'HUB_KENNEDY');
  assert.equal(trialQuote.recommendedMode, 'TURBO');
  assert.equal(trialQuote.cargoOwnerTest, true);
  assert.ok(trialQuote.confirmationToken);
  assert.notEqual(trialQuote.confirmationToken, normalQuote.confirmationToken);
  const purchase = { customer, items, deliveryAddress: destination, paymentMethod: 'CASH_ON_DELIVERY', deliveryMode: 'TURBO' };
  const quoted = { ...purchase, confirmationToken: trialQuote.confirmationToken };
  const trial = { ...quoted, cargoOwnerTest: true };
  await rejected(publicCookie, trial, 403, 'CARGO_TRIAL_ACCESS');
  await rejected(ownerCookie, quoted, 409, 'CARGO_TRIAL_CONFIRMATION');
  await rejected(ownerCookie, { ...trial, deliveryMode: 'PROGRAMADO' }, 409, 'CARGO_TRIAL_MODE');
  await rejected(ownerCookie, { ...trial, confirmationToken: normalQuote.confirmationToken }, 409, 'QUOTE_CHANGED');
  assert.deepEqual(app.cargoCalls(), []);

  const id = randomUUID();
  const created = await submit(ownerCookie, trial, 201, id);
  assert.ok(created.guestAccessToken);
  assert.ok(created.cargoTrialState);
  assert.equal(created.kennedyCheckoutInvite, undefined);
  assert.equal(created.totals.subtotal, testPrice);
  assert.equal(created.payment.method, 'CASH_ON_DELIVERY');
  assert.equal(created.items[0].sku, testSku);
  // A normal browser now only retains the checkout proof, not the invitation.
  assert.equal((await submit(ownerProof, trial, 200, id)).id, created.id);
  let current = await read(created);
  for (let i = 0; i < 100 && current.cargoTrialState !== 'CANCELLED'; i++) {
    await delay(100);
    current = await read(created);
  }
  assert.equal(current.cargoTrialNumber, '1');
  assert.equal(current.cargoTrialState, 'CANCELLED');
  assert.equal(current.fulfillmentStatus, 'CANCELADO');
  assert.ok(!current.payment.cashSettled);
  const admin = await inventory(0);
  const board = await api<{ orders: { id: string; dispatches: DispatchRun[] }[] }>('/admin/dispatch', admin);
  assert.equal(board.orders.length, 1);
  const [run] = board.orders[0].dispatches;
  assert.equal(run.orderId, created.id);
  assert.equal(run.cashCollected, 0);
  assert.equal(run.external?.status, 'CANCELLED');
  const history = app.cargoCalls().filter(call => call.reference === run.id).map(call => call.operation);
  assert.ok(history.indexOf('order-status') > history.indexOf('order-create'));
  assert.ok(history.indexOf('order-cancel') > history.indexOf('order-status'));
  assert.ok(history.lastIndexOf('order-status') > history.indexOf('order-cancel'));

  await app.stop();
  await app.start(true);
  const replay = await submit(ownerProof, trial, 200, id);
  assert.equal(replay.id, created.id);
  assert.equal(replay.cargoTrialNumber, '1');
  assert.equal(replay.cargoTrialState, 'CANCELLED');
  assert.equal((await redeem()).status, 409);
  assert.deepEqual(await api('/kennedy-checkout', {}), { available: false });
  await rejected(ownerCookie, trial, 409, 'KENNEDY_PILOT_USED');
  // The same last unit is now available to a normal buyer. No trial access or consent.
  const fresh = await quote(publicCookie);
  assert.equal(fresh.cargoOwnerTest, undefined);
  assert.ok(fresh.confirmationToken);
  const normal = await submit(publicCookie, { ...purchase, confirmationToken: fresh.confirmationToken }, 201);
  assert.notEqual(normal.id, created.id);
  assert.equal(normal.cargoTrialNumber, undefined);
  assert.equal(normal.cargoTrialState, undefined);
  await inventory(1);
  const active = await read(normal);
  assert.equal(active.fulfillmentStatus, 'EN_ALISTAMIENTO');
  assert.equal(active.payment.status, 'PENDIENTE');
  assert.deepEqual(app.cargoCalls().filter(call => ['order-create', 'order-cancel'].includes(call.operation)), [
    { operation: 'order-create', reference: run.id }, { operation: 'order-cancel', reference: run.id },
  ]);
  app.verifyNoEgress();
  console.log('PASS Cargo privado en Kennedy. Una creación y cancelación verificadas, stock liberado y compra pública conservada.');
} finally {
  await app.dispose();
}
