import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CatalogOperations } from '../lib/catalogOperations';
import type { Product, Order, Store } from '../types';

const productId = 'gid://shopify/Product/11', variantId = 'gid://shopify/ProductVariant/22';
const actor = { name: 'Prueba', email: 'prueba@example.invalid' };
function fixture(t: TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bolt-pilot-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const stores = ['HUB_KENNEDY', 'HUB_ALAMOS', 'HUB_SUBA'].map((id, i) => ({
    id, name: id, isActive: true, verificationStatus: 'VERIFIED', shopifyLocationGid: 'gid://shopify/Location/' + (i + 1),
  })) as Store[];
  const bodegaIds = stores.map(s => s.shopifyLocationGid!);
  const product = {
    id: productId, status: 'ACTIVE', name: 'Snack ficticio', presentation: '10 g', sku: 'NO-APROBADA',
    storageCondition: 'LUGAR_FRESCO_Y_SECO', requiresPrescription: false, temperatureColdChain: false,
    price: 2000, stockByStore: { HUB_KENNEDY: 10 }, reservedStockByStore: {}, bodegaIds,
    presentaciones: [
      { varianteId: 'gid://shopify/ProductVariant/21', nombre: '10 g', sku: 'NO-APROBADA', foto: '', bodegaIds },
      { varianteId: variantId, nombre: '50 g', sku: '', foto: '', bodegaIds },
    ],
  } as unknown as Product;
  const products = [product, { ...product, id: 'TEST', presentaciones: [] }];
  const orders: Order[] = [];
  const item = {
    productId, variantId, sku: '', presentation: '50 g', priceCOP: 4900,
    weightGrams: 50, stockByStore: { HUB_KENNEDY: 4, HUB_ALAMOS: 0, HUB_SUBA: 0 },
  };
  const data = {
    source: 'Shopify Admin, Agrocentro Pets', checkedAt: new Date().toISOString(), currency: 'COP',
    weightSource: 'inventoryItem.measurement.weight', inventorySource: 'inventoryItem.inventoryLevels.quantities.available',
    locations: Object.fromEntries(stores.map(s => [s.id, s.shopifyLocationGid!])), items: [item],
  };
  const file = path.join(directory, 'operations.json');
  const start = (pilot = true, demo = false) => {
    const ops = new CatalogOperations({ file, demo, products: () => products, stores: () => stores, orders: () => orders });
    ops.initializeOrderTracking(pilot ? JSON.stringify(data) : undefined);
    return ops;
  };
  const reserve = () => orders.push({ id: 'fixture', storeId: 'HUB_KENNEDY', fulfillmentStatus: 'CONFIRMADO',
    items: [{ productId: variantId, quantity: 2 }] } as Order);
  return { data, item, stores, products, product, orders, file, reserve, start };
}

test('solo se ofrece la presentación verificada, sin reasignar el ID histórico ni escribir datos de Shopify', t => {
  const { start, file, products } = fixture(t);
  const initial = structuredClone(products);
  const before = start(false).getSalesProducts();
  const disk = fs.readFileSync(file, 'utf8');
  const ops = start();
  assert.equal(ops.shopifyPilotCount(), 1);
  const cards = ops.publicCatalog(0);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].id, productId);
  assert.equal(cards[0].price, 4900);
  assert.equal(cards[0].presentation, '50 g');
  assert.equal(cards[0].presentaciones![0].price, 0);
  assert.deepEqual(cards[0].presentaciones![0].stockByStore, {});
  assert.equal(ops.getProducts().length, 2);
  assert.equal(ops.getProducts()[0].presentaciones![0].price, 2000);
  const [sale] = ops.getSalesProducts();
  assert.equal(sale.id, variantId);
  assert.equal(sale.parentProductId, productId);
  assert.equal(sale.sku, '');
  assert.equal(sale.weightKg, 0.05);
  assert.deepEqual(sale.stockByStore, { HUB_KENNEDY: 4 });
  assert.deepEqual(sale.transport, { weightGrams: 50, packagingGrams: 950, dimensionsCm: [43, 43, 43],
    spaceAllocation: 'EXCLUSIVE_COURIER_BAG', bulky: false, lightMarginEligible: false });
  assert.deepEqual(start().publicCatalog(0), cards);
  assert.deepEqual(start(false).getSalesProducts(), before);
  assert.equal(start(true, true).shopifyPilotCount(), 0);
  assert.equal(fs.readFileSync(file, 'utf8'), disk);
  assert.deepEqual(products, initial);
});

