// Only the disposable checkout server loads this module, before any provider SDK.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { EventEmitter } from 'node:events';
import https from 'node:https';

function forbid() {
  appendFileSync(process.env.BOLT_TEST_EGRESS_LOG, 'outbound connection blocked\n', { mode: 0o600 });
  throw Error('El servidor de la prueba de checkout no puede abrir conexiones de red salientes.');
}

// Public primary plates, UAECD/IDECA, Datos Abiertos Bogotá (CC BY 4.0).
// Same Kennedy records as bogotaCadastre.test.ts, served entirely in process.
const plates = [
  {
    attributes: { PDOCODIGO: 'AAA0172TDWFPD01', PDONVIAL: 'AK 86', PDOTEXTO: '43 55 S', PDOTIPO: 1 },
    geometry: { x: -74.172594099, y: 4.627981784 },
  },
  {
    attributes: { PDOCODIGO: 'AAA0043APAFPD01', PDONVIAL: 'TV 78K', PDOTEXTO: '41A 04 S', PDOTIPO: 1 },
    geometry: { x: -74.157444939, y: 4.619522184 },
  },
];
function cadastreQuery(url, init) {
  const p = url.searchParams;
  if (!init || (init.method ?? 'GET') !== 'GET' || init.body || init.credentials !== 'omit' || init.redirect !== 'error' ||
      url.username || url.password || url.hash ||
      p.get('outFields') !== 'PDOCODIGO,PDONVIAL,PDOTEXTO,PDOTIPO' || p.get('returnGeometry') !== 'true' ||
      p.get('outSR') !== '4326' || p.get('f') !== 'json') return forbid();
  const where = p.get('where') ?? '';
  let features;
  if (p.size === 12 && where === 'PDOTIPO=1' && p.get('geometryType') === 'esriGeometryPoint' &&
      p.get('inSR') === '4326' && p.get('spatialRel') === 'esriSpatialRelIntersects' &&
      p.get('distance') === '25' && p.get('units') === 'esriSRUnit_Meter' && p.get('resultRecordCount') === '64') {
    const pin = (p.get('geometry') ?? '').split(',').map(Number);
    if (pin.length !== 2 || !pin.every(Number.isFinite)) return forbid();
    features = plates.filter(({ geometry }) =>
      Math.hypot((pin[0] - geometry.x) * 110_840, (pin[1] - geometry.y) * 111_195) <= 25);
  } else if (/^PDOTIPO=1 AND PDONVIAL IN \('[A-Z0-9 ',]+'\) AND PDOTEXTO IN \('[A-Z0-9 ',]+'\)$/.test(where) &&
      p.size === 6 && p.get('resultRecordCount') === '2') {
    features = plates.filter(({ attributes: a }) =>
      where.includes("'" + a.PDONVIAL + "'") && where.includes("'" + a.PDOTEXTO + "'"));
  } else return forbid();
  return Response.json({ spatialReference: { wkid: 4326 }, features });
}

