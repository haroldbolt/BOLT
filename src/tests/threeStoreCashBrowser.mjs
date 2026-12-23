import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createThreeStoreCashFixture, expectedTripMs, testStores, testSku } from './threeStoreCashFixture.ts';

const require = createRequire(import.meta.url);
const { chromium, devices } = require(process.env.BOLT_BROWSER_MODULE || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.BOLT_TEST_CHROME || undefined });
const captures = process.env.BOLT_TEST_SCREENSHOTS;
if (captures) await mkdir(captures, { recursive: true });
const sizes = { movil: { width: 390, height: 844 }, escritorio: { width: 1440, height: 900 } };

async function check(store, mode, profile) {
  const fixturePrice = mode === 'TURBO' ? 59_999 : 60_000;
  const expectedShipping = mode === 'TURBO' ? 10_000 : 0;
  const app = await createThreeStoreCashFixture({ ownFleetOnly: true, fixturePrice });
  let context, staffContext;
  let stage = 'inicio';
  try {
    await app.start(true);
    const token = await app.login();
    const drivers = await app.registerFleet(token);
    context = await browser.newContext({ ...(profile === 'movil' && devices['Pixel 7']), viewport: sizes[profile], locale: 'es-CO',
      timezoneId: 'America/Bogota', serviceWorkers: 'block' });
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === app.origin ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    stage = 'restaurar una dirección y un carrito de invitado';
    await page.goto(app.origin);
    const catalog = await app.request('/catalog');
    const product = catalog.find(row => row.id === testSku);
    const variantId = product?.presentaciones?.[0]?.varianteId;
    const trip = mode === 'TURBO' ? expectedTripMs(await app.request('/delivery/quote', { body: {
      destination: store.destination, requestedMode: mode, items: [{ productId: testSku, quantity: 1 }],
    } })) / 1000 : null;
    assert.ok(variantId, 'Debe existir la presentación de prueba en el catálogo publicado');
    await page.evaluate(({ destination, productId, variantId }) => {
      localStorage.setItem('bolt_pets_tour_completed', 'true');
      localStorage.setItem('bolt_pets_guest_addresses_v1', JSON.stringify({ version: 1, addresses: [], current: destination }));
      localStorage.setItem('bolt_pets_guest_cart_v1', JSON.stringify({ version: 1, items: [{ productId, variantId, quantity: 1 }] }));
    }, { destination: store.destination, productId: testSku, variantId });
    await page.reload();
    const mobileSubaTurbo = profile === 'movil' && store.id === 'HUB_SUBA' && mode === 'TURBO';
    if (mobileSubaTurbo) {
      const account = page.getByRole('button', { name: 'Mi cuenta y opciones' });
      await account.press('Enter');
      await page.getByRole('button', { name: /Historial de Pedidos/i }).waitFor();
      assert.equal(await page.getByText(/BOLT Admin|BOLT Conductor|Administrador de Catálogo/i).count(), 0);
      await account.press('Enter');
    }
    const capture = async name => {
      if (captures) await page.screenshot({animations:'disabled',path:path.join(captures,[store.id,mode,profile,name+'.png'].join('-'))});
    };
    const search = page.getByRole('searchbox', { name:'Buscar producto o marca' });
    await search.fill(product.name);
    await page.getByText(product.name,{exact:true}).first().waitFor();
    await capture('catalogo');
    await search.fill('');
    const cart = page.getByRole('button', { name: /Ver carrito/ });
    if (profile === 'movil') await cart.tap();
    else await cart.press('Enter');
    await page.getByRole('dialog', { name: 'Mi carrito' }).waitFor();
    const proceed = page.getByRole('button', { name: 'Continuar con el pedido' });
    await proceed.waitFor();
    await capture('carrito');
    await proceed.click();
    await page.waitForURL('**/checkout');
    await page.getByRole('heading', { name: 'Revisa tu pedido' }).waitFor();
    if (mobileSubaTurbo) {
      await page.reload();
      await page.getByRole('region', { name: 'Mapa de entrega' }).waitFor();
    }
    stage = 'elegir modalidad';
    if (mode === 'PROGRAMADO') {
      await page.getByText('📅 Envío Programado', { exact: true }).click();
      await page.getByRole('button', { name: 'Mañana', exact: true }).click();
      // The UI shows official server windows as "name (hh:mm – hh:mm)".
      await page.locator('span').filter({ hasText: /^[^()]+\([^()]*\d[^()]*\)$/ }).and(
        page.locator('div.cursor-pointer span.font-extrabold')
      ).first().click();
    } else {
      await page.getByText('⚡ Entrega Turbo', { exact: true }).click();
    }
    stage = 'identidad y efectivo';
    await page.getByLabel('Nombre completo', { exact: true }).fill('Cliente de revisión');
    await page.getByLabel('Teléfono móvil', { exact: true }).fill('3000000000');
    await page.getByLabel('Correo electrónico', { exact: true }).fill('checkout@rdi.invalid');
    if (mobileSubaTurbo) {
      await page.getByRole('button', { name: 'Cambiar en mapa' }).click();
      await page.getByRole('dialog', { name: 'Mis direcciones' }).waitFor();
      await page.getByRole('button', { name: 'Cerrar direcciones guardadas' }).click();
      assert.equal(await page.getByLabel('Nombre completo', { exact: true }).inputValue(), 'Cliente de revisión');
    }
    assert.equal(await page.locator('input[name="paymentMethod"]').count(), 1);
    assert.equal(await page.getByRole('radio', { name: 'Pagas en efectivo al recibir' }).isChecked(), true);
    assert.equal(await page.getByRole('radio', { name: 'Pagas en efectivo al recibir' }).isEnabled(), true);
    await page.getByText('Próximamente podrás pagar en línea con Wompi.', { exact: true }).waitFor();
    const deliveryDetails = 'Torre ficticia B, apto 402';
    if (store.id === 'HUB_SUBA') {
      await page.getByPlaceholder('Detalles (Apto, Torre, Conjunto)').fill(deliveryDetails);
      await page.getByRole('button', { name: 'Llamar al llegar' }).click();
    }
    const zeroTip = page.getByRole('button', { name: '$0', exact: true });
    await zeroTip.scrollIntoViewIfNeeded();
    if (fixturePrice < 60_000) {
      await page.getByText('99%',{exact:true}).waitFor();
    }
    // Capture the settled choice and compare exactly what the customer sees to the order.
    await zeroTip.evaluate(async button => {
      await Promise.all(button.parentElement.getAnimations({ subtree: true }).map(animation => animation.finished));
    });
    const summary = page.getByText('Total final:', { exact: true }).locator('..');
    const displayedTotal = Number((await summary.innerText()).replace(/[^0-9]/g, ''));
    assert.equal(displayedTotal,fixturePrice+expectedShipping);

    if (captures) await page.screenshot({ animations: 'disabled', path: path.join(captures, [store.id, mode, profile, 'checkout.png'].join('-')) });
    stage = 'abrir Admin antes de la compra';
    staffContext = await browser.newContext({ viewport: sizes[profile], locale: 'es-CO', serviceWorkers: 'block' });
    await staffContext.route('**/*', route =>
      new URL(route.request().url()).origin === app.origin ? route.continue() : route.abort());
    const admin = await staffContext.newPage();
    const view = mode === 'PROGRAMADO' ? 'scheduled' : 'turbo';
    const adminEvents = admin.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/bolt-admin/orders/events');
    await admin.goto(app.origin + '/admin/nuevo/?view=' + view + '&sede=' + store.id);
    await admin.locator('input[type=email]').fill(app.adminCredentials.email);
    await admin.locator('input[type=password]').fill(app.adminCredentials.password);
    await admin.getByRole('button', { name: 'Ingresar', exact: true }).click();
    assert.equal((await adminEvents).status(), 200);
    stage = 'confirmar y abrir el seguimiento';
    const submit = page.getByRole('button', { name: 'Confirmar pedido', exact: true });
    let firstOrder;
    if (mobileSubaTurbo) {
      stage = 'doble envío y conexión interrumpida después de crear el pedido';
      let writes = 0;
      await page.route('**/api/v1/orders', async route => {
        if (route.request().method() !== 'POST' || ++writes !== 1) return route.continue();
        const sent = await route.fetch();
        firstOrder = await sent.json();
        await route.abort('connectionclosed');
      });
      await submit.evaluate(button => {
        button.form.requestSubmit(button);
        button.form.requestSubmit(button);
      });
      await page.getByRole('alert').getByText(/No pudimos recibir la confirmación/).waitFor();
      assert.equal(writes, 1);
      assert.ok(firstOrder?.id);
    }
    const posted = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/orders', { timeout: 18000 });
    const [response] = await Promise.all([posted, submit.click()]);
    const order = await response.json();
    assert.ok(response.ok(), String(order.code || order.error || response.status()));
    if (firstOrder) assert.equal(order.id, firstOrder.id);
    assert.equal(order.storeId, store.id);
    assert.equal(order.deliveryMode, mode);
    assert.equal(order.payment.method, 'CASH_ON_DELIVERY');
    assert.equal(order.payment.status, 'PENDIENTE');
    assert.equal(order.payment.cashToCollect, displayedTotal);
    assert.equal(order.totals.shipping,expectedShipping);
    assert.equal(order.totals.subtotal,fixturePrice);
    assert.equal(order.totals.total, displayedTotal);
    if (mode === 'PROGRAMADO') assert.ok(order.scheduledWindow?.date && order.scheduledWindow?.slotId);
    const row = admin.getByRole('button', { name: 'Ver pedido ' + order.purchaseCode, exact: true });
    await row.waitFor({ timeout: 4000 });
    await page.waitForURL('**/pedido/' + order.id);
    await page.getByRole('region', { name: 'Avance del pedido' }).waitFor();
    assert.equal(await admin.getByRole('combobox', { name: 'Sede activa' }).inputValue(), store.id);
    await row.click();
    await admin.getByRole('heading', { name: order.purchaseCode, exact: true }).waitFor();
    if (store.id === 'HUB_SUBA') {
      stage = 'instrucciones del cliente en la sede';
      assert.equal(order.deliveryAddress.details, deliveryDetails);
      assert.equal(order.deliveryAddress.porteriaPolicy, 'LLAMAR_AL_LLEGAR');
      const destination = admin.getByRole('region', { name: 'Detalle del pedido' });
      assert.ok((await destination.innerText()).includes(deliveryDetails), 'Falta el complemento del destino en Admin');
    }
    if (profile === 'movil' && store.id === 'HUB_SUBA' && mode === 'TURBO') {
      stage = 'desglose del envío en seguimiento y filtros de la sede';
      const summaryRegion = page.getByRole('region', { name: 'Detalles del pedido' });
      const shipping = summaryRegion.getByText('Envío', { exact: true }).locator('..');
      assert.ok(order.totals.shipping > 0 && order.totals.discount === 0);
      assert.equal(Number((await shipping.innerText()).replace(/[^0-9]/g, '')), order.totals.shipping);
      const selected = admin.getByRole('region', { name: 'Detalle del pedido' });
      const search = admin.getByPlaceholder('Buscar por pedido o producto');
      const filter = admin.getByRole('combobox', { name: 'Estado del pedido' });
      for (const byText of [true, false]) {
        if (byText) await search.fill('FICTICIO-SIN-COINCIDENCIAS');
        else await filter.selectOption('CANCELADO');
        await admin.getByText('Sin pedidos en esta vista').waitFor();
        assert.equal(await selected.count(), 0);
        if (byText) await search.fill('');
        else await filter.selectOption('all');
        await row.click();
        await selected.waitFor();
      }
    }
    const clock = page.locator('time[aria-label="Tiempo estimado restante"]');
    assert.equal(await clock.count(), 0);
    stage = 'reserva automática y preparación en la sede';
    assert.equal(order.fulfillmentStatus, mode === 'PROGRAMADO' ? 'CONFIRMADO' : 'EN_ALISTAMIENTO');
    const detail = admin.getByRole('region', { name: 'Detalle del pedido' });
    const adminClock = detail.locator('time[aria-label="Tiempo estimado restante"]');
    assert.equal(await detail.getByRole('button', { name: /^(Iniciar preparación|Confirmar entrega)$/ }).count(), 0);
    await page.getByRole('button', { name: 'Cancelar pedido' }).waitFor();
    assert.equal(await clock.count(), 0);
    if (mode === 'TURBO') {
      await page.getByRole('heading', { name: 'Tu pedido está en preparación' }).waitFor({ timeout: 5000 });
      if (captures) await page.screenshot({ animations: 'disabled', path: path.join(captures, [store.id, mode, profile, 'preparando.png'].join('-')) });
      await detail.getByRole('button', { name: 'Marcar preparado para recoger' }).click();
      await page.getByRole('heading', { name: 'Tu pedido está preparado para recoger' }).waitFor({ timeout: 7500 });
      assert.equal(await page.getByRole('button', { name: 'Cancelar pedido' }).count(), 0);
      assert.equal(await clock.count(), 0);
      assert.equal(await adminClock.count(), 0);
      if (captures) await page.screenshot({ animations: 'disabled', path: path.join(captures, [store.id, mode, profile, 'listo.png'].join('-')) });
      stage = 'asignación y recogida física del conductor ficticio';
      const fleet = await app.request('/admin/dispatch', { token });
      const dispatchId = fleet.orders.find(item => item.id === order.id)?.dispatches[0]?.id;
      assert.ok(dispatchId);
      await app.request('/admin/dispatch/' + dispatchId + '/search', { token, body: {} });
      const driver = drivers.get(store.id);
      const { assignments } = await app.request('/driver/assignments', { token: driver });
      const assignment = assignments.find(item => item.assignmentId === dispatchId);
      assert.ok(assignment?.offer);
      const action = (step, body = {}) => app.request('/driver/assignments/' + dispatchId + '/' + step, { token: driver, body });
      await action('accept', { offerId: assignment.offer.id });
      await action('arrived-hub');
      await page.getByRole('heading', { name: 'Ya tienes repartidor' }).waitFor({ timeout: 7500 });
      assert.equal(await clock.count(), 0);
      assert.equal(await adminClock.count(), 0);
      await action('pickup', { sellablePackages: assignment.sellablePackages });
      await page.getByRole('heading', { name: 'Tu pedido está en camino' }).waitFor({ timeout: 7500 });
      await clock.waitFor();
      await adminClock.waitFor();
      const pickedUpAt = await detail.getByText('Recogida física (Bogotá)', { exact: false }).locator('time').getAttribute('datetime');
      const customerPickup = await page.getByRole('region', { name: 'Avance del pedido' }).getByText('En camino', { exact: true }).locator('..').locator('time').getAttribute('datetime');
      assert.equal(pickedUpAt, customerPickup);
      const seconds = async timer => Number((await timer.getAttribute('datetime')).match(/^PT(\d+)S$/)[1]);
      const first = await seconds(clock);
      assert.ok(first > trip - 60 && first <= trip);
      assert.ok(Math.abs(await seconds(adminClock) - first) <= 2);
      await page.waitForFunction(initial => {
        const t = document.querySelector('time[aria-label="Tiempo estimado restante"]');
        return t && Number(t.dateTime.slice(2, -1)) < initial;
      }, first);
      const beforeReload = await seconds(clock);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await clock.waitFor();
      assert.ok(await seconds(clock) <= beforeReload);
    } else {
      await page.getByRole('heading', { name: 'Tu entrega está programada' }).waitFor();
      await page.getByText('Entrega programada', { exact: true }).waitFor();
      await detail.getByText('Alistamiento previsto', { exact: true }).waitFor();
      assert.equal(await detail.getByRole('button', { name: 'Marcar preparado para recoger' }).count(), 0);
      assert.equal(await clock.count(), 0);
    }
    if (captures) await admin.screenshot({ animations: 'disabled', path: path.join(captures, [store.id, mode, profile, 'admin.png'].join('-')) });
    app.verifyNoEgress();
    console.log('PASS navegador', profile, store.id, mode, 'efectivo pendiente COP', order.payment.cashToCollect);
  } catch (error) {
    throw new Error([profile, store.id, mode, stage].join(' · '), { cause: error });
  } finally {
    try { await Promise.all([context?.close(), staffContext?.close()]); } finally { await app.dispose(); }
  }
}

try {
  for (const profile of Object.keys(sizes)) {
    for (const store of testStores) {
      for (const mode of ['TURBO', 'PROGRAMADO']) await check(store, mode, profile);
    }
  }
} finally { await browser.close(); }
