import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const { chromium } = createRequire(import.meta.url)(process.env.BOLT_BROWSER_MODULE || 'playwright-core');
const origin = 'https://bolt-ui.invalid';
const bundle = await build({
  stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
    import { createRoot } from 'react-dom/client';
    import { SessionPolicyGate } from './src/components/common/SessionPolicyGate';
    import { BoltAdminApp } from './src/components/admin-next/BoltAdminApp';
    import { DriverPanel } from './src/components/dispatch/DriverPanel';
    import { DemoCustomerCheckout } from './src/components/customer/DemoCustomerCheckout';
    import { TrackingRecovery } from './src/components/customer/TrackingRecovery';
    const pages = {
      '/admin': <BoltAdminApp />, '/conductor': <DriverPanel />, '/recuperar-seguimiento': <TrackingRecovery />,
      '/demo/pedido-suba': <DemoCustomerCheckout onOrderSuccess={() => {}} />,
    };
    createRoot(document.getElementById('root')).render(<SessionPolicyGate>{pages[location.pathname]}</SessionPolicyGate>);
  ` },
  write: false, outfile: 'test.js', bundle: true, jsx: 'automatic', loader: { '.css': 'empty' },
  define: { 'import.meta.env': JSON.stringify({ VITE_BOLT_FIRST_PARTY_SESSIONS: '1', VITE_BOLT_API_ORIGIN: 'https://other.invalid' }),
    'process.env.NODE_ENV': '"production"' },
});
const browser = await chromium.launch({ executablePath: process.env.BOLT_TEST_CHROME || undefined });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const failures = [];
  page.on('pageerror', e => failures.push(String(e)));
  const actor = { id: 'fixture-staff', name: 'Coordinación ficticia', role: 'COORDINACION', storeIds: [],
    canConfirm: true, canAdjustInventory: true, canAdjustPrices: true };
  const profile = { driverId: 'driver-test', name: 'Conductor ficticio', status: 'OFF_DUTY', storeIds: [] };
  const order = { id: 'fixture-order', orderNumber: 'F-001', demoCustomerCheckout: true, fulfillmentStatus: 'CONFIRMADO',
    deliveryMode: 'TURBO', payment: { cashToCollect: 0 }, items: [], totals: { total: 0, shipping: 0 }, deliveryAddress: { address: 'Destino de prueba' } };
  let allowGuest = false, purchases = 0, recoveryId;
  const values = { staff: randomUUID(), guest: randomUUID(), driver: randomUUID() };
  const cookie = (name, remove = false) => '__Host-test_' + name + '=' + (remove ? '; Max-Age=0' : values[name]) + '; HttpOnly; Secure; SameSite=Lax; Path=/';
  await ctx.route('**/*', async route => {
    try {
      const req = route.request(), u = new URL(req.url()), path = u.pathname;
      assert.equal(u.origin, origin);
      if (req.resourceType() === 'document') return route.fulfill({ contentType: 'text/html', body:
        '<main id="root"></main><script src="/test.js"></script>' });
      if (path === '/test.js') return route.fulfill({ contentType: 'application/javascript', body: bundle.outputFiles[0].text });
      const json = (data, status = 200, headers = {}) => route.fulfill({ status, json: data, headers });
      const h = await req.allHeaders();
      const has = name => (h.cookie || '').split('; ').includes('__Host-test_' + name + '=' + values[name]);
      if (path.startsWith('/api/')) {
        assert.equal(h.authorization, undefined);
        assert.equal(h['x-order-token'], undefined);
        if (req.method() !== 'GET') assert.equal(h['x-bolt-csrf'], '1');
      }
      if (path.endsWith('/session-policy')) return json({ firstPartySessions: true });
      if (path.endsWith('/bolt-admin/session')) return json({ mode: 'demo', mfaRequired: false, actor: has('staff') ? actor : null,
        demoNavigation: { recovery: true }, profiles: [], stores: [] });
      if (path.endsWith('/auth/status')) return json({ isSetupRequired: false, setupState: 'closed', isAuthenticated: has('staff') });
      if (path === '/api/v1/auth/login') return json({ mfa: { challenge: 'test', stage: 'verify', ticketRequired: false,
        expiresAt: new Date(Date.now() + 300000).toISOString() } }, 202);
      if (path.endsWith('/mfa/verify')) return json({ user: actor }, 200, { 'set-cookie': cookie('staff') });
      if (path.endsWith('/bolt-admin/logout')) return json({ ok: true }, 200, { 'set-cookie': cookie('staff', true) });
      if (path.endsWith('/auth/activity')) return route.fulfill({ status: has('staff') ? 204 : 401 });
      if (path.endsWith('/driver/auth/login')) return json({ profile }, 200, { 'set-cookie': cookie('driver') });
      if (path.endsWith('/driver/auth/logout')) return json({}, 200, { 'set-cookie': cookie('driver', true) });
      if (path.includes('/driver/')) {
        if (!has('driver')) return json({ error: 'Inicia sesión' }, 401);
        if (path.endsWith('/profile')) return json(profile);
        if (path.endsWith('/assignments')) return json({ assignments: [] });
        return json({});
      }
      if (path.endsWith('/simulation')) return json({ enabled: false });
      if (path.endsWith('/checkout/attempt')) return route.fulfill({ status: 204, headers: allowGuest ? { 'set-cookie': cookie('guest') } : {} });
      if (path.endsWith('/guest/session')) return json({ ready: has('guest') }, has('guest') ? 200 : 428);
      if (path.endsWith('/customer-checkout')) {
        if (req.method() === 'GET') return json({ enabled: true, storeId: 'SUBA', storeName: 'Suba', address: 'Prueba',
          deliveryMode: 'TURBO', items: [], subtotalCOP: 0, cashToCollect: 0 });
        purchases++; assert.ok(has('guest')); return json({ order });
      }
      if (path.endsWith('/orders/' + order.id)) { assert.ok(has('guest')); assert.equal(h['x-bolt-actor'], undefined); return json(order); }
      if (path.endsWith('/tracking-recovery')) {
        const body = req.postDataJSON(); assert.ok(has('guest')); assert.equal(body.secret, undefined);
        recoveryId ??= body.id; assert.equal(body.id, recoveryId); return json({ id: body.id, status: 'PENDING' });
      }
      if (path.endsWith('/tracking-recovery/status')) {
        assert.deepEqual(req.postDataJSON(), { id: recoveryId }); assert.ok(has('guest'));
        return json({ id: recoveryId, status: 'APPROVED', orderId: order.id });
      }
      return route.fulfill({ status: 404 });
    } catch (failure) { failures.push(String(failure)); return route.abort(); }
  });

  await page.goto(origin + '/admin?view=permissions');
  const recovery = page.getByRole('link', { name: 'Recuperar acceso a Coordinación' });
  await recovery.waitFor();
  assert.equal(await recovery.getAttribute('href'), '/demo/recuperacion-coordinacion');
  await page.getByLabel('Correo').fill('personal@example.invalid');
  await page.getByLabel('Contraseña').fill(randomUUID());
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await page.getByLabel('Código de tu autenticador').fill('123456');
  await page.getByRole('button', { name: 'Verificar código' }).click();
  await page.getByRole('button', { name: 'Cerrar sesión' }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Cerrar sesión' }).waitFor();
  await page.getByRole('button', { name: 'Inicio', exact: true }).click();
  const tools = page.getByRole('link', { name: 'Herramientas de prueba' });
  await tools.waitFor();
  assert.equal(await tools.getAttribute('href'), '/__demo/herramientas');
  await page.goto(origin + '/conductor');
  await page.getByRole('heading', { name: 'Ingresar como conductor' }).waitFor();
  await page.getByLabel('Correo').fill('conductor@example.invalid');
  await page.getByLabel('Contraseña').fill(randomUUID());
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await page.getByRole('heading', { name: profile.name }).waitFor();
  await page.reload();
  await page.getByRole('heading', { name: profile.name }).waitFor();
  await page.goto(origin + '/demo/pedido-suba');
  await page.getByRole('button', { name: 'Confirmar pedido de prueba' }).click();
  await page.getByText(/Activa las cookies de BOLT/).waitFor();
  assert.equal(purchases, 0);
  allowGuest = true;
  await page.getByRole('button', { name: 'Confirmar pedido de prueba' }).click();
  await page.getByRole('heading', { name: '¡Pedido confirmado!' }).waitFor();
  await page.reload();
  await page.getByRole('heading', { name: '¡Pedido confirmado!' }).waitFor();
  assert.equal(purchases, 1);
  const cookies = await ctx.cookies();
  for (const [name, value] of Object.entries(values)) {
    assert.ok(cookies.some(c => c.name === '__Host-test_' + name && c.value === value && c.httpOnly && c.secure));
  }
  const storage = await page.evaluate(() => [document.cookie, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].join(' '));
  for (const value of Object.values(values)) assert.ok(!storage.includes(value));
  await page.goto(origin + '/admin?view=permissions');
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await page.getByRole('button', { name: 'Ingresar', exact: true }).waitFor();
  await page.goto(origin + '/conductor');
  await page.getByRole('heading', { name: profile.name }).waitFor();
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await page.getByRole('heading', { name: 'Ingresar como conductor' }).waitFor();
  await page.goto(origin + '/recuperar-seguimiento');
  await page.getByLabel('Número o identificador de compra').fill('F-001');
  await page.getByRole('button', { name: 'Solicitar recuperación asistida' }).click();
  await page.getByText(/Solicitud recibida/).waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Comprobar autorización' }).click();
  await page.waitForURL(origin + '/pedido/' + order.id);
  assert.deepEqual(failures, []);
  console.log('PASS R5 browser: MFA, driver, guest, reload, failed preflight, scoped logout and assisted recovery.');
} finally { await browser.close(); }