let pendingQuote;
globalThis.fetch = async (input, init) => {
  const log = process.env.BOLT_TEST_CARGO_LOG;
  const url = new URL(String(input));
  if (process.env.BOLT_TEST_CADASTRE === '1' && url.origin === 'https://serviciosgis.catastrobogota.gov.co' &&
      url.pathname === '/arcgis/rest/services/catastro/placadomiciliaria/MapServer/0/query') {
    return cadastreQuery(url, init);
  }
  const prefix = '/api/cargo-api-gateway/v3/';
  if (!log || url.origin !== 'https://services.grability.rappi.com' || !url.pathname.startsWith(prefix) ||
      url.search || init?.method !== 'POST') return forbid();
  // Fixture responses are produced in process. All socket connections still go through the guard below.
  const operation = url.pathname.slice(prefix.length).replace(/\/$/, '');
  const rappiOrderId = process.env.BOLT_TEST_RAPPI_ORDER_ID;
  if (operation.startsWith('order-ready/')) {
    if (!rappiOrderId || operation !== 'order-ready/' + rappiOrderId || init.body != null) return forbid();
    appendFileSync(log, JSON.stringify({ operation: 'order-ready', rappiOrderId }) + '\n', { mode: 0o600 });
    return new Response(null, { status: 201 });
  }
  const body = JSON.parse(init.body);
  const reference = body.order_id || body.external_order_id;
  const response = {
    'order-validate': { active: true, service_delivery: 'IMMEDIATE_DELIVERY', estimated_price: 7500, trip_distance: 1, eta_for_immediate_delivery: 5 },
    'order-create': { external_order_id: reference, cargo_order_id: 1, rappi_order_id: rappiOrderId && Number(rappiOrderId),
      tracking_url: process.env.BOLT_TEST_CARGO_CREATE_TRACKING_URL },
    'order-status': { external_order_id: reference,
      state: process.env.BOLT_TEST_CARGO_OWNER_TRIAL === '1' ? 'created' : 'finding_courier' },
  };
  if (operation === 'order-validate' && existsSync(log + '.quote.json')) {
    const { waitForPair, ...quote } = JSON.parse(readFileSync(log + '.quote.json', 'utf8'));
    Object.assign(response[operation], quote);
    // Both checkout requests must reach Cargo before either can reserve the last unit.
    if (waitForPair) {
      if (pendingQuote) pendingQuote();
      else await new Promise((resolve, reject) => {
        const abort = () => {
          pendingQuote = undefined;
          reject(Error('Faltó la segunda cotización.'));
        };
        pendingQuote = () => {
          init.signal.removeEventListener('abort', abort);
          pendingQuote = undefined;
          resolve();
        };
        init.signal.addEventListener('abort', abort, { once: true });
      });
    }
  }
  if (operation === 'order-status' && existsSync(log + '.status.json')) {
    response[operation] = { ...JSON.parse(readFileSync(log + '.status.json', 'utf8')), external_order_id: reference };
  }
  if (process.env.BOLT_TEST_CARGO_OWNER_TRIAL === '1' && (operation === 'order-status' || operation === 'order-cancel')) {
    // Reuse the isolated call log so that only the canceled reference stays canceled across restarts.
    const history = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    const called = name => history.some(call => call.reference === reference && call.operation === name);
    if (!reference || !called('order-create')) return forbid();
    if (operation === 'order-cancel') {
      if (body.partner_cancelation_reason !== 'CANCELED_BY_END_USER') return forbid();
      response[operation] = { successfull: true };
    } else {
      response[operation].cargo_order_id ??= 1;
      if (called('order-cancel')) response[operation] = { external_order_id: reference, state: 'canceled', cargo_order_id: 1 };
    }
  }
  if (!Object.hasOwn(response, operation)) return forbid();
  // Log the verification flag for the private trial, never a code, body or customer details.
  const amounts = process.env.BOLT_TEST_CARGO_AMOUNTS === '1' && ['order-validate', 'order-create'].includes(operation)
    ? { total: body.total_value, tip: body.user_tip, method: body.payment_method,
        prices: body.action_points.flatMap(point => point.products.map(item => item.unit_price)) }
    : undefined;
  const units = amounts && process.env.BOLT_TEST_CARGO_UNITS === '1'
    ? body.action_points.flatMap(point => point.products.map(item => item.units)) : undefined;
  appendFileSync(log, JSON.stringify({ operation, reference, amounts, units, preparationMinutes: body.preparation_time,
    requiresHandshake: amounts && body.requires_handshake }) + '\n', { mode: 0o600 });
  return Response.json(response[operation], { status: operation === 'order-status' ? 200 : 201 });
};
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof first === 'object' && first?.path && first.port === undefined) {
    return connect.apply(this, args); // Unix-domain IPC used by the local Node tooling.
  }
  return forbid();
};

const request = https.request;
https.request = function (options, callback) {
  const log = process.env.BOLT_TEST_PUSH_LOG;
  if (!log || options.hostname !== 'fcm.googleapis.com' || options.path !== '/fcm/send/bolt-fixture' || options.method !== 'POST') {
    return request.apply(this, arguments);
  }
  const fake = new EventEmitter();
  let body;
  fake.write = value => { body = value; };
  fake.end = () => {
    appendFileSync(log, JSON.stringify({
      ttl: Number(options.headers.TTL), topic: options.headers.Topic,
      authenticated: options.headers.Authorization?.startsWith('vapid '),
      encrypted: options.headers['Content-Encoding'] === 'aes128gcm' && Buffer.isBuffer(body) && body.length > 100,
    }) + '\n', { mode: 0o600 });
    const response = Object.assign(new EventEmitter(), { statusCode: 201, headers: {} });
    callback(response);
    response.emit('end');
  };
  return fake;
};
