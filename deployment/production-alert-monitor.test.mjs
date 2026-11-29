import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { runProductionAlertMonitor } from './production-alert-monitor.mjs';

// macOS lacks util-linux. Exercise the same kernel advisory lock and inherited descriptor as Linux.
let toolsDir;
const originalPath = process.env.PATH;
before(async () => {
  if (process.platform !== 'darwin') return;
  toolsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bolt-test-flock-'));
  await fs.writeFile(path.join(toolsDir, 'flock'), [
    '#!/usr/bin/python3', 'import fcntl, sys', 'try: fcntl.flock(int(sys.argv[-1]), fcntl.LOCK_EX | fcntl.LOCK_NB)',
    'except BlockingIOError: sys.exit(75)', '',
  ].join('\n'), { mode: 0o700 });
  process.env.PATH = toolsDir + path.delimiter + originalPath;
});
after(async () => {
  if (toolsDir) {
    process.env.PATH = originalPath;
    await fs.rm(toolsDir, { recursive: true, force: true });
  }
});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bolt-production-alerts-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const env = {
    NODE_ENV: 'production', BOLT_MONITOR_ENABLED: 'production', BOLT_MONITOR_STATE_DIR: root,
    BOLT_MONITOR_ORIGIN: 'https://bolt.example.test', BOLT_MONITOR_TO: 'recipient@example.test',
    BOLT_MONITOR_FROM: 'monitor@example.test', BOLT_MONITOR_RESEND_KEY: 'test-only-mail-key',
  };
  const calls = [], messages = [], receipts = new Map();
  const fixture = { healthy: true, now: Date.now(), root, calls, messages, env, receipts };
  async function request(url, options) {
    const target = new URL(url);
    calls.push(target.href);
    if (target.origin === env.BOLT_MONITOR_ORIGIN) {
      assert.equal(options.method, 'GET');
      assert.equal(options.credentials, 'omit');
      assert.equal(new Headers(options.headers).has('authorization'), false);
      assert.ok(['/api/v1/health', '/api/v1/stores'].includes(target.pathname));
      if (fixture.beforeProbe) await fixture.beforeProbe();
      if (!fixture.healthy) return new Response(null, { status: 503 });
      return Response.json(target.pathname.endsWith('/health')
        ? { status: 'ok', service: 'Bolt Pets Authoritative Backend', timezone: 'America/Bogota',
            storesCount: 1, timestamp: new Date().toISOString() }
        : [{ id: 'fixture', isActive: true, name: 'Fixture' }]);
    }
    assert.equal(target.href, 'https://api.resend.com/emails');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer ' + env.BOLT_MONITOR_RESEND_KEY);
    const key = options.headers['Idempotency-Key'];
    assert.match(key, /^bolt-production-/);
    const body = JSON.parse(options.body);
    assert.deepEqual(body.to, [env.BOLT_MONITOR_TO]);
    messages.push({ key, body });
    if (!receipts.has(key)) receipts.set(key, randomUUID());
    if (fixture.loseNextAck) {
      fixture.loseNextAck = false;
      throw Error('lost acknowledgement');
    }
    return Response.json({ id: receipts.get(key) });
  }
  fixture.run = () => runProductionAlertMonitor(env, { request, now: () => fixture.now });
  return fixture;
}

test('requiere activación explícita y HTTPS productivo, una sola dirección y volumen de producción', async t => {
  const f = await fixture(t);
  for (const change of [
    { NODE_ENV: 'test' }, { BOLT_MONITOR_ENABLED: 'demo' }, { BOLT_MONITOR_ORIGIN: 'http://bolt.example.test' },
    { BOLT_MONITOR_ORIGIN: 'https://BOLT-DEMO-DEMO.up.railway.app.' },
    { BOLT_MONITOR_ORIGIN: 'https://client:secret@bolt.example.test' },
    { BOLT_MONITOR_TO: 'first@example.test,second@example.test' }, { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { BOLT_MONITOR_RESEND_KEY: '' }, { RAILWAY_ENVIRONMENT_NAME: 'demo' },
    { RAILWAY_ENVIRONMENT_NAME: 'production', RAILWAY_VOLUME_MOUNT_PATH: '/different' },
  ]) {
    let count = 0;
    const result = await runProductionAlertMonitor({ ...f.env, ...change }, { request() { count++; } });
    assert.equal(result.code, 2);
    assert.equal(count, 0);
  }
});

test('espera base sana, persiste caída/recuperación con una referencia y evita avisos repetidos', async t => {
  const f = await fixture(t);
  f.healthy = false;
  assert.equal((await f.run()).report.notification, 'AWAITING_HEALTHY_BASELINE');
  f.healthy = true;
  assert.equal((await f.run()).code, 0);
  assert.equal(f.messages.length, 0);
  f.healthy = false;
  assert.equal((await f.run()).code, 1);
  await f.run();
  f.healthy = true;
  assert.equal((await f.run()).code, 0);
  await f.run();
  assert.equal(f.receipts.size, 2);
  assert.equal(f.messages.length, 2);
  const [down, up] = f.messages;
  const reference = down.body.subject.match(/Caída · ([\dA-F]{8})$/)?.[1];
  assert.ok(reference);
  assert.ok(up.body.subject.endsWith('Recuperación · ' + reference));
  assert.notEqual(down.key, up.key);
  const files = await fs.readdir(f.root);
  assert.equal(files.filter(name => name.startsWith('production-delivery-')).length, 2);
});

test('reintenta con la misma clave tras perder la respuesta y aparta un envío ambiguo vencido', async t => {
  const f = await fixture(t);
  await f.run();
  f.healthy = false;
  f.loseNextAck = true;
  assert.equal((await f.run()).report.notification, 'PENDING');
  assert.equal((await f.run()).code, 1);
  assert.equal(f.receipts.size, 1);
  assert.deepEqual(f.messages[1], f.messages[0]);
  f.healthy = true;
  f.loseNextAck = true;
  assert.equal((await f.run()).report.notification, 'PENDING');
  const attempts = f.messages.length;
  f.now += 24 * 60 * 60_000;
  assert.equal((await f.run()).report.notification, 'RECONCILE');
  assert.equal(f.messages.length, attempts);
});

test('dos ejecuciones simultáneas comparten un único escritor y liberan el bloqueo', async t => {
  const f = await fixture(t);
  let started, finish;
  const probing = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { finish = resolve; });
  f.beforeProbe = () => { started(); return gate; };
  const first = f.run();
  await Promise.race([probing, first.then(() => { throw Error('No se obtuvo el bloqueo'); })]);
  try {
    const overlapping = await f.run();
    assert.equal(overlapping.report.notification, 'ALREADY_RUNNING');
    assert.equal(f.calls.length, 2);
  } finally {
    finish();
  }
  assert.equal((await first).code, 0);
  delete f.beforeProbe;
  assert.equal((await f.run()).code, 0);
});
