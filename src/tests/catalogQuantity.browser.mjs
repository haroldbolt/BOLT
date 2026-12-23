import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DELIVERY_DATA_UNAVAILABLE } from '../lib/checkoutReadiness.ts';
import { createThreeStoreCashFixture, testStores } from './threeStoreCashFixture.ts';
import { fixtureProduct } from './transportFixtures.ts';
import destinations from './coverage-address-fixtures.json' with {type: 'json'};

const require = createRequire(import.meta.url);
const { chromium, devices, webkit } = require(process.env.BOLT_BROWSER_MODULE || 'playwright-core');
const webkitExecutable = process.env.BOLT_TEST_WEBKIT;
const store = testStores.find(({id}) => id === 'HUB_KENNEDY');
const scheduledDestination = destinations.find(({name}) => name === 'Cedritos');
const subaWarehouse = testStores.find(({id}) => id === 'HUB_SUBA').destination;
const subaDestination = { ...subaWarehouse, address: 'Carrera 107 #143-93, Suba, Bogotá',
  coordinates: { ...subaWarehouse.coordinates, lat: subaWarehouse.coordinates.lat + 0.01 } };
const savedDestinations = [
  { ...store.destination, id: 'fixture-kennedy', name: 'Kennedy de prueba' },
  { ...scheduledDestination, id: 'fixture-cedritos', name: 'Cedritos de prueba' },
  { ...subaDestination, id: 'fixture-suba', name: 'Suba de prueba' },
];
const product = { ...fixtureProduct('RDI-CATALOGO', 500), name: 'Alimento variado RDI', price: 25_000, bodegaIds: [store.id] };
const pendingProduct = { ...fixtureProduct('RDI-CATALOGO-PENDIENTE', 3000), name: 'Alimento por confirmar RDI',
  price: 124_000, bodegaIds: [store.id], transport: undefined };
const variant = (name, weight, price, stock) => ({
  varianteId: `RDI-CATALOGO-${weight}`, sku: `RDI-CATALOGO-${weight}`, nombre: name, price,
  foto: `/uploads/catalog/prueba-rdi-${weight}.png`, bodegaIds: [store.id],
  stockByStore: { [store.id]: stock }, reservedStockByStore: {}, transport: { ...product.transport, weightGrams: weight },
});
const small = variant('500 g', 500, 25_000, 3);
const large = variant('1 kg', 1000, 41_000, 2);
product.presentaciones = [small, large];
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const app = await createThreeStoreCashFixture({ ownFleetOnly: true, catalogProducts: [product, pendingProduct] });
let browser;

