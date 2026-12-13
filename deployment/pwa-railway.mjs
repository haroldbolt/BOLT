import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import { pathToFileURL } from 'node:url';
import { panelAllowsApi } from '../src/lib/panelSessionRoutes.mjs';

const panels = { cliente: 'cliente', admin: 'staff', conductor: 'driver' };
const customerOrderPage = /^\/(?:pedidos|(?:pedido|confirmacion)\/[A-Za-z0-9_-]+)\/?$/;
const hopHeaders = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

function endToEnd(headers) {
  const hop = new Set([...hopHeaders, ...(headers.connection ?? '').split(',').map(value => value.trim().toLowerCase())]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !hop.has(name)));
}

export function createPanelApp({ role, origin, upstream, directory }) {
  const panel = Object.hasOwn(panels, role) && panels[role];
  const publicUrl = new URL(origin);
  const backend = new URL(upstream);
  if (!panel || publicUrl.protocol !== 'https:' || publicUrl.origin !== origin || publicUrl.username || publicUrl.password ||
      backend.protocol !== 'http:' || backend.origin !== upstream || backend.username || backend.password) {
    throw Error('Configura el rol, su origen HTTPS y el origen HTTP privado del backend de BOLT.');
  }
  const app = express();
  app.disable('x-powered-by');
  app.get('/__panel/health', (_req, res) => res.json({ ready: true }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    if (role !== 'cliente') res.set('X-Robots-Tag', 'noindex, nofollow');
    if (req.get('Host') !== publicUrl.host) return res.sendStatus(421);
    const api = /^\/api(?:\/|$)/i.test(req.path);
    const catalog = req.path.startsWith('/uploads/catalog/');
    if (!api && !catalog) return next();
    if (api && !panelAllowsApi(panel, req.path, req.get('X-Bolt-Actor') === 'staff')) return res.sendStatus(404);
    if (catalog && (role === 'conductor' || !['GET', 'HEAD'].includes(req.method))) return res.sendStatus(404);

    const headers = endToEnd(req.headers);
    for (const name of Object.keys(headers)) {
      if (name === 'forwarded' || name.startsWith('x-forwarded-') ||
          ['cf-connecting-ip', 'x-real-ip', 'true-client-ip', 'x-client-ip'].includes(name)) delete headers[name];
    }
    headers.host = publicUrl.host;
    headers['x-forwarded-proto'] = 'https';
    const fail = () => {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else res.status(502).set('Cache-Control', 'no-store').json({ error: 'BOLT no pudo consultar el servicio de pedidos.' });
    };
    const request = http.request(backend, { path: req.originalUrl, method: req.method, headers }, response => {
      res.writeHead(response.statusCode, endToEnd(response.headers));
      response.on('error', fail).pipe(res);
    });
    request.setTimeout(30_000, () => request.destroy());
    request.on('error', fail);
    req.on('aborted', () => request.destroy());
    res.on('close', () => request.destroy());
    req.pipe(request);
  });
  app.use(express.static(directory, {
    setHeaders(res, filename) {
      const cache = path.relative(directory, filename).startsWith('assets' + path.sep);
      res.set('Cache-Control', cache ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  }));
  if (role === 'cliente') app.get(customerOrderPage, (_req, res) => res.sendFile('index.html', { root: directory }));
  app.use((_req, res) => res.sendStatus(404));
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { BOLT_PANEL, BOLT_PANEL_ORIGIN, BOLT_INTERNAL_API_ORIGIN, RAILWAY_PUBLIC_DOMAIN, PORT } = process.env;
  const directory = path.resolve('panel-dist');
  const { id } = JSON.parse(readFileSync(path.join(directory, 'manifest.webmanifest'), 'utf8'));
  if (id !== '/bolt-' + BOLT_PANEL) throw Error('El rol de Railway debe coincidir con el paquete instalado.');
  createPanelApp({
    role: BOLT_PANEL,
    origin: BOLT_PANEL_ORIGIN || 'https://' + RAILWAY_PUBLIC_DOMAIN,
    upstream: BOLT_INTERNAL_API_ORIGIN,
    directory,
  }).listen(Number(PORT || 8080), '0.0.0.0');
}
