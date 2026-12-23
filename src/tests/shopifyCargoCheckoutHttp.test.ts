import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { WAREHOUSES } from '../data/warehouseConfig';
import type { DeliveryQuote } from '../lib/deliveryService';
import type { Order, Product } from '../types';
import { createThreeStoreCashFixture, testStores } from './threeStoreCashFixture';
import { fixtureProduct } from './transportFixtures';

// Synthetic Shopify identifiers. Only the second presentation has verified commercial data.
const productId = 'gid://shopify/Product/11';
const variantId = 'gid://shopify/ProductVariant/22';
const locations = Object.fromEntries(testStores.map(({ id }) =>
  [id, WAREHOUSES.find(store => store.id === id)!.shopifyLocationGid!]));
const bodegaIds = Object.values(locations);
const item = {
  productId, variantId, name: 'Snack ficticio RDI', presentation: '50 g', category: 'Snacks' as const,
  sku: '', priceCOP: 4900, weightGrams: 50, stockByStore: { HUB_KENNEDY: 4, HUB_ALAMOS: 0, HUB_SUBA: 0 },
};
const snack = { ...item, name: 'Premio Dental ficticio', presentation: '150 g', weightGrams: 150, priceCOP: 11900,
  productId: 'gid://shopify/Product/13', variantId: 'gid://shopify/ProductVariant/23' };
const shopifyPilot = {
  checkedAt: new Date().toISOString(), source: 'Shopify Admin, Agrocentro Pets', currency: 'COP', locations,
  weightSource: 'inventoryItem.measurement.weight', inventorySource: 'inventoryItem.inventoryLevels.quantities.available',
  items: [item, snack],
};
const product: Product = {
  ...fixtureProduct(productId, 200, item.category), name: item.name, sku: 'RDI-200G', bodegaIds, transport: undefined,
  storageCondition: 'LUGAR_FRESCO_Y_SECO', requiresPrescription: false, temperatureColdChain: false,
  presentaciones: [
    { varianteId: 'gid://shopify/ProductVariant/21', nombre: '200 g', sku: 'RDI-200G', bodegaIds, foto: '' },
    { varianteId: variantId, nombre: item.presentation, sku: item.sku, bodegaIds, foto: '' },
  ],
};
const snackCard: Product = {
  ...product, id: snack.productId, name: snack.name, sku: '',
  presentaciones: [{ varianteId: snack.variantId, nombre: snack.presentation, sku: '', bodegaIds, foto: '' }],
};
const code = randomBytes(32).toString('base64url');
const app = await createThreeStoreCashFixture({
  catalogProducts: [product, snackCard], shopifyPilot, ownerTrial: true, kennedyCode: code,
  respondAsCargo: true, autoRequestTurbo: true, cargoOnly: true,
});
const destination = testStores.find(store => store.id === 'HUB_KENNEDY')!.destination;
const items = [{ productId: variantId, quantity: 1, price: item.priceCOP }];
const customer = { name: 'Comprador Ficticio', phone: '3000000000', email: 'comprador@rdi.invalid', isGuest: true };
async function session(invited: boolean) {
  const post = (path: string, headers: Record<string, string>, body?: URLSearchParams) => fetch(app.origin + path, {
    method: 'POST', headers: { ...app.edge, ...headers }, body, redirect: 'manual', signal: AbortSignal.timeout(10_000),
  });
  const cookies: string[] = [];
  if (invited) {
    const response = await post('/prueba-kennedy', {}, new URLSearchParams({ code }));
    assert.equal(response.status, 303);
    const invite = response.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-bolt-kennedy='));
    assert.ok(invite);
    cookies.push(invite.split(';')[0]);
  }
  const attempt = await post('/api/v1/checkout/attempt', { Cookie: cookies.join('; ') });
  assert.equal(attempt.status, 204);
  const proof = attempt.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-bolt_checkout_attempt='));
  assert.ok(proof);
  return [...cookies, proof.split(';')[0]].join('; ');
}
const quote = (cookie: string, quantity = 1) => app.request<DeliveryQuote>('/delivery/quote', { cookie,
  body: { destination, requestedMode: 'TURBO', items: [{ productId: variantId, quantity }] } });
