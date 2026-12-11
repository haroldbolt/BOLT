/** Private staging gateway. The existing BOLT simulator remains loopback-only. */
import http from 'node:http';
import { guestCookieRoute, orderApi, privateActorRoute, scopedSessionCookieName } from '../src/lib/panelSessionRoutes.mjs';
import crypto from 'node:crypto';
import { adminEntry, adminEntryPath as adminPreviewPath } from './admin-entry.mjs';
import { renderR6Review } from './r6-review-page.mjs';
import { alertPagePath, alertWorkerPath } from './demo-alert-drill.mjs';

import { custodianPath, loadCustodianPage } from './demo-custodian-page.mjs';
import { recoveryPath } from './demo-coordination-recovery.mjs';
import { coordinationToolsPath, renderCoordinationTools, renderDemoHome } from './demo-review-navigation.mjs';

const COOKIE = '__Host-bolt_demo';
const SESSION_MS = 12 * 60 * 60 * 1000;
const checkoutPreviewPath = '/demo/checkout';
const customerOrderDemoPath = '/demo/pedido-suba';
const cashReviewPath = '/demo/efectivo';
const cargoTrackingPath = '/demo/seguimiento-cargo';
const cargoTrackingAPI = '/api/v1/simulation/seguimiento-cargo';
const coordinationRoutes = new Set([
  coordinationToolsPath, alertPagePath, cargoTrackingPath, cargoTrackingAPI,
  customerOrderDemoPath, '/api/v1/simulation/customer-checkout',
]);
const digest = value => crypto.createHash('sha256').update(value).digest();
const equal = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