test('reservas previas, reinicios, cancelación y entrega conservan stock y disponibilidad en Admin y ventas', t => {
  const { start, reserve, orders } = fixture(t);
  reserve();
  const ops = start();
  const check = (stock: number, held: number, revision: number) => {
    for (const row of [ops.publicCatalog(revision)[0], ops.getProducts()[0].presentaciones![1], start().getSalesProducts()[0]]) {
      assert.equal(row.stockByStore!.HUB_KENNEDY, stock);
      assert.equal(row.reservedStockByStore!.HUB_KENNEDY, held);
    }
  };
  check(4, 2, 0);
  orders[0].fulfillmentStatus = 'CANCELADO';
  orders[0].physicalReturnPending = true;
  check(4, 2, 1);
  orders[0].physicalReturnPending = false;
  check(4, 0, 2);
  reserve();
  check(4, 2, 3);
  orders[1].fulfillmentStatus = 'ENTREGADO';
  check(2, 0, 4);
});

test('ediciones previas y posteriores de personal tienen prioridad al reiniciar, incluso stock cero', t => {
  const { start, item } = fixture(t);
  const edit = (ops: CatalogOperations, qty: number, priceCOP?: number) =>
    ops.edit(productId, { variantId, stockByStore: { HUB_KENNEDY: qty }, priceCOP,
      expectedRevision: ops.getProducts()[0].presentaciones![1].commerceRevision }, actor);
  edit(start(false), 0, 3100);
  assert.equal(start().getSalesProducts()[0].stockByStore.HUB_KENNEDY, 0);
  assert.equal(start().getSalesProducts()[0].price, 3100);
  edit(start(), 2);
  item.stockByStore.HUB_KENNEDY = 8;
  assert.equal(start().getSalesProducts()[0].stockByStore.HUB_KENNEDY, 2);
  assert.equal(start().getSalesProducts()[0].price, 3100);
  edit(start(), 2, 19601);
  assert.equal(start().getSalesProducts().length, 0);
});

test('editar solo inventario contra una foto activa mantiene el saldo exacto y conserva el precio independiente', t => {
  const { start, item } = fixture(t);
  const ops = start();
  ops.edit(productId, { variantId, stockByStore: { HUB_KENNEDY: 2 },
    expectedRevision: ops.getProducts()[0].presentaciones![1].commerceRevision }, actor);
  item.priceCOP = 5200;
  assert.equal(start().getSalesProducts()[0].stockByStore.HUB_KENNEDY, 2);
  assert.equal(start().getSalesProducts()[0].price, 5200);
});

test('fallan datos incompletos, ubicaciones distintas, GID ambiguos y productos fuera de política', t => {
  const { start, data, item, stores, product } = fixture(t);
  const blocked = () => assert.deepEqual(start().getSalesProducts(), []);
  data.currency = 'USD';
  assert.throws(() => start(), /inválida/);
  data.currency = 'COP';
  data.weightSource = 'title';
  assert.throws(() => start(), /inválida/);
  data.weightSource = 'inventoryItem.measurement.weight';
  data.items.push({ ...item });
  blocked();
  data.items.pop();
  for (const replacement of [
    { productId: 'gid://shopify/Product/2' }, { variantId: 'gid://shopify/ProductVariant/99' },
    { presentation: 'otra' }, { sku: 'otro' }, { weightGrams: 0 }, { weightGrams: 1000 }, { weightGrams: 1.5 },
    { priceCOP: 0 }, { priceCOP: 19601 }, { priceCOP: 4000.5 }, { stockByStore: { HUB_KENNEDY: -1 } },
  ]) {
    const previous = { ...item };
    Object.assign(item, replacement);
    blocked();
    Object.assign(item, previous);
  }
  for (const replacement of [{ status: 'DRAFT' }, { requiresPrescription: true }, { temperatureColdChain: true },
    { storageCondition: 'CADENA_FRIO_2_8' }]) {
    const previous = { ...product };
    Object.assign(product, replacement);
    blocked();
    Object.assign(product, previous);
  }
  stores[0].isActive = false;
  blocked();
  stores[0].isActive = true;
  stores[0].verificationStatus = 'UNVERIFIED';
  blocked();
  stores[0].verificationStatus = 'VERIFIED';
  data.locations.HUB_KENNEDY = data.locations.HUB_ALAMOS;
  blocked();
});

test('una reversión de lote restaura las cifras proyectadas y conserva reservas concurrentes', t => {
  const { start, reserve } = fixture(t);
  const ops = start();
  const batch = ops.prepare('lote-piloto', {
    complete: true, completedAt: new Date().toISOString(), shop: 'shop.example.invalid', currency: 'COP',
    variants: [{ id: variantId, sku: '', price: '5200.00', title: '50 g',
      product: { id: productId, title: 'Snack ficticio', handle: 'snack' } }],
  }, actor);
  assert.equal(batch.rows.find(row => row.variantId === variantId)?.price.before, 4900);
  ops.apply(batch.id, actor);
  assert.equal(start().getSalesProducts()[0].price, 5200);
  assert.equal(start().getSalesProducts()[0].stockByStore.HUB_KENNEDY, 10);
  reserve();
  start().reverse(batch.id, actor);
  const [sale] = start().getSalesProducts();
  assert.equal(sale.price, 4900);
  assert.equal(sale.stockByStore.HUB_KENNEDY, 4);
  assert.equal(sale.reservedStockByStore.HUB_KENNEDY, 2);
});
