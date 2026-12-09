import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createDemoGateway } from './demo-gateway.mjs';
import { alertPagePath, alertWorkerPath, createDemoAlertDrill } from './demo-alert-drill.mjs';

const origin = 'https://demo.example';
const form = { origin, 'content-type': 'application/x-www-form-urlencoded' };

function fixture(t, enabled = true, createWatch) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bolt-alert-gate-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'drill.json');
  const password = randomBytes(24).toString('hex'), sessionKey = randomBytes(32).toString('hex'), token = randomBytes(32).toString('hex');
  let instant = Date.parse('2026-11-29T10:00:00.000Z');
  let watch;
  const make = () => {
    watch = createWatch?.({file: path.join(directory, 'silence.json'), now: () => instant});
    return createDemoGateway({
      origin, password, sessionKey, upstreamPort: 1,
      alertDrill: enabled ? createDemoAlertDrill({ file, token, now: () => instant, silenceWatch: watch }) : undefined,
    }).listeners('request')[0];
  };
  let handler = make();
  // Exercise the HTTP gateway handler, including signed demo cookies and the return path.
  // No monitor, SMTP/Resend transport, upstream application or customer data is needed.
  async function request(method, url, headers = {}, body = '') {
    const req = Object.assign(Readable.from([Buffer.from(body)]), { method, url, headers: { host:'demo.example', ...headers } });
    const result = { status: 0, headers: {}, body: '' };
    const res = {
      setHeader(name, value) { result.headers[name.toLowerCase()] = value; },
      writeHead(status, items = {}) { result.status = status; for (const [name,value] of Object.entries(items)) this.setHeader(name,value); },
      end(data = '') { result.body = data; },
    };
    await handler(req,res);
    return result;
  }
  return {
    file, token, request, get watch() { return watch; },
    restart() { handler = make(); },
    advance(ms) { instant += ms; },
    async login() {
      const gate = await request('GET', alertPagePath);
      assert.match(gate.body,/Clave de la reunión/);
      const cookie = gate.headers['set-cookie']?.split(';')[0];
      const response = await request('POST', '/__demo/login', { ...form, ...(cookie && {cookie}) }, new URLSearchParams({password}).toString());
      assert.equal(response.status,303);
      if (enabled) assert.equal(response.headers.location,alertPagePath);
      return response.headers['set-cookie'][0].split(';')[0];
    },
  };
}

test('ensayo de dos correos: solicitud única, reinicio, confirmación idempotente y plazo entre ensayos', async t => {
  const f = fixture(t), cookie = await f.login(), visitor = { cookie, ...form };
  const monitor = { authorization: 'Bearer ' + f.token, 'content-type': 'application/json' };
  const page = () => f.request('GET', alertPagePath, {cookie});
  const start = previous => f.request('POST', alertPagePath, visitor, 'previous=' + previous);
  const current = async () => JSON.parse((await f.request('GET', alertWorkerPath, monitor)).body).drill;
  const sent = id => f.request('POST', alertWorkerPath, monitor, JSON.stringify({id,status:'sent'}));
  assert.equal(await current(),null);
  const before = await page();
  assert.match(before.body,/Enviar los dos avisos de prueba/);
  assert.match(before.headers['content-security-policy'],/form-action 'self'/);
  assert.equal(before.headers['referrer-policy'],'strict-origin');
  assert.equal(before.headers['cache-control'],'no-store');
  assert.doesNotMatch((await f.request('GET','/__demo',{cookie})).body,/href="\/demo\/avisos"/);
  const replies = await Promise.all([start('initial'), start('initial')]);
  assert.ok(replies.every(reply => reply.status === 303 && reply.headers.location === alertPagePath));
  const requested = await current();
  assert.equal(requested.status,'requested');
  assert.equal(Object.keys(requested).length,3);
  assert.equal(fs.statSync(f.file).mode & 0o777,0o600);
  assert.match((await page()).body,new RegExp(requested.id.slice(0,8).toUpperCase()));
  assert.doesNotMatch((await page()).body,/<form /);
  f.restart();
  assert.deepEqual(await current(), requested);
  assert.equal((await sent(randomUUID())).status,409);
  assert.equal((await sent(requested.id)).status,200);
  assert.equal((await sent(requested.id)).status,200);
  assert.equal((await current()).status,'sent');
  assert.match((await page()).body,/servicio de correo aceptó los dos avisos/);
  f.restart();
  await start(requested.id);
  assert.equal((await current()).id,requested.id);
  f.advance(10*60_000);
  await start('initial'); // replay of the first form, even after cooldown
  assert.equal((await current()).id,requested.id);
  await start(requested.id);
  const second = await current();
  assert.notEqual(second.id,requested.id);
  f.advance(24*60*60_000);
  assert.equal(await current(),null);
  assert.match((await page()).body,/Venció el plazo/);
  assert.equal((await sent(second.id)).status,409);
  await start(second.id);
  assert.notEqual((await current()).id,second.id);
});

