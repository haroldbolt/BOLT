import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { custodianPath } from './demo-custodian-page.mjs';
import { createDemoGateway } from './demo-gateway.mjs';
import { createRecoveryDrill, isRecoveryDemo, recoveryPath } from './demo-coordination-recovery.mjs';

test('solo se habilita en el servicio web de la demo de reuniones', () => {
  const origin = 'https://bolt-demo-demo.up.railway.app';
  const env = {
    RAILWAY_PROJECT_ID:'fa8cef43-906d-43f5-9cb1-1df83719c747',
    RAILWAY_ENVIRONMENT_ID:'dce615d0-3cae-42b2-bb0d-7677cc6c01e9',
    RAILWAY_SERVICE_ID:'87ef7d92-002f-42d8-8c6c-09ec48dcce7a',
    RAILWAY_ENVIRONMENT_NAME:'demo',
  };
  assert.equal(isRecoveryDemo(env,origin), true);
  assert.equal(isRecoveryDemo(env,'https://bolt.example'), false);
  for (const key of Object.keys(env)) assert.equal(isRecoveryDemo({...env,[key]:'other'},origin),false);
});

async function gatewayFixture(t, recoveryDrill, upstreamPort = 1) {
  const origin = 'https://demo.example';
  const password = randomBytes(24).toString('base64url');
  const server = createDemoGateway({origin, password, sessionKey:randomBytes(24).toString('hex'), upstreamPort, recoveryDrill});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const call = (path, options = {}) => new Promise((resolve, reject) => {
    const request = http.request({host:'127.0.0.1', port:server.address().port, path, method:options.method || 'GET',
      headers:{Host:'demo.example', 'Content-Type':'application/x-www-form-urlencoded', ...options.headers}}, async response => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        const headers = new Headers();
        for (let i = 0; i < response.rawHeaders.length; i += 2) headers.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
        resolve(new Response(Buffer.concat(chunks), {status:response.statusCode, headers}));
      } catch (error) { reject(error); }
    });
    request.on('error', reject);
    request.end(options.body?.toString());
  });
  return {call, origin, password};
}

test('la ficha privada conserva el retorno y ejecuta los dos recorridos reales en procesos aislados', async t => {
  const {call, origin, password} = await gatewayFixture(t, createRecoveryDrill());
  const gate = await call(recoveryPath);
  assert.match(await gate.text(), /Clave de la reunión/);
  const login = await call('/__demo/login',{method:'POST',headers:{Origin:origin,Cookie:gate.headers.getSetCookie()[0].split(';')[0]},body:new URLSearchParams({password})});
  assert.equal(login.status,303);
  assert.equal(login.headers.get('location'), recoveryPath);
  const Cookie = login.headers.getSetCookie()[0].split(';')[0];
  const page = await call(recoveryPath,{headers:{Cookie}});
  const html = await page.text();
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  assert.ok(page.headers.get('content-security-policy').includes("'sha256-" + createHash('sha256').update(script).digest('base64') + "'"));
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const post = (mode, site = origin) => call(recoveryPath,{method:'POST',headers:{Cookie,Origin:site},body:new URLSearchParams({mode})});
  assert.equal((await post('backup','https://other.example')).status,403);
  assert.equal((await post('other')).status,400);
  for (const [mode,count] of [['backup',6],['custody',7]]) {
    const result = await post(mode);
    assert.equal(result.status,200);
    const data = await result.json();
    assert.deepEqual(Object.keys(data).sort(), ['checks','mode','reference']);
    assert.match(data.reference,/^[A-F0-9]{8}$/);
    assert.equal(data.mode,mode);
    assert.equal(data.checks.length,count);
    assert.ok(data.checks.every(check => check.ok === true));
  }
});

test('la herramienta de los custodios exige la clave, sirve solo HTML local y nunca envía datos al backend', async t => {
  let forwarded = 0;
  const backend = http.createServer((_req, res) => { forwarded++; res.writeHead(418); res.end(); });
  backend.listen(0,'127.0.0.1');
  await once(backend,'listening');
  t.after(() => new Promise(resolve => backend.close(resolve)));
  const {call, origin, password} = await gatewayFixture(t, createRecoveryDrill(), backend.address().port);

  const gate = await call(custodianPath);
  assert.match(await gate.text(), /Clave de la reunión/);
  const continuation = gate.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-bolt_demo_return='));
  assert.ok(continuation);
  const login = await call('/__demo/login', {method:'POST', headers:{Origin:origin,Cookie:continuation.split(';')[0]},
    body:new URLSearchParams({password})});
  assert.equal(login.status,303);
  assert.equal(login.headers.get('location'),custodianPath);
  const Cookie = login.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-bolt_demo=')).split(';')[0];
  const view = await call(custodianPath,{headers:{Cookie}});
  assert.equal(view.status,200);
  assert.equal(view.headers.get('cache-control'),'no-store');
  assert.equal(view.headers.get('referrer-policy'),'no-referrer');
  assert.match(view.headers.get('content-type'),/^text\/html/);
  assert.deepEqual(view.headers.getSetCookie(),[]);
  const html = await view.text();
  assert.match(html,/<h1>Clave de custodia de BOLT<\/h1>/);
  const scripts = [...html.matchAll(/<script>([\s\S]+?)<\/script>/gi)];
  assert.equal(scripts.length,1);
  const hash = "'sha256-" + createHash('sha256').update(scripts[0][1]).digest('base64') + "'";
  assert.ok(html.includes("script-src " + hash), 'La política offline debe coincidir con el script hospedado');
  const csp = view.headers.get('content-security-policy').split(';').map(item => item.trim());
  for (const directive of ["default-src 'none'","script-src " + hash,"connect-src 'none'","form-action 'none'","frame-ancestors 'none'","base-uri 'none'"]) {
    assert.ok(csp.includes(directive),directive);
  }
  const head = await call(custodianPath,{method:'HEAD',headers:{Cookie}});
  assert.equal(head.status,200);
  assert.equal(await head.text(),'');
  assert.equal(head.headers.get('content-security-policy'),view.headers.get('content-security-policy'));
  for (const method of ['POST','PUT','PATCH','DELETE','OPTIONS']) {
    const response = await call(custodianPath,{method,headers:{Cookie, Origin:origin}});
    assert.equal(response.status,405);
    assert.equal(response.headers.get('allow'),'GET, HEAD');
  }
  assert.equal((await call(custodianPath,{method:'POST',headers:{Cookie,Origin:'https://other.example'}})).status,403);
  assert.equal((await call(custodianPath + '/guardar',{method:'POST',headers:{Cookie,Origin:origin}})).status,404);
  assert.equal(forwarded,0);
});

test('otra instalación del gateway no publica el creador de claves', async t => {
  const {call, origin, password} = await gatewayFixture(t, undefined);
  const gate = await call(custodianPath);
  assert.equal(gate.headers.getSetCookie().length,0);
  const login = await call('/__demo/login',{method:'POST',headers:{Origin:origin},body:new URLSearchParams({password})});
  const Cookie = login.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-bolt_demo=')).split(';')[0];
  assert.equal((await call(custodianPath,{headers:{Cookie}})).status,404);
});
