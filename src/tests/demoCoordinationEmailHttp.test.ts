import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { prepareDemoStaffMfa } from '../../deployment/demo-staff-mfa.mjs';
import { AdminAuthService } from '../lib/adminAuthService';

const emailRoute = '/auth/mfa/email';
const originalSource = process.cwd();

async function startReview(t: TestContext, enrolled = false) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bolt-review-email-')));
  const root = path.join(tmp, 'bolt-dispatch-simulation-email');
  const vault = path.join(tmp, 'generated');
  fs.mkdirSync(vault, { mode: 0o700 });
  const envBefore = { ...process.env };
  t.after(() => {
    process.chdir(originalSource);
    for (const key of Object.keys(process.env)) if (!(key in envBefore)) delete process.env[key];
    Object.assign(process.env, envBefore);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const run = (file: string, ...args: string[]) => execFileSync(process.execPath,
    ['--import', 'tsx', file, ...args], { cwd: originalSource, env: { PATH: process.env.PATH }, stdio: 'pipe' });
  run('scripts/dispatch-simulation.ts', root);
  run('scripts/admin-mfa-review.ts', 'generate', vault);
  const privateDir = path.join(root, '.bolt-private');
  fs.writeFileSync(path.join(privateDir, 'hosted-demo.json'), JSON.stringify({ version: 1, kind: 'BOLT_MEETING_DEMO' }));
  const read = (name: string) => fs.readFileSync(path.join(vault, name), 'utf8');
  const credentials = JSON.parse(read('passwords.json'));
  const tickets = JSON.parse(read('enrollment-tickets.json'));
  const reviewEnv = {
    BOLT_ADMIN_MFA_REQUIRED: '1', BOLT_ADMIN_MFA_KEY: read('mfa-key.txt').trim(),
    BOLT_ADMIN_MFA_REVIEW_SEED: read('review-seed.json'),
  };
  const file = prepareDemoStaffMfa(root, reviewEnv);
  assert.ok(file);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let previousAuthenticator: ReturnType<typeof createOTP> | undefined;
  if (enrolled) {
    const auth = new AdminAuthService(file, { mode: 'isolated', env: reviewEnv });
    const initial = auth.login(credentials.coordinacion.email, credentials.coordinacion.password);
    assert.ok(initial.mfa);
    const setup = auth.beginMfaEnrollment(initial.mfa.challenge, tickets.coordinacion.ticket);
    previousAuthenticator = createOTP(base32.decode(setup.secret));
    const proof = auth.completeMfa(initial.mfa.challenge, await previousAuthenticator.hotp(Math.floor(now / 30_000)));
    assert.ok(proof.backupCodes?.length);
    now += 30_000;
  }

  for (const key of Object.keys(process.env)) if (/^(BOLT_|RAILWAY_|SHOPIFY_)/.test(key)) delete process.env[key];
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const address = listener.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  Object.assign(process.env, {
    PORT: String(address.port), NODE_ENV: 'production', BOLT_BIND_LOOPBACK_ONLY: '1',
    BOLT_DISPATCH_SIMULATION: '1', BOLT_DATA_DIR: path.join(privateDir, 'orders'),
    BOLT_DEMO_PUBLIC_ORIGIN: origin, BOLT_FIRST_PARTY_SESSIONS: '1', BOLT_SESSION_ENV: 'demo',
    BOLT_DEMO_R4_STAFF: '1', BOLT_ADMIN_MFA_KEY: reviewEnv.BOLT_ADMIN_MFA_KEY, BOLT_ADMIN_MFA_REQUIRED: '1',
    BOLT_DEMO_R5_DRIVER_KEY: randomBytes(32).toString('base64'),
    BOLT_DEMO_COORD_EMAIL_LOGIN: '1', BOLT_DEMO_COORDINATION_EMAIL_TO: 'verified-holder@example.invalid',
    BOLT_RESEND_API_KEY: 'fixture-only', BOLT_CUSTOMER_MAIL_FROM: 'BOLT Demo <review@example.invalid>',
  });

  // Only the provider send is replaced. Application requests, cookies, password checks and storage are real.
  const localFetch = globalThis.fetch;
  const deliveries: string[] = [];
  let deliverable = true;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.resend.com/emails', 'the fixture does not permit external network calls');
    const mail = JSON.parse(String(init.body));
    assert.deepEqual(mail.to, ['verified-holder@example.invalid']);
    const code = mail.text.match(/\n(\d{6})\n/)?.[1];
    assert.ok(code);
    deliveries.push(code);
    return deliverable ? Response.json({ id: 'test-receipt-' + deliveries.length }) : new Response(null, { status: 503 });
  });
  process.chdir(root);
  const { startServer } = await import(pathToFileURL(path.join(root, 'server.ts')).href);
  const server = await startServer();
  if (!server.listening) await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  });
  async function request(endpoint: string, body?: object, cookie?: string) {
    const response = await localFetch(origin + '/api/v1' + endpoint, {
      method: body ? 'POST' : 'GET',
      headers: { Origin: origin, 'X-Bolt-CSRF': '1', 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const data = text ? JSON.parse(text) : undefined;
    return { status: response.status, data, cookie: response.headers.get('set-cookie') };
  }
  return { request, credentials, tickets, deliveries, previousAuthenticator, now: () => now,
    advance: (ms: number) => { now += ms; }, setDeliverable: (value: boolean) => { deliverable = value; } };
}

test('HTTP de la demo: contraseña, envío y reenvío, sesión exclusiva de personal y cierre', async t => {
  const { request, credentials, tickets, deliveries, advance, setDeliverable, now } = await startReview(t);
  const asCoord = () => request('/auth/login', credentials.coordinacion);
  const bad = await request('/auth/login', { ...credentials.coordinacion, password: 'wrong-fixture-password' });
  assert.equal(bad.status, 401);
  assert.equal(bad.cookie, null);
  assert.equal(deliveries.length, 0);

  const pending = await asCoord();
  assert.equal(pending.status, 202);
  assert.equal(pending.data.mfa.stage, 'email');
  assert.equal(pending.cookie, null);
  assert.equal(pending.data.token, undefined);
  assert.equal(deliveries.length, 1);
  assert.equal((await request('/bolt-admin/session')).data.actor, null);
  const challenge = pending.data.mfa.challenge;
  assert.equal((await request(emailRoute + '/resend', { challenge })).status, 429);
  advance(30_000);
  const second = await request(emailRoute + '/resend', { challenge, to: 'untrusted@example.invalid' });
  assert.equal(second.status, 202);
  assert.equal(second.cookie, null);
  const verify = (code: string) => request(emailRoute + '/verify', { challenge: second.data.mfa.challenge, code });
  assert.equal((await verify(deliveries[0])).status, 401);
  const verified = await verify(deliveries[1]);
  assert.equal(verified.status, 200);
  assert.equal(verified.data.token, undefined);
  assert.equal(verified.data.backupCodes, undefined);
  assert.match(verified.cookie!, /^__Host-bolt_staff_demo=/);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax']) assert.ok(verified.cookie!.includes(flag));
  const cookie = verified.cookie!.split(';')[0];
  const session = (await request('/bolt-admin/session', undefined, cookie)).data;
  assert.equal(session.actor.role, 'COORDINACION');
  assert.equal(session.mfaMethod, 'email');
  assert.equal((await request('/auth/me', undefined, cookie)).data.user.email, credentials.coordinacion.email);
  assert.equal((await verify(deliveries[1])).status, 401);
  advance(6 * 60_000);
  const needsStepUp = await request('/admin/store-operators', {}, cookie);
  assert.equal(needsStepUp.status, 403);
  assert.equal(needsStepUp.data.code, 'MFA_RECENT_REQUIRED');
  const step = await request(emailRoute + '/step-up/start', {}, cookie);
  assert.equal(step.status, 202);
  assert.equal(step.cookie, null);
  const stepProof = { challenge: step.data.mfa.challenge, code: deliveries.at(-1) };
  assert.equal((await request(emailRoute + '/step-up/verify', stepProof)).status, 401);
  assert.equal((await request(emailRoute + '/verify', stepProof)).status, 401);
  const refreshed = await request(emailRoute + '/step-up/verify', stepProof, cookie);
  assert.equal(refreshed.status, 204);
  assert.equal(refreshed.cookie, null);
  assert.equal((await request('/admin/store-operators', {}, cookie)).status, 400);
  const logout = await request('/auth/logout', {}, cookie);
  assert.match(logout.cookie!, /^__Host-bolt_staff_demo=;/);
  assert.equal((await request('/bolt-admin/session', undefined, cookie)).data.actor, null);

  advance(15 * 60_000);
  setDeliverable(false);
  const outage = await asCoord();
  assert.equal(outage.status, 503);
  assert.equal(outage.cookie, null);
  assert.equal(outage.data.mfa, undefined);
  assert.equal(outage.data.token, undefined);
  setDeliverable(true);
  advance(30_000);
  const retry = await asCoord();
  advance(5 * 60_000);
  const expired = await request(emailRoute + '/verify', { challenge: retry.data.mfa.challenge, code: deliveries.at(-1) });
  assert.equal(expired.status, 401);
  assert.equal(expired.cookie, null);

  const sentBeforeOperator = deliveries.length;
  const operator = await request('/auth/login', credentials.alamos);
  assert.equal(operator.status, 202);
  assert.equal(operator.data.mfa.stage, 'enroll');
  assert.equal(operator.cookie, null);
  const operatorChallenge = operator.data.mfa.challenge;
  const setup = await request('/auth/mfa/enroll', { challenge: operatorChallenge, ticket: tickets.alamos.ticket });
  const code = await createOTP(base32.decode(setup.data.secret)).hotp(Math.floor(now() / 30_000));
  const proof = await request('/auth/mfa/verify', { challenge: operatorChallenge, code });
  assert.equal(proof.status, 200);
  const operatorCookie = proof.cookie!.split(';')[0];
  const operatorActor = (await request('/bolt-admin/session', undefined, operatorCookie)).data.actor;
  assert.equal(operatorActor.role, 'SEDE');
  assert.deepEqual(operatorActor.storeIds, ['HUB_ALAMOS']);
  assert.equal(deliveries.length, sentBeforeOperator);
});

test('HTTP de la demo: Coordinación vinculada acredita su autenticador antes de adoptar el correo', async t => {
  const { request, credentials, deliveries, previousAuthenticator, advance, now } = await startReview(t, true);
  const login = await request('/auth/login', credentials.coordinacion);
  assert.equal(login.status, 202);
  assert.equal(login.data.mfa.stage, 'verify');
  assert.equal(login.cookie, null);
  assert.equal(deliveries.length, 0);

  const oldProof = await request('/auth/mfa/verify', {
    challenge: login.data.mfa.challenge,
    code: await previousAuthenticator!.hotp(Math.floor(now() / 30_000)),
  });
  assert.equal(oldProof.status, 202);
  assert.equal(oldProof.cookie, null);
  assert.equal(oldProof.data.mfa.stage, 'email');
  assert.equal(deliveries.length, 1);
  const accepted = await request(emailRoute + '/verify', { challenge: oldProof.data.mfa.challenge, code: deliveries[0] });
  assert.equal(accepted.status, 200);
  assert.ok(accepted.cookie);
  assert.equal(accepted.data.token, undefined);
  advance(30_000);
  const again = await request('/auth/login', credentials.coordinacion);
  assert.equal(again.status, 202);
  assert.equal(again.data.mfa.stage, 'email');
  assert.equal(again.cookie, null);
  assert.equal(deliveries.length, 2);
});
