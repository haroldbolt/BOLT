import assert from 'node:assert/strict';
import test from 'node:test';
import { discoverSessions, initializeSessions } from '../lib/browserSessionPolicy';
import { createBoltBackend } from '../lib/backendRequest';
import { api } from '../lib/api';
import { boltAdmin, readAdminToken, storeAdminToken } from '../components/admin-next/adminClient';
import { dispatchClient, driverSession } from '../lib/dispatchClient';
import { cookieStaffWorkspace, onAdminRecentVerification } from '../lib/adminRecentVerification';
import { customerRequest } from '../customer/client';
import { exchangeLegacyOrder } from '../lib/guestSessionClient';

const origin = 'https://panel.example.invalid';
const other = 'https://antiguo.example.invalid';

test('la política se descubre en el propio origen y una compilación R5 requiere confirmación', async () => {
  const read = async (url: RequestInfo | URL, options?: RequestInit) => {
    assert.equal(url, '/api/v1/session-policy');
    assert.equal(options?.redirect, 'error');
    assert.equal(options?.mode, 'same-origin');
    return Response.json({ firstPartySessions: true });
  };
  assert.equal(await discoverSessions('1', true, read), true);
  const absent = async () => new Response(null, { status: 404 });
  assert.equal(await discoverSessions(undefined, false, absent), false);
  assert.equal(await discoverSessions('0', true, async () => assert.fail()), false);
  await assert.rejects(discoverSessions(undefined, true, absent));
  await assert.rejects(discoverSessions('1', false, absent));
  await assert.rejects(discoverSessions('1', true, async () => Response.json({ firstPartySessions: false })));
  await assert.rejects(discoverSessions(undefined, false, async () => new Response('offline', { status: 503 })));
  const backend = createBoltBackend(() => origin, other, () => true);
  assert.equal(backend.split(), false);
  assert.equal(backend.url('/api/v1/catalog').origin, origin);
  assert.throws(() => backend.url(other + '/api/v1/orders'));
});

function store() {
  const values = new Map<string, string>();
  return {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, String(v)),
    removeItem: (k: string) => values.delete(k),
  };
}