test('el token solo permite consultar y confirmar ensayos; la clave de reunión solo permite iniciarlos', async t => {
  const f = fixture(t), cookie = await f.login();
  const m = { authorization: 'Bearer '+f.token, 'content-type':'application/json' };
  const get = headers => f.request('GET',alertWorkerPath,headers);
  assert.equal((await get({})).status,401);
  assert.equal((await get({cookie})).status,403);
  assert.equal((await get({...m,cookie})).status,403);
  assert.equal((await get({...m,origin})).status,403);
  assert.equal((await get({...m,host:'another.example'})).status,421);
  assert.equal((await f.request('POST',alertWorkerPath,{},'{}')).status,401);
  assert.equal((await get({...m,authorization:'Bearer '+randomUUID()})).status,401);
  assert.equal((await f.request('GET','/api/v1/admin/observability',m)).status,401);
  assert.match((await f.request('GET',alertPagePath,m)).body,/Clave de la reunión/);
  assert.match((await f.request('POST',alertPagePath,form,'previous=initial')).body,/Clave de la reunión/);
  assert.equal((await f.request('POST',alertPagePath,{cookie},'previous=initial')).status,403);
  assert.equal((await f.request('POST',alertPagePath,{cookie,...form,origin:'https://other.example'},'previous=initial')).status,403);
  for (const invalid of ['previous=no','previous=initial&previous=initial','previous=initial&to=test','']) {
    assert.equal((await f.request('POST',alertPagePath,{cookie,...form},invalid)).status,400);
  }
  assert.equal((await f.request('POST',alertPagePath,{cookie,...form},'x'.repeat(513))).status,413);
  assert.equal((await f.request('POST',alertPagePath,{cookie,...form},'scope=silence&previous=initial')).status,404);
  assert.equal((await f.request('PUT',alertPagePath,{cookie,origin})).status,405);
  const key = randomUUID();
  for (const invalid of [{id:key,status:'sent',to:'person@example.invalid'},{id:'x',status:'sent'},{id:key,status:'requested'},null,[]]) {
    assert.equal((await f.request('POST',alertWorkerPath,m,JSON.stringify(invalid))).status,400);
  }
  assert.equal((await f.request('POST',alertWorkerPath,m,'x')).status,400);
  assert.equal((await f.request('POST',alertWorkerPath,{authorization:m.authorization},'{}')).status,415);
  assert.equal((await f.request('DELETE',alertWorkerPath,m)).status,405);
  assert.deepEqual(JSON.parse((await get(m)).body),{drill:null});
  fs.writeFileSync(f.file, 'invalid');
  assert.equal((await get(m)).status,503);
  assert.equal((await f.request('POST',alertPagePath,{cookie,...form},'previous=initial')).status,503);
  assert.equal(fs.readFileSync(f.file,'utf8'),'invalid');
  const off = fixture(t,false);
  assert.equal((await off.request('GET',alertWorkerPath,m)).status,404);
  assert.equal((await off.request('GET',alertPagePath,{cookie:await off.login()})).status,404);
});

