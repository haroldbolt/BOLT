import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createDemoAlertDrill, alertPagePath, alertWorkerPath } from './demo-alert-drill.mjs';
import { runDemoAlertMonitor } from './demo-alert-monitor.mjs';
import { configureDemoSilenceWatch } from './demo-monitor-silence-mail.mjs';

const origin = 'https://bolt-demo-demo.up.railway.app';
const minute = 60_000;
const sender = 'BOLT Demo <watch@example.invalid>';
const recipient = 'guardia@example.invalid';
const env = {
  BOLT_DEMO_SILENCE_TO: recipient, BOLT_CUSTOMER_MAIL_FROM: sender,
  BOLT_DEMO_EMAIL_ALERTS: '1', BOLT_RESEND_API_KEY: 'watch-mail-fixture',
  RAILWAY_PROJECT_ID: 'fa8cef43-906d-43f5-9cb1-1df83719c747',
  RAILWAY_ENVIRONMENT_ID: 'dce615d0-3cae-42b2-bb0d-7677cc6c01e9',
  RAILWAY_SERVICE_ID: '87ef7d92-002f-42d8-8c6c-09ec48dcce7a',
  RAILWAY_ENVIRONMENT_NAME: 'demo', RAILWAY_VOLUME_MOUNT_PATH: '/data',
};

async function temporaryDirectory(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bolt-watch-transport-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  return dir;
}

test('el transporte solo se habilita en la web de demo y requiere un único destinatario', async t => {
  const privateDir = await temporaryDirectory(t);
  const options = {origin, privateDir, request: () => assert.fail('Solicitud externa inesperada')};
  assert.equal(configureDemoSilenceWatch({...env, BOLT_DEMO_SILENCE_TO: ''}, options), undefined);
  for (const override of [
    {RAILWAY_PROJECT_ID: 'other'}, {RAILWAY_ENVIRONMENT_ID: 'other'}, {RAILWAY_SERVICE_ID: 'other'},
    {RAILWAY_ENVIRONMENT_NAME: 'production'}, {BOLT_DEMO_EMAIL_ALERTS: '0'},
    {RAILWAY_VOLUME_MOUNT_PATH: '/another-volume'}, {NODE_TLS_REJECT_UNAUTHORIZED: '0'},
    {BOLT_RESEND_API_KEY: ''}, {BOLT_CUSTOMER_MAIL_FROM: 'a@example.invalid\nBcc: b@example.invalid'},
    {BOLT_DEMO_SILENCE_TO: recipient + ',another@example.invalid'},
  ]) {
    assert.throws(() => configureDemoSilenceWatch({...env, ...override}, options), /INVALID_DEMO_WATCH_CONFIGURATION/);
  }
  assert.throws(() => configureDemoSilenceWatch(env, {...options, origin:'https://production.example.invalid'}),
    /INVALID_DEMO_WATCH_CONFIGURATION/);
  assert.deepEqual(await fs.readdir(privateDir), []);
});

