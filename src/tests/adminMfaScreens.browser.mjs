import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const { chromium } = createRequire(import.meta.url)(process.env.BOLT_BROWSER_MODULE || 'playwright-core');
const asset = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { BoltAdminApp } from './src/components/admin-next/BoltAdminApp';
      import { AdminAuthModal } from './src/components/operations/AdminAuthModal';
      createRoot(document.getElementById('root')).render(location.pathname === '/legacy'
        ? <AdminAuthModal isOpen onClose={() => {}} onAuthenticated={() => document.title = 'Acceso verificado'} />
        : <BoltAdminApp />);
    `,
    loader: 'tsx', resolveDir: process.cwd(),
  },
  outfile: 'app.js', write: false, bundle: true, jsx: 'automatic', loader: { '.css': 'empty' },
  define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
});
const origin = 'https://bolt-ui.invalid';
const browser = await chromium.launch({ executablePath: process.env.BOLT_TEST_CHROME || undefined });
try {
  for (const [entry, width] of [['/admin', 390], ['/legacy', 1100]]) {
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const ticket = randomUUID(), token = randomUUID(), seed = 'A'.repeat(32);
      const label = 'mfa-ui@example.invalid';
      const code = String(Math.floor(100000 + Math.random() * 900000));
      const backups = () => Array.from({ length: 4 }, () => randomBytes(16).toString('hex'));
      const originalCodes = backups(), replacements = backups(), recoveredCodes = backups();
      let verifyCalls = 0, renewalWrites = 0, stepUps = 0;
      let recoveryLogin = false;
      const user = { id: 'staff-test', name: 'Personal de prueba' };
      const actor = { ...user, role: 'COORDINACION', storeIds: [], canConfirm: true, canAdjustInventory: true, canAdjustPrices: true };
      const challenge = (id, stage = 'enroll', ticketRequired = true) => ({
        challenge: id, stage, expiresAt: new Date(Date.now() + 300000).toISOString(), ticketRequired,
      });
      await page.route('**/*', async route => {
        const req = route.request(), path = new URL(req.url()).pathname;
        assert.equal(new URL(req.url()).origin, origin);
        if (path === entry) return route.fulfill({ contentType: 'text/html', body: '<main id="root"></main><script src="/app.js"></script>' });
        if (path === '/app.js') return route.fulfill({ contentType: 'application/javascript', body: asset.outputFiles[0].text });
        if (path.endsWith('/bolt-admin/session')) return route.fulfill({ json: { mode: 'demo', mfaRequired: true,
          actor: req.headers().authorization === 'Bearer ' + token ? actor : null, profiles: [], stores: [] } });
        if (path.endsWith('/auth/status')) return route.fulfill({ json: { isSetupRequired: false, isAuthenticated: false, setupState: 'closed' } });
        if (path.endsWith('/bolt-admin/logout')) return route.fulfill({ json: { ok: true } });
        if (path.endsWith('/auth/login')) return route.fulfill({
          status: 202, json: { mfa: recoveryLogin ? challenge('second', 'verify', false) : challenge('first') },
        });
        if (path.endsWith('/auth/mfa/enroll')) {
          assert.equal(req.postDataJSON().ticket, recoveryLogin ? '' : ticket);
          return route.fulfill({ json: { secret: seed, otpauthUri: 'otpauth://totp/BOLT?secret=' + seed } });
        }
        if (path.endsWith('/auth/mfa/verify')) {
          verifyCalls++;
          const submitted = req.postDataJSON();
          if (submitted.challenge === 'second') {
            assert.equal(submitted.code, replacements[0]);
            return route.fulfill({ status: 202, json: { mfa: challenge('recover', 'enroll', false) } });
          }
          assert.equal(submitted.code, code);
          return route.fulfill({ json: { token, user, backupCodes: recoveryLogin ? recoveredCodes : originalCodes } });
        }
        if (path.endsWith('/auth/mfa/step-up')) {
          assert.equal(req.headers().authorization, 'Bearer ' + token);
          assert.equal(req.postDataJSON().code, code);
          stepUps++; return route.fulfill({ status: 204 });
        }
        if (path.endsWith('/auth/mfa/backup-codes')) {
          renewalWrites++;
          return stepUps === 0 ? route.fulfill({ status: 403, json: { code: 'MFA_RECENT_REQUIRED', error: 'Verifica tu identidad para continuar.' } })
            : route.fulfill({ json: { backupCodes: replacements } });
        }
        return route.fulfill({ status: 404, json: {} });
      });
      await page.goto(origin + entry + '?view=permissions');
      await page.locator('input[type=email]').fill(label);
      await page.locator('input[autocomplete=current-password]').fill(randomUUID());
      await page.getByRole('button', { name: entry === '/admin' ? 'Ingresar' : 'Iniciar Sesión' }).click();
      await page.getByLabel('Autorización de vinculación').fill(ticket);
      await page.getByRole('button', { name: 'Configurar autenticador' }).click();
      await page.locator('.ba-mfa-qr svg').waitFor();
      await page.getByText('Introducir la clave manualmente').click();
      assert.equal(await page.locator('.ba-mfa-secret').innerText(), seed);
      await page.getByLabel('Código de tu autenticador').fill(code);
      await page.getByRole('button', { name: 'Verificar código' }).click();
      await page.getByText(originalCodes[0]).waitFor();
      assert.equal(await page.locator('.ba-mfa-qr svg').count(), 0);
      assert.equal(verifyCalls, 1);
      const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
      for (const secret of [seed, ticket, ...originalCodes, token]) assert.ok(!stored.includes(secret));
      await page.getByRole('button', { name: 'Ya guardé mis códigos' }).click();
      if (entry === '/admin') {
        await page.getByRole('button', { name: 'Reemplazar códigos de respaldo' }).click();
        const generate = page.getByRole('button', { name: 'Generar nuevos códigos' });
        await generate.click();
        const dialog = page.getByRole('dialog');
        await dialog.getByLabel('Código de tu autenticador').fill(code);
        await dialog.getByRole('button', { name: 'Verificar identidad' }).click();
        await dialog.waitFor({ state: 'detached' });
        assert.equal(renewalWrites, 1, 'la acción sensible espera un segundo envío explícito');
        await generate.click();
        await page.getByText(replacements[0]).waitFor();
        assert.equal(renewalWrites, 2);
        assert.equal(await page.getByText(originalCodes[0]).count(), 0);
        await page.getByRole('button', { name: 'Ya guardé mis códigos' }).click();
        await page.getByRole('button', { name: 'Cerrar sesión' }).click();
        recoveryLogin = true;
        await page.locator('input[type=email]').fill(label);
        await page.locator('input[autocomplete=current-password]').fill(randomUUID());
        await page.getByRole('button', { name: 'Ingresar' }).click();
        await page.getByRole('button', { name: 'Usar un código de respaldo' }).click();
        await page.getByLabel('Código de respaldo').fill(replacements[0]);
        await page.getByRole('button', { name: 'Verificar código' }).click();
        await page.getByText(/Tu código de respaldo fue aceptado/).waitFor();
        assert.equal(await page.getByLabel('Autorización de vinculación').count(), 0);
        assert.equal(await page.getByRole('button', { name: 'Cerrar sesión' }).count(), 0);
        await page.getByRole('button', { name: 'Configurar autenticador' }).click();
        await page.getByLabel('Código de tu autenticador').fill(code);
        await page.getByRole('button', { name: 'Verificar código' }).click();
        await page.getByText(recoveredCodes[0]).waitFor();
        await page.getByRole('button', { name: 'Ya guardé mis códigos' }).click();
        await page.getByRole('button', { name: 'Cerrar sesión' }).waitFor();
      } else {
        await page.waitForFunction(() => document.title === 'Acceso verificado');
      }
      console.log('PASS', entry, width + 'px: reto, QR local, códigos de respaldo y acceso');
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
