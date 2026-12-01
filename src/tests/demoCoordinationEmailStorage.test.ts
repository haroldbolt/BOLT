import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { AdminAuthService, parseAdminAccounts } from '../lib/adminAuthService';
import { DemoCoordinationEmail } from '../lib/demoCoordinationEmail';

function installation(t: TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bolt-demo-email-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'staff.json');
  const env = { BOLT_ADMIN_MFA_REQUIRED: '1', BOLT_ADMIN_MFA_KEY: crypto.randomBytes(32).toString('base64'), BOLT_FIRST_PARTY_SESSIONS: '1' };
  const coordinator = { email: 'coordinacion@bolt-demo.invalid', name: 'Ensayo', password: crypto.randomUUID() };
  const operator = { email: 'alamos@bolt-demo.invalid', password: crypto.randomUUID() };
  const mailbox = 'titular@example.invalid';
  let time = 1_800_000_000_000, sent = '', deliver = true;
  const now = () => time;
  const nextCode = () => { time += 30_000; };
  // Fresh process-local challenge service for each restart.
  function boot(recipient?: string) {
    const service = new DemoCoordinationEmail(async code => {
      if (!deliver) throw Error('Synthetic delivery failure');
      sent = code;
    }, now);
    return new AdminAuthService(file, {
      mode: 'isolated', env, now, ...(recipient && { demoEmail: { service, recipient } }),
    });
  }
  const legacy = boot();
  legacy.setupMasterAdmin(coordinator);
  legacy.createStoreOperator(operator.email, 'Operación Álamos', operator.password, 'HUB_ALAMOS');
  const otp = (secret: string) => createOTP(base32.decode(secret)).hotp(Math.floor(now() / 30_000));
  async function enroll(auth: AdminAuthService, account: typeof operator) {
    const ticket = auth.issueMfaEnrollment(account.email);
    const challenge = auth.login(account.email, account.password).mfa!.challenge;
    const { secret } = auth.beginMfaEnrollment(challenge, ticket);
    const result = auth.completeMfa(challenge, await otp(secret));
    assert.ok(result.token);
    return { ticket, secret, backups: result.backupCodes! };
  }
  const login = (auth: AdminAuthService) => auth.loginForRequest(coordinator.email, coordinator.password, 'local-test');
  const disk = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const owner = () => parseAdminAccounts(disk()).get(coordinator.email)!;
  return { file, coordinator, operator, mailbox, legacy, now, nextCode, boot, otp, enroll, login, disk, owner,
    sent: () => sent, delivery: (healthy: boolean) => { deliver = healthy; } };
}

test('la primera verificación persiste el método, vincula el buzón y descarta anteriores autorizaciones', async t => {
  const f = installation(t);
  const operatorFactor = await f.enroll(f.legacy, f.operator);
  const oldTicket = f.legacy.issueMfaEnrollment(f.coordinator.email);
  // The review seed does not mark setup as a previous interactive login.
  const initial = f.disk();
  delete initial.admins.find((a: { email: string }) => a.email === f.coordinator.email).lastLoginAt;
  fs.writeFileSync(f.file, JSON.stringify(initial));
  const auth = f.boot(f.mailbox);
  const login = await f.login(auth);
  assert.equal(login.mfa?.stage, 'email');
  assert.equal(login.token, undefined);
  assert.equal(f.disk().version, '3.0.0');
  const challenge = login.mfa!.challenge;
  assert.throws(() => auth.beginMfaEnrollment(challenge, oldTicket));
  const result = auth.verifyEmailLogin(challenge, f.sent());
  assert.equal(auth.verifyStaffSession(result.token)?.mfaMethod, 'email');
  assert.equal(f.disk().version, '3.1.0');
  assert.equal(f.owner().mfa?.enrollment, undefined);
  assert.throws(() => auth.issueMfaEnrollment(f.coordinator.email));
  assert.equal(fs.readFileSync(f.file, 'utf8').includes(f.mailbox), false);
  assert.equal('demoEmailBinding' in result.user!, false);

  f.nextCode();
  const restarted = f.boot(f.mailbox);
  assert.equal(restarted.verifyStaffSession(result.token), null);
  assert.throws(() => restarted.verifyEmailLogin(challenge, f.sent()));
  const again = await f.login(restarted);
  assert.equal(again.mfa?.stage, 'email');
  assert.equal(restarted.verifyStaffSession(restarted.verifyEmailLogin(again.mfa!.challenge, f.sent()).token)?.role, 'ADMINISTRADOR');

  for (const settings of [undefined, 'otra-cuenta@example.invalid']) {
    f.nextCode();
    const unavailable = f.boot(settings);
    await assert.rejects(f.login(unavailable));
    assert.throws(() => unavailable.issueMfaEnrollment(f.coordinator.email));
    const entry = await unavailable.loginForRequest(f.operator.email, f.operator.password, 'local-test');
    assert.equal(entry.mfa?.stage, 'verify');
    const session = await unavailable.verifyForRequest(entry.mfa!.challenge, await f.otp(operatorFactor.secret), 'local-test');
    assert.equal(unavailable.verifyStaffSession(session.token)?.storeId, 'HUB_ALAMOS');
  }

  // A relabelled copy cannot be silently accepted as the pre-adoption schema.
  const olderLayout = { ...f.disk(), version: '3.0.0' };
  assert.throws(() => parseAdminAccounts(olderLayout));
});

