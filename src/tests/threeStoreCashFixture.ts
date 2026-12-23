import { checkoutFetch } from './checkoutBrowserFixture.mjs';
import { adminBootstrapFixture, establishFixtureAdmin } from './adminBootstrapFixture.mjs';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { WAREHOUSES } from '../data/warehouseConfig';
import { FulfillmentStorage } from '../lib/fulfillmentStorage';
import { kennedyCabanosSku } from '../lib/kennedyCheckout';
import { newDispatchState } from '../types/dispatch';
import type { Product } from '../types';
import type { DeliveryPushConfig } from '../lib/deliveryWebPush';
import type { DeliveryQuote } from '../lib/deliveryService';
import { fixtureConfig, fixtureDrivers, fixtureProduct } from './transportFixtures';

export const testSku = 'RDI-EFECTIVO-1KG';
export const testPrice = 59_000;
export const testStock = 8;
export const pickupSku = 'PRUEBA-RECOGIDA-1KG';
export function expectedTripMs(quote: DeliveryQuote) {
  const eta = quote.etaComponents;
  assert.ok(eta, 'La cotización Turbo debe incluir el trayecto para esta dirección');
  return 1000 * (eta.roadTravelSeconds + eta.customerHandoffSeconds + eta.operationalBufferSeconds);
}
const storeIds = ['HUB_ALAMOS', 'HUB_KENNEDY', 'HUB_SUBA'];
export const testStores = storeIds.map(id => {
  const warehouse = WAREHOUSES.find(store => store.id === id)!;
  const { address, coordinates } = warehouse;
  return { id, destination: { address, coordinates, municipality: 'Bogotá' } };
});
const source = fileURLToPath(new URL('../../', import.meta.url));
type RequestOptions = { method?: string; body?: unknown; token?: string; key?: string; guest?: string; cookie?: string; status?: number };