test('solo la consulta autorizada del monitor registra una señal; el ensayo usa sesión, origen y formulario propios', async t => {
  let count = 0;
  const starts = [];
  const f = fixture(t, true, () => ({
    heartbeat() { count++; },
    snapshot() { return {lastSeenAt: null, drill: null, live: null, canStart: false}; },
    start(previous) { starts.push(previous); },
  }));
  const cookie = await f.login();
  const auth = { authorization: 'Bearer ' + f.token };
  const visitor = { cookie, ...form };
  const body = 'scope=silence&previous=initial';
  const post = (headers, value = body) => f.request('POST', alertPagePath, headers, value);
  const page = await f.request('GET', alertPagePath, {cookie});
  assert.match(page.body, /Esperando la primera señal/);
  assert.doesNotMatch(page.body, /<button>Probar silencio del monitor/);
  assert.equal((await f.request('HEAD', alertPagePath, {cookie})).body, '');
  assert.match((await post(form)).body, /Clave de la reunión/);
  assert.equal((await post({...visitor, origin: 'https://otra.example'})).status, 403);
  assert.equal((await post({cookie})).status, 403);
  for (const invalid of ['scope=silence', 'scope=desconocido&previous=initial', body+'&scope=silence',
    body+'&to=other', body+'&previous=initial', 'previous=bad&scope=silence']) {
    assert.equal((await post(visitor, invalid)).status, 400);
  }
  assert.deepEqual(starts, []);
  assert.equal((await f.request('GET', alertWorkerPath, {})).status, 401);
  assert.equal((await f.request('GET', alertWorkerPath, {authorization: 'Bearer '+randomUUID()})).status, 401);
  assert.equal((await f.request('GET', alertWorkerPath, {...auth, cookie})).status, 403);
  assert.equal((await f.request('GET', alertWorkerPath, {...auth, origin})).status, 403);
  assert.equal((await f.request('HEAD', alertWorkerPath, auth)).status, 405);
  assert.equal((await f.request('POST', alertWorkerPath, {...auth, 'content-type':'application/json'}, '{}')).status, 400);
  assert.equal(count, 0);
  assert.equal((await f.request('GET', alertWorkerPath, auth)).status, 200);
  assert.equal(count, 1);
  fs.writeFileSync(f.file,'invalid');
  assert.equal((await f.request('GET', alertWorkerPath, auth)).status, 503);
  assert.equal(count, 1);
});

test('el ensayo de silencio conserva la referencia tras recargar y reiniciar sin iniciar el ensayo de dos correos', async t => {
  const { createSilenceWatch } = await import('./demo-monitor-silence.mjs');
  const sends = [];
  const f = fixture(t, true, options => createSilenceWatch({...options, send: async event => { sends.push(event); } }));
  const cookie = await f.login();
  const monitor = {authorization: 'Bearer ' + f.token};
  const page = () => f.request('GET', alertPagePath, {cookie});
  const heartbeat = () => f.request('GET', alertWorkerPath, monitor);
  const start = () => f.request('POST', alertPagePath, {cookie, ...form}, 'scope=silence&previous=initial');
  assert.equal((await heartbeat()).status, 200);
  assert.match((await page()).body, /<button>Probar silencio del monitor/);
  const started = await Promise.all([start(), start()]);
  assert.ok(started.every(r => r.status === 303 && r.headers.location === alertPagePath + '#silencio'));
  const reference = f.watch.snapshot().drill.id.slice(0,8).toUpperCase();
  const pending = await page();
  assert.ok(pending.body.includes(reference));
  assert.match(pending.body, /Ensayo en curso/);
  assert.match(pending.body, /<button>Enviar los dos avisos de prueba/);
  f.restart();
  for (let i = 0; i < 2; i++) {
    f.advance(5 * 60_000);
    assert.deepEqual(JSON.parse((await heartbeat()).body), {drill: null});
  }
  f.advance(2 * 60_000);
  await page();
  assert.equal(sends.length, 0);
  await f.watch.tick();
  await f.watch.tick();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].kind, 'drill');
  assert.equal(sends[0].id.slice(0,8).toUpperCase(), reference);
  const after = await page();
  assert.match(after.body, /servicio de correo aceptó el aviso de silencio/);
  assert.ok(after.body.includes(reference));
});

test('un fallo de registro o lectura de señales conserva el recorrido anterior del monitor', async t => {
  const f = fixture(t, true, () => ({
    heartbeat() { throw Error('Error fixture'); },
    snapshot() { throw Error('Error fixture'); },
  }));
  const worker = await f.request('GET', alertWorkerPath, { authorization: 'Bearer ' + f.token });
  assert.equal(worker.status, 200);
  assert.deepEqual(JSON.parse(worker.body), {drill: null});
  const page = await f.request('GET', alertPagePath, {cookie: await f.login()});
  assert.match(page.body, /<button>Enviar los dos avisos de prueba/);
  assert.doesNotMatch(page.body, /Error fixture/);
  assert.match(page.body, /temporalmente fuera de servicio/);
});
