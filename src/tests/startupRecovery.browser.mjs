import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createThreeStoreCashFixture } from './threeStoreCashFixture.ts';

// Local fixtures only. The browser cannot reach external services.
const { webkit, devices } = createRequire(import.meta.url)(process.env.BOLT_BROWSER_MODULE || 'playwright-core');
const app = await createThreeStoreCashFixture({ ownFleetOnly: true });
let browser;
let releaseCatalog;
try {
  await app.start(true);
  browser = await webkit.launch({ executablePath: process.env.BOLT_TEST_WEBKIT || undefined });
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'es-CO',
    timezoneId: 'America/Bogota', serviceWorkers: 'block', reducedMotion: 'reduce' });
  let phase = 'slow';
  let catalogRequests = 0;
  const catalogGate = new Promise(resolve => { releaseCatalog = resolve; });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== app.origin) return route.abort();
    if (url.pathname === '/api/v1/catalog') {
      catalogRequests++;
      if (phase === 'slow') await catalogGate;
      if (phase === 'failed') return route.fulfill({ status: 503, contentType: 'application/json',
        body: JSON.stringify({ error: 'Catálogo temporalmente no disponible en la prueba' }) });
    }
    return route.continue();
  });
  await context.addInitScript(() => localStorage.setItem('bolt_pets_tour_completed', 'true'));
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(app.origin, { waitUntil: 'domcontentloaded' });
  const loader = page.getByRole('status', { name: '', exact: true }).filter({ hasText: 'Cargando BOLT Cliente' });
  await loader.waitFor();
  await page.waitForFunction(() => document.querySelector('.bolt-loading__rail'));
  assert.equal(await page.locator('.bolt-loading__rail').evaluate(el =>
    getComputedStyle(el, '::after').animationName), 'none');
  phase = 'ready';
  releaseCatalog();
  const search = page.getByRole('searchbox', { name: 'Buscar producto o marca' });
  await search.waitFor();
  await loader.waitFor({ state: 'hidden' });
  assert.ok(catalogRequests > 0);
  console.log('PASS WebKit móvil: catálogo bloqueado conserva carga y respeta movimiento reducido; respuesta válida abre la tienda.');
  phase = 'failed';
  const before = catalogRequests;
  await page.reload({ waitUntil: 'domcontentloaded' });
  const retry = page.getByRole('button', { name: 'Reintentar carga del catálogo' });
  await retry.waitFor();
  assert.ok(catalogRequests > before);
  await loader.waitFor({ state: 'hidden' });
  phase = 'ready';
  await retry.click();
  await retry.waitFor({ state: 'hidden' });
  await search.waitFor();
  assert.deepEqual(errors, []);
  app.verifyNoEgress();
  console.log('PASS WebKit móvil: recarga con HTTP 503 permite reintentar y recuperar catálogo sin errores JavaScript.');
} finally {
  releaseCatalog?.();
  await browser?.close();
  await app.dispose();
}
