import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

// Run after the production build. The real Admin bundle receives synthetic responses on an isolated origin.
const { chromium } = createRequire(import.meta.url)(process.env.BOLT_BROWSER_MODULE || 'playwright-core');
const origin = 'https://bolt-correo.invalid';
const browser = await chromium.launch({ executablePath: process.env.BOLT_TEST_CHROME || undefined });

try {
  for (const migrate of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const user = { id: randomUUID(), name: 'Coordinación de prueba' };
      const actor = { ...user, role: 'COORDINACION', storeIds: [], canConfirm: true, canAdjustInventory: true, canAdjustPrices: true };
      let signedIn = false, logins = 0, resends = 0, migrations = 0;
      const challenge = randomUUID();
      const mfa = stage => ({ mfa: { challenge, stage, ticketRequired: false, expiresAt: new Date(Date.now() + 300000).toISOString() } });
      await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        assert.equal(url.origin, origin);
        const path = url.pathname;
        if (path === '/admin/nuevo/') return route.fulfill({ path: 'dist/admin/nuevo/index.html' });
        if (/^\/(assets|icons)\/[\w.-]+$/.test(path)) return route.fulfill({ path: 'dist' + path });
        const json = (data, status = 200) => route.fulfill({ json: data, status });
        if (path.endsWith('/session-policy')) return json({ firstPartySessions: true });
        if (path.endsWith('/bolt-admin/session')) return json({ mode: 'demo', mfaRequired: true, profiles: [], stores: [],
          actor: signedIn ? actor : null, ...(signedIn && { mfaMethod: 'email' }) });
        if (path.endsWith('/auth/status')) return json({ isSetupRequired: false, setupState: 'closed' });
        if (path.endsWith('/auth/login')) { logins++; return json(mfa(migrate ? 'verify' : 'email'), 202); }
        if (path.endsWith('/auth/mfa/verify')) { migrations++; return json(mfa('email'), 202); }
        if (path.endsWith('/auth/mfa/email/resend')) {
          assert.deepEqual(req.postDataJSON(), { challenge }); resends++; return json(mfa('email'), 202);
        }
        if (path.endsWith('/auth/mfa/email/verify')) {
          assert.equal(req.postDataJSON().challenge, challenge);
          if (req.postDataJSON().code !== '072843') return json({ error: 'El código no es válido.' }, 401);
          signedIn = true; return json({ user });
        }
        if (path.endsWith('/auth/activity')) return route.fulfill({ status: 204 });
        if (path.endsWith('/bolt-admin/orders')) return json({ orders: [] });
        return route.fulfill({ status: 404 });
      });
      await page.goto(origin + '/admin/nuevo/?view=permissions');
      await page.getByLabel('Correo', { exact: true }).fill('fixture@example.invalid');
      assert.equal(logins, 0);
      await page.getByLabel('Contraseña', { exact: true }).fill(randomUUID());
      await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
      if (migrate) {
        await page.getByLabel('Código de tu autenticador').fill('073689');
        await page.getByRole('button', { name: 'Verificar código' }).click();
      }
      const input = page.getByLabel('Código del correo');
      await input.waitFor();
      assert.equal(migrations, migrate ? 1 : 0);
      assert.equal(await page.getByText(/respaldo|autenticador|código QR/i).count(), 0);
      assert.equal(resends, 0);
      await page.getByRole('button', { name: 'Reenviar código' }).click();
      await page.getByText('Código reenviado. Usa el del correo más reciente.').waitFor();
      await input.fill('123456');
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      await page.getByRole('alert').waitFor();
      assert.equal(signedIn, false);
      await input.fill('072843');
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).first().waitFor();
      assert.equal(await page.getByText(/Reemplazar códigos de respaldo/i).count(), 0);
      assert.equal(logins, 1); assert.equal(resends, 1); assert.equal(signedIn, true);
      console.log('OK: correo en 390 px, reenvío y verificación' + (migrate ? ' tras validar el autenticador.' : '.'));
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