test('el proceso web detecta la falta de señal y envía el correo con el monitor detenido y Safari cerrado', async t => {
  const privateDir = await temporaryDirectory(t);
  const workerRoot = await temporaryDirectory(t);
  const token = randomBytes(32).toString('hex');
  const workerEnv = {BOLT_MONITOR_ORIGIN:origin, BOLT_MONITOR_ENABLED:'demo', BOLT_MONITOR_STATE_DIR:'/monitor-data',
    BOLT_MONITOR_FROM:'worker@example.invalid', BOLT_MONITOR_TO:'simulacion@example.invalid',
    BOLT_MONITOR_RESEND_KEY:'worker-mail-fixture', BOLT_DEMO_MONITOR_TOKEN:token};
  const mails = [], polls = [];
  let instant = Date.UTC(2026, 10, 29, 13);
  const now = () => instant;
  async function mail(url, options, key) {
    assert.equal(new URL(url).href, 'https://api.resend.com/emails');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer ' + key);
    const message = JSON.parse(options.body);
    mails.push({key:options.headers['Idempotency-Key'], ...message});
    return Response.json({id:randomUUID()});
  }
  function openWatch() {
    return configureDemoSilenceWatch(env, {origin, privateDir, now,
      request:(url, options) => mail(url, options, env.BOLT_RESEND_API_KEY)});
  }
  let watch = openWatch();
  const file = path.join(privateDir, 'previous-drill.json');
  let serve = createDemoAlertDrill({file, token, now, silenceWatch:watch});
  async function route(method, url, headers, body, isWorker) {
    const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {method, url, headers});
    let status, responseHeaders, result;
    await serve(req, {
      setHeader() {},
      writeHead(code, fields) { status = code; responseHeaders = fields; },
      end(body) { result = body; },
    }, isWorker);
    return new Response(result, {status, headers:responseHeaders});
  }
  const run = () => runDemoAlertMonitor(workerEnv, {root:workerRoot, now, async request(url, options) {
    const target = new URL(url);
    if (target.href === 'https://api.resend.com/emails') return mail(url, options, workerEnv.BOLT_MONITOR_RESEND_KEY);
    assert.equal(target.origin, origin);
    if (target.pathname === '/__demo/health') return Response.json({ready:true});
    if (target.pathname === '/api/v1/stores') return Response.json({error:'Acceso privado de demo requerido'}, {status:401});
    assert.equal(target.pathname, alertWorkerPath);
    const method = options.method ?? 'GET';
    polls.push(method);
    return route(method, target.pathname, Object.fromEntries(new Headers(options.headers)), options.body, true);
  }});
  assert.deepEqual(await run(), {code:0, live:'UP', drill:'IDLE'});
  assert.equal(watch.snapshot().lastSeenAt, instant);

  const start = body => route('POST', alertPagePath, {'content-type':'application/x-www-form-urlencoded'}, body, false);
  assert.equal((await start('scope=silence&previous=initial')).status, 303);
  assert.equal((await start('previous=initial')).status, 303);
  const ref = watch.snapshot().drill.id.slice(0, 8).toUpperCase();
  instant += 5 * minute;
  assert.deepEqual(await run(), {code:0, live:'UP', drill:'SENT'});
  assert.deepEqual(polls, ['GET','GET','POST']);
  assert.equal(mails.length, 2);
  assert.deepEqual(mails.map(m => m.to), [[workerEnv.BOLT_MONITOR_TO], [workerEnv.BOLT_MONITOR_TO]]);
  instant += 5 * minute;
  assert.deepEqual(await run(), {code:0, live:'UP', drill:'IDLE'});

  // A restarted gateway reads the private volume and the clock advances without user or worker requests.
  watch = openWatch();
  serve = createDemoAlertDrill({file, token, now, silenceWatch:watch});
  instant += 2 * minute;
  await watch.tick();
  assert.equal(mails.length, 3);
  const simulated = mails[2];
  assert.equal(simulated.subject, '[PRUEBA BOLT DEMO] Monitor sin señal · ' + ref);
  assert.ok(simulated.text.includes(ref));
  assert.deepEqual(simulated.to, [recipient]);
  assert.equal(simulated.from, sender);
  assert.equal(watch.snapshot().live, null);

  instant += 10 * minute;
  await watch.tick();
  const live = watch.snapshot().live;
  assert.equal(live.status, 'sent');
  const liveRef = live.id.slice(0, 8).toUpperCase();
  assert.notEqual(live.id, watch.snapshot().drill.id);
  assert.equal(mails.length, 4);
  assert.equal(mails[3].subject, '[BOLT DEMO] Monitor sin señal · ' + liveRef);
  assert.ok(mails[3].text.includes(liveRef));
  assert.deepEqual(mails[3].to, [recipient]);
  assert.equal(mails[3].from, sender);
  assert.equal(new Set(mails.map(m => m.key)).size, 4);
  assert.deepEqual(await run(), {code:0, live:'UP', drill:'IDLE'});
  await openWatch().tick();
  assert.equal(mails.length, 4);
});
