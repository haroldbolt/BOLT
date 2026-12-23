import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createThreeStoreCashFixture } from './threeStoreCashFixture.ts';

const require = createRequire(import.meta.url);
const { webkit, chromium, devices } = require(process.env.BOLT_BROWSER_MODULE || 'playwright-core');
const engine = process.env.BOLT_TEST_WEBKIT ? webkit : chromium;
const app = await createThreeStoreCashFixture({ ownFleetOnly: true });
let browser;
try {
  await app.start(true);
  browser = await engine.launch({ executablePath: process.env.BOLT_TEST_WEBKIT || process.env.BOLT_TEST_CHROME });
  for (const mode of ['blocked', 'full', 'tour-only', 'normal']) {
    const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'es-CO',
      timezoneId: 'America/Bogota', reducedMotion: 'reduce', serviceWorkers: 'block' });
    try {
      await context.route('**/*', route =>
        new URL(route.request().url()).origin === app.origin ? route.continue() : route.abort());
      await context.addInitScript(mode => {
        if (mode === 'blocked') {
          Object.defineProperty(window, 'localStorage', {
            configurable: true,
            get() { throw new DOMException('Almacenamiento bloqueado', 'SecurityError'); },
          });
        } else if (mode !== 'normal') {
          const write = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (this === window.localStorage && (mode === 'full' || key === 'bolt_pets_tour_completed'))
              throw new DOMException('Cuota llena', 'QuotaExceededError');
            return write.call(this, key, value);
          };
        }
      }, mode);
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on('pageerror', e => errors.push(e.name + ' ' + e.message));
      const close = page.getByRole('button', { name: 'Cerrar tour guiado' });
      const account = page.getByTitle('Mi cuenta y opciones', { exact: true });
      try {
        await page.goto(app.origin, { waitUntil: 'domcontentloaded' });
        await account.waitFor();
        if (mode !== 'blocked') {
          await close.click();
          await close.waitFor({ state: 'hidden' });
        }
        await account.click();
        await page.getByText('Ver tour de bienvenida', { exact: true }).click();
        await close.click();
        await close.waitFor({ state: 'hidden' });
        if (mode === 'normal') {
          assert.equal(await page.evaluate(() => localStorage.getItem('bolt_pets_tour_completed')), 'true');
          await page.reload();
          await account.waitFor();
          await page.waitForTimeout(900);
          assert.equal(await close.count(), 0);
        }
        assert.deepEqual(errors, []);
        console.log('PASS', mode);
      } catch (e) {
        console.error('FAIL', mode, errors, e.message.slice(0,220));
        process.exitCode = 1;
      }
    } finally { await context.close(); }
  }
  app.verifyNoEgress();
} finally {
  await browser?.close();
  await app.dispose();
}