try {
  await app.start(true);
  const drivers = await app.registerFleet(await app.login());
  const coverageFor = destination => app.request('/delivery/quote', { body: { destination, items: [], requestedMode: 'TURBO' } });
  const [kennedyCoverage, subaCoverage] = await Promise.all([coverageFor(store.destination), coverageFor(subaDestination)]);
  assert.ok(kennedyCoverage.availableModes.turbo && subaCoverage.availableModes.turbo);
  assert.notEqual(kennedyCoverage.estimatedMinutes, subaCoverage.estimatedMinutes);
  const kennedyMinutes = `${kennedyCoverage.estimatedMinutes} min`;
  const subaMinutes = `${subaCoverage.estimatedMinutes} min`;
  const renewDriverLocation = () => app.request('/driver/location', { token: drivers.get(store.id), body: {
    latitude: store.destination.coordinates.lat, longitude: store.destination.coordinates.lng, accuracy: 8, timestamp: Date.now(),
  } });
  browser = await (webkitExecutable ? webkit : chromium).launch({
    executablePath: webkitExecutable || process.env.BOLT_TEST_CHROME || undefined,
  });
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'es-CO',
    timezoneId: 'America/Bogota', serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== app.origin) return route.abort();
    if ([small.foto, large.foto].includes(url.pathname)) return route.fulfill({ contentType: 'image/png', body: pixel });
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(app.origin);
  await page.evaluate(addresses => {
    localStorage.setItem('bolt_pets_tour_completed', 'true');
    localStorage.setItem('bolt_pets_guest_addresses_v1', JSON.stringify({ version: 1, addresses, current: null }));
  }, savedDestinations);
  await page.reload();
  const search = page.getByRole('searchbox', {name: 'Buscar producto o marca'});
  const cart = page.getByRole('button', {name: /Ver carrito/});
  const drawer = page.getByRole('dialog', {name: 'Mi carrito'});
  const addressBookButton = page.getByRole('button', {name: /Mis direcciones/});
  const addressBook = page.getByRole('dialog', {name: 'Mis direcciones'});
  const selectAddress = async name => {
    await addressBookButton.click();
    await addressBook.getByRole('button', {name: `Usar ${name}`, exact: true}).click();
    await addressBook.getByRole('button', {name: 'Cerrar direcciones guardadas'}).click();
  };
  const deliveryBadge = page.locator('.turbo-header__delivery');
  await selectAddress('Suba de prueba');
  await deliveryBadge.getByText(subaMinutes, {exact: true}).waitFor();
  await selectAddress('Kennedy de prueba');
  await deliveryBadge.getByText(kennedyMinutes, {exact: true}).waitFor();
  // Only the second presentation is in this price range. Combining it
  // with the first presentation's weight must not match either option.
  await search.fill(product.name);
  await page.getByRole('article', {name: product.name}).waitFor();
  await page.getByRole('button', {name: 'Filtros', exact: true}).click();
  await page.getByRole('button', {name: '$40.000 – $80.000', exact: true}).click();
  const results = page.getByRole('button', {name: /^Ver [0-9]+ productos?$/});
  await results.waitFor();
  assert.equal((await results.innerText()).trim(), 'Ver 1 producto');
  const maximum = page.locator('input[placeholder="Sin límite"]:visible').last();
  await maximum.fill('0.5');
  assert.equal((await results.innerText()).trim(), 'Ver 0 productos');
  await maximum.fill('1');
  assert.equal((await results.innerText()).trim(), 'Ver 1 producto');
  await page.getByRole('button', {name: 'Limpiar todo', exact: true}).click();
  await results.click();
  console.log('PASS filtros de precio y peso por presentación en móvil');
  await search.fill(pendingProduct.name);
  const pendingCard = page.getByRole('article', {name: pendingProduct.name});
  await pendingCard.getByRole('button', {name: `Agregar ${pendingProduct.name}, 3 kg`, exact: true}).click();
  await pendingCard.getByRole('button', {name: 'Agregar una unidad de 3 kg', exact: true}).click();
  await pendingCard.getByText('2 unidades', {exact: true}).waitFor();
  await deliveryBadge.getByText('Turbo', {exact: true}).waitFor();
  await deliveryBadge.getByText(kennedyMinutes, {exact: true}).waitFor();
  assert.equal(await deliveryBadge.getByText('Aprox.', {exact: true}).count(), 0);
  await selectAddress('Cedritos de prueba');
  await deliveryBadge.getByText('Envío programado', {exact: true}).waitFor();
  assert.equal(await deliveryBadge.locator('.turbo-header__eta').count(), 0);
  await selectAddress('Kennedy de prueba');
  await deliveryBadge.getByText(kennedyMinutes, {exact: true}).waitFor();
  await addressBookButton.click();
  await addressBook.getByRole('button', {name: 'Editar Kennedy de prueba', exact: true}).click();
  await page.getByText('Cobertura Turbo Confirmada', {exact: true}).waitFor();
  await page.getByRole('button', {name: 'Guardar cambios', exact: true}).click();
  await deliveryBadge.getByText(kennedyMinutes, {exact: true}).waitFor();
  await cart.click();
  await drawer.getByRole('button', {name: 'Continuar con el pedido'}).click();
  await page.waitForURL('**/checkout');
  const confirmDelivery = page.getByRole('button', {name: 'Confirmar pedido', exact: true});
  await confirmDelivery.waitFor();
  assert.equal(await confirmDelivery.isEnabled(), false);
  assert.equal(await page.getByRole('button', {name: 'Solicitar pedido', exact: true}).count(), 0);
  await page.getByRole('button', {name: 'Volver al carrito'}).click();
  await drawer.getByRole('button', {name: 'Cerrar carrito'}).click();
  await pendingCard.getByRole('button', {name: 'Quitar una unidad de 3 kg', exact: true}).click();
  await pendingCard.getByRole('button', {name: 'Quitar 3 kg del carrito', exact: true}).click();
  await cart.waitFor({state: 'hidden'});
  await renewDriverLocation();
  await search.fill(product.name);

  const card = page.getByRole('article', {name: product.name});
  const select = option => card.getByText(option.nombre, {exact: true}).click();
  const add = option => card.getByRole('button', {name: `Agregar ${product.name}, ${option.nombre}`, exact: true});
  const plus = option => card.getByRole('button', {name: `Agregar una unidad de ${option.nombre}`, exact: true});
  const count = quantity => card.getByText(`${quantity} ${quantity === 1 ? 'unidad' : 'unidades'}`, {exact: true});

  const quoteUrl = app.origin + '/api/v1/delivery/quote';
  let quotedReview = false;
  const reviewQuote = async route => {
    const response = await route.fetch();
    const { items } = route.request().postDataJSON();
    if (!response.ok() || !items?.some(item => item.productId === product.id)) return route.fulfill({ response });
    const quote = await response.json();
    quotedReview = true;
    await route.fulfill({ response, json: { ...quote, reasonCode: 'TRANSPORT_DATA_PENDING', inventoryValidated: true,
      transportPlan: undefined, message: DELIVERY_DATA_UNAVAILABLE } });
  };
  await page.route(quoteUrl, reviewQuote);
  await select(small);
  await add(small).click({ trial: true });
  assert.equal(quotedReview, true);
  assert.equal(await card.getByText(DELIVERY_DATA_UNAVAILABLE, {exact: true}).count(), 0);
  await page.unroute(quoteUrl, reviewQuote);
  await card.getByText(/\$\s*25\.000/).waitFor();
  assert.equal(await card.getByRole('img', {name: `${product.name} · 500 g`}).getAttribute('src'), small.foto);
  await add(small).click();
  await count(1).waitFor();
  await page.getByRole('button', {name: /1 presentación Ver carrito/}).waitFor();
  await card.getByText('Disponible para Turbo', {exact: true}).waitFor();
  await plus(small).evaluate(button => {
    button.click();
    button.click();
  });
  await count(2).waitFor();
  await page.getByRole('button', {name: /1 presentación Ver carrito.*50\.000/}).waitFor();

  await select(large);
  await card.getByText(/\$\s*41\.000/).waitFor();
  assert.equal(await card.getByRole('img', {name: `${product.name} · 1 kg`}).getAttribute('src'), large.foto);
  await add(large).click();
  await count(1).waitFor();
  await page.getByRole('button', {name: /2 presentaciones Ver carrito/}).waitFor();
  await plus(large).click();
  await count(2).waitFor();
  await card.getByText(/Inventario insuficiente/i).waitFor();
  assert.equal(await plus(large).isDisabled(), true);

  await select(small);
  await count(2).waitFor();
  await card.getByRole('button', {name: 'Quitar una unidad de 500 g', exact: true}).click();
  await card.getByRole('button', {name: 'Quitar 500 g del carrito', exact: true}).click();
  await page.getByRole('button', {name: /1 presentación Ver carrito/}).waitFor();
  await add(small).click();
  await cart.getByText(/\$\s*107\.000/).waitFor();
  await cart.click();
  await drawer.getByText('3 unidades', {exact: true}).waitFor();
  await drawer.getByText(/Cantidad: 1/).waitFor();
  await drawer.getByText(/Cantidad: 2/).waitFor();
  // Keep the simulated driver's location fresh when the browser takes longer to verify the catalog.
  await renewDriverLocation();
  await drawer.getByRole('button', {name: 'Continuar con el pedido'}).click();
  await page.waitForURL('**/checkout');
  const cash = page.getByRole('radio', {name: 'Pagas en efectivo al recibir'});
  await cash.waitFor();
  assert.equal(await cash.isChecked(), true);
  await page.getByText('Subtotal:', {exact: true}).locator('..').getByText(/\$\s*107\.000/).waitFor();
  await page.getByLabel('Nombre completo', {exact: true}).fill('Cliente de revisión');
  await page.getByLabel('Teléfono móvil', {exact: true}).fill('3000000000');
  await page.getByLabel('Correo electrónico', {exact: true}).fill('catalogo@rdi.invalid');
  const posted = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/orders');
  await page.getByRole('button', {name: 'Confirmar pedido', exact: true}).click();
  const response = await posted;
  const order = await response.json();
  assert.ok(response.ok(), order.error || String(response.status()));
  assert.deepEqual(Object.fromEntries(order.items.map(item => [item.sku, item.quantity])), {[small.sku]: 1, [large.sku]: 2});
  assert.equal(order.payment.method, 'CASH_ON_DELIVERY');
  console.log(`PASS ${webkitExecutable ? 'WebKit' : 'Chromium'} móvil: formato anterior, tiempos Turbo por dirección, cobertura programada y checkout en efectivo`);
} finally {
  try { await browser?.close(); } finally { await app.dispose(); }
}