test('el cambio de un TOTP activo requiere el factor original y el buzón; una entrega fallida permite reintentar', async t => {
  const f = installation(t);
  const initial = await f.enroll(f.legacy, f.coordinator);
  const before = f.owner();
  const auth = f.boot(f.mailbox);
  const first = await f.login(auth);
  assert.equal(first.mfa?.stage, 'verify');
  assert.equal(f.sent(), '');
  f.nextCode();
  f.delivery(false);
  await assert.rejects(auth.verifyForRequest(first.mfa!.challenge, await f.otp(initial.secret), 'local-test'));
  assert.ok(f.owner().mfa?.factor);
  assert.equal(f.owner().lastLoginAt, before.lastLoginAt);
  assert.equal(f.owner().demoEmailBinding, undefined);
  f.delivery(true);
  f.nextCode();
  const again = await f.login(auth);
  const proved = await auth.verifyForRequest(again.mfa!.challenge, await f.otp(initial.secret), 'local-test');
  assert.equal(proved.token, undefined);
  assert.equal(proved.mfa?.stage, 'email');
  assert.equal(f.owner().mfa?.factor?.sealed, before.mfa?.factor?.sealed);
  assert.throws(() => auth.verifyEmailLogin(proved.mfa!.challenge, 'incorrecto'));
  assert.equal(f.disk().version, '3.0.0');
  const result = auth.verifyEmailLogin(proved.mfa!.challenge, f.sent());
  assert.equal(auth.verifySession(result.token)?.mfaMethod, 'email');
  assert.equal(f.owner().mfa?.factor, undefined);
  assert.equal(f.owner().lastLoginAt, new Date(f.now()).toISOString());
  assert.throws(() => auth.verifyEmailLogin(proved.mfa!.challenge, f.sent()));
});

test('un respaldo legítimo se consume sin sustituir el factor anterior hasta verificar el buzón', async t => {
  const f = installation(t);
  const previous = await f.enroll(f.legacy, f.coordinator);
  const auth = f.boot(f.mailbox);
  const first = await f.login(auth);
  const before = f.owner().mfa!.factor!;
  const pending = await auth.verifyForRequest(first.mfa!.challenge, previous.backups[0], 'local-test');
  assert.equal(pending.token, undefined);
  assert.equal(pending.mfa?.stage, 'email');
  const retained = f.owner().mfa!.factor!;
  assert.equal(retained.sealed, before.sealed);
  assert.equal(retained.backups.length, before.backups.length - 1);
  const next = await f.login(auth);
  await assert.rejects(auth.verifyForRequest(next.mfa!.challenge, previous.backups[0], 'local-test'));
  assert.equal(f.owner().demoEmailBinding, undefined);
  assert.ok(auth.verifyEmailLogin(pending.mfa!.challenge, f.sent()).token);
  assert.equal(f.owner().mfa!.factor, undefined);
});