const read = (order: Order) => app.request<Order>('/orders/' + order.id, { guest: order.guestAccessToken });
const calls = (operation: string) => app.cargoCalls().filter(call => call.operation === operation);
async function availability(token: string, reserved: number) {
  const products = await app.request<Product[]>('/catalog?storeId=HUB_KENNEDY&q=RDI');
  const card = products.find(row => row.id === productId);
  assert.ok(card);
  assert.equal(card.price, item.priceCOP);
  assert.equal(card.presentaciones?.[0].price, 0);
  const variant = card.presentaciones?.find(v => v.varianteId === variantId);
  assert.ok(variant);
  assert.equal(variant.price, item.priceCOP);
  for (const [store, expected] of Object.entries(item.stockByStore))
    assert.equal(variant.stockByStore?.[store] ?? 0, expected);
  assert.equal(variant.reservedStockByStore?.HUB_KENNEDY ?? 0, reserved);
  type Row = { productId: string; variantId: string; price: number; stock: number; reserved: number; available: number };
  const inventory = await app.request<{ items: Row[] }>('/bolt-admin/inventory?storeId=HUB_KENNEDY&query=RDI', { token });
  const row = inventory.items.find(entry => entry.productId === productId && entry.variantId === variantId);
  assert.ok(row);
  assert.equal(row.price, item.priceCOP);
  assert.deepEqual([row.stock, row.reserved, row.available], [4, reserved, 4 - reserved]);
}

