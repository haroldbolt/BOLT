import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { test } from 'node:test';
import { createDemoGateway } from './demo-gateway.mjs';
import { renderR6Review } from './r6-review-page.mjs';

const acceptancePage = '<!doctype html><html lang="es"><title>Aceptación</title><h1>Revisión del piloto</h1></html>';
const origin = 'https://demo.example';
const report = {
  checkedAt: '2026-11-29T15:00:00.000Z',
  passed: true,
  steps: {
    baseline: true, outageReceived: true, retryDeduplicated: true, recoveryReceived: true, securityReceived: true,
  },
};

async function listen(server, t) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return server.address().port;
}

function request(port, path, { method = 'GET', headers, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path, headers: { Host: 'demo.example', ...headers } }, res => {
      let content = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { content += chunk; });
      res.once('error', reject);
      res.once('end', () => resolve({ status: res.statusCode, headers: res.headers, content }));
    });
    req.once('error', reject);
    req.end(body);
  });
}

for (const reviewPath of ['/demo/r6', '/demo/aceptacion']) {
  test(`el enlace ${reviewPath} vuelve al informe tras la clave de reunión, sin sesión de personal ni consultas al backend`, async t => {
    let backendCalls = 0;
    const backend = http.createServer((_req, res) => {
      backendCalls++;
      res.writeHead(503);
      res.end();
    });
    const password = randomBytes(24).toString('base64url');
    const gateway = createDemoGateway({
      origin, password, sessionKey: randomBytes(32).toString('hex'), upstreamPort: await listen(backend, t),
      firstPartySessions: true, r6Report: report, acceptancePage,
    });
    const port = await listen(gateway, t);
    const gate = await request(port, reviewPath);
    assert.match(gate.content, /Clave de la reunión/);
    assert.doesNotMatch(gate.content, /Verificado|Revisión del piloto/);
    const returnCookie = gate.headers['set-cookie'].find(cookie => cookie.startsWith('__Host-bolt_demo_return='));
    assert.ok(returnCookie, 'Safari debe volver al mismo informe después del formulario');
    const login = await request(port, '/__demo/login', {
      method: 'POST', headers: { Origin: origin, Cookie: returnCookie.split(';')[0] },
      body: new URLSearchParams({ password }).toString(),
    });
    assert.equal(login.status, 303);
    assert.equal(login.headers.location, reviewPath);
    const gateCookie = login.headers['set-cookie'].find(cookie => cookie.startsWith('__Host-bolt_demo='));
    assert.ok(gateCookie);
    assert.ok(login.headers['set-cookie'].every(cookie => /^__Host-bolt_demo(?:_return)?=/.test(cookie)));
    const headers = { Cookie: gateCookie.split(';')[0], Origin: origin };
    const view = await request(port, reviewPath, { headers });
    assert.equal(view.status, 200);
    assert.match(view.headers['cache-control'], /no-store/);
    assert.match(view.headers['content-type'], /text\/html/);
    assert.match(view.headers['content-security-policy'], /default-src 'none'/);
    if (reviewPath === '/demo/r6') {
      assert.equal(view.content.match(/>\s*Verificado\s*</g)?.length, 5);
    } else {
      assert.equal(view.content, acceptancePage);
    }
    assert.match(view.headers['content-security-policy'], /form-action 'none'/);
    assert.doesNotMatch(view.content, /<(?:script|form|button)\b|\/api\/v1\/|\/admin\/nuevo/i);
    assert.equal(view.headers['set-cookie'], undefined);
    const head = await request(port, reviewPath, { headers, method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.content, '');
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      assert.equal((await request(port, reviewPath, { headers, method })).status, 405);
    }
    assert.equal(backendCalls, 0);
  });
}

test('las dos vistas quedan cerradas cuando el ensayo está deshabilitado', async t => {
  const password = randomBytes(24).toString('base64url');
  const gateway = createDemoGateway({
    origin, password, sessionKey: randomBytes(32).toString('hex'), upstreamPort: 1, acceptancePage,
  });
  const port = await listen(gateway, t);
  const login = await request(port, '/__demo/login', {
    method: 'POST', headers: { Origin: origin }, body: new URLSearchParams({ password }).toString(),
  });
  const cookie = login.headers['set-cookie'].find(item => item.startsWith('__Host-bolt_demo=')).split(';')[0];
  for (const path of ['/demo/aceptacion', '/demo/r6']) {
    const anonymous = await request(port, path);
    assert.match(anonymous.content, /Clave de la reunión/);
    assert.equal(anonymous.headers['set-cookie'], undefined);
    const view = await request(port, path, { headers: { Cookie: cookie } });
    assert.equal(view.status, 404);
    assert.doesNotMatch(view.content, /Verificado|Revisión del piloto/);
  }
});

test('los resultados faltantes se distinguen en la vista y los detalles internos del ensayo no se publican', () => {
  const noReport = renderR6Review(null);
  assert.match(noReport, /Sin resultado/);
  assert.doesNotMatch(noReport, />\s*Verificado\s*</);
  const partial = renderR6Review({ ...report, steps: { baseline: true, outageReceived: false }, internalDetail: 'dato-interno-de-ensayo' });
  assert.equal(partial.match(/>Sin resultado</g)?.length, 3);
  assert.equal(partial.match(/>Sin verificar</g)?.length, 1);
  assert.equal(partial.match(/>Verificado</g)?.length, 1);
  assert.doesNotMatch(partial, /dato-interno-de-ensayo/);
  const invalidDate = renderR6Review({ ...report, checkedAt: 'sin-fecha' });
  assert.equal(invalidDate.match(/>Sin resultado</g)?.length, 5);
});
