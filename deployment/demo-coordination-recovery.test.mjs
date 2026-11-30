import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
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

test('la ficha privada conserva el retorno y ejecuta los dos recorridos reales en procesos aislados', async t => {
  const origin = 'https://demo.example';
  const password = randomBytes(24).toString('base64url');
  const server = createDemoGateway({origin, password, sessionKey:randomBytes(24).toString('hex'), upstreamPort:1, recoveryDrill:createRecoveryDrill()});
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