export function createDemoGateway({ origin, password, sessionKey, upstreamPort, allowLocalHttp = false, firstPartySessions = false, sessionScope = 'demo', customerAuth = { enabled: false, google: false, apple: false }, r6Report = undefined, acceptancePage = '', alertDrill = undefined, recoveryDrill = undefined, cargoTrackingPreview = false }) {
  const publicUrl = new URL(origin);
  const custodianPage = recoveryDrill ? loadCustodianPage() : null;
  const reviewPages = new Map([
    [custodianPath, custodianPage?.html],
    ['/demo/r6', r6Report === undefined ? null : renderR6Review(r6Report)],
    ['/demo/aceptacion', r6Report === undefined ? null : acceptancePage],
  ]);
  const local = allowLocalHttp && publicUrl.protocol === 'http:' && publicUrl.hostname === '127.0.0.1';
  if ((!local && publicUrl.protocol !== 'https:') || publicUrl.origin !== origin || publicUrl.username || publicUrl.password)
    throw Error('A canonical HTTPS public origin is required.');
  if (typeof password !== 'string' || password.length < 16 || sessionKey.length < 32)
    throw Error('Configure a private demo password of at least 16 characters.');
  const cookieName = local ? 'bolt_demo_local_test' : COOKIE;
  const customerEnabled = customerAuth.enabled === true;
  const gateSameSite = customerEnabled ? 'Lax' : 'Strict';
  const returnCookie = local ? 'bolt_demo_return_test' : '__Host-bolt_demo_return';
  const customerCookie = new RegExp(`^${local ? '' : '__Secure-'}bolt_customer\\.(session_token|session_data|account_data|dont_remember|state|oauth_state)(\\.\\d+)?$`);
  const getCookie = (req, name) => (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(name + '='))?.slice(name.length + 1);
  const customerRoute = p => p === '/api/customer' || p.startsWith('/api/customer/') || p.startsWith('/api/customer-auth/');
  const cookieRoute = p => customerRoute(p) || p === '/api/v1/orders' || p.startsWith('/api/v1/orders/');
  const checkoutCookie = local ? 'bolt_checkout_local' : '__Host-bolt_checkout_attempt';
  const checkoutRoute = p => ['/api/v1/checkout/attempt','/api/v1/orders','/api/v1/simulation/customer-checkout'].includes(p);
  const sessionName = actor => scopedSessionCookieName(actor, { BOLT_SESSION_ENV:sessionScope });
  async function coordinationStatus(req) {
    const prefix = sessionName('staff') + '=';
    const staffCookies = (req.headers.cookie || '').split(';').map(cookie => cookie.trim()).filter(cookie => cookie.startsWith(prefix));
    if (staffCookies.length !== 1 || req.headers.authorization) return 401;
    try {
      const response = await fetch(`http://127.0.0.1:${upstreamPort}/api/v1/bolt-admin/session`, {
        headers: { Cookie: staffCookies[0] }, redirect: 'error', signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) return 503;
      const { actor } = await response.json();
      if (!actor) return 401;
      return actor.role === 'COORDINACION' ? 200 : 403;
    } catch {
      return 503;
    }
  }
  const allowCookie = (name, p, staffOrder) => {
    if (firstPartySessions) {
      if (name === sessionName('staff')) return privateActorRoute(p,'staff') || (staffOrder && orderApi(p));
      if (name === sessionName('driver')) return privateActorRoute(p,'driver');
      if (name === sessionName('guest')) return !staffOrder && guestCookieRoute(p);
      if (staffOrder && orderApi(p)) return false;
    }
    return (customerEnabled && cookieRoute(p) && customerCookie.test(name)) ||
      (!firstPartySessions && checkoutRoute(p) && name === checkoutCookie);
  };
  const safeReturn = value => {
    if (typeof value !== 'string' || value.length > 1800 || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
    try {
      const u = new URL(value, origin);
      if (u.origin !== origin) return null;
      if (recoveryDrill && u.pathname === recoveryPath) return recoveryPath;
      if (reviewPages.get(u.pathname) || (alertDrill && u.pathname === alertPagePath)) return u.pathname;
      const admin = adminEntry(u);
      if (admin) return admin;
      if ([cashReviewPath, '/demo/efectivo-suba', '/demo/turbo-dividido'].includes(u.pathname)) return u.pathname;
      if (firstPartySessions && ['/conductor', '/recuperar-seguimiento', coordinationToolsPath].includes(u.pathname)) return u.pathname;
      if (cargoTrackingPreview && u.pathname === cargoTrackingPath) return cargoTrackingPath;
      if (/^\/checkout\/?$/.test(u.pathname)) return '/checkout';
      if (u.pathname === '/pedidos' && u.searchParams.get('prueba') === '1') return '/pedidos?prueba=1';
      if (u.pathname === customerOrderDemoPath) return customerOrderDemoPath;
      if (/^\/(?:confirmacion|pedido|simulacion\/cliente)\/[a-zA-Z0-9_-]{1,100}\/?$/.test(u.pathname)) return u.pathname;
      if (u.pathname === checkoutPreviewPath) {
        const state = u.searchParams.get('estado');
        return state === 'pendiente' || state === 'confirmado' ? `${checkoutPreviewPath}?estado=${state}` : checkoutPreviewPath;
      }
      const storefrontAccess = u.pathname === '/' && ['registro', 'ingresar'].includes(u.searchParams.get('acceso'));
      const customerPath = storefrontAccess || ['/cuenta', '/eliminar-cuenta', '/legal/terminos'].includes(u.pathname) || u.pathname.startsWith('/api/customer-auth/');
      return customerEnabled && customerPath ? value : null;
    } catch { return null; }
  };
  const continuationKey = crypto.createHmac('sha256', sessionKey).update('customer-return:' + password).digest();
  const sealReturn = value => {
    const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', continuationKey, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify({ path: value, expires: Date.now() + 600000 })), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
  };
  const readReturn = req => {
    try {
      const value = getCookie(req, returnCookie); if (!value || value.length > 3500) return null;
      const bytes = Buffer.from(value, 'base64url'), decipher = crypto.createDecipheriv('aes-256-gcm', continuationKey, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      const data = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
      return data.expires > Date.now() && data.expires <= Date.now() + 600000 ? safeReturn(data.path) : null;
    } catch { return null; }
  };
  const returnHeader = (value, maxAge) => `${returnCookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${local ? '' : '; Secure'}`;
  const key = crypto.createHmac('sha256', sessionKey).update(password).digest();
  const sign = body => crypto.createHmac('sha256', key).update(body).digest('base64url');
  const session = () => {
    const body = Buffer.from(JSON.stringify({ expires: Date.now() + SESSION_MS, nonce: crypto.randomUUID() })).toString('base64url');
    return body + '.' + sign(body);
  };
  const authorized = req => {
    const token = (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    if (!token || token.length > 600) return false;
    const [body, signature, extra] = token.split('.');
    if (!body || !signature || extra || !equal(signature, sign(body))) return false;
    try {
      const data = JSON.parse(Buffer.from(body, 'base64url').toString());
      return Number.isFinite(data.expires) && data.expires > Date.now() && data.expires <= Date.now() + SESSION_MS;
    } catch { return false; }
  };
  let failures = [];
  const send = (res, code, body, type = 'text/html; charset=utf-8') => {
    res.writeHead(code, { 'Content-Type': type }); res.end(body);
  };
  const sendGatePage = (res, code, body) => {
    // Native form POST + no-referrer produces Origin:null in browsers. Keep the
    // canonical Origin for login/logout, without exposing any URL path or token
    // (the gate may be displaying an email verification/reset continuation).
    // All other responses retain the existing no-referrer policy.
    res.setHeader('Referrer-Policy', 'strict-origin');
    return send(res, code, body);
  };
  const sendNavigation = (req, res, html) => {
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.setHeader('Allow', 'GET, HEAD');
      return send(res, 405, 'Solo lectura.');
    }
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    return sendGatePage(res, 200, req.method === 'HEAD' ? '' : html);
  };
  const form = (message = '') => `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BOLT · Demo privada</title><style>body{font:18px system-ui;background:#f7f8fa;color:#122039;margin:0;padding:28px}main{max-width:480px;margin:8vh auto;background:white;padding:28px;border-radius:24px;border:1px solid #dce2ea}h1{margin-top:0}label{display:block;margin:24px 0 8px}input,button{box-sizing:border-box;width:100%;padding:15px;border-radius:12px;font:inherit}input{border:1px solid #64748b}button{margin-top:18px;border:0;background:#ed0018;color:white;font-weight:700}small{display:block;margin-top:24px;line-height:1.6}.error{color:#b00020}</style><main><h1>BOLT <span style="color:#ed0018">DEMO</span></h1><p>Pruebas privadas con datos ficticios. Sin cobros ni entregas reales.</p><p role="alert" class="error">${message}</p><form method="post" action="/__demo/login"><label for="password">Clave de la reunión</label><input id="password" name="password" type="password" autocomplete="current-password" required minlength="16"><button>Entrar a la demo</button></form><small>Comparte esta clave únicamente con quienes participen en la revisión. Utiliza datos ficticios; las direcciones y el carrito se guardan por dispositivo.</small></main></html>`;
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', customerEnabled ? 'no-referrer' : 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    if (!local) res.setHeader('Strict-Transport-Security', 'max-age=86400');
    const pathname = (req.url || '/').split('?')[0];
    // Platform health checks do not expose app data or bypass authentication elsewhere.
    if (pathname === '/__demo/health' && req.method === 'GET') {
      try {
        const health = await fetch(`http://127.0.0.1:${upstreamPort}/api/v1/health`, { signal: AbortSignal.timeout(3000) });
        return send(res, health.ok ? 200 : 503, JSON.stringify({ ready: health.ok }), 'application/json');
      } catch { return send(res, 503, '{"ready":false}', 'application/json'); }
    }
    if (req.headers.host !== publicUrl.host) return send(res, 421, 'Origen no autorizado.');
    if (pathname === alertWorkerPath) {
      if (!alertDrill) return send(res, 404, '{"error":"No disponible"}', 'application/json');
      return alertDrill(req, res, true);
    }
    // Only configured OAuth callbacks may arrive without the private demo cookie.
    // Better Auth still verifies the state cookie, one-use DB state, PKCE and provider response.
    const applePost = customerEnabled && customerAuth.apple && pathname === '/api/customer-auth/callback/apple' && req.method === 'POST' && req.headers.origin === 'https://appleid.apple.com';
    const oauthGet = customerEnabled && req.method === 'GET' && (
      customerAuth.google && pathname === '/api/customer-auth/callback/google' ||
      customerAuth.apple && pathname === '/api/customer-auth/callback/apple');
    if (!applePost && req.headers.origin && req.headers.origin !== origin) return send(res, 403, 'Origen no autorizado.');
    if (!applePost && !['GET', 'HEAD', 'OPTIONS'].includes(req.method || '') && req.headers.origin !== origin)
      return send(res, 403, 'Confirma la operación desde la demo.');
    if (pathname === '/__demo/logout' && req.method === 'POST') {
      res.setHeader('Set-Cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=${gateSameSite}; Max-Age=0${local ? '' : '; Secure'}`);
      res.writeHead(303, { Location: '/' }); return res.end();
    }
    if (pathname === '/__demo/login' && req.method === 'POST') {
      failures = failures.filter(t => t > Date.now() - 60000);
      if (failures.length >= 10) return sendGatePage(res, 429, form('Demasiados intentos. Espera un minuto.'));
      let body = '';
      try {
        for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 4096) { send(res, 413, 'Solicitud demasiado grande.'); return; } }
      } catch { return res.destroy(); }
      if (!equal(new URLSearchParams(body).get('password') || '', password)) {
        failures.push(Date.now()); return sendGatePage(res, 401, form('Clave incorrecta.'));
      }
      const continuation = readReturn(req);
      res.setHeader('Set-Cookie', [`${cookieName}=${session()}; Path=/; HttpOnly; SameSite=${gateSameSite}; Max-Age=${SESSION_MS / 1000}${local ? '' : '; Secure'}`, ...(customerEnabled || continuation ? [returnHeader('', 0)] : [])]);
      res.writeHead(303, { Location: continuation || '/__demo' }); return res.end();
    }
    if (!authorized(req) && !applePost && !oauthGet) {
      const continuation = req.method === 'GET' && safeReturn(req.url);
      if (continuation) {
        res.setHeader('Set-Cookie', returnHeader(sealReturn(continuation), 600));
        return sendGatePage(res, 200, form());
      }
      if (pathname.startsWith('/api/')) return send(res, 401, '{"error":"Acceso privado de demo requerido"}', 'application/json');
      return sendGatePage(res, 200, form());
    }
    const toolPath = pathname.toLowerCase().replace(/\/+$/, '');
    if (toolPath === cargoTrackingPath || toolPath === cargoTrackingAPI) {
      if (!cargoTrackingPreview) return send(res, 404, 'Ensayo no disponible.');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        return send(res, 405, 'Solo lectura.');
      }
    }
    if ((toolPath === alertPagePath && !alertDrill) || (toolPath === coordinationToolsPath && !firstPartySessions)) {
      return send(res, 404, 'Vista no disponible.');
    }
    if (firstPartySessions && coordinationRoutes.has(toolPath)) {
      const status = await coordinationStatus(req);
      if (status !== 200) {
        const error = status === 503 ? 'Validación temporalmente no disponible.' : 'Ingresa como Coordinación en BOLT Admin.';
        if (toolPath.startsWith('/api/')) return send(res, status, JSON.stringify({ error }), 'application/json');
        return send(res, status, `<p>${error}</p><a href="${adminPreviewPath}">Ir a BOLT Admin</a>`);
      }
    }
    if (toolPath === coordinationToolsPath) return sendNavigation(req, res, renderCoordinationTools({
      alerts: alertDrill ? alertPagePath : undefined,
      cargo: cargoTrackingPreview ? cargoTrackingPath : undefined,
      suba: customerOrderDemoPath,
    }));
    if (pathname === recoveryPath) {
      if (!recoveryDrill) return send(res, 404, 'Vista no disponible.');
      return recoveryDrill(req, res);
    }
    if (pathname === alertPagePath) {
      if (!alertDrill) return send(res, 404, 'Vista no disponible.');
      return alertDrill(req, res, false);
    }
    if (pathname === '/__demo') return sendNavigation(req, res, renderDemoHome());
    if (pathname.startsWith(custodianPath + '/')) return send(res, 404, 'Vista no disponible.');
    if (reviewPages.has(pathname)) {
      const page = reviewPages.get(pathname);
      if (!page) return send(res, 404, 'Vista no disponible.');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        return send(res, 405, 'Solo lectura.');
      }
      if (pathname === custodianPath) res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Security-Policy', pathname === custodianPath ? custodianPage.policy :
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
      return send(res, 200, req.method === 'HEAD' ? '' : page);
    }
    const headers = { ...req.headers, host: `127.0.0.1:${upstreamPort}` };
    if (headers.origin && !customerEnabled && !firstPartySessions) headers.origin = `http://127.0.0.1:${upstreamPort}`;
    delete headers.cookie;
    const staffOrder = req.headers['x-bolt-actor'] === 'staff';
    {
      const selected = (req.headers.cookie || '').split(';').map(x => x.trim()).filter(x => allowCookie(x.split('=')[0], pathname, staffOrder));
      if (selected.length) headers.cookie = selected.join('; ');
    }
    for (const header of Object.keys(headers)) if (header.startsWith('x-forwarded-') || header === 'forwarded') delete headers[header];
    // Preserve the app's admin/driver bearer and guest token; never replace them with demo access.
    const proxy = http.request({ hostname: '127.0.0.1', port: upstreamPort, method: req.method, path: req.url, headers }, incoming => {
      const outgoing = { ...incoming.headers };
      delete outgoing['access-control-allow-origin'];
      delete outgoing['set-cookie'];
      {
        const selected = (incoming.headers['set-cookie'] || []).filter(x => allowCookie(x.split('=')[0], pathname, staffOrder) &&
          (!firstPartySessions || !x.startsWith('__Host-') || (/;\s*Path=\/(?:;|$)/i.test(x) && /;\s*SameSite=(?:Lax|Strict)(?:;|$)/i.test(x))) && !/;\s*Domain=/i.test(x) && /;\s*HttpOnly(?:;|$)/i.test(x) && (local || /;\s*Secure(?:;|$)/i.test(x)));
        if (selected.length) outgoing['set-cookie'] = selected;
      }
      const isEventStream = incoming.headers['content-type']?.startsWith('text/event-stream');
      outgoing['cache-control'] = isEventStream ? 'private, no-store, no-transform' : 'no-store';
      res.writeHead(incoming.statusCode || 502, outgoing);
      if (isEventStream) res.flushHeaders();
      incoming.pipe(res);
    });
    proxy.setTimeout(30000, () => proxy.destroy());
    proxy.on('error', () => { if (!res.headersSent) send(res, 502, '{"error":"La demo se está iniciando. Intenta de nuevo."}', 'application/json'); else res.destroy(); });
    req.on('aborted', () => proxy.destroy());
    res.once('close', () => { if (!res.writableEnded) proxy.destroy(); });
    req.pipe(proxy);
  });
}
