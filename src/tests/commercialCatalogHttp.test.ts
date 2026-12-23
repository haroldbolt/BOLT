import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { WAREHOUSES } from '../data/warehouseConfig';
import type { DeliveryQuote } from '../lib/deliveryService';
import type { Order, Product } from '../types';
import { createThreeStoreCashFixture, testStores } from './threeStoreCashFixture';
import { fixtureProduct } from './transportFixtures';

// Only the local fixture can see this file. Its Cargo adapter has no external network access.
const googleMaps = { apiKey: 'fixture-browser', addressMapId: 'fixture-address', trackingMapId: 'fixture-tracking' };
const locations = Object.fromEntries(testStores.map(({ id }) =>
  [id, WAREHOUSES.find(store => store.id === id)!.shopifyLocationGid!]));
const bodegaIds = Object.values(locations);
const productId = 'gid://shopify/Product/401';
const variant = (id: number, weightGrams: number, priceCOP: number) => ({
  productId, variantId: 'gid://shopify/ProductVariant/' + id, sku: 'FIX-' + id,
  presentation: weightGrams + ' g', priceCOP, weightGrams,
  stockByStore: { HUB_KENNEDY: 3, HUB_ALAMOS: 0, HUB_SUBA: 0 },
  requiresPrescription: false, temperatureColdChain: false,
  transport: { weightGrams, packagingGrams: 50, dimensionsCm: [25, 18, 8], bulky: false, lightMarginEligible: false },
});
const large = variant(501, 3_000, 21_900);
const small = variant(502, 150, 11_900);
const pending = { ...variant(503, 500, 18_900), transport: undefined };
const shopifyCatalog = {
  shop: '1c76bc-08.myshopify.com', checkedAt: '2024-01-01T00:00:00.000Z',
  source: 'Shopify Admin, Agrocentro Pets', currency: 'COP', locations,
  weightSource: 'inventoryItem.measurement.weight', inventorySource: 'inventoryItem.inventoryLevels.quantities.available',
  items: [large, small, pending].map(item=>({...item,priceCOP:1,stockByStore:{HUB_KENNEDY:999}})),
};
const product: Product = {
  ...fixtureProduct(productId, 3000), name: 'Alimento ficticio comercial', sku: large.sku, bodegaIds,
  transport: undefined, requiresPrescription: false, temperatureColdChain: false, storageCondition: 'LUGAR_FRESCO_Y_SECO',
  price:0, stockByStore:{}, reservedStockByStore:{},
  presentaciones: [large,small,pending].map(item => ({
    price:item.priceCOP, stockByStore:{}, reservedStockByStore:{},
    varianteId: item.variantId, sku: item.sku, nombre: item.presentation, bodegaIds, foto: '',
  })),
};
const app = await createThreeStoreCashFixture({
  cargoOnly: true, respondAsCargo: true, catalogProducts: [product], shopifyCatalog, googleMaps,
});
const destination = testStores.find(store => store.id === 'HUB_KENNEDY')!.destination;
const items = [
  { productId, quantity: 2, price: large.priceCOP },
  { productId: small.variantId, quantity: 1, price: small.priceCOP },
];
const quote = (lines: typeof items) => app.request<DeliveryQuote>('/delivery/quote', {
  body: { destination, items: lines, requestedMode: 'TURBO' },
});
const card = async () => {
  const catalog = await app.request<Product[]>('/catalog?storeId=HUB_KENNEDY');
  const found = catalog.find(p => p.id === productId);
  assert.ok(found?.commercialCatalog && found.presentaciones);
  return found.presentaciones;
};

