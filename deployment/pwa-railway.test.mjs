import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createPanelApp } from './pwa-railway.mjs';

test('los tres servicios publican su propia interfaz y entregan solo sus rutas al backend', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bolt-role-gate-'));
  const servers = [];
  async function listen(server) {
    server.listen(0, '127.0.0.1');
    servers.push(server);
    await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
  }

  const seen = [];
  try {
    const upstream = await listen(http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      seen.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
      if (req.url.endsWith('/events')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(': connected\n\n');
        res.end('data: changed\n\n');
        return;
      }
      res.setHeader('Set-Cookie', ['__Host-bolt_fixture=present; Path=/; Secure; HttpOnly', 'test=one; Path=/']);
      res.end('backend');
    }));
    await writeFile(path.join(dir, 'index.html'), '<title>Prueba de panel</title>');
    const paths = {
      cliente: '/api/v1/orders/BP-FICTICIO',
      admin: '/api/v1/bolt-admin/orders/events',
      conductor: '/api/v1/driver/assignments',
    };
    for (const [role, apiPath] of Object.entries(paths)) {
      const origin = `https://${role}.bolt.invalid`;
      const serverUrl = await listen(http.createServer(createPanelApp({ role, upstream, origin, directory: dir })));
      const request = (url, { body, ...options } = {}) => new Promise((resolve, reject) => {
        const req = http.request(serverUrl + url, {
          ...options, headers: { Host: new URL(origin).host, ...options.headers },
        }, async response => {
          try {
            const chunks = [];
            for await (const chunk of response) chunks.push(chunk);
            resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString() });
          } catch (error) { reject(error); }
        });
        req.on('error', reject).end(body);
      });
      assert.equal((await request('/')).status, 200);
      assert.equal((await request('/__panel/health')).status, 200);
      assert.equal((await request('/', { headers: { Host: 'other.bolt.invalid' } })).status, 421);
      assert.equal((await request('/pedido/BP-FICTICIO')).status, role === 'cliente' ? 200 : 404);
      const count = seen.length;
      for (const [other, otherPath] of Object.entries(paths)) {
        if (other !== role) assert.equal((await request(otherPath)).status, 404);
      }
      assert.equal((await request('/api/v1/health', { headers: { Host: 'other.bolt.invalid' } })).status, 421);
      assert.equal(seen.length, count);
      const response = await request(apiPath, { headers: {
        Origin: origin, Cookie: 'test=one', 'X-Forwarded-Proto': 'http', 'X-Forwarded-For': '203.0.113.20',
      } });
      assert.equal(response.status, 200);
      const { headers } = seen.at(-1);
      assert.equal(headers.host, new URL(origin).host);
      assert.equal(headers.origin, origin);
      assert.equal(headers.cookie, 'test=one');
      assert.equal(headers['x-forwarded-proto'], 'https');
      assert.equal(headers['x-forwarded-for'], undefined);
      if (role === 'admin') assert.equal(response.body, ': connected\n\ndata: changed\n\n');
      else assert.equal(response.headers['set-cookie'].length, 2);

      const event = '{"status":"DELIVERED"}';
      const webhook = await request('/api/v1/webhooks/rappi-cargo', { method: 'POST', body: event });
      assert.equal(webhook.status, role === 'cliente' ? 200 : 404);
      if (role === 'cliente') assert.equal(seen.at(-1).body, event);
    }
  } finally {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    await rm(dir, { force: true, recursive: true });
  }
});
