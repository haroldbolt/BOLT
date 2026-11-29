import assert from 'node:assert/strict';
import { execFile, fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { notifyAvailability } from './notify-availability.mjs';

const filename = fileURLToPath(import.meta.url);
const cli = fileURLToPath(new URL('./notify-availability.mjs', import.meta.url));

async function listen(server, port) {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

if (process.argv[2] === 'fixture') {
  const tls = { key: await fs.readFile(process.argv[3]), cert: await fs.readFile(process.argv[4]) };
  const fixture = https.createServer(tls, (req, res) => {
    if (req.method !== 'GET' || !['/api/v1/health', '/api/v1/stores'].includes(req.url)) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    const ids = ['HUB_ALAMOS', 'HUB_KENNEDY', 'HUB_SUBA'];
    res.end(JSON.stringify(req.url.endsWith('/health')
      ? {status: 'ok', service: 'Bolt Pets Authoritative Backend', timezone: 'America/Bogota', storesCount: ids.length, timestamp: new Date().toISOString()}
      : ids.map(id => ({ id, isActive: true, name: id }))));
  });
  process.send(await listen(fixture, Number(process.argv[5])));
} else {
  async function productionFixture(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bolt-production-monitor-'));
    t.after(() => fs.rm(directory, {recursive: true, force: true}));
    const env = {
      BOLT_MONITOR_CORRELATED: 'production',
      BOLT_MONITOR_ORIGIN: 'https://bolt.example.invalid',
      BOLT_MONITOR_WEBHOOK_URL: 'https://mail.example.invalid',
      BOLT_MONITOR_STATE_FILE: path.join(directory, 'state.json'),
    };
    const attempts = [];
    let probeCount = 0;
    async function sample(healthy, acknowledge = true) {
      return notifyAvailability(env, async (url, options) => {
        if (options.method === 'POST') {
          const event = JSON.parse(options.body);
          assert.equal(options.headers['Idempotency-Key'], event.id);
          attempts.push(event);
          return new Response(null, {status: acknowledge ? 204 : 503});
        }
        probeCount++;
        if (!healthy) return new Response(null, {status: 503});
        return Response.json(url.pathname.endsWith('/health')
          ? {status: 'ok', service: 'Bolt Pets Authoritative Backend', timezone: 'America/Bogota',
            storesCount: 1, timestamp: new Date().toISOString()}
          : [{id: 'fixture', name: 'Fixture', isActive: true}]);
      });
    }
    return {env, attempts, sample, probes: () => probeCount,
      read: async () => JSON.parse(await fs.readFile(env.BOLT_MONITOR_STATE_FILE, 'utf8'))};
  }

  test('producción espera la primera lectura válida y conserva la referencia y los reintentos después de reiniciar', async t => {
    const {env, attempts, sample, read} = await productionFixture(t);
    for (let i = 0; i < 2; i++) {
      const absent = await sample(false);
      assert.equal(absent.code, 1);
      assert.equal(absent.report.notification, 'AWAITING_HEALTHY_BASELINE');
    }
    await assert.rejects(fs.stat(env.BOLT_MONITOR_STATE_FILE), {code: 'ENOENT'});
    assert.equal((await sample(true)).code, 0);
    assert.equal(attempts.length, 0);
    const baseline = await read();
    assert.equal(baseline.version, 3);
    assert.equal(baseline.incidentId, null);
    assert.equal((await sample(false, false)).code, 3);
    const open = await read();
    assert.match(open.incidentId, /^[0-9a-f-]{36}$/);
    assert.equal(open.incidentId, attempts[0].incidentId);
    assert.equal((await sample(true, false)).code, 3);
    const queued = await read();
    assert.equal(queued.incidentId, null);
    assert.deepEqual(queued.pending.map(event => event.signal), ['down', 'recovered']);
    assert.equal(queued.pending[0].incidentId, queued.pending[1].incidentId);
    assert.notEqual(queued.pending[0].id, queued.pending[1].id);
    assert.equal((await sample(true)).code, 0);
    assert.deepEqual(attempts, [queued.pending[0], queued.pending[0], ...queued.pending]
      .map(event => ({service: 'bolt-pets', ...event})));
    assert.deepEqual((await read()).pending, []);
    assert.equal((await sample(false)).code, 1);
    assert.equal((await sample(false)).code, 1);
    assert.equal((await sample(true)).code, 0);
    assert.deepEqual(attempts.slice(4).map(event => event.signal), ['down', 'recovered']);
    assert.notEqual(attempts[4].incidentId, open.incidentId);
    assert.equal(attempts[4].incidentId, attempts[5].incidentId);
  });

  test('producción espera la sincronización de archivo y directorio incluso al reabrir una cola pendiente', async t => {
    const {sample, attempts, read} = await productionFixture(t);
    assert.equal((await sample(true)).code, 0);
    const writes = t.mock.method(fs, 'writeFile');
    const open = fs.open.bind(fs);
    let unavailable = true;
    t.mock.method(fs, 'open', async (...args) => {
      const handle = await open(...args);
      return {
        sync: async () => {
          if (unavailable) throw Error('directory sync failed');
          return handle.sync();
        },
        close: () => handle.close(),
      };
    });
    await assert.rejects(sample(false), /directory sync failed/);
    const pending = (await read()).pending[0];
    assert.equal(writes.mock.calls[0].arguments[2].flush, true);
    await assert.rejects(sample(false), /directory sync failed/);
    assert.deepEqual(attempts, []);
    unavailable = false;
    assert.equal((await sample(false)).code, 1);
    assert.deepEqual(attempts.map(event => event.id), [pending.id]);
    assert.deepEqual((await read()).pending, []);
  });

  test('producción rechaza cambios de origen, perfiles privados, formatos anteriores y colas incoherentes', async t => {
    const {env, attempts, sample, probes, read} = await productionFixture(t);
    await sample(true);
    const baseline = await read();
    const healthyProbes = probes();
    env.BOLT_MONITOR_ORIGIN = 'https://otro.example.invalid';
    assert.equal((await sample(false)).report.reason, 'MONITOR_STATE_ERROR');
    assert.equal(probes(), healthyProbes);
    env.BOLT_MONITOR_ORIGIN = baseline.origin;
    env.BOLT_MONITOR_PROFILE = 'private-demo';
    assert.equal((await sample(false)).report.reason, 'INVALID_CONFIGURATION');
    delete env.BOLT_MONITOR_PROFILE;
    for (const invalid of [{...baseline, version: 1}, {...baseline, profile: undefined},
      {...baseline, last: 'down', incidentId: null},
      {...baseline, pending: [{id: 'invalid', signal: 'recovered', timestamp: 'invalid'}]}]) {
      const before = JSON.stringify(invalid);
      await fs.writeFile(env.BOLT_MONITOR_STATE_FILE, before);
      assert.equal((await sample(false)).report.reason, 'MONITOR_STATE_ERROR');
      assert.equal(await fs.readFile(env.BOLT_MONITOR_STATE_FILE, 'utf8'), before);
    }
    assert.equal(probes(), healthyProbes);
    assert.deepEqual(attempts, []);
  });

  test('receptor independiente recibe caída y recuperación, incluso si se pierde la confirmación del primer aviso', {timeout: 30_000}, async t => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bolt-monitor-'));
    t.after(() => fs.rm(tmp, {recursive: true, force: true}));
    const key = path.join(tmp, 'tls.key'), cert = path.join(tmp, 'tls.pem');
    const tls = spawnSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
      '-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert]);
    assert.equal(tls.status, 0, 'OpenSSL debe poder crear una CA temporal de loopback.');
    let fixture, port = 0;
    async function startApp() {
      fixture = fork(filename, ['fixture', key, cert, String(port)], {execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc']});
      port = (await once(fixture, 'message'))[0];
    }
    async function stopApp() {
      if (!fixture) return;
      const exited = once(fixture, 'exit');
      fixture.kill('SIGTERM');
      await exited;
      fixture = undefined;
    }
    t.after(stopApp);

    const attempts = [], delivered = new Map();
    const receiver = https.createServer({key: await fs.readFile(key), cert: await fs.readFile(cert)}, async (req, res) => {
      assert.equal(req.method, 'POST');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const event = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(req.headers['idempotency-key'], event.id);
      assert.deepEqual(Object.keys(event).sort(), ['id', 'service', 'signal', 'timestamp']);
      attempts.push(event.id);
      delivered.set(event.id, event.signal);
      if (attempts.length === 1) return; // Receiver accepted the event but did not acknowledge before timeout.
      res.writeHead(204).end();
    });
    const receiverPort = await listen(receiver, 0);
    t.after(async () => {
      const closed = once(receiver, 'close');
      receiver.close();
      receiver.closeAllConnections();
      await closed;
    });
    await startApp();
    const env = {
      NODE_EXTRA_CA_CERTS: cert,
      BOLT_MONITOR_ORIGIN: 'https://127.0.0.1:' + port,
      BOLT_MONITOR_WEBHOOK_URL: 'https://127.0.0.1:' + receiverPort + '/private-fixture?token=synthetic-test-marker',
      BOLT_MONITOR_STATE_FILE: path.join(tmp, 'state.json'),
      BOLT_MONITOR_TIMEOUT_MS: '650',
    };
    async function sample() {
      try {
        const {stdout} = await promisify(execFile)(process.execPath, [cli], {env});
        return {code: 0, report: JSON.parse(stdout)};
      } catch (error) {
        return {code: error.code, report: JSON.parse(error.stdout)};
      }
    }
    assert.equal((await sample()).code, 0);
    assert.equal(attempts.length, 0);
    await stopApp();
    const timeout = await sample();
    assert.equal(timeout.code, 3);
    assert.equal(timeout.report.notification, 'PENDING');
    const timeoutState = await fs.readFile(env.BOLT_MONITOR_STATE_FILE, 'utf8');
    assert.ok(!timeoutState.includes(env.BOLT_MONITOR_WEBHOOK_URL));
    assert.doesNotMatch(timeoutState + JSON.stringify(timeout.report), /private-fixture|synthetic-test-marker/);
    assert.equal(attempts.length, 1);
    assert.equal((await sample()).code, 1);
    assert.equal((await sample()).code, 1);
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0], attempts[1]);
    await startApp();
    assert.equal((await sample()).code, 0);
    assert.equal((await sample()).code, 0);
    assert.deepEqual([...delivered.values()], ['down', 'recovered']);
    assert.equal(attempts.length, 3);
    assert.deepEqual(JSON.parse(await fs.readFile(env.BOLT_MONITOR_STATE_FILE, 'utf8')).pending, []);
  });
}