try {
  await app.start(true);
  // Exact equality also guards against exposing the private server credential.
  assert.deepEqual(await app.request('/maps/config'), { googleMaps });
  const health = await app.request<{catalogSource:string,pilot:{checkoutHold?:string}}>('/health');
  assert.equal(health.catalogSource,'BOLT_ADMIN');
  assert.equal(health.pilot.checkoutHold,undefined);
  const token = await app.login();
  const inventory = async (storeId='HUB_KENNEDY') => (await app.request<{items:Array<{
    revision:string,stock:number,variantId:string,price:number,canEditStock:boolean,reserved:number
  }>}>('/bolt-admin/inventory?storeId='+storeId+'&query=FIX-50',{token})).items;
  const adjust = (variantId:string, expectedRevision:string, stock:number, status=200) =>
    app.request('/bolt-admin/inventory',{method:'PUT',token,status,body:{
      productId,variantId,storeId:'HUB_KENNEDY',stock,expectedRevision,reason:'Conteo de inventario ficticio',
    }});
  const before = await inventory();
  assert.equal(before.length,3);
  assert.ok(before.every(i=>i.stock===0 && i.canEditStock));
  assert.equal((await card())[0].stockByStore?.HUB_KENNEDY,0);
  assert.equal((await quote(items)).confirmationToken,undefined);
  for (const i of before) await adjust(i.variantId,i.revision,3);
  await adjust(before[0].variantId,before[0].revision,50,409);
  assert.ok((await inventory('HUB_SUBA')).every(i=>i.stock===0));
  assert.equal((await card())[0].stockByStore?.HUB_KENNEDY,3);
  const variants = await card();
  assert.deepEqual(variants.map(v => v.price), [21_900, 11_900, 18_900]);
  assert.equal(variants[2].transport, undefined);
  const unmeasured = [{ productId: pending.variantId, quantity: 1, price: pending.priceCOP }];
  const blocked = await quote(unmeasured);
  assert.equal(blocked.reasonCode, 'COMMERCIAL_ITEM_PENDING');
  assert.equal(blocked.basketValidated, false);
  assert.equal(blocked.recommendedMode, null);
  assert.equal(blocked.confirmationToken, undefined);

  const offer = await quote(items);
  assert.equal(offer.recommendedMode, 'TURBO', offer.message);
  assert.equal(offer.requiresCargoContact, true);
  assert.equal(offer.cargoDuringPreparation, true);
  assert.ok(offer.confirmationToken);
  assert.equal(offer.transportPlan?.shipments.length, 1);
  assert.equal(offer.transportPlan?.shipments[0].grossWeightGrams, 6_800);
  assert.equal(offer.charges?.subtotal, 55_700);
  assert.equal(offer.charges?.total, 65_700);
  const body = {
    items, deliveryAddress: destination, deliveryMode: 'TURBO', paymentMethod: 'CASH_ON_DELIVERY',
    customer: { name: 'Comprador Ficticio', phone: '3000000000', email: 'prueba@rdi.invalid', isGuest: true },
    confirmationToken: offer.confirmationToken, tip: 0,
  };
  await app.request('/orders', { key: randomUUID(), status: 400, body: { ...body, tip: 2_000 } });
  await app.request('/orders', { key: randomUUID(), status: 400, body: { ...body, items: unmeasured } });
  await app.request('/orders', { key: randomUUID(), status: 403, body: { ...body, paymentMethod: 'KENNEDY_TRIAL_TRANSFER' } });
  await app.request('/orders', { key: randomUUID(), status: 409, body: { ...body, items: [{ ...items[0], price: 1_000 }, items[1]] } });
  assert.deepEqual(app.cargoCalls(), []);

  const key = randomUUID();
  const order = await app.request<Order>('/orders', { key, body, status: 201 });
  assert.equal((await app.request<Order>('/orders', { key, body })).id, order.id);
  assert.deepEqual(order.items.map(({ productId, quantity, price }) => ({ productId, quantity, price })), items);
  assert.equal(order.totals.tip, 0);
  assert.equal(order.totals.total, offer.charges.total);
  assert.equal(order.payment.cashToCollect, offer.charges.total);
  assert.equal(order.payment.method, 'CASH_ON_DELIVERY');
  assert.equal(order.payment.status, 'PENDIENTE');
  const reserved = await card();
  assert.deepEqual(reserved.slice(0, 2).map(v => v.reservedStockByStore?.HUB_KENNEDY), [2, 1]);
  assert.equal((await quote(items)).confirmationToken, undefined, 'La última unidad disponible no cubre dos unidades.');
  const calls = (name: string) => app.cargoCalls().filter(call => call.operation === name);
  for (let i = 0; i < 80 && !calls('order-create').length; i++) await delay(100);
  assert.ok(calls('order-validate').length > 0);
  assert.equal((await app.request<Order>('/orders', { key, body })).id, order.id);
  assert.equal(calls('order-create').length, 1);
  for (const call of [...calls('order-validate'), ...calls('order-create')]) {
    assert.deepEqual(call.amounts, { total: 65_700, tip: 0, method: 'CASH', prices: [21_900, 11_900] });
    assert.deepEqual(call.units, [2, 1]);
  }
  const held = (await inventory()).find(i=>i.variantId===large.variantId)!;
  assert.equal(held.reserved,2);
  await adjust(large.variantId,held.revision,1,400);
  await app.stop();
  await app.start(true);
  const after = await card();
  assert.equal(after[0].stockByStore?.HUB_KENNEDY,3);
  assert.equal(after[0].reservedStockByStore?.HUB_KENNEDY,2);
  assert.equal(after[0].price,large.priceCOP);
  app.verifyNoEgress();
  console.log('PASS Catálogo comercial, Google Maps público, carrito mixto y reserva única con Cargo local.');
} finally {
  await app.dispose();
}

