import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { setTimeout as delay } from 'node:timers/promises';
import { WAREHOUSES } from '../data/warehouseConfig';
import { visibleDeliveryCharges } from '../lib/checkoutReadiness';
import { hasKennedyCheckout, kennedyCheckoutConfig } from '../lib/kennedyCheckout';
import type { DeliveryQuote } from '../lib/deliveryService';
import type { AdminOrder } from '../components/admin-next/adminClient';
import type { CustomerTracking } from '../types/customerTracking';
import type { DispatchRun } from '../types/dispatch';
import type { Order, Product } from '../types';
import { createThreeStoreCashFixture, testStores } from './threeStoreCashFixture';
import { fixtureProduct } from './transportFixtures';

// The first presentation is deliberately absent from the synthetic Shopify snapshot.
const productId = 'gid://shopify/Product/13';
const variantId = 'gid://shopify/ProductVariant/23';
const locations = Object.fromEntries(testStores.map(({ id }) =>
  [id, WAREHOUSES.find(s => s.id === id)!.shopifyLocationGid!]));
const bodegaIds = Object.values(locations);
const snack = { productId, variantId, sku: 'RDI-150', presentation: '150 g', weightGrams: 150,
  priceCOP: 11_900, stockByStore: { HUB_KENNEDY: 2 } };
const product: Product = {
  ...fixtureProduct(productId, 200, 'Snacks'), name: 'Premio dental ficticio', bodegaIds, transport: undefined,
  requiresPrescription: false, temperatureColdChain: false, storageCondition: 'LUGAR_FRESCO_Y_SECO',
  presentaciones: [
    { varianteId: 'gid://shopify/ProductVariant/21', nombre: '200 g', sku: 'RDI-200', bodegaIds, foto: '' },
    { varianteId: variantId, nombre: snack.presentation, sku: snack.sku, bodegaIds, foto: '' },
  ],
};
const code = randomBytes(32).toString('base64url');
const config = {
  inviteHash: createHash('sha256').update(code).digest('hex'), expiresAt: new Date(Date.now() + 60_000).toISOString(),
  sku: 'SHOPIFY-PILOT', shippingOnlyTrial: true, autoRequestTurbo: false, parcel: fixtureProduct('TEST', 150).transport,
  cargoSettings: { sites: { HUB_KENNEDY: { pickingPointId: 16959, vehicleType: 'BIKE', maxLoadGrams: 1000 } } },
};
const readConfig = (changes: object) => kennedyCheckoutConfig({
  BOLT_KENNEDY_CHECKOUT: JSON.stringify({ ...config, ...changes }), BOLT_PILOT_CARGO_ONLY: '1', BOLT_SHOPIFY_PILOT: '{}',
});
const valid = readConfig({});
assert.ok(valid);
const req = { secure: true, get: () => '__Host-bolt-kennedy=' + code } as unknown as Request;
assert.equal(hasKennedyCheckout(valid, req), true);
assert.equal(hasKennedyCheckout({ ...valid, expiresAt: Date.now() - 1 }, req), false);
assert.throws(() => readConfig({ ownerTrial: true }), /envío gratis/);
assert.equal(valid.autoRequestTurbo, false);
assert.equal(readConfig({ autoRequestTurbo: true })?.autoRequestTurbo, true);
assert.throws(() => readConfig({ ownerTrial: true, autoRequestTurbo: true }), /envío gratis/);
for (const autoRequestTurbo of [undefined, null, 'true', 1])
  assert.throws(() => readConfig({ autoRequestTurbo }), /envío gratis/);
assert.throws(() => readConfig({ assumedTransfer: true }), /transferencia/i);
assert.throws(() => readConfig({ assumedTransfer: 'true', autoRequestTurbo: true }), /transferencia/i);
assert.throws(() => readConfig({ assumedTransfer: true, autoRequestTurbo: true, shippingOnlyTrial: false }), /transferencia/i);

