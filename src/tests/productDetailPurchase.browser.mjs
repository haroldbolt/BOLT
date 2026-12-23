import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createThreeStoreCashFixture, pickupSku, testSku, testStores } from './threeStoreCashFixture.ts';

const require = createRequire(import.meta.url);
const { chromium, devices, webkit } = require(process.env.BOLT_BROWSER_MODULE || 'playwright-core');
const webkitExecutable = process.env.BOLT_TEST_WEBKIT;
const app = await createThreeStoreCashFixture({ ownFleetOnly: true, pickupReview: true });
let browser;

try {
  await app.start(true);
  await app.registerFleet(await app.login());
  browser = await (webkitExecutable ? webkit : chromium).launch({
    executablePath: webkitExecutable || process.env.BOLT_TEST_CHROME || undefined,
  });
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'es-CO',
    timezoneId: 'America/Bogota', serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === app.origin ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const catalog = await app.request('/catalog');
  const product = catalog.find(row => row.id === testSku);
  const otherVariant = catalog.find(row => row.id === pickupSku)?.presentaciones?.[0]?.varianteId;
  const variantId = product?.presentaciones?.[0]?.varianteId;
  assert.ok(variantId && otherVariant);
  const otherLine = { productId: pickupSku, variantId: otherVariant, quantity: 1 };
  await page.goto(app.origin);
  await page.evaluate(({ destination, otherLine }) => {
    localStorage.setItem('bolt_pets_tour_completed', 'true');
    localStorage.setItem('bolt_pets_guest_addresses_v1', JSON.stringify({ version: 1, addresses: [], current: destination }));
    localStorage.setItem('bolt_pets_guest_cart_v1', JSON.stringify({ version: 1, items: [otherLine] }));
  }, { destination: testStores.find(store => store.id === 'HUB_SUBA').destination, otherLine });
  await page.reload();

  const readCart = () => page.evaluate(() => JSON.parse(localStorage.getItem('bolt_pets_guest_cart_v1')).items);
  const search = page.getByRole('searchbox', {name: /Buscar producto o marca/i});
  const details = page.getByRole('dialog', {name: product.name});
  const openDetails = async () => {
    await search.fill(product.name);
    await page.getByRole('button', {name: `Ver ${product.name}`, exact: true}).first().click();
    await details.waitFor();
  };
  let orderPosts = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/orders') orderPosts++;
  });
  await openDetails();
  const plus = details.getByRole('button', {name: 'Agregar una unidad'});
  const add = details.getByRole('button', {name: 'Agregar al carrito'});
  const buy = details.getByRole('button', {name: 'Comprar ahora'});
  for (const button of [add, buy]) {
    const bounds = await button.boundingBox();
    assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= page.viewportSize().height);
  }
  await plus.click();
  assert.deepEqual(await readCart(), [otherLine]);
  await add.click();
  const savedCart = [otherLine, { productId: testSku, variantId, quantity: 2 }];
  await details.getByText(/Agregado al carrito/).waitFor();
  // A second click on the same quantity must keep two units.
  await add.click();
  await add.waitFor();
  assert.deepEqual(await readCart(), savedCart);
  if (process.env.BOLT_TEST_SCREENSHOTS) {
    await mkdir(process.env.BOLT_TEST_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.BOLT_TEST_SCREENSHOTS, 'ficha-comprar-ahora.png') });
  }

  await plus.click();
  // A failed optional map chunk must not take down the checkout or submit the order.
  await page.route(app.origin + '/assets/LiveDeliveryMap-*.js', route =>
    route.fulfill({ status: 503, contentType: 'text/javascript', body: '' }), { times: 1 });
  await buy.click();
  await page.waitForURL('**/checkout');
  const summary = page.getByRole('list', {name: 'Productos del pedido'});
  const line = summary.getByRole('listitem');
  await line.getByText(product.name, {exact: true}).waitFor();
  assert.equal(await line.count(), 1);
  await line.getByText(/^3 × /).waitFor();
  assert.deepEqual(await readCart(), savedCart);
  const retry = page.getByRole('button', {name: 'Reintentar cargar el mapa'});
  await retry.waitFor();
  assert.ok(await page.getByRole('button', {name: 'Confirmar pedido', exact: true}).isVisible());
  const phone = page.getByLabel('Teléfono móvil', {exact: true});
  await phone.fill('3000000000');
  await retry.click();
  await page.getByRole('region', {name: 'Mapa de entrega'}).waitFor();
  assert.equal(await phone.inputValue(), '3000000000');
  assert.deepEqual(await readCart(), savedCart);
  assert.equal(orderPosts, 0);
  await page.goBack();
  await page.getByRole('button', {name: /Ver carrito/}).waitFor();
  await page.goForward();
  await page.reload();
  await line.getByText(/^3 × /).waitFor();
  await page.getByRole('region', {name: 'Mapa de entrega'}).waitFor();
  assert.equal(await page.getByRole('radio', {name: 'Pagas en efectivo al recibir'}).isChecked(), true);
  await page.getByLabel('Nombre completo', {exact: true}).fill('Cliente de revisión');
  await page.getByLabel('Teléfono móvil', {exact: true}).fill('3000000000');
  await page.getByLabel('Correo electrónico', {exact: true}).fill('compra-directa@rdi.invalid');
  const posted = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/orders');
  await page.getByRole('button', {name: 'Confirmar pedido', exact: true}).click();
  const response = await posted;
  const order = await response.json();
  assert.ok(response.ok(), order.error || String(response.status()));
  assert.deepEqual(order.items.map(item => [item.productId, item.quantity]), [[testSku, 3]]);
  assert.equal(order.payment.method, 'CASH_ON_DELIVERY');
  assert.equal(order.payment.status, 'PENDIENTE');
  assert.equal(orderPosts, 1);
  await page.waitForURL('**/pedido/' + order.id);
  assert.deepEqual(await readCart(), savedCart);
  console.log(`PASS ${webkitExecutable ? 'WebKit' : 'Chromium'} móvil: compra directa en efectivo y carrito conservado`);
} finally {
  try { await browser?.close(); } finally { await app.dispose(); }
}