const code = randomUUID();
const p7 = await createThreeStoreCashFixture({ cargoOnly:true, respondAsCargo:true, catalogProducts:[product],
  shopifyCatalog, kennedyCode:code, engativaVariant:small.variantId });
try {
  await p7.start(true);
  const token = await p7.login();
  const storeId = 'HUB_ALAMOS';
  const rows = await p7.request<{items:Array<{variantId:string,revision:string}>}>('/bolt-admin/inventory?storeId='+storeId+'&query=FIX-50',{token});
  await p7.request('/bolt-admin/inventory',{token,method:'PUT',body:{storeId,productId,variantId:small.variantId,stock:1,
    expectedRevision:rows.items.find(v=>v.variantId===small.variantId)!.revision,reason:'Existencia ficticia de prueba'}});
  const page = await fetch(p7.origin+'/piloto-7',{headers:p7.edge});
  const html = await page.text();
  assert.match(html,/Entrar a BOLT Cliente/);
  assert.ok(!html.includes(code) && !html.includes('password'));
  const enter = (value:string)=>fetch(p7.origin+'/piloto-7',{method:'POST',body:new URLSearchParams({code:value}),headers:p7.edge,redirect:'manual'});
  assert.equal((await enter(randomUUID())).status,403);
  const entry = await enter(code);
  assert.equal(entry.status,303);
  const access = entry.headers.getSetCookie()[0].split(';')[0];
  const attempt = await fetch(p7.origin+'/api/v1/checkout/attempt',{method:'POST',headers:{...p7.edge,Cookie:access}});
  const cookie = access+'; '+attempt.headers.getSetCookie()[0].split(';')[0];
  const deliveryAddress = testStores.find(s=>s.id===storeId)!.destination;
  const lines = [{productId:small.variantId,quantity:1,price:1000}];
  const offer = (destination:typeof deliveryAddress)=>p7.request<DeliveryQuote>('/delivery/quote',{cookie,body:{destination,items:lines,requestedMode:'TURBO'}});
  assert.ok(!(await offer(destination)).confirmationToken);
  const privateRows = await p7.request<Product[]>('/catalog',{cookie});
  assert.equal(privateRows.length,1);
  assert.equal(privateRows[0].presentaciones?.[1].price,1000);
  assert.equal(privateRows[0].presentaciones?.[0].price,0);
  assert.equal((await p7.request<Product[]>('/catalog')).find(p=>p.id===productId)?.presentaciones?.[1].price,small.priceCOP);
  const trial = await offer(deliveryAddress);
  assert.ok(trial.confirmationToken,trial.message);
  assert.equal(trial.assumedTransfer,true);
  assert.equal(trial.charges?.shipping,0);
  assert.equal(p7.cargoCalls().length,0);
  const body = {items:lines,deliveryAddress,confirmationToken:trial.confirmationToken,shippingOnlyTrial:true,
    paymentMethod:'KENNEDY_TRIAL_TRANSFER',deliveryMode:'TURBO',customer:{name:'Comprador Ficticio',phone:'3000000000',email:'fixture@example.invalid',isGuest:true}};
  await p7.request('/orders',{cookie,key:randomUUID(),body:{...body,paymentMethod:'CASH_ON_DELIVERY'},status:409});
  const order = await p7.request<Order>('/orders',{cookie,key:randomUUID(),body,status:201});
  assert.equal(order.storeId,storeId);
  assert.equal(order.payment.cashToCollect,0);
  assert.equal(order.payment.status,'PENDIENTE');
  assert.equal((await enter(code)).status,409);
  const bookings = ()=>p7.cargoCalls().filter(c=>c.operation==='order-create');
  for(let i=0;i<65&&!bookings().length;i++) await delay(100);
  assert.equal(bookings().length,1);
  assert.equal(bookings()[0].requiresHandshake,true);
  assert.deepEqual(bookings()[0].amounts,{total:1000,tip:0,method:'ONLINE',prices:[small.priceCOP]});
  p7.verifyNoEgress();
  console.log('PASS Engativá · invitación única, Álamos, transferencia simulada y Cargo local sin recaudo');
} finally { await p7.dispose(); }
