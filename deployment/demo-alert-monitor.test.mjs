import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runDemoAlertMonitor } from './demo-alert-monitor.mjs';

const origin = 'https://bolt-demo-demo.up.railway.app';
const env = {BOLT_MONITOR_ORIGIN:origin, BOLT_MONITOR_ENABLED:'demo',
  BOLT_MONITOR_STATE_DIR:'/monitor-data', BOLT_MONITOR_FROM:'avisos@example.invalid',
  BOLT_MONITOR_TO:'destino@example.invalid', BOLT_MONITOR_RESEND_KEY:'clave-ficticia',
  BOLT_DEMO_MONITOR_TOKEN:'solo-fixture-sin-credenciales-de-demo-1234'};

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bolt-monitor-test-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const f = {now:Date.now(), healthy:true, drill:null, controlOutage:false, requests:[], mails:[],
    receipts:new Map(), ackMode:'normal', mailMode:'normal', ackCount:0,
    start(){ this.drill = {id:randomUUID(), requestedAt:new Date(this.now).toISOString(), status:'requested'}; }};
  async function request(url, options) {
    const u = new URL(url);
    const headers = new Headers(options.headers);
    f.requests.push(u.href);
    if (u.href === 'https://api.resend.com/emails') {
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      assert.equal(headers.get('Authorization'), 'Bearer ' + env.BOLT_MONITOR_RESEND_KEY);
      const key = headers.get('Idempotency-Key');
      assert.ok(key);
      const previous = f.receipts.get(key);
      if (previous) assert.equal(options.body, previous.body);
      else {
        f.mails.push(JSON.parse(options.body));
        f.receipts.set(key, {id:randomUUID(), body:options.body});
      }
      if (f.mailMode === 'timeout') throw Error('simulated lost response');
      if (f.mailMode === 'badReceipt') return Response.json({result:'ok'});
      return Response.json({id:f.receipts.get(key).id});
    }
    assert.equal(u.origin, origin, 'fixtures must not use the network');
    if (u.pathname === '/__demo/monitor-drill') {
      assert.equal(headers.get('Authorization'),'Bearer ' + env.BOLT_DEMO_MONITOR_TOKEN);
      assert.equal(options.redirect, 'error');
      if (f.controlOutage) return new Response(null, {status:503});
      if (options.method === 'POST') {
        f.ackCount++;
        assert.deepEqual(JSON.parse(options.body), {id:f.drill.id, status:'sent'});
        if (f.ackMode === 'unavailable') return new Response(null, {status:503});
        if (f.ackMode === 'badAck') return Response.json({ok:true});
        f.drill.status = 'sent';
        if (f.ackMode === 'lostAfterAck') throw Error('lost acknowledgement');
      }
      return Response.json({drill:f.drill});
    }
    assert.equal(headers.has('Authorization'),false);
    assert.equal(options.method,'GET');
    if (!f.healthy) return new Response(null, {status:503});
    if (u.pathname === '/__demo/health') return Response.json({ready:true});
    assert.equal(u.pathname, '/api/v1/stores');
    return Response.json({error:'Acceso privado de demo requerido'}, {status:401});
  }
  f.run = (overrides={}) => runDemoAlertMonitor({...env, ...overrides}, {root, request, now:()=>f.now});
  return f;
}

test('fallo del control de ensayo no impide detectar caída ni recuperación de la demo', async t => {
  const f = await fixture(t);
  f.controlOutage = true;
  assert.equal((await f.run()).live, 'UP');
  f.healthy = false;
  const down = await f.run();
  assert.equal(down.live, 'DOWN'); assert.equal(down.drill,'CONTROL_UNAVAILABLE');
  await f.run(); f.healthy = true;
  await f.run(); await f.run();
  assert.equal(f.mails.length, 2);
  assert.match(f.mails[0].subject, /^\[BOLT DEMO\] Caída/);
  assert.match(f.mails[1].subject, /^\[BOLT DEMO\] Recuperación/);
  assert.deepEqual(f.mails[0].to, [env.BOLT_MONITOR_TO]);
});

test('dos correos de ensayo con referencia común, sin señal de caída real ni duplicado al perderse el acuse del panel', async t => {
  const f = await fixture(t);
  f.start();
  f.ackMode = 'badAck';
  assert.deepEqual(await f.run(), {code:3, live:'UP', drill:'ACK_PENDING'});
  const reference = f.drill.id.slice(0,8).toUpperCase();
  assert.equal(f.mails.length, 2);
  assert.match(f.mails[0].subject, /^\[PRUEBA BOLT DEMO\] Caída/);
  assert.match(f.mails[1].subject, /^\[PRUEBA BOLT DEMO\] Recuperación/);
  assert.ok(f.mails.every(mail => mail.subject.endsWith(reference)));
  f.ackMode = 'lostAfterAck'; await f.run(); await f.run();
  assert.equal(f.drill.status, 'sent');
  assert.equal(f.mails.length, 2);
  assert.equal(f.ackCount, 2);
});

test('reintenta con misma clave y contenido tras timeout o respuesta inválida; acuse sólo tras los dos IDs válidos', async t => {
  const f = await fixture(t);
  f.start(); f.mailMode = 'timeout';
  assert.equal((await f.run()).drill,'PENDING');
  assert.equal(f.mails.length,1); assert.equal(f.ackCount,0);
  f.mailMode = 'badReceipt'; assert.equal((await f.run()).drill,'PENDING');
  assert.equal(f.mails.length,1); assert.equal(f.ackCount,0);
  f.mailMode = 'normal'; assert.deepEqual(await f.run(), {code:0, live:'UP', drill:'SENT'});
  assert.equal(f.ackCount,1); assert.equal(f.mails.length,2);
  assert.equal(f.requests.filter(url=>url === 'https://api.resend.com/emails').length,4);
});

test('un resultado desconocido fuera de la vigencia del proveedor requiere conciliación; el monitor real sigue operando', async t => {
  const f = await fixture(t);
  f.start(); f.mailMode = 'timeout'; await f.run();
  f.now += 24 * 60 * 60 * 1000;
  f.mailMode = 'normal';
  assert.equal((await f.run()).drill,'RECONCILE');
  assert.equal(f.requests.filter(url=>url === 'https://api.resend.com/emails').length,1);
  f.healthy = false; await f.run(); f.healthy = true; await f.run();
  assert.equal(f.mails.length,3);
  assert.equal(f.ackCount,0);
  assert.equal(f.mails.filter(mail=>mail.subject.includes('[PRUEBA')).length,1);
});

test('bloquea configuración ajena a demo y volumen ausente antes de efectuar lecturas o envíos', async t => {
  const f = await fixture(t);
  for (const config of [{BOLT_MONITOR_ENABLED:'production'}, {RAILWAY_ENVIRONMENT_NAME:'production'},
      {BOLT_MONITOR_ORIGIN:'https://production.invalid'},
      {RAILWAY_ENVIRONMENT_ID:'dce615d0-3cae-42b2-bb0d-7677cc6c01e9'},
      {RAILWAY_ENVIRONMENT_ID:'other', RAILWAY_VOLUME_MOUNT_PATH:'/monitor-data'},
      {BOLT_MONITOR_TO:'primero@example.invalid,segundo@example.invalid'}]) {
    assert.equal((await f.run(config)).code, 2);
  }
  assert.equal(f.requests.length, 0);
  f.start(); f.drill.id = '../path';
  assert.equal((await f.run()).drill,'CONTROL_UNAVAILABLE');
  assert.equal(f.mails.length,0);
});
