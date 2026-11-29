import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { AdminBootstrap } from '../lib/adminBootstrap';
import { adminBootstrapFixture } from './adminBootstrapFixture.mjs';
import { FulfillmentStorage } from '../lib/fulfillmentStorage';
import { newDispatchState } from '../types/dispatch';

const firstParty = process.env.BOLT_TEST_FIRST_PARTY === '1';

// Run in its own node:test process. Only disposable staff, catalog and fulfillment files are writable.
test('MFA de personal: ingreso real, sedes y actualización de precios con verificación reciente', async t => {
  const source = process.cwd();
  const volume = fs.mkdtempSync(path.join(os.tmpdir(), 'bolt-r4-http-'));
  const catalogData = path.join(volume, 'src/data');
  const fulfillmentDir = path.join(volume, 'fulfillment');
  t.after(() => { process.chdir(source); fs.rmSync(volume, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(catalogData, 'catalogo-local'), { recursive: true });
  for (const file of ['bodegas.json', 'productos.json']) fs.writeFileSync(path.join(catalogData, 'catalogo-local', file), '[]');
  fs.symlinkSync(path.join(source, 'src/data/geography'), path.join(catalogData, 'geography'), 'dir');
  const fulfillment = new FulfillmentStorage(fulfillmentDir);
  fulfillment.commit({ orders: [], drivers: [], audit: [], telemetry: {}, dispatch: newDispatchState() });
  const staff = { email: 'coordinacion-r4@example.invalid', password: randomUUID() };
  const stores = ['HUB_ALAMOS', 'HUB_KENNEDY', 'HUB_SUBA'];
  const bootstrap = adminBootstrapFixture(volume, staff.email);
  t.after(bootstrap.dispose);
  const env = {
    PATH: process.env.PATH, ...bootstrap.env, BOLT_ADMIN_MFA_REQUIRED: '1', BOLT_DEMO_R6_DRILL:'1',
    ...(firstParty && { BOLT_FIRST_PARTY_SESSIONS:'1', BOLT_SESSION_ENV:'trial' }),
    BOLT_ADMIN_MFA_KEY: randomBytes(32).toString('base64'),
    BOLT_DATA_DIR: fulfillmentDir, BOLT_BIND_LOOPBACK_ONLY: '1', PORT: '0', NODE_ENV: 'production',
  };
  process.chdir(volume);
  const { AdminAuthService } = await import('../lib/adminAuthService');
  const authFile = path.join(catalogData, 'persisted-admin-auth.json');
  const initial = new AdminAuthService(authFile, { mode: 'managed', env, offlineBootstrap: true });
  const setup = initial.setupMasterAdmin({ ...staff, name: 'Coordinación de prueba' });
  assert.equal(setup.success, true, setup.error);
  const coordTicket = initial.issueMfaEnrollment(staff.email);
  const operators = stores.map(storeId => {
    const credentials = { email: storeId.toLowerCase() + '@example.invalid', password: randomUUID() };
    initial.createStoreOperator(credentials.email, 'Operación de prueba', credentials.password, storeId);
    return { storeId, credentials, ticket: initial.issueMfaEnrollment(credentials.email) };
  });

  // Do not inherit installed integration settings. No real origin, provider or payment service.
  for (const key of Object.keys(process.env)) if (/^(BOLT_|SHOPIFY_|RAILWAY_)/.test(key)) delete process.env[key];
  const saved = JSON.parse(fs.readFileSync(authFile, 'utf8'));
  const receipt = AdminBootstrap.fromEnvironment(env, authFile).closedReceipt(saved.bootstrap, staff.email);
  const runtimeEnv: NodeJS.ProcessEnv = { ...env, BOLT_ADMIN_CLOSED_RECEIPT: receipt };
  delete runtimeEnv.BOLT_ADMIN_CONTROL_DIR;
  delete runtimeEnv.BOLT_ADMIN_SETUP_TOKEN;
  Object.assign(process.env, runtimeEnv);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { startServer } = await import('../../server');
  const server = await startServer();
  if (!server.listening) await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  async function request(url: string, method = 'GET', body?: object, token?: string, extraHeaders?: Record<string,string>) {
    const response = await fetch(origin + '/api/v1' + url, {
      method, headers: { 'Content-Type': 'application/json', ...(firstParty && { Origin:origin, 'X-Bolt-CSRF':'1' }),
        ...(token && (firstParty ? { Cookie:token } : { Authorization:'Bearer ' + token })), ...extraHeaders },
      ...(body && { body: JSON.stringify(body) }),
    });
    const value = await response.text();
    return { status: response.status, data: value ? JSON.parse(value) : undefined, cookie:response.headers.get('set-cookie') };
  }
  async function enroll(credentials: typeof staff, ticket: string) {
    const login = await request('/auth/login', 'POST', credentials);
    assert.equal(login.status, 202);
    assert.equal(login.data.token, undefined);
    assert.equal(login.cookie, null);
    const challenge = login.data.mfa.challenge;
    const enrollment = await request('/auth/mfa/enroll', 'POST', { challenge, ticket });
    assert.equal(enrollment.status, 200);
    const generator = createOTP(base32.decode(enrollment.data.secret));
    const code = () => generator.hotp(Math.floor(now / 30000));
    const proof = await request('/auth/mfa/verify', 'POST', { challenge, code: await code() });
    assert.equal(proof.status, 200);
    assert.ok(proof.data.backupCodes.length > 0);
    if (firstParty) {
      assert.equal(proof.data.token, undefined);
      assert.match(proof.cookie!, /^__Host-bolt_staff_trial=/);
      for (const flag of ['HttpOnly', 'Secure', 'Path=/', 'SameSite=Lax', 'Max-Age=28800']) assert.ok(proof.cookie!.includes(flag));
      assert.doesNotMatch(proof.cookie!, /;\s*Domain=/i);
    } else assert.equal(typeof proof.data.token, 'string');
    return { token: firstParty ? proof.cookie!.split(';')[0] : proof.data.token as string, code };
  }

  const anonymous = await request('/bolt-admin/session');
  assert.equal(anonymous.data.mfaRequired, true);
  assert.equal(anonymous.data.actor, null);
  assert.equal((await request('/auth/status')).data.setupState, 'closed');
  const coord = await enroll(staff, coordTicket);
  // An environment flag on a managed installation cannot enable the demo exercise.
  const observability = await request('/admin/observability', 'GET', undefined, coord.token);
  assert.equal(observability.status, 200);
  assert.equal(observability.data.demoDrillAvailable, undefined);
  assert.equal((await request('/admin/observability/drill', 'POST', {}, coord.token)).status, 404);
  const operatorSessions = [];
  for (const { storeId, credentials, ticket } of operators) {
    const ops = await enroll(credentials, ticket);
    operatorSessions.push(ops);
    const session = await request('/bolt-admin/session', 'GET', undefined, ops.token);
    assert.deepEqual(session.data.actor.storeIds, [storeId]);
    for (const site of stores) {
      const status = (await request('/bolt-admin/orders?storeId=' + site, 'GET', undefined, ops.token)).status;
      assert.equal(status, site === storeId ? 200 : 403);
    }
  }
  const [ops] = operatorSessions;

  const sku = 'R4-' + randomUUID();
  const created = await request('/admin/catalog/products', 'POST', {
    sku, name: 'Producto de prueba R4', category: 'Accesorios', brand: 'Fixture', species: 'Perro',
    price: 12000, presentation: '1 unidad', stockByStore: { HUB_ALAMOS: 2 },
  }, coord.token);
  assert.equal(created.status, 201);
  const prices = async () => (await request('/bolt-admin/prices?query=' + sku, 'GET', undefined, coord.token)).data.items;
  const [item] = await prices();
  assert.ok(item);
  const price = { productId: item.productId, variantId: item.variantId, expectedRevision: item.revision,
    regularPriceCOP: 12000, promoPriceCOP: 10000, reason: 'Descuento de prueba local' };

  now += 6 * 60000;
  const stale = await request('/bolt-admin/prices', 'PUT', price, coord.token);
  assert.equal(stale.status, 403);
  assert.equal(stale.data.code, 'MFA_RECENT_REQUIRED');
  for (const [method, route] of [
    ['PATCH', '/admin/catalog/products/' + item.productId + '/pricing-stock'],
    ['PUT', '/admin/catalog/products/' + item.productId],
    ['POST', '/admin/catalog/batches/fixture/apply'],
    ['POST', '/admin/catalog/batches/fixture/reverse'],
    ['POST', '/admin/store-operators'],
    ['POST', '/auth/mfa/backup-codes'],
  ]) {
    const legacy = await request(route, method, {}, coord.token);
    assert.equal(legacy.status, 403);
    assert.equal(legacy.data.code, 'MFA_RECENT_REQUIRED');
  }
  const unchanged = await prices();
  assert.equal(unchanged[0].price, 12000);
  assert.equal((await request('/auth/mfa/step-up', 'POST', { code: await coord.code() }, coord.token)).status, 204);
  assert.equal((await request('/bolt-admin/prices', 'PUT', price, coord.token)).status, 200);
  assert.equal((await prices())[0].price, 10000);
  assert.equal((await request('/auth/mfa/step-up', 'POST', { code: await ops.code() }, ops.token)).status, 204);
  assert.equal((await request('/bolt-admin/prices', 'PUT', price, ops.token)).status, 403);
  if (firstParty) {
    assert.equal((await request('/orders', 'GET', undefined, coord.token)).status, 401);
    assert.equal((await request('/orders', 'GET', undefined, coord.token, { 'X-Bolt-Actor':'staff' })).status, 200);
    assert.equal((await request('/auth/me', 'GET', undefined, undefined, { Authorization:'Bearer ' + coord.token.split('=')[1] })).status, 401);
    assert.equal((await request('/auth/me', 'GET', undefined, coord.token + '; ' + coord.token)).status, 401);
    assert.equal((await request('/auth/me', 'GET', undefined, coord.token.replace('_staff_', '_driver_'))).status, 401);
    assert.equal((await request('/auth/activity', 'POST', {}, coord.token, { Origin:'https://other.invalid' })).status, 403);
    assert.equal((await request('/auth/activity', 'POST', {}, coord.token, { 'X-Bolt-CSRF':'' })).status, 403);
    now += 19 * 60_000;
    assert.equal((await request('/auth/activity', 'POST', {}, coord.token)).status, 204);
    assert.ok((await request('/bolt-admin/session', 'GET', undefined, ops.token)).data.actor);
    now += 60_000;
    assert.equal((await request('/bolt-admin/session', 'GET', undefined, ops.token)).data.actor, null);
    assert.ok((await request('/bolt-admin/session', 'GET', undefined, coord.token)).data.actor);
    const logout = await request('/auth/logout', 'POST', {}, coord.token);
    assert.match(logout.cookie!, /^__Host-bolt_staff_trial=;/);
    assert.equal((await request('/bolt-admin/session', 'GET', undefined, coord.token)).data.actor, null);
  }
  assert.equal(fulfillment.read().orders.length, 0);
});

test('la demo protegida solicita la cuenta individual y deja disponible el seguimiento de simulación', async t => {
  const root = path.join(os.tmpdir(), 'bolt-dispatch-simulation-' + randomUUID());
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/dispatch-simulation.ts', root], {
    env: { PATH: process.env.PATH }, stdio: 'pipe',
  });
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address() as AddressInfo;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    cwd: root, env: { PATH: process.env.PATH, NODE_ENV: 'production', PORT: String(port),
      BOLT_DATA_DIR: path.join(root, '.bolt-private', 'orders'), BOLT_ADMIN_MFA_REQUIRED: firstParty ? '0' : '1',
      ...(firstParty && { BOLT_FIRST_PARTY_SESSIONS:'1' }),
      BOLT_ADMIN_MFA_KEY: randomBytes(32).toString('base64'), BOLT_DISPATCH_SIMULATION: '1' },
    stdio: 'ignore',
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
  });
  const base = 'http://127.0.0.1:' + port + '/api/v1';
  let info;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw Error('No inició la demo de MFA.');
    const response = await fetch(base + '/simulation').catch(() => null);
    if (response?.ok) {
      info = await response.json();
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(info?.enabled, true);
  assert.equal(info.admin, undefined);
  const session = await fetch(base + '/bolt-admin/session').then(r => r.json());
  assert.equal(session.mfaRequired, !firstParty);
  assert.deepEqual(session.profiles, []);
  const headers = { 'Content-Type': 'application/json', Origin:new URL(base).origin, 'X-Bolt-CSRF':'1' };
  const selection = await fetch(base + '/bolt-admin/demo/session', {
    method: 'POST', headers, body: JSON.stringify({ profileId: 'coordinacion' }),
  });
  assert.equal(selection.status, 403);
  assert.equal((await selection.json()).token, undefined);
  if (firstParty) {
    assert.deepEqual(info.drivers, []);
    const fixture = JSON.parse(fs.readFileSync(path.join(root, '.bolt-private', 'dispatch-simulation.json'), 'utf8'));
    const login = async (route: string, credentials: {email:string; password:string}, cookie?: string) => {
      const response = await fetch(base + route, {
        method:'POST', headers:{ ...headers, ...(cookie && { Cookie:cookie }) },
        body:JSON.stringify({ email:credentials.email, password:credentials.password }),
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).token, undefined);
      return response.headers.get('set-cookie')!.split(';')[0];
    };
    const staffCookie = await login('/auth/login', fixture.admin);
    const first = await login('/driver/auth/login', fixture.drivers[0]);
    const driverCookie = await login('/driver/auth/login', fixture.drivers[0], first);
    assert.notEqual(driverCookie, first);
    assert.match(driverCookie, /^__Host-bolt_driver_demo=/);
    const read = (url: string, cookie: string) => fetch(base + url, { headers:{ Cookie:cookie } });
    assert.equal((await read('/driver/profile', first)).status, 401);
    assert.equal((await read('/driver/profile', staffCookie)).status, 401);
    assert.equal((await read('/auth/me', driverCookie)).status, 401);
    const both = staffCookie + '; ' + driverCookie;
    assert.equal((await (await read('/driver/profile', both)).json()).driverId, fixture.drivers[0].driver.id);
    const protectedInfo = await (await read('/admin/simulation', both)).json();
    assert.deepEqual(protectedInfo.drivers, []);
    assert.equal(protectedInfo.admin, undefined);
    const out = await fetch(base + '/driver/auth/logout', { method:'POST', headers:{ ...headers, Cookie:both } });
    assert.match(out.headers.get('set-cookie')!, /^__Host-bolt_driver_demo=;/);
    assert.equal((await read('/driver/profile', driverCookie)).status, 401);
    assert.equal((await read('/auth/me', both)).status, 200);
  }
});
