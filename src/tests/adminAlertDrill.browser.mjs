// Exercise the built Admin UI with synthetic responses. Every request is intercepted.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)(process.env.BOLT_BROWSER_MODULE || 'playwright-core');
const origin = 'https://r6-admin.invalid';
const admin = origin + '/admin/nuevo/';
const asOf = '2026-01-01T01:30:00Z';
const steps = { baseline: true, outageReceived: true, retryDeduplicated: true, recoveryReceived: true, securityReceived: true };
const fixtureReport = {
  service: { asOf, alerts: { configured: false, failed: 0 }, recentMinutes: [] },
  operations: { orders: { total: 0, awaitingConfirmation: 0, partiallyDelivered: 0 },
    cash: { verifiedCollectedCOP: null, unverifiedDeliveredShipments: 0 }, dispatches: { delivered: 0, total: 0 },
    tests: { orders: 0, deliveredOrders: 0 } },
};

const browser = await chromium.launch({ executablePath: process.env.BOLT_TEST_CHROME || undefined });
try {
  for (const width of [390, 1280]) {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    let role = 'COORDINACION', mode = 'demo', enabled = true, status = 429, calls = 0;
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await ctx.route('**/*', async route => {
      try {
        const request = route.request();
        const url = new URL(request.url());
        assert.equal(url.origin, origin);
        const pathname = url.pathname;
        if (pathname === '/admin/nuevo/') return route.fulfill({ path: 'dist/admin/nuevo/index.html' });
        if (/^\/(assets|icons)\/[\w.-]+$/.test(pathname) || pathname === '/manifest.json') {
          return route.fulfill({ path: 'dist' + pathname });
        }
        const json = (data, code = 200) => route.fulfill({ status: code, json: data });
        if (pathname.endsWith('/session-policy')) return json({ firstPartySessions: true });
        if (pathname.endsWith('/bolt-admin/session')) return json({ mode, mfaRequired: true, profiles: [], stores: [],
          actor: role ? { id: 'fixture', name: 'Personal de ensayo', role, storeIds: [], canAdjustPrices: role === 'COORDINACION' } : null });
        if (pathname.endsWith('/auth/activity')) return route.fulfill({ status: 204 });
        if (pathname.endsWith('/auth/status')) return json({ isSetupRequired: false, setupState: 'closed' });
        if (pathname.endsWith('/bolt-admin/logout')) { role = null; return route.fulfill({ status: 204 }); }
        if (pathname.endsWith('/admin/observability')) return json({ ...fixtureReport, demoDrillAvailable: enabled });
        if (pathname.endsWith('/admin/observability/drill')) {
          assert.equal(role, 'COORDINACION'); assert.equal(mode, 'demo'); assert.equal(enabled, true);
          assert.equal(request.method(), 'POST');
          assert.equal(await request.headerValue('x-bolt-csrf'), '1');
          assert.equal(await request.headerValue('authorization'), null);
          assert.equal(request.postData(), null);
          calls++;
          return status === 200 ? json({ checkedAt: asOf, passed: true, steps }) : json({ error: 'Fallo simulado' }, status);
        }
        return route.fulfill({ status: 404 });
      } catch (error) {
        errors.push(String(error));
        return route.abort();
      }
    });
    await page.goto(admin);
    const run = page.getByRole('button', { name: 'Probar alertas' });
    const consult = page.getByRole('button', { name: 'Consultar', exact: true });
    await consult.waitFor();
    assert.equal(await run.count(), 0);
    await consult.click();
    await run.click();
    await page.getByText(/Espera un momento/).waitFor();
    assert.equal(calls, 1);
    status = 200;
    await run.click();
    await page.getByText('Ensayo completado', { exact: true }).waitFor();
    const block = page.getByRole('region', { name: 'Ensayo de alertas' });
    assert.equal(await block.getByText('Verificado', { exact: true }).count(), 5);
    assert.match(await block.innerText(), /31.*dic.*2025/);
    const rect = await block.boundingBox();
    assert.ok(rect && rect.x >= -1 && rect.x + rect.width <= width + 1);
    if (process.env.BOLT_TEST_SCREENSHOTS) {
      await mkdir(process.env.BOLT_TEST_SCREENSHOTS, { recursive: true });
      await block.screenshot({ path: path.join(process.env.BOLT_TEST_SCREENSHOTS, 'r6-ensayo-' + width + '.png') });
    }
    await page.getByRole('button', { name: 'Permisos', exact: true }).click();
    await page.getByRole('button', { name: 'Cerrar sesión' }).click();
    await page.getByRole('button', { name: 'Ingresar', exact: true }).waitFor();
    assert.equal(await block.count(), 0);
    role = 'SEDE';
    await page.reload();
    await page.getByText('Operación de la sede', { exact: true }).waitFor();
    assert.equal(await consult.count(), 0);
    role = 'COORDINACION'; enabled = false;
    await page.reload(); await consult.click();
    await page.getByText('Alertas externas', { exact: true }).waitFor();
    assert.equal(await run.count(), 0);
    mode = 'live'; enabled = true;
    await page.reload(); await consult.click();
    await page.getByText('Alertas externas', { exact: true }).waitFor();
    assert.equal(await run.count(), 0);
    assert.equal(calls, 2);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log('PASS R6 Admin: móvil y escritorio, resultado, reintento, cierre de sesión y alcance de Coordinación en demo.');
} finally { await browser.close(); }