// Only the second invitation changes. The original cash order must remain isolated.
const transfer = process.argv.includes('--transfer');
const trialMethod = transfer ? 'KENNEDY_TRIAL_TRANSFER' : 'CASH_ON_DELIVERY';
const settings = {
  catalogProducts: [product], kennedyCode: code, ownerTrial: false, shippingOnlyTrial: true,
  assumedTransfer: undefined as boolean | undefined,
  autoRequestTurbo: false, respondAsCargo: true, cargoOnly: true, cargoRappiOrderId: 7101,
  cargoWebhookSecret: randomBytes(32).toString('base64url'),
  shopifyPilot: { checkedAt: new Date().toISOString(), source: 'Shopify Admin, Agrocentro Pets', currency: 'COP',
    locations, weightSource: 'inventoryItem.measurement.weight', inventorySource: 'inventoryItem.inventoryLevels.quantities.available',
    items: [snack] },
};
const app = await createThreeStoreCashFixture(settings);
const destination = testStores.find(store => store.id === 'HUB_KENNEDY')!.destination;
const post = (path: string, cookie = '', body?: URLSearchParams) => fetch(app.origin + path, {
  method: 'POST', headers: { ...app.edge, Cookie: cookie }, body, redirect: 'manual', signal: AbortSignal.timeout(10_000),
});
const redeem = () => post('/prueba-kennedy', '', new URLSearchParams({ code: settings.kennedyCode }));
function issued(response: Response, name: string) {
  const value = response.headers.getSetCookie().find(cookie => cookie.startsWith(name + '='));
  assert.ok(value);
  return value.split(';')[0];
}
async function catalog(cookie: string, price: number, reserved = 0) {
  const response = await fetch(app.origin + '/api/v1/catalog', { headers: { ...app.edge, Cookie: cookie } });
  assert.equal(response.status, 200);
  if (price === 1_000) {
    assert.match(response.headers.get('Cache-Control') ?? '', /private.*no-store/);
    assert.match(response.headers.get('Vary') ?? '', /cookie/i);
  }
  const card = (await response.json() as Product[]).find(p => p.id === productId);
  assert.equal(card?.price, price);
  assert.equal(card.presentaciones?.[0].price, 0);
  const available = card.presentaciones?.[1];
  assert.equal(available?.price, price);
  assert.equal(available.transport?.weightGrams, 150);
  assert.equal(available.stockByStore?.HUB_KENNEDY, 2);
  assert.equal(available.reservedStockByStore?.HUB_KENNEDY ?? 0, reserved);
}
const quote = (cookie: string, quantity = 1) => app.request<DeliveryQuote>('/delivery/quote', { cookie,
  body: { destination, requestedMode: 'TURBO', items: [{ productId: variantId, quantity }] } });
