import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AdminMfaError } from '../lib/adminMfa';
import { createDemoCoordinationEmail, DemoCoordinationEmail, type DemoEmailBinding } from '../lib/demoCoordinationEmail';

const login: DemoEmailBinding = { email: 'coordinacion@bolt-demo.invalid', revision: 'fixture-revision', purpose: 'login' };
const ip = '192.0.2.1';
const hasStatus = (status: number) => (error: unknown) => error instanceof AdminMfaError && error.status === status;
const wrong = (code: string) => code === '000000' ? '000001' : '000000';

function fixture() {
  let now = 1_000_000;
  const messages: string[] = [];
  const service = new DemoCoordinationEmail(async code => { messages.push(code); }, () => now);
  return { service, messages, advance: (ms: number) => { now += ms; } };
}

test('successful provider delivery returns only a challenge, bound to one use and one purpose', async () => {
  const { service, messages } = fixture();
  const step: DemoEmailBinding = { ...login, purpose: 'step-up', sessionBinding: 'test-session-digest' };
  const challenge = await service.start(step, ip);
  assert.deepEqual(Object.keys(challenge).sort(), ['challenge', 'expiresAt', 'stage', 'ticketRequired']);
  assert.match(challenge.challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.match(messages[0], /^\d{6}$/);
  assert.equal(challenge.stage, 'email');
  assert.deepEqual(service.verify(challenge.challenge, messages[0]), step);
  assert.throws(() => service.verify(challenge.challenge, messages[0]), hasStatus(401));
  await assert.rejects(service.start({ ...login, email: 'suba@bolt-demo.invalid' }, ip), hasStatus(401));
  await assert.rejects(service.start({ ...login, purpose: 'step-up' }, ip), hasStatus(401));
  assert.equal(messages.length, 1);
});

test('a replacement code invalidates the previous one and expires five minutes after issue', async () => {
  const { service, messages, advance } = fixture();
  const first = await service.start(login, ip);
  await assert.rejects(service.resend(first.challenge, ip), hasStatus(429));
  await assert.rejects(service.start(login, '192.0.2.2'), hasStatus(429));
  assert.equal(messages.length, 1);
  advance(30_000);
  const replacement = await service.resend(first.challenge, ip);
  assert.equal(replacement.challenge, first.challenge);
  assert.equal(Date.parse(replacement.expiresAt) - Date.parse(first.expiresAt), 30_000);
  assert.notEqual(messages[0], messages[1]);
  assert.throws(() => service.verify(replacement.challenge, messages[0]), hasStatus(401));
  advance(300_000);
  assert.throws(() => service.verify(replacement.challenge, messages[1]), hasStatus(401));
  await assert.rejects(service.resend(replacement.challenge, ip), hasStatus(401));
});

test('new password-authenticated attempts supersede earlier devices and keep account-wide attempt limits', async () => {
  const { service, messages, advance } = fixture();
  const first = await service.start(login, ip);
  for (let i = 0; i < 3; i++) assert.throws(() => service.verify(first.challenge, wrong(messages[0])), hasStatus(401));
  advance(30_000);
  const second = await service.start(login, '192.0.2.2');
  assert.notEqual(second.challenge, first.challenge);
  assert.throws(() => service.verify(first.challenge, messages[0]), hasStatus(401));
  assert.throws(() => service.verify(second.challenge, wrong(messages[1])), hasStatus(401));
  assert.throws(() => service.verify(second.challenge, wrong(messages[1])), hasStatus(429));
  assert.throws(() => service.verify(second.challenge, messages[1]), hasStatus(429));
  advance(30_000);
  await assert.rejects(service.start(login, '192.0.2.3'), hasStatus(429));
  advance(15 * 60_000);
  const fresh = await service.start(login, ip);
  assert.deepEqual(service.verify(fresh.challenge, messages.at(-1)!), login);
});

test('changing networks cannot evade the account send quota', async () => {
  const { service, messages, advance } = fixture();
  for (let n = 0; n < 5; n++) {
    await service.start(login, '192.0.2.' + n);
    advance(30_000);
  }
  await assert.rejects(service.start(login, '198.51.100.1'), hasStatus(429));
  assert.equal(messages.length, 5);
});

test('concurrent resend and failed provider responses cannot yield a usable or stale code', async () => {
  const messages: string[] = [];
  let now = 1_000_000;
  let release!: () => void;
  let rejectDelivery = false;
  const service = new DemoCoordinationEmail(async code => {
    messages.push(code);
    await new Promise<void>(resolve => { release = resolve; });
    if (rejectDelivery) throw Error('private provider failure');
  }, () => now);
  const opening = service.start(login, ip);
  release();
  const openingChallenge = (await opening).challenge;
  now += 30_000;
  rejectDelivery = true;
  const replacement = service.resend(openingChallenge, ip);
  assert.throws(() => service.verify(openingChallenge, messages[0]), hasStatus(401));
  assert.throws(() => service.verify(openingChallenge, messages[1]), hasStatus(401));
  await assert.rejects(service.resend(openingChallenge, ip), hasStatus(429));
  release();
  await assert.rejects(replacement, error => hasStatus(503)(error) && error instanceof Error && !error.message.includes('private'));
  assert.throws(() => service.verify(openingChallenge, messages[1]), hasStatus(401));
  assert.equal(messages.length, 2);
  now += 30_000;
  rejectDelivery = false;
  const retry = service.resend(openingChallenge, ip);
  release();
  await retry;
  assert.deepEqual(service.verify(openingChallenge, messages[2]), login);
});

test('the real transport uses the privately configured single recipient, verifies delivery acceptance and fails closed', async t => {
  const env = { BOLT_DEMO_R4_STAFF: '1', BOLT_DISPATCH_SIMULATION: '1', BOLT_RESEND_API_KEY: 'isolated-test-key',
    BOLT_CUSTOMER_MAIL_FROM: 'BOLT Demo <testing@example.invalid>', BOLT_DEMO_COORDINATION_EMAIL_TO: 'target@example.invalid' };
  assert.throws(() => createDemoCoordinationEmail({ ...env, BOLT_DISPATCH_SIMULATION: '0' }), hasStatus(503));
  assert.throws(() => createDemoCoordinationEmail({ ...env, BOLT_DEMO_COORDINATION_EMAIL_TO: 'first@example.invalid,another@example.invalid' }), hasStatus(503));
  assert.throws(() => createDemoCoordinationEmail({ ...env, BOLT_RESEND_API_KEY: '' }), hasStatus(503));
  const calls: Array<{ text: string; to: string[]; from: string }> = [];
  let response = Response.json({ id: 'fixture-receipt' });
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.resend.com/emails');
    assert.equal(init.redirect, 'error');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('Authorization'), 'Bearer isolated-test-key');
    assert.match(headers.get('Idempotency-Key')!, /^bolt-demo-coordinacion\//);
    calls.push(JSON.parse(String(init.body)));
    return response;
  });
  const service = createDemoCoordinationEmail(env);
  const result = await service.start(login, ip);
  const request = calls[0];
  assert.equal(request.from, env.BOLT_CUSTOMER_MAIL_FROM);
  assert.deepEqual(request.to, [env.BOLT_DEMO_COORDINATION_EMAIL_TO]);
  const code = request.text.match(/\n(\d{6})\n/)![1];
  assert.deepEqual(service.verify(result.challenge, code), login);
  for (response of [new Response('private provider details', { status: 502 }), Response.json({})]) {
    await assert.rejects(createDemoCoordinationEmail(env).start(login, ip), hasStatus(503));
  }
});
