import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { AdminAuthService } from '../lib/adminAuthService';

test('El ensayo de la demo requiere Coordinación con MFA y origen propio, y solo toca su escenario', async t => {
  const root = path.join(os.tmpdir(), 'bolt-dispatch-simulation-' + randomUUID());
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/dispatch-simulation.ts', root], {
    env:{PATH:process.env.PATH}, stdio:'pipe',
  });
  const privateDir = path.join(root, '.bolt-private');
  const staffDir = path.join(privateDir, 'r4-staff');
  fs.mkdirSync(staffDir, {mode:0o700});
  const env = {
    PATH:process.env.PATH, NODE_ENV:'production', BOLT_BIND_LOOPBACK_ONLY:'1',
    BOLT_DISPATCH_SIMULATION:'1', BOLT_FIRST_PARTY_SESSIONS:'1', BOLT_DEMO_R4_STAFF:'1',
    BOLT_DEMO_R6_DRILL:'1', BOLT_DEMO_R5_DRIVER_KEY:randomBytes(32).toString('base64'), BOLT_ADMIN_MFA_REQUIRED:'1', BOLT_ADMIN_MFA_KEY:randomBytes(32).toString('base64'),
    BOLT_DATA_DIR:path.join(privateDir, 'orders'),
  };
  const staff = new AdminAuthService(path.join(staffDir, 'persisted-admin-auth.json'), {mode:'isolated', env});
  const coordinator = {email:'coord@example.invalid', password:randomUUID()};
  const operator = {email:'sede@example.invalid', password:randomUUID()};
  assert.ok(staff.setupMasterAdmin({...coordinator, name:'Coordinación de ensayo'}).success);
  staff.createStoreOperator(operator.email, 'Operador de ensayo', operator.password, 'HUB_SUBA');
  const adminTicket = staff.issueMfaEnrollment(coordinator.email);
  const operatorTicket = staff.issueMfaEnrollment(operator.email);

  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const {port} = listener.address() as AddressInfo;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  const origin = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {cwd:root, env:{...env, PORT:String(port)}, stdio:'ignore'});
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
  });
  for (let i = 0; i < 160; i++) {
    if (child.exitCode !== null) assert.fail('El servidor de ensayo no inició.');
    if ((await fetch(origin + '/api/v1/health').catch(() => null))?.ok) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const post = (route: string, body: object, cookie = '', csrf = '1') => fetch(origin + '/api/v1' + route, {
    method:'POST', headers:{Origin:origin, 'X-Bolt-CSRF':csrf, Cookie:cookie, 'Content-Type':'application/json'},
    body:JSON.stringify(body),
  });
  async function authenticate(credentials: typeof coordinator, ticket: string) {
    const login = await post('/auth/login', credentials);
    assert.equal(login.status, 202);
    const {mfa:{challenge}} = await login.json();
    const enroll = await post('/auth/mfa/enroll', {challenge, ticket});
    assert.equal(enroll.status, 200);
    const {secret} = await enroll.json();
    const proof = await post('/auth/mfa/verify', {challenge, code:await createOTP(base32.decode(secret)).totp()});
    assert.equal(proof.status, 200);
    const cookie = proof.headers.getSetCookie().find(value => value.startsWith('__Host-bolt_staff_demo='));
    assert.ok(cookie);
    return cookie.split(';')[0];
  }
  const endpoint = '/admin/observability/drill';
  assert.equal((await post(endpoint, {})).status, 401);
  const adminCookie = await authenticate(coordinator, adminTicket);
  const operatorCookie = await authenticate(operator, operatorTicket);
  assert.equal((await post(endpoint, {}, operatorCookie)).status, 403);
  assert.equal((await post(endpoint, {}, adminCookie, '')).status, 403);
  assert.equal((await post(endpoint, {destination:'other'}, adminCookie)).status, 400);
  const report = async () => {
    const response = await fetch(origin + '/api/v1/admin/observability', {headers:{Cookie:adminCookie}});
    assert.equal(response.status, 200);
    return response.json();
  };
  const before = await report();
  assert.equal(before.demoDrillAvailable, true);
  const [a,b] = await Promise.all([post(endpoint, {}, adminCookie), post(endpoint, {}, adminCookie)]);
  assert.deepEqual([a.status,b.status].sort(), [200,429]);
  const success = a.status === 200 ? a : b;
  const limited = a.status === 429 ? a : b;
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  const data = await success.json();
  assert.equal(data.passed, true);
  assert.deepEqual(data.steps, {baseline:true, outageReceived:true, retryDeduplicated:true, recoveryReceived:true, securityReceived:true});
  const after = await report();
  for (const field of ['orders', 'dispatches', 'tests', 'cash', 'payments']) {
    assert.deepEqual(after.operations[field], before.operations[field]);
  }
  assert.equal(after.service.securitySignals.authRejectionBursts, before.service.securitySignals.authRejectionBursts);
  assert.equal(after.service.alerts.attempted, 0);
});