try {
  await app.start(true);
  const token = await app.login();
  await availability(token, 0);
  for (const storeId of ['HUB_SUBA', 'HUB_ALAMOS']) {
    const catalog = await app.request<Product[]>('/catalog?storeId=' + storeId + '&q=RDI');
    assert.ok(!catalog.some(row => row.id === productId));
  }
  const buyer = await session(false);
  const two = await quote(buyer, 2);
  assert.equal(two.reasonCode, 'CARGO_PILOT_SCOPE');
  assert.equal(two.confirmationToken, undefined);
  const normalQuote = await quote(buyer);
  assert.equal(normalQuote.recommendedMode, 'TURBO');
  assert.ok(normalQuote.confirmationToken);
  assert.equal(normalQuote.cargoOwnerTest, undefined);
  const body = { items, deliveryAddress: destination, deliveryMode: 'TURBO', paymentMethod: 'CASH_ON_DELIVERY',
    customer, confirmationToken: normalQuote.confirmationToken };
  const request = { cookie: buyer, key: randomUUID(), body };
  app.setCargoQuote({ active: false });
  const unavailable = await app.request<{ code: string }>('/orders', { ...request, status: 409 });
  assert.equal(unavailable.code, 'KENNEDY_CARGO_UNAVAILABLE');
  assert.equal(calls('order-validate').length, 1);
  await availability(token, 0);
  app.setCargoQuote({ active: true });
  const normal = await app.request<Order>('/orders', { ...request, status: 201 });
  assert.equal(calls('order-validate').length, 2);
  assert.equal(normal.cargoTrialState, undefined);
  assert.equal(normal.storeId, 'HUB_KENNEDY');
  assert.equal(normal.items[0].productId, variantId);
  assert.equal(normal.items[0].weightKg, 0.05);
  assert.equal(normal.totals.subtotal, item.priceCOP);
  assert.equal(normal.payment.method, 'CASH_ON_DELIVERY');
  assert.equal(normal.payment.cashToCollect, normal.totals.total);
  assert.equal(normal.payment.status, 'PENDIENTE');
  await availability(token, 1);
  const ready = (order: Order) => '/bolt-admin/orders/' + order.id + '/ready-for-dispatch';
  const missing = await app.request<{ code: string }>(ready(normal), { token, body: {}, status: 409 });
  assert.equal(missing.code, 'CARGO_PACKAGE_CHECK');
  assert.equal(calls('order-create').length, 0);

  const owner = await session(true);
  // A single presentation keeps its Shopify product ID. Exercise the iPhone checkout with 150 g.
  const trialItems = [{ productId: snack.productId, quantity: 1, price: snack.priceCOP }];
  const trialQuote = await app.request<DeliveryQuote>('/delivery/quote', { cookie: owner,
    body: { destination, items: trialItems, requestedMode: 'TURBO' } });
  assert.equal(trialQuote.cargoOwnerTest, true);
  assert.equal(trialQuote.requiresCargoContact, true);
  assert.equal(trialQuote.totalWeightGrams, 150);
  assert.equal(trialQuote.charges?.total, 21900);
  assert.ok(trialQuote.confirmationToken);
  const trialBody = { ...body, items: trialItems, confirmationToken: trialQuote.confirmationToken, cargoOwnerTest: true };
  const callCount = app.cargoCalls().length;
  for (const [field, value] of [['name', 'Titular'], ['phone', '0000000000'], ['email', 'titular@incompleto']]) {
    const issue = await app.request<{ code: string; field: string; error: string }>('/orders', {
      cookie: owner, key: randomUUID(), status: 409, body: { ...trialBody, customer: { ...customer, [field]: value } },
    });
    assert.equal(issue.code, 'CARGO_SHIPMENT_UNAVAILABLE');
    assert.equal(issue.field, field);
    assert.ok(!issue.error.includes(value) && !issue.error.includes('Rappi Cargo no admite'));
    assert.equal(app.cargoCalls().length, callCount);
  }
  const trialRequest = { cookie: owner, key: randomUUID(), body: { ...trialBody,
    customer: { name: 'Titular Ficticio', phone: '\u200e+57 300.000.0001', email: 'titular@rdi.invalid', isGuest: true },
  } };
  const trial = await app.request<Order>('/orders', { ...trialRequest, status: 201 });
  assert.notEqual(trial.id, normal.id);
  assert.equal(trial.items[0].productId, snack.productId);
  assert.equal(trial.items[0].weightKg, 0.15);
  assert.equal(trial.payment.cashToCollect, 21900);
  assert.equal((await app.request<Order>('/orders', { ...trialRequest, status: 200 })).id, trial.id);
  let status = await read(trial);
  for (let i = 0; i < 100 && status.cargoTrialState !== 'CANCELLED'; i++) {
    await delay(100);
    status = await read(trial);
  }
  assert.equal(status.cargoTrialState, 'CANCELLED');
  assert.equal(status.fulfillmentStatus, 'CANCELADO');
  await app.request(ready(trial), { token, body: { packageConfirmed: true }, status: 409 });
  assert.equal(calls('order-create').length, 1);
  assert.equal(calls('order-cancel').length, 1);
  assert.equal(calls('order-cancel')[0].reference, calls('order-create')[0].reference);
  assert.equal((await read(normal)).fulfillmentStatus, 'EN_ALISTAMIENTO');
  await availability(token, 1);

  // Only one unit remains when the last two customers both pass the local stock check.
  async function checkout(index: number) {
    const cookie = await session(false);
    const offered = await quote(cookie);
    assert.ok(offered.confirmationToken);
    return { cookie, key: randomUUID(), body: { ...body, confirmationToken: offered.confirmationToken,
      customer: { ...customer, phone: '300000000' + index, email: 'compra' + index + '@rdi.invalid' } } };
  }
  for (const index of [2, 3]) {
    const next = await checkout(index);
    await app.request('/orders', { ...next, status: 201 });
  }
  await availability(token, 3);
  const last = await Promise.all([checkout(4), checkout(5)]);
  const validations = calls('order-validate').length;
  app.setCargoQuote({ active: true, waitForPair: true });
  const attempts = await Promise.all(last.map(({ cookie, key, body }) => fetch(app.origin + '/api/v1/orders', {
    method: 'POST', headers: { ...app.edge, Cookie: cookie, 'Idempotency-Key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10_000),
  })));
  assert.deepEqual(attempts.map(result => result.status).sort(), [201, 409]);
  assert.equal((await attempts.find(result => result.status === 409)!.json()).code, 'INSUFFICIENT_STOCK');
  assert.equal(calls('order-validate').length, validations + 2);
  await availability(token, 4);
  assert.equal(calls('order-create').length, 1);
  app.verifyNoEgress();
  console.log('PASS Shopify y Cargo. Variantes de 50 g y 150 g, contacto validado sin envíos duplicados, reserva pública intacta, paquete protegido y una sola venta de la última unidad.');
} finally {
  await app.dispose();
}