const calls = (operation: string) => app.cargoCalls().filter(call => call.operation === operation);
async function waitForCargoCall(operation: string, previousCount = 0, reference?: string) {
  const received = () => calls(operation).slice(previousCount).some(call => !reference || call.reference === reference);
  for (let i = 0; i < 60 && !received(); i++) await delay(100);
  assert.ok(received(), 'No se registró la llamada simulada a ' + operation);
}
// The fake carrier records order-create before returning its response. Check
// the buyer's confirmed booking before testing persistence across a restart.
async function waitForBooking(order: Order) {
  assert.ok(order.guestAccessToken);
  for (let i = 0; i < 70; i++) {
    const tracking = await app.request<CustomerTracking>('/orders/' + order.id + '/tracking', { guest: order.guestAccessToken });
    if (tracking.cargoPhase === 'SEARCHING') {
      assert.equal(tracking.orderId, order.id);
      return;
    }
    await delay(100);
  }
  assert.fail('La reserva simulada no llegó a búsqueda confirmada antes del reinicio');
}
try {
  await app.start(true);
  const entry = await fetch(app.origin + '/prueba-kennedy', { headers: app.edge });
  assert.equal(entry.status, 200);
  assert.match(await entry.text(), /Pagas \$\s*1\.000 en efectivo al recibir/);
  const buyer = issued(await post('/api/v1/checkout/attempt'), '__Host-bolt_checkout_attempt');
  await catalog(buyer, snack.priceCOP);
  const invite = await redeem();
  assert.equal(invite.status, 303);
  assert.equal(invite.headers.get('location'), '/?prueba=solo-envio');
  const access = issued(invite, '__Host-bolt-kennedy');
  const proof = issued(await post('/api/v1/checkout/attempt', access), '__Host-bolt_checkout_attempt');
  const owner = access + '; ' + proof;
  const invalid = access.slice(0, access.indexOf('=') + 1) + 'x'.repeat(43) + '; ' + proof;
  await catalog(invalid, snack.priceCOP);
  await catalog(owner, 1_000);
  await catalog(buyer, snack.priceCOP);
  const normal = await quote(buyer);
  assert.equal(normal.assumedTransfer, undefined);
  assert.equal(normal.shippingOnlyTrial, undefined);
  assert.equal(normal.cargoDuringPreparation, undefined);
  assert.equal(normal.charges?.shipping, 10_000);
  assert.equal(normal.charges?.total, 21_900);
  assert.ok(normal.confirmationToken);
  assert.equal((await quote(owner, 2)).confirmationToken, undefined);
  const outside = await app.request<DeliveryQuote>('/delivery/quote', { cookie: owner,
    body: { destination: testStores.find(store => store.id === 'HUB_SUBA')!.destination,
      requestedMode: 'TURBO', items: [{ productId: variantId, quantity: 1 }] } });
  assert.equal(outside.confirmationToken, undefined);
  const trial = await quote(owner);
  assert.equal(trial.assumedTransfer, undefined);
  assert.equal(trial.shippingOnlyTrial, true);
  assert.equal(trial.cargoDuringPreparation, undefined);
  assert.equal(trial.cargoOwnerTest, undefined);
  assert.equal(trial.totalWeightGrams, 150);
  assert.ok(trial.confirmationToken);
  assert.notEqual(trial.confirmationToken, normal.confirmationToken);
  const amounts = visibleDeliveryCharges(trial, 1_000);
  assert.ok(amounts);
  assert.deepEqual([amounts.subtotal, amounts.discount, amounts.shipping, amounts.serviceFee, amounts.total], [1_000, 0, 0, 0, 1_000]);
  assert.equal(amounts.freeShippingFrom, 0);
  assert.equal(amounts.ownShipping, 0);
  assert.equal(amounts.externalShipping, 0);
  assert.equal(trial.turboDividido?.shipments[0]?.cashToCollect, 1_000);
  const items = [{ productId: variantId, quantity: 1, price: 1_000 }];
  const body = { items, customer: { name: 'Cliente Ficticio', email: 'prueba@rdi.invalid', phone: '3000000000', isGuest: true },
    deliveryAddress: destination, paymentMethod: 'CASH_ON_DELIVERY', deliveryMode: 'TURBO',
    // A client cannot choose the preparation estimate or confirm the parcel on behalf of the store.
    preparation_time: 90, kennedyShippingTrial: { fastPreparation: true, packageConfirmed: true },
    confirmationToken: trial.confirmationToken, shippingOnlyTrial: true };
  const reject = (cookie: string, changes: object, status = 409) =>
    app.request<{ code: string }>('/orders', { cookie, key: randomUUID(), status, body: { ...body, ...changes } });
  await reject(buyer, {}, 403);
  await reject(invalid, {}, 403);
  await reject(owner, { cargoOwnerTest: true }, 403);
  await reject(owner, { requestDeliveryReview: true });
  await reject(owner, { deliveryMode: 'PROGRAMADO' });
  await reject(buyer, { shippingOnlyTrial: false, confirmationToken: normal.confirmationToken });
  await reject(owner, { shippingOnlyTrial: false });
  await reject(owner, { tip: 1 });
  await reject(owner, { confirmationToken: normal.confirmationToken });
  await reject(owner, { items: [{ ...items[0], price: 0 }] });
  assert.equal((await reject(owner, { items: [{ ...items[0], price: 1 }] })).code, 'PRICE_CHANGED');
  assert.deepEqual(app.cargoCalls(), []);
  await catalog(buyer, snack.priceCOP);

  const key = randomUUID();
  const order = await app.request<Order>('/orders', { cookie: owner, body, key, status: 201 });
  assert.equal(order.fulfillmentStatus, 'EN_ALISTAMIENTO');
  assert.equal(order.cargoTrialState, undefined);
  assert.equal(order.kennedyShippingTrial, undefined);
  assert.equal(order.kennedyCheckoutInvite, undefined);
  assert.equal(order.items[0].price, 1_000);
  assert.equal(order.items[0].weightKg, 0.15);
  assert.deepEqual([order.totals.subtotal, order.totals.discount, order.totals.shipping, order.totals.serviceFee,
    order.totals.total, order.payment.cashToCollect], [1_000, 0, 0, 0, 1_000, 1_000]);
  assert.equal(order.payment.method, 'CASH_ON_DELIVERY');
  assert.equal((await app.request<Order>('/orders', { cookie: proof, body, key })).id, order.id);
  assert.equal((await redeem()).status, 409);
  await reject(owner, {});
  await catalog(owner, snack.priceCOP, 1);
  assert.equal((await quote(owner)).shippingOnlyTrial, undefined);
  await catalog(buyer, snack.priceCOP, 1);
  assert.equal((await quote(buyer)).charges?.total, 21_900);

  const token = await app.login();
  const path = '/bolt-admin/orders/' + order.id;
  const admin = await app.request<{ order: Order }>(path, { token });
  assert.equal(admin.order.cargoPackageCheck, true);
  assert.equal(admin.order.totals.shipping, 0);
  assert.equal(admin.order.totals.total, 1_000);
  assert.equal(admin.order.payment.cashToCollect, 1_000);
  const ready = path + '/ready-for-dispatch';
  const blocked = await app.request<{ code: string }>(ready, { token, body: {}, status: 409 });
  assert.equal(blocked.code, 'CARGO_PACKAGE_CHECK');
  assert.equal(calls('order-create').length, 0);
  await app.request(ready, { token, body: { packageConfirmed: true } });
  await waitForBooking(order);
  assert.equal(calls('order-create').length, 1);
  assert.equal(calls('order-create')[0].preparationMinutes, undefined);
  assert.equal(calls('order-create')[0].requiresHandshake, false);
  assert.equal(calls('order-ready').length, 0);
  assert.ok(calls('order-validate').length > 0);
  for (const call of [...calls('order-validate'), ...calls('order-create')]) {
    assert.deepEqual(call.amounts, { total: 1_000, tip: 0, method: 'CASH', prices: [snack.priceCOP] });
  }
  assert.equal(calls('order-cancel').length, 0);
  await catalog(buyer, snack.priceCOP, 1);

  // Keep the first order and its reservation. Enable automatic search only for a new invitation.
  await app.stop();
  settings.autoRequestTurbo = true;
  if (transfer) settings.assumedTransfer = true;
  settings.cargoRappiOrderId = 7102;
  settings.kennedyCode = randomBytes(32).toString('base64url');
  // P5 exercises a closed public checkout. P6 shares the service with public cash checkout.
  await app.start(transfer);
  if (transfer) {
    const page = await fetch(app.origin + '/prueba-kennedy', { headers: app.edge });
    const text = await page.text();
    assert.match(text, /transferencia/i);
    assert.doesNotMatch(text, /en efectivo al recibir/i);
    const publicQuote = await quote(buyer);
    assert.ok(publicQuote.confirmationToken);
    assert.equal(publicQuote.assumedTransfer, undefined);
    assert.equal(publicQuote.charges?.total, 21_900);
    const unauthorized = await reject(buyer, { shippingOnlyTrial: false, paymentMethod: trialMethod,
      confirmationToken: publicQuote.confirmationToken, assumedTransfer: true }, 403);
    assert.equal(unauthorized.code, 'CARGO_TRIAL_ACCESS');
  } else {
    assert.equal((await quote(buyer)).confirmationToken, undefined);
    await reject(buyer, { shippingOnlyTrial: false }, 503);
  }
  await reject(owner, {}, 403);
  const nextAccess = issued(await redeem(), '__Host-bolt-kennedy');
  const nextProof = issued(await post('/api/v1/checkout/attempt', nextAccess), '__Host-bolt_checkout_attempt');
  const second = nextAccess + '; ' + nextProof;
  await catalog(second, 1_000, 1);
  const automatic = await quote(second);
  assert.equal(automatic.assumedTransfer, transfer ? true : undefined);
  assert.equal(automatic.turboDividido?.shipments[0]?.cashToCollect, transfer ? 0 : 1_000);
  assert.equal(automatic.cargoDuringPreparation, true);
  assert.equal(automatic.shippingOnlyTrial, true);
  assert.equal(automatic.cargoOwnerTest, undefined);
  assert.ok(automatic.confirmationToken);
  assert.notEqual(automatic.confirmationToken, trial.confirmationToken);
  assert.deepEqual(visibleDeliveryCharges(automatic, 1_000), amounts);
  const nextBody = { ...body, paymentMethod: trialMethod, confirmationToken: automatic.confirmationToken };
  const previousValidations = calls('order-validate').length;
  await reject(second, { paymentMethod: trialMethod }); // Old quote, new invitation.
  await reject(second, { ...nextBody, deliveryMode: 'PROGRAMADO' });
  if (transfer) {
    assert.equal((await reject(second, { confirmationToken: automatic.confirmationToken })).code, 'CARGO_TRIAL_CONFIRMATION');
    assert.equal((await reject(owner, nextBody, 403)).code, 'CARGO_TRIAL_ACCESS');
  }
  assert.equal(calls('order-create').length, 1);
  assert.equal(calls('order-validate').length, previousValidations);
  const nextKey = randomUUID();
  const submitted = await app.request<Order>('/orders', { cookie: second, body: nextBody, key: nextKey, status: 201 });
  assert.notEqual(submitted.id, order.id);
  assert.equal(submitted.fulfillmentStatus, 'EN_ALISTAMIENTO');
  assert.equal(submitted.cargoTrialState, undefined);
  assert.equal(submitted.totals.total, 1_000);
  assert.equal(submitted.payment.method, trialMethod);
  assert.equal(submitted.payment.status, 'PENDIENTE');
  assert.equal(submitted.payment.cashToCollect, transfer ? 0 : 1_000);
  assert.equal(submitted.payment.cashSettled, false);
  assert.equal(submitted.kennedyShippingTrial, undefined);
  if (transfer) {
    const changed = await app.request<{ code: string }>('/orders', { cookie: nextProof, key: nextKey, status: 409,
      body: { ...nextBody, paymentMethod: 'CASH_ON_DELIVERY' } });
    assert.equal(changed.code, 'CHECKOUT_REVIEW_REQUIRED');
  }
  const replay = () => app.request<Order>('/orders', { cookie: nextProof, body: nextBody, key: nextKey });
  assert.equal((await replay()).id, submitted.id);
  await waitForBooking(submitted);
  const creations = calls('order-create');
  assert.equal(creations.length, 2, 'Cargo debe buscar en paralelo sin entrar en Admin');
  assert.equal(creations[1].preparationMinutes, 2, 'Cargo recibe dos minutos al crear la reserva del piloto');
  assert.ok(calls('order-validate').every(call => call.preparationMinutes === undefined));
  assert.equal(calls('order-ready').length, 0, 'La reserva automática no acredita preparación física');
  const [previousReference, reference] = creations.map(call => call.reference);
  assert.ok(previousReference && reference && reference !== previousReference);
  assert.equal(creations[1].requiresHandshake, transfer);
  const validations = calls('order-validate').slice(previousValidations);
  assert.ok(validations.length > 0);
  assert.ok(validations.every(call => call.requiresHandshake === undefined));
  for (const call of [...validations, creations[1]]) {
    assert.deepEqual(call.amounts, { total: 1_000, tip: 0, method: transfer ? 'ONLINE' : 'CASH', prices: [snack.priceCOP] });
  }
  await app.stop();
  await app.start(transfer);
  assert.equal((await replay()).id, submitted.id);
  assert.equal((await redeem()).status, 409);
  const guest = submitted.guestAccessToken;
  const previousGuest = order.guestAccessToken;
  assert.ok(guest && previousGuest && guest !== previousGuest);
  const previousTracking = () => app.request<CustomerTracking>('/orders/' + order.id + '/tracking', { guest: previousGuest });
  const tracking = () => app.request<CustomerTracking>('/orders/' + submitted.id + '/tracking', { guest });
  await app.request('/orders/' + order.id + '/tracking', { guest, status: 403 });
  await app.request('/orders/' + submitted.id + '/tracking', { guest: previousGuest, status: 403 });
  const searching = await tracking();
  assert.equal(searching.adaptiveJourney, true);
  assert.equal((await previousTracking()).adaptiveJourney, undefined);
  assert.doesNotMatch(JSON.stringify(searching), /kennedyCheckoutInvite|inviteHash|kennedyShippingTrial/);
  assert.equal(searching.status, 'EN_ALISTAMIENTO');
  assert.equal(searching.cargoPhase, 'SEARCHING');
  assert.deepEqual(searching.dispatches?.map(run => [run.id, run.status]), [[reference, 'BUSCANDO_REPARTIDOR']]);
  assert.equal(searching.cargoCourierFirstName, undefined);
  assert.equal(searching.timing.startedAt, null);
  const trackingUrl = 'https://cargo-tracking.rappi.com.co/eta/' + 'ab'.repeat(9);
  const previousUrl = 'https://cargo-tracking.rappi.com.co/eta/' + 'cd'.repeat(9);
  const initialCourier = { id: 41, first_name: 'Ficticio', transport_media_type: 'motorbike' };
  const replacement = { ...initialCourier, id: 42, first_name: 'Relevo' };
  const report = async (state: string, at: string, dispatchId = reference, courier = initialCourier) => {
    // The mock reuses Cargo ID 1 for both orders. BOLT must also match the exact dispatch reference.
    const previous = dispatchId === previousReference;
    const response = await fetch(app.origin + '/api/v1/webhooks/rappi-cargo', {
      method: 'POST', headers: { ...app.edge, 'Content-Type': 'application/json', 'X-Bolt-Cargo-Token': settings.cargoWebhookSecret },
      body: JSON.stringify({ external_order_id: dispatchId, cargo_order_id: 1, state, handshake_code: '7112',
        ...(transfer && !previous && { payment_method: 'ONLINE', collect_cash: 0, requires_handshake: true }),
        ...(state === 'in_progress' && { tracking_url: previous ? previousUrl : trackingUrl }),
        order_update: [{ order_id: 1, core_status: state, updated_at: at }],
        ...(state !== 'finding_courier' && { storeKeeper: previous
          ? { id: 40, first_name: 'Anterior', transport_media_type: 'bicycle' } : courier }) }),
    });
    assert.equal(response.status, 200);
  };
  const initialAssignmentAt = new Date().toISOString();
  await report('in_progress', initialAssignmentAt);
  assert.equal((await previousTracking()).cargoTrackingUrl, undefined);
  await report('in_progress', new Date().toISOString(), previousReference);
  const preparing = await tracking();
  assert.equal(preparing.status, 'EN_ALISTAMIENTO');
  assert.equal(preparing.cargoPhase, 'ASSIGNED');
  assert.equal(preparing.cargoCourierVehicleType, 'motorbike');
  assert.equal(preparing.cargoCourierFirstName, 'Ficticio');
  assert.equal(preparing.cargoTrackingUrl, trackingUrl);
  assert.equal(preparing.timing.startedAt, null);
  assert.equal(preparing.secretDeliveryCode, undefined);
  let staff = await app.login();
  const nextReady = '/bolt-admin/orders/' + submitted.id + '/ready-for-dispatch';
  assert.equal((await app.request<{ code: string }>(nextReady, { token: staff, body: {}, status: 409 })).code, 'CARGO_PACKAGE_CHECK');
  assert.equal(calls('order-ready').length, 0, 'La asignación y una confirmación incompleta no avisan a Cargo');
  const markReady = () => app.request(nextReady, { token: staff, body: { packageConfirmed: true } });
  await Promise.all([markReady(), markReady()]);
  await waitForCargoCall('order-ready');
  assert.deepEqual(calls('order-ready').map(call => call.rappiOrderId), ['7102']);
  const prepared = await tracking();
  assert.ok(prepared.timing.stages.prepCompletedAt);
  assert.equal(prepared.cargoPhase, 'ASSIGNED');
  assert.equal(prepared.cargoCourierVehicleType, 'motorbike');
  assert.equal(prepared.timing.startedAt, null);
  assert.equal(prepared.cargoTrackingUrl, trackingUrl);
  assert.equal(prepared.cargoCourierFirstName, 'Ficticio');
  assert.deepEqual(prepared.dispatches?.map(run => [run.id, run.driverConfirmed]), [[reference, true]]);
  assert.equal(prepared.secretDeliveryCode, undefined);
  assert.doesNotMatch(JSON.stringify(prepared), /rappiOrderId|rappi_order_id/);
  // Even on restart and a third tap, only the original shipment may be notified once.
  await app.stop();
  const reads = calls('order-status').length;
  await app.start(transfer);
  staff = await app.login();
  await markReady();
  await waitForCargoCall('order-status', reads, reference);
  assert.deepEqual(calls('order-ready').map(call => call.rappiOrderId), ['7102']);
  // The same booking can go back to search after the first courier releases it.
  await report('finding_courier', new Date().toISOString());
  await report('in_progress', initialAssignmentAt);
  const replacing = await tracking();
  assert.equal(replacing.status, 'LISTO_PARA_DESPACHO');
  assert.equal(replacing.cargoPhase, 'SEARCHING');
  assert.equal(replacing.cargoCourierFirstName, undefined);
  assert.equal(replacing.cargoCourierVehicleType, undefined);
  assert.equal(replacing.cargoTrackingUrl, trackingUrl);
  assert.equal(replacing.timing.startedAt, null);
  assert.equal(replacing.timing.stages.assignedAt, null);
  assert.deepEqual(replacing.dispatches?.map(run => [run.id, run.driverConfirmed]), [[reference, false]]);
  assert.equal(replacing.dispatches?.[0].status, 'BUSCANDO_REPARTIDOR');
  assert.equal(replacing.dispatches?.[0].pickupEstimate, undefined);
  assert.equal(replacing.dispatches?.[0].provider, undefined);
  const replacingAdmin = await app.request<{ order: AdminOrder }>('/bolt-admin/orders/' + submitted.id, { token: staff });
  assert.equal(replacingAdmin.order.dispatch?.driverName, undefined);
  assert.equal(replacingAdmin.order.dispatch?.status, 'SEARCHING');
  await report('in_progress', new Date().toISOString(), reference, replacement);
  const reassigned = await tracking();
  assert.equal(reassigned.cargoPhase, 'ASSIGNED');
  assert.equal(reassigned.cargoCourierFirstName, 'Relevo');
  assert.equal(reassigned.timing.startedAt, null);
  const userCancellation = process.argv.includes('--cancel-before-pickup');
  const eventAt = new Date().toISOString();
  if (userCancellation) {
    const event = { external_order_id: reference, cargo_order_id: 1, rappi_order_id: 7102, state: 'canceled',
      state_detail: 'canceled', cancelation_reason: 'cancel_by_user', cancelled_at: eventAt, delivered_at: null,
      order_status_id: 14, order_update: [{ order_id: 1, core_status: 'canceled', updated_at: eventAt }] };
    for (let n = 0; n < 2; n++) {
      const response = await fetch(app.origin + '/api/v1/webhooks/rappi-cargo', {
        method: 'POST', headers: { ...app.edge, 'Content-Type': 'application/json', 'X-Bolt-Cargo-Token': settings.cargoWebhookSecret },
        body: JSON.stringify(event),
      });
      assert.equal(response.status, 200);
    }
    await report('in_progress', initialAssignmentAt);
    const cancelled = await tracking();
    assert.equal(cancelled.status, 'CANCELADO');
    assert.equal(cancelled.timing.stages.cancelledAt, eventAt);
    assert.equal(cancelled.cargoStatus, undefined);
    assert.equal(cancelled.cargoTrackingUrl, undefined);
    assert.equal(cancelled.secretDeliveryCode, undefined);
    const closed = await app.request<Order>('/orders/' + submitted.id, { guest });
    assert.equal(closed.payment.method, trialMethod);
    assert.equal(closed.payment.status, 'PENDIENTE');
    assert.equal(closed.payment.cashToCollect, 0);
    assert.equal(closed.payment.cashSettled, false);
    assert.equal(closed.payment.transactionId, undefined);
    assert.equal(cancelled.cargoCourierFirstName, undefined);
    assert.equal(cancelled.cargoPhase, undefined);
    assert.equal(cancelled.dispatches?.[0].status, 'CANCELLED');
    assert.equal(cancelled.dispatches?.[0].driverConfirmed, false);
    assert.doesNotMatch(JSON.stringify(cancelled), /Estamos coordinando|Estamos preparando/);
  } else {
    await report('on_the_route', eventAt, reference, replacement);
    await report('on_the_route', eventAt, reference, replacement);
    const pickedUp = await tracking();
    assert.equal(pickedUp.adaptiveJourney, true);
    assert.equal(pickedUp.cargoTrackingUrl, trackingUrl);
    assert.equal(pickedUp.cargoPhase, 'PICKED_UP');
    assert.equal(pickedUp.status, 'EN_CAMINO');
    assert.equal(pickedUp.timing.startedAt, eventAt);
    assert.equal(pickedUp.secretDeliveryCode, transfer ? '7112' : undefined);
  }
  const previous = await previousTracking();
  assert.equal(previous.cargoPhase, 'ASSIGNED');
  assert.equal(previous.cargoCourierVehicleType, 'bicycle');
  assert.equal(previous.cargoCourierFirstName, 'Anterior');
  assert.equal(previous.cargoTrackingUrl, previousUrl);
  assert.equal(previous.timing.startedAt, null);
  assert.equal(previous.secretDeliveryCode, undefined);
  const { orders } = await app.request<{ orders: AdminOrder[] }>('/bolt-admin/orders?storeId=HUB_KENNEDY', { token: staff });
  const former = orders.find(item => item.id === order.id);
  const current = orders.find(item => item.id === submitted.id);
  assert.equal(former?.dispatch?.id, previousReference);
  assert.equal(former?.dispatch?.driverName, 'Anterior');
  assert.equal(former?.timing?.startedAt, null);
  assert.equal(current?.dispatch?.id, reference);
  if (userCancellation) {
    assert.equal(current?.fulfillmentStatus, 'CANCELADO');
    assert.equal(current?.cargoStatus, undefined);
    assert.equal(current?.dispatch?.status, 'CANCELLED');
    assert.equal(current?.dispatch?.driverName, undefined);
    assert.equal(current?.payment?.cashToCollect, 0);
    assert.equal(current?.timing?.stages.cancelledAt, eventAt);
    console.log('PASS Cancelación de Cargo en Cliente y Admin, sin afectar el otro pedido.');
  } else {
    assert.equal(current?.dispatch?.driverName, 'Relevo');
    assert.equal(current?.timing?.startedAt, eventAt);
  }
  assert.doesNotMatch(JSON.stringify(orders), /cargo-tracking\.rappi|secretDeliveryCode|handshake_code|"7112"/);
  if (transfer) {
    assert.equal(former?.payment?.method, 'CASH_ON_DELIVERY');
    assert.equal(former?.payment?.cashToCollect, 1_000);
    assert.equal(current?.payment?.method, trialMethod);
    assert.equal(current?.payment?.cashToCollect, 0);
  }
  if (transfer && !userCancellation) {
    const cargo = '/admin/dispatch/' + reference + '/cargo';
    await report('delivered_to_user', new Date().toISOString(), reference, replacement);
    const delivered = await tracking();
    assert.equal(delivered.cargoStatus, 'ENTREGADO');
    assert.equal(delivered.secretDeliveryCode, undefined);
    // Closing the shipment with zero due must not turn into proof of payment.
    const mismatch = await app.request<{ code: string }>(cargo + '/delivery', {
      token: staff, status: 400, body: { collectedCOP: 1_000, collectionReference: 'ficticio' } });
    assert.equal(mismatch.code, 'CASH_MISMATCH');
    await app.request(cargo + '/delivery', { token: staff, body: { collectedCOP: 0 } });
    const settlement = await app.request<{ code: string }>(cargo + '/settlement', { token: staff,
      status: 400, body: { netCOP: 1_000, deductionsCOP: 0, reference: 'ficticio' } });
    assert.equal(settlement.code, 'INVALID_SETTLEMENT');
    const closed = await app.request<Order>('/orders/' + submitted.id, { guest });
    assert.equal(closed.fulfillmentStatus, 'ENTREGADO');
    assert.equal(closed.payment.status, 'PENDIENTE');
    assert.equal(closed.payment.cashToCollect, 0);
    assert.equal(closed.payment.cashSettled, false);
    const ledger = await app.request<Order[]>('/orders?storeId=HUB_KENNEDY', { token: staff });
    const payment = ledger.find(row => row.id === submitted.id)?.payment;
    assert.equal(payment?.method, trialMethod);
    assert.equal(payment.transactionId, undefined);
    const board = await app.request<{ orders: { id: string; dispatches: DispatchRun[] }[] }>('/admin/dispatch', { token: staff });
    const run = board.orders.find(row => row.id === submitted.id)?.dispatches[0];
    assert.equal(run?.id, reference);
    assert.equal(run.cashDue, 0);
    assert.equal(run.cashCollected, 0);
    assert.equal(run.external?.cashCollectionReference, undefined);
    assert.equal(run.external?.bankReceipt, undefined);
  }
  assert.equal(calls('order-create').length, 2);
  assert.equal(calls('order-ready').length, 1);
  assert.equal(calls('order-cancel').length, 0);
  app.verifyNoEgress();
  console.log(transfer
    ? 'PASS Kennedy privado. Transferencia de prueba, sin recaudo ni abono, código de Cargo solo en tránsito.'
    : 'PASS Kennedy privado. Una unidad a $1.000 en efectivo, envío gratis y valor comercial conservado ante Cargo simulado.');
} finally {
  await app.dispose();
}