test('el cliente consulta la cookie, conserva intentos, migra sólo compras comprobadas y aísla los tres paneles', async t => {
  const local = store(), session = store();
  for (const [k, v] of Object.entries({ bolt_admin_token: 'previous', unrelated: 'keep',
    bolt_guest_order_access_v1: JSON.stringify({ previous: 'old-proof', other: 'preserved' }) })) local.setItem(k, v);
  for (const k of ['bolt_admin_next_token','bolt_admin_token','bolt_driver_session_v1']) session.setItem(k, 'previous');
  session.setItem('bolt_checkout_request', JSON.stringify({ requestId: 'retry', fingerprint: 'basket', proof: 'old' }));
  const fakeWindow = { location: { origin }, sessionStorage: session, localStorage: local };
  for (const [key, value] of Object.entries({ window: fakeWindow, localStorage: local, sessionStorage: session })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => { if (prior) Object.defineProperty(globalThis, key, prior); else Reflect.deleteProperty(globalThis, key); });
  }
  let ready = false, verified = false, creates = 0, stepUps = 0;
  const calls: Array<{ path: string; headers: Headers; method: string }> = [];
  const priorFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = priorFetch; });
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input), origin);
    const path = url.pathname, headers = new Headers(options.headers), method = options.method ?? 'GET';
    calls.push({ path, headers, method });
    assert.equal(url.origin, origin);
    assert.equal(options.credentials, 'same-origin');
    assert.equal(headers.has('Authorization'), false);
    assert.equal(headers.has('X-Bolt-Checkout-Proof'), false);
    if (method !== 'GET') assert.equal(headers.get('X-Bolt-CSRF'), '1');
    if (!path.endsWith('/exchange')) assert.equal(headers.has('X-Order-Token'), false);
    if (path.endsWith('session-policy')) return Response.json({ firstPartySessions: true });
    if (path.endsWith('/guest/session')) return Response.json({ ready }, { status: ready ? 200 : 428 });
    if (path.endsWith('/checkout/attempt')) return new Response(null, { status: 204 });
    if (path.endsWith('/guest/orders/previous/exchange')) {
      assert.equal(headers.get('X-Order-Token'), 'old-proof'); return Response.json({ orderId: 'previous' });
    }
    if (path.endsWith('/guest/orders')) return Response.json(verified ? [{ id: 'previous' }] : []);
    if (path === '/api/v1/orders') { creates++; return Response.json({ id: 'created' }); }
    if (path.endsWith('entrance-photo')) return new Response(new Blob([]));
    if (path.endsWith('orders/events')) return new Response('', { headers: { 'Content-Type': 'text/event-stream' } });
    if (path.endsWith('backup-codes')) return Response.json({ code: 'MFA_RECENT_REQUIRED' }, { status: 403 });
    if (path.endsWith('/driver/auth/login')) return Response.json({ profile: { driverId: 'local-driver' } });
    if (path.endsWith('/driver/profile')) return Response.json({ driverId: 'local-driver' });
    if (path.endsWith('/link')) assert.equal(headers.get('X-Customer-Id'), 'visible-account');
    return Response.json({ ok: true });
  };
  await initializeSessions();
  for (const k of ['bolt_admin_next_token', 'bolt_admin_token', 'bolt_driver_session_v1']) assert.equal(session.getItem(k), null);
  assert.equal(local.getItem('bolt_admin_token'), null);
  assert.equal(local.getItem('unrelated'), 'keep');
  assert.equal(JSON.parse(session.getItem('bolt_checkout_request')!).proof, undefined);
  assert.equal(JSON.parse(session.getItem('bolt_checkout_request')!).requestId, 'retry');
  await assert.rejects(api.createOrder({ fixture: true }), /cookies/);
  assert.equal(creates, 0);
  ready = true;
  assert.equal((await api.createOrder({ fixture: true })).id, 'created');
  assert.equal(creates, 1);
  await assert.rejects(exchangeLegacyOrder('previous'), /recuperación/);
  assert.equal(JSON.parse(local.getItem('bolt_guest_order_access_v1')!).previous, 'old-proof');
  verified = true; await exchangeLegacyOrder('previous');
  assert.deepEqual(JSON.parse(local.getItem('bolt_guest_order_access_v1')!), { other: 'preserved' });
  api.saveOrderAccess('created', 'unexpected'); storeAdminToken('unexpected'); driverSession.set('unexpected');
  await dispatchClient.login('fixture@example.invalid', 'fixture');
  assert.equal(readAdminToken(), null); assert.equal(driverSession.get(), '');
  assert.deepEqual(JSON.parse(local.getItem('bolt_guest_order_access_v1')!), { other: 'preserved' });
  const unsubscribe = onAdminRecentVerification(cookieStaffWorkspace, () => stepUps++);
  try { await assert.rejects(boltAdmin.regenerateBackupCodes(cookieStaffWorkspace, new AbortController().signal)); }
  finally { unsubscribe(); }
  assert.equal(stepUps, 1);
  await boltAdmin.orderEvents(cookieStaffWorkspace, 'fixture', new AbortController().signal);
  await api.getEntrancePhoto('fixture', 'admin');
  assert.equal(calls.at(-1)!.headers.get('X-Bolt-Actor'), 'staff');
  await api.getEntrancePhoto('fixture', 'customer');
  assert.equal(calls.at(-1)!.headers.has('X-Bolt-Actor'), false);
  await api.getEntrancePhoto('fixture', 'driver', 'dispatch');
  assert.equal(calls.at(-1)!.path, '/api/v1/driver/dispatches/dispatch/entrance-photo');
  await customerRequest('/api/customer/data', {}, 'PUT', 'visible-account');
  await api.linkGuestOrder('fixture', 'visible-account');
  await dispatchClient.logout();
});