/** Empty temporary installation using the Express checkout and real auth, without demo orders or dispatch shortcuts. */
export async function createThreeStoreCashFixture(options: {
  respondAsCargo?: boolean; cargoWebhookSecret?: string; webPush?: DeliveryPushConfig; simulation?: boolean;
  cargoCreateTrackingUrl?: string;
  cargoRappiOrderId?: number;
  fixturePrice?: number; ownFleetOnly?: boolean; cargoOnly?: boolean; splitSuba?: boolean; pickupReview?: boolean; catalogProducts?: Product[];
  kennedyCode?: string;
  engativaVariant?: string;
  cadastre?: boolean;
  ownerTrial?: boolean;
  shippingOnlyTrial?: boolean;
  assumedTransfer?: boolean;
  shopifyPilot?: object;
  shopifyCatalog?: object;
  googleMaps?: { apiKey: string; addressMapId: string; trackingMapId: string };
  autoRequestTurbo?: boolean;
  kennedyPrice?: number;
  kennedyGrams?: number;
} = {}) {
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = (socket.address() as net.AddressInfo).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const origin = 'http://127.0.0.1:' + port;
  const edge: Record<string, string> = options.kennedyCode ? { 'X-Forwarded-Proto': 'https' } : {};
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), options.simulation ? 'bolt-dispatch-simulation-rdi-' : 'bolt-rdi-checkout-'));
  const privateDir = path.join(runtime, '.bolt-private');
  const catalogFile = path.resolve(privateDir, 'shopify-catalog.json');
  const dataDir = path.join(privateDir, 'orders');
  const localData = path.join(runtime, 'src/data');
  const egressLog = path.join(runtime, 'egress.log');
  const cargoLog = path.join(runtime, 'cargo-fixture.log');
  const pushLog = path.join(runtime, 'push-fixture.log');
  const fleet = testStores.flatMap(store => fixtureDrivers.filter(driver =>
    driver.id === 'SIM-' + store.id + '-1' || (options.splitSuba && store.id === 'HUB_SUBA' && driver.id === 'SIM-HUB_SUBA-2'),
  ).map(driver => ({ store, driver })));
  const adminCredentials = { email: 'coordination@rdi.invalid', password: randomUUID() };
  const staffFixture = options.simulation ? undefined : adminBootstrapFixture(runtime, adminCredentials.email);
  let child: ChildProcess | undefined;

  async function request<T>(route: string, options: RequestOptions = {}): Promise<T> {
    assert.ok(route.startsWith('/') && !route.startsWith('//'));
    const method = options.method ?? (options.body === undefined ? 'GET' : 'POST');
    const send = options.cookie ? fetch : checkoutFetch;
    const response = await send(origin + '/api/v1' + route, {
      method,
      headers: {
        ...edge,
        'Content-Type': 'application/json',
        ...(options.cookie && { Cookie: options.cookie }),
        ...(options.token && { Authorization: 'Bearer ' + options.token }),
        ...(options.guest && { 'X-Order-Token': options.guest }),
        ...(options.key && { 'Idempotency-Key': options.key }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    const result = await response.json();
    assert.equal(response.status, options.status ?? 200, [method, route, result.code, result.error].filter(Boolean).join(' '));
    return result as T;
  }

  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const stopped = once(child, 'exit');
    child.kill('SIGTERM');
    await stopped;
  }

  async function start(checkoutEnabled: boolean) {
    assert.ok(!child || child.exitCode !== null || child.signalCode !== null);
    let startupLog = '';
    const limits = options.shopifyPilot
      ? { maxCashCOP: 29_600, externalBudgetCOP: 10_000 }
      : { maxCashCOP: 200_000, externalBudgetCOP: 20_000 };
    const capacity = options.shopifyPilot
      ? { maxLoadGrams: 1_000, packagingGrams: 0, maxVolumeCm3: 79_507, cargoDimensionsCm: [43, 43, 43] }
      : { maxLoadGrams: 55_000, packagingGrams: 500, maxVolumeCm3: 288_000, cargoDimensionsCm: [80, 60, 60] };
    const fakeSites = Object.fromEntries(storeIds.map(storeId => [storeId, {
      pickingPointId: options.engativaVariant && storeId === 'HUB_ALAMOS' ? 88888 : (options.ownerTrial || options.shippingOnlyTrial) && storeId === 'HUB_KENNEDY' ? 16959 : 'FIXTURE-' + storeId,
      vehicleType: 'BIKE', ...capacity, ...(options.engativaVariant && {maxLoadGrams:1000}),
    }]));
    child = spawn(process.execPath, ['--import', path.join(source, 'src/tests/threeStoreCashNetworkGuard.mjs'),
      '--import', 'tsx', path.join(source, 'server.ts')], {
      cwd: runtime,
      env: {
        PATH: process.env.PATH, NODE_ENV: 'production', BOLT_BIND_LOOPBACK_ONLY: '1', PORT: String(port),
        BOLT_DATA_DIR: dataDir, BOLT_TEST_EGRESS_LOG: egressLog,
        ...(options.cadastre && { BOLT_TEST_CADASTRE: '1' }),
        ...(options.simulation ? { BOLT_DISPATCH_SIMULATION: '1' } : { BOLT_PILOT_STORE_IDS: storeIds.join(',') }),
        ...(options.respondAsCargo && { BOLT_TEST_CARGO_LOG: cargoLog, BOLT_CARGO_TRACKING_MAP_ENABLED: '1' }),
        ...(options.cargoCreateTrackingUrl && { BOLT_TEST_CARGO_CREATE_TRACKING_URL: options.cargoCreateTrackingUrl }),
        ...(options.cargoRappiOrderId && { BOLT_TEST_RAPPI_ORDER_ID: String(options.cargoRappiOrderId) }),
        ...(options.ownerTrial && { BOLT_TEST_CARGO_OWNER_TRIAL: '1' }),
        ...((options.shippingOnlyTrial || options.shopifyCatalog) && { BOLT_TEST_CARGO_AMOUNTS: '1' }),
        ...(options.shopifyPilot && { BOLT_SHOPIFY_PILOT: JSON.stringify(options.shopifyPilot) }),
        ...(options.shopifyCatalog && !options.kennedyCode && { BOLT_RELEASE_MODE:'commercial' }),
        ...(options.shopifyCatalog && { BOLT_SHOPIFY_CATALOG_FILE: catalogFile, BOLT_TEST_CARGO_UNITS: '1' }),
        ...(options.googleMaps && {
          VITE_GOOGLE_MAPS_API_KEY: options.googleMaps.apiKey,
          VITE_GOOGLE_MAPS_ADDRESS_MAP_ID: options.googleMaps.addressMapId,
          VITE_GOOGLE_MAPS_TRACKING_MAP_ID: options.googleMaps.trackingMapId,
          GOOGLE_MAPS_SERVER_API_KEY: 'fixture-server-only',
        }),
        ...(process.env.TSX_DISABLE_CACHE === '1' && { TSX_DISABLE_CACHE: '1' }),
        ...(options.cargoWebhookSecret && { BOLT_RAPPI_CARGO_WEBHOOK_SECRET: options.cargoWebhookSecret }),
        ...(options.webPush && {
          BOLT_TEST_PUSH_LOG: pushLog, BOLT_WEB_PUSH_SUBJECT: options.webPush.subject,
          BOLT_WEB_PUSH_PUBLIC_KEY: options.webPush.publicKey, BOLT_WEB_PUSH_PRIVATE_KEY: options.webPush.privateKey,
        }),
        ...staffFixture?.env,
        ...(!options.simulation && options.ownFleetOnly && { BOLT_PILOT_OWN_FLEET_ONLY: '1' }),
        ...(!options.simulation && options.cargoOnly && { BOLT_PILOT_CARGO_ONLY: '1' }),
        ...(!options.simulation && checkoutEnabled && { BOLT_PILOT_CHECKOUT_ENABLED: '1' }),
        ...(!options.simulation && checkoutEnabled && !options.ownFleetOnly ? {
          BOLT_RAPPI_CARGO_ENABLED: '1', BOLT_RAPPI_CARGO_USER_TOKEN: randomUUID(),
          BOLT_RAPPI_CARGO_SETTINGS: JSON.stringify({ cashCollectionApproved: true,
            cashApprovalReference: 'FICTICIO-SOLO-PRUEBA-LOCAL', ...limits, sites: fakeSites }),
        } : {}),
        ...(options.kennedyCode && options.engativaVariant && {
          BOLT_PUBLIC_ORIGIN: origin.replace('http:', 'https:'), BOLT_TRUSTED_PROXY_CIDRS: '127.0.0.0/8',
          BOLT_ENGATIVA_TRIAL: JSON.stringify({variantId:options.engativaVariant,pickingPointId:88888,
            inviteHash:createHash('sha256').update(options.kennedyCode).digest('hex'),expiresAt:new Date(Date.now()+3600000).toISOString()}),
        }),
        ...(options.kennedyCode && !options.engativaVariant && {
          BOLT_PUBLIC_ORIGIN: origin.replace('http:', 'https:'), BOLT_TRUSTED_PROXY_CIDRS: '127.0.0.0/8',
          BOLT_RAPPI_CARGO_ENABLED: '1', BOLT_RAPPI_CARGO_USER_TOKEN: randomUUID(),
          BOLT_KENNEDY_CHECKOUT: JSON.stringify({
            ownerTrial: options.ownerTrial,
            shippingOnlyTrial: options.shippingOnlyTrial,
            assumedTransfer: options.assumedTransfer,
            autoRequestTurbo: options.autoRequestTurbo,
            inviteHash: createHash('sha256').update(options.kennedyCode).digest('hex'),
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            sku: options.shippingOnlyTrial ? 'SHOPIFY-PILOT' : options.ownerTrial ? testSku : kennedyCabanosSku,
            priceCOP: options.kennedyPrice ?? testPrice,
            parcel: fixtureProduct(testSku, options.kennedyGrams ?? 1000).transport,
            cargoSettings: { cashCollectionApproved: true, cashApprovalReference: 'SIMULADO', ...limits,
              sites: { HUB_KENNEDY: { ...fakeSites.HUB_KENNEDY, pickingPointId: 16959, maxLoadGrams: Math.min(50_000, capacity.maxLoadGrams) } } },
          }),
        }),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', chunk => { startupLog += chunk; });
    child.stderr?.on('data', chunk => { startupLog += chunk; });
    for (let attempt = 0; attempt < 150; attempt++) {
      if (child.exitCode !== null || child.signalCode !== null) throw Error('Servidor local interrumpido. ' + startupLog);
      const healthy = await fetch(origin + '/api/v1/health', { signal: AbortSignal.timeout(500) }).then(r => r.ok, () => false);
      if (healthy) {
        if (staffFixture) await establishFixtureAdmin(origin, adminCredentials.email, adminCredentials.password, staffFixture.env.BOLT_ADMIN_SETUP_TOKEN, edge);
        return;
      }
      await delay(80);
    }
    throw Error('No inició la instalación temporal de BOLT. ' + startupLog);
  }

  const login = async () => (await request<{ token: string }>('/auth/login', { body: adminCredentials })).token;
  const driverTokens = new Map<string, string>();
  async function registerFleet(admin: string) {
    const tokens = new Map<string, string>();
    for (const { store, driver } of fleet) {
      const credentials = { email: driver.id.toLowerCase() + '@rdi.invalid', password: randomUUID() };
      await request('/admin/dispatch/drivers', { token: admin, body: { driver, ...credentials, storeIds: [store.id] } });
      const { token } = await request<{token: string}>('/driver/auth/login', { body: credentials });
      driverTokens.set(driver.id, token);
      await request('/driver/shift', { token, body: { action: 'START' } });
      const { lat, lng } = store.destination.coordinates;
      await request('/driver/location', { token, body: { latitude: lat, longitude: lng, accuracy: 8, timestamp: Date.now() } });
      if (!tokens.has(store.id)) tokens.set(store.id, token);
    }
    return tokens;
  }

  function cargoCalls(): {
    operation: string; reference?: string; preparationMinutes?: number; rappiOrderId?: string; requiresHandshake?: boolean;
    amounts?: { total: number; tip: number; prices: number[]; method: string };
    units?: number[];
  }[] {
    return fs.existsSync(cargoLog) ? fs.readFileSync(cargoLog, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  }
  function pushCalls(): { encrypted: boolean; authenticated: boolean; topic: string; ttl: number }[] {
    return fs.existsSync(pushLog) ? fs.readFileSync(pushLog, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  }
  function setCargoQuote(response: Record<string, unknown>) {
    assert.ok(options.respondAsCargo);
    fs.writeFileSync(cargoLog + '.quote.json', JSON.stringify(response));
  }
  function setCargoStatus(response: Record<string, unknown>) {
    assert.ok(options.respondAsCargo);
    fs.writeFileSync(cargoLog + '.status.json', JSON.stringify(response));
  }
  function verifyNoEgress() { assert.equal(fs.existsSync(egressLog), false, 'Hubo un intento de usar un servicio de red externo.'); }
  async function dispose() { try { await stop(); verifyNoEgress(); } finally { staffFixture?.dispose(); fs.rmSync(runtime, { recursive: true, force: true }); } }
  try {
    fs.mkdirSync(localData, { recursive: true });
    for (const folder of ['catalogo-local', 'geography']) fs.symlinkSync(path.join(source, 'src/data', folder), path.join(localData, folder), 'dir');
    fs.symlinkSync(fs.realpathSync(path.join(source, 'node_modules')), path.join(runtime, 'node_modules'), 'dir');
    new FulfillmentStorage(dataDir).commit({ orders: [], drivers: [], audit: [], telemetry: {}, dispatch: newDispatchState() });
    if (options.shopifyCatalog) fs.writeFileSync(catalogFile, JSON.stringify(options.shopifyCatalog), {mode:0o600});
    if (options.simulation) fs.writeFileSync(path.join(privateDir, 'dispatch-simulation.json'), JSON.stringify({
      kind: 'DISPATCH_SIMULATION', version: 1, initialized: true, admin: adminCredentials, drivers: [],
    }));
    const config = fixtureConfig();
    config.vehicles = config.vehicles.filter(v => fleet.some(({driver}) => v.driverId === driver.id));
    if (options.splitSuba) {
      for (const vehicle of config.vehicles.filter(v => v.storeIds.includes('HUB_SUBA'))) vehicle.maxLoadGrams = 2_000;
    }
    fs.writeFileSync(path.join(privateDir, 'transport-config.json'), JSON.stringify({ config, revision: 'rdi-fixture-only', audit: [] }));
    const product = {
      ...fixtureProduct(testSku, 1_000), name: 'Alimento de prueba RDI', price: options.fixturePrice ?? testPrice, bodegaIds: storeIds,
      stockByStore: Object.fromEntries(storeIds.map(id => [id, options.ownerTrial ? 1 : testStock])),
    };
    const customProducts = options.simulation ? [] : [product, ...(options.catalogProducts ?? [])];
    if (options.pickupReview) {
      for (const [sku, stockByStore] of [
        [pickupSku, product.stockByStore], [pickupSku + '-SIN-SALDO', {}],
        [pickupSku + '-AGOTADO', Object.fromEntries(storeIds.map(id => [id, 0]))],
      ] as const) {
        customProducts.push({ ...product, id: sku, sku, name: sku, stockByStore });
      }
    }
    fs.writeFileSync(path.join(localData, 'persisted-catalog-overrides.json'), JSON.stringify({ version: 1, overrides: {}, customProducts }));
    return { origin, edge, adminCredentials, start, stop, request, login, registerFleet, driverTokens, cargoCalls, pushCalls, setCargoStatus, setCargoQuote, verifyNoEgress, dispose };
  } catch (error) { await dispose(); throw error; }
}
