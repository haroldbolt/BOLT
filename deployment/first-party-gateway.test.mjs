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
    res.setHeader('Set-Cookie', [...sourceCookies.map(c=>c+'; Path=/; HttpOnly; Secure; SameSite=Lax'), names.staff+'=invalid; Path=/; HttpOnly; Domain=demo.test; Secure; SameSite=Lax']);
    res.end(JSON.stringify(req.headers.cookie?.split('; ') ?? []));
  });
  const password = randomBytes(24).toString('hex'), origin = 'https://demo.test';
  const gateway = createDemoGateway({ origin, upstreamPort:await listen(upstream), password, sessionKey:randomBytes(32).toString('hex'),
    firstPartySessions:true, customerAuth:{enabled:true} });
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
  } finally {
    gateway.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([gateway,upstream].map(s=>new Promise(resolve=>s.close(resolve))));
  }
});
