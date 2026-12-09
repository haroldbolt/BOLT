import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { createDemoGateway } from './demo-gateway.mjs';

test('the demo gateway selects the actor for sessions, shared orders, private photos and responses', async () => {
  const listen = async server => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; };
  const names = { staff:'__Host-bolt_staff_demo', driver:'__Host-bolt_driver_demo', guest:'__Host-bolt_guest_demo', client:'__Secure-bolt_customer.session_token' };
  const sourceCookies = Object.values(names).map(name => name+'=fixture');
  const upstream = http.createServer((req,res) => {
    if (req.url === '/api/v1/bolt-admin/session') {
      const role = req.headers.cookie === names.staff + '=coordinator' ? 'COORDINACION'
        : req.headers.cookie === names.staff + '=store' ? 'SEDE' : null;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ actor: role ? { role } : null }));
    }
    res.setHeader('Set-Cookie', [...sourceCookies.map(c=>c+'; Path=/; HttpOnly; Secure; SameSite=Lax'), names.staff+'=invalid; Path=/; HttpOnly; Domain=demo.test; Secure; SameSite=Lax']);
    res.end(JSON.stringify(req.headers.cookie?.split('; ') ?? []));
  });
  const password = randomBytes(24).toString('hex'), origin = 'https://demo.test';
  const gateway = createDemoGateway({ origin, upstreamPort:await listen(upstream), password, sessionKey:randomBytes(32).toString('hex'),
    firstPartySessions:true, customerAuth:{enabled:true}, cargoTrackingPreview:true,
    alertDrill: (_req, res) => res.end('Ensayo de avisos'), recoveryDrill: (_req, res) => res.end('Ensayo de recuperación') });
  const port = await listen(gateway);
  const request = (path, method, headers, body) => new Promise((resolve,reject) => {
    const q=http.request({host:'127.0.0.1',port,path,method,headers:{Host:'demo.test', Origin:origin,...headers}},r=>{
      let body=''; r.setEncoding('utf8').on('data',s=>body+=s).on('end',()=>resolve({status:r.statusCode,cookies:r.headers['set-cookie']||[],body}));
    }); q.on('error',reject);q.end(body);
  });
  try {
    const gate = await request('/__demo/login','POST',{},new URLSearchParams({password}).toString());
    assert.equal(gate.status,303);
    const Cookie = [gate.cookies[0].split(';')[0], ...sourceCookies, '__Host-bolt_guest_other=foreign','ignored=foreign'].join('; ');
    const cases = [
      ['/api/v1/auth/mfa/verify',['staff']], ['/api/v1/driver/profile',['driver']],
      ['/api/v1/guest/orders',['guest']], ['/api/customer/me',['client']],
      ['/api/v1/orders/fixture/entrance-photo',['guest','client']],
      ['/api/v1/orders/fixture',['staff'],true],
      ['/api/customer/orders/fixture/link',['guest','client']], ['/api/v1/catalog',[]]
    ];
    for(const [path,roles,staff] of cases) {
      const r=await request(path,'GET',{Cookie,...(staff && {'X-Bolt-Actor':'staff'})});
      const expected=roles.map(role=>names[role]+'=fixture').sort();
      assert.deepEqual(JSON.parse(r.body).sort(),expected,path);
      assert.deepEqual(r.cookies.map(c=>c.split(';')[0]).sort(),expected,path);
    }
    const meeting = gate.cookies[0].split(';')[0];
    const coordinator = { Cookie: `${meeting}; ${names.staff}=coordinator` };
    const store = { Cookie: `${meeting}; ${names.staff}=store` };
    const customerAndDriver = { Cookie: [meeting, ...sourceCookies.filter(cookie => !cookie.startsWith(names.staff + '='))].join('; ') };
    const tools = '/__demo/herramientas';
    const review = await request('/__demo', 'GET', customerAndDriver);
    assert.deepEqual([...review.body.matchAll(/<a\b[^>]* href="([^"]+)"/g)].map(match => match[1]), ['/', '/admin/nuevo/', '/conductor']);
    assert.match((await request('/demo/recuperacion-coordinacion', 'GET', {Cookie:meeting})).body, /Ensayo de recuperación/);
    const restricted = [tools, '/demo/avisos', '/demo/pedido-suba', '/demo/seguimiento-cargo',
      '/api/v1/simulation/customer-checkout', '/api/v1/simulation/seguimiento-cargo/'];
    for (const path of restricted) {
      assert.equal((await request(path, 'GET', customerAndDriver)).status, 401, path);
      assert.equal((await request(path, 'GET', store)).status, 403, path);
      assert.equal((await request(path, 'GET', coordinator)).status, 200, path);
    }
    assert.equal((await request('/demo/avisos', 'POST', store)).status, 403);
    assert.equal((await request('/api/v1/simulation/customer-checkout', 'POST', customerAndDriver)).status, 401);
    assert.equal((await request('/demo/efectivo', 'GET', customerAndDriver)).status, 200);
    const toolPage = await request(tools, 'GET', coordinator);
    assert.match(toolPage.body, /href="\/demo\/avisos"/);
    assert.match(toolPage.body, /href="\/demo\/seguimiento-cargo"/);
    assert.match(toolPage.body, /href="\/demo\/pedido-suba"/);
  } finally {
    gateway.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([gateway,upstream].map(s=>new Promise(resolve=>s.close(resolve))));
  }
});
