import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DispatchProvider, ProviderShipmentContext } from '../lib/dispatchProviders';
import { providerShipment } from '../lib/dispatchProviders';
import { INITIAL_ORDERS } from '../data/seedData';
import { normalizeRappiCargoStatus, RappiCargoProvider, type RappiCargoSite } from '../lib/rappiCargoProvider';
import { checkKennedyTurbo } from '../lib/kennedyCheckout';
import { configureRappiCargo } from '../lib/rappiCargoConfig';
import { planTransport } from '../lib/transportPlanner';
import { fixtureConfig, fixtureProduct } from './transportFixtures';

const storeIds = ['HUB_SUBA', 'HUB_ALAMOS', 'HUB_KENNEDY'];
const now = Date.UTC(2026, 10, 17, 15);
const reference = 'mock-cargo-reference';
const token = 'mock-token-used-only-by-injected-fetch';
test('El seguimiento admite solo los enlaces oficiales de la misma orden', () => {
  const prefix = 'https://cargo-tracking.rappi.com.co/eta/';
  const link = prefix + 'a'.repeat(18);
  const parse = (tracking_url: unknown, external_order_id = reference, cargo_order_id = 123) =>
    normalizeRappiCargoStatus({ state: 'finding_courier', tracking_url, external_order_id, cargo_order_id }, reference).cargoTrackingUrl;
  assert.equal(parse(link), link);
  assert.equal(parse(prefix + 'a'.repeat(32)), prefix + 'a'.repeat(32));
  assert.equal(parse(link, 'other'), undefined);
  assert.equal(parse(link, reference, 0), undefined);
  for (const invalid of [undefined, null, false, [link], link + '\n', link + '/', link + '?a=b', link + '#a',
    link.replace('https:', 'http:'), link.replace('.co/', '.co.invalid/'), link.replace('.co/', '.co:443/'),
    'javascript:alert(1)', link.replace('https://', 'https://user@'), prefix + 'a'.repeat(19)]) {
    assert.equal(parse(invalid), undefined);
  }
});
test('Cargo reconoce las dos variantes de programado sin inventar una recogida', () => {
  for (const state of ['schedule', 'scheduled']) {
    const result = normalizeRappiCargoStatus({ external_order_id: reference, state }, reference);
    assert.deepEqual(result, { status: 'ACCEPTED', reference });
  }
});
const shipped: ProviderShipmentContext = {
  destination: { address: 'Dirección ficticia para validar el formato', city: 'Bogotá', coordinates: { lat: 4.763, lng: -74.08 } },
  customer: { name: 'Cliente Ficticio', email: 'cliente@example.invalid', phone: '+57 300 000 0000' },
  items: [{ productId: 'synthetic-sku', name: 'Artículo simulado', quantity: 2, unitPriceCOP: 10_000 }],
  totalValueCOP: 20_000,
  hasRestrictedItems: false,
};
const validate = {
  active: true,
  service_delivery: 'IMMEDIATE_DELIVERY',
  eta_for_immediate_delivery: 12,
  trip_distance: 2,
  estimated_price: 7500,
};
const quoteInput = { dispatchId: 'mock-run', storeId: 'HUB_SUBA', mode: 'TURBO', cashCOP: 30_000, shipment: shipped };

const measuredVehicle = { vehicleType: 'BIKE' as const, maxLoadGrams: 30_000, cargoDimensionsCm: [80, 50, 50], maxVolumeCm3: 200_000, packagingGrams: 500 };
const productionSettings = {
  cashCollectionApproved: true,
  cashApprovalReference: 'referencia-escenario-unitario',
  maxCashCOP: 50_000,
  externalBudgetCOP: 10_000,
  sites: { HUB_SUBA: { ...measuredVehicle, pickingPointId: 123 }, HUB_ALAMOS: { ...measuredVehicle, pickingPointId: 124 }, HUB_KENNEDY: { ...measuredVehicle, pickingPointId: 'kennedy-mock' } },
};

type MockRequest = { endpoint: string; payload: Record<string, unknown> };
function fixture(answer: (request: MockRequest) => Response, env: NodeJS.ProcessEnv = {}) {
  const traffic: MockRequest[] = [];
  const fetch: typeof globalThis.fetch = async (url, options) => {
    const endpoint = String(url).replace('https://services.grability.rappi.com/api/cargo-api-gateway/v3/', '').replace(/\/$/, '');
    const ready = /^order-ready\/[1-9]\d*$/.test(endpoint);
    assert.ok(ready || ['order-validate', 'order-create', 'order-status', 'order-cancel'].includes(endpoint));
    assert.equal(options?.method, 'POST');
    assert.equal(options?.redirect, 'error');
    assert.equal(new Headers(options?.headers).get('user-token'), token);
    if (ready) {
      assert.equal(options?.body, undefined);
      assert.equal(new Headers(options?.headers).has('content-type'), false);
    }
    const request = { endpoint, payload: ready ? {} : JSON.parse(String(options?.body)) };
    traffic.push(request);
    return answer(request);
  };
  const sites: Record<string, RappiCargoSite> = Object.fromEntries(Object.entries(productionSettings.sites).map(([storeId, site]) => [storeId, {
    pickingPointId: site.pickingPointId,
    vehicleType: site.vehicleType,
    vehicle: { driverId: 'sim-cargo-' + storeId, storeIds: [storeId], enabled: true, modes: ['TURBO'], scheduledSlots: [], maxLoadGrams: site.maxLoadGrams,
      cargoDimensionsCm: [80, 50, 50], maxVolumeCm3: site.maxVolumeCm3, packagingGrams: site.packagingGrams },
  }]));
  return { provider: new RappiCargoProvider({ token, sites, maxCashCOP: productionSettings.maxCashCOP, fetch, now: () => now, env }), traffic };
}

test('respeta la activación por convenio y exige un punto y capacidad de cada sede', () => {
  const env = { BOLT_RAPPI_CARGO_ENABLED: '1', BOLT_RAPPI_CARGO_USER_TOKEN: token, BOLT_RAPPI_CARGO_SETTINGS: JSON.stringify(productionSettings) };
  assert.equal(configureRappiCargo({}, storeIds), undefined);
  const live = configureRappiCargo(env, storeIds);
  assert.ok(live);
  assert.equal(live.provider.simulation, false);
  assert.equal(live.externalBudgetCOP, 10_000);
  for (const storeId of storeIds) {
    assert.equal(live.provider.supports(storeId, 'TURBO', 49_000), true);
    const vehicle = live.provider.vehicleFor(storeId, 'TURBO', 49_000);
    assert.deepEqual(vehicle?.storeIds, [storeId]);
    vehicle!.storeIds.length = 0;
    assert.deepEqual(live.provider.vehicleFor(storeId, 'TURBO', 49_000)?.storeIds, [storeId]);
    assert.equal(live.provider.vehicleFor(storeId, 'PROGRAMADO', 49_000), undefined);
  }
  for (const settings of [
    { ...productionSettings, cashCollectionApproved: false },
    { ...productionSettings, sites: { ...productionSettings.sites, HUB_ALAMOS: { ...measuredVehicle, pickingPointId: 123 } } },
    { ...productionSettings, sites: { HUB_SUBA: productionSettings.sites.HUB_SUBA } },
    { ...productionSettings, sites: { ...productionSettings.sites, HUB_ALAMOS: { ...measuredVehicle, pickingPointId: 124, maxVolumeCm3: 300_000 } } },
  ]) {
    assert.throws(() => configureRappiCargo({ ...env, BOLT_RAPPI_CARGO_SETTINGS: JSON.stringify(settings) }, storeIds), /aprobación de efectivo/);
  }
});

test('en cualquier sede Cargo solo opera en BIKE y limita el peso bruto por despacho a 50 kg o al límite inferior de la sede', () => {
  for (const [id, site] of Object.entries(productionSettings.sites)) {
    const configure = (vehicleType: string, maxLoadGrams: number) => configureRappiCargo({
      BOLT_RAPPI_CARGO_ENABLED: '1', BOLT_RAPPI_CARGO_USER_TOKEN: token, BOLT_PILOT_CARGO_ONLY: '1',
      BOLT_RAPPI_CARGO_SETTINGS: JSON.stringify({ ...productionSettings,
        sites: { ...productionSettings.sites, [id]: { ...site, vehicleType, maxLoadGrams } } }),
    }, storeIds);
    assert.throws(() => configure('CAR', 30_000));
    const cargoVehicles = configure('BIKE', 55_000)!.vehicles;
    const context = { config: fixtureConfig(), drivers: [], orders: [], cargoVehicles };
    for (const mode of ['TURBO', 'PROGRAMADO'] as const) {
      for (const grossWeight of [49_999, 50_000, 50_001]) {
        const product = fixtureProduct('fixture-boundary', grossWeight - 600);
        const plan = planTransport([{ productId: product.id, quantity: 1 }], [product], id, mode, context, 'test-slot');
        assert.equal(plan.feasible, grossWeight <= 50_000);
        assert.equal(plan.shipments[0]?.grossWeightGrams, grossWeight <= 50_000 ? grossWeight : undefined);
      }
    }
    for (const mode of ['TURBO', 'TURBO_DIVIDIDO', 'PROGRAMADO']) {
      assert.equal(configure('BIKE', 55_000)?.provider.vehicleFor(id, mode, 1000)?.maxLoadGrams, 50_000);
      assert.equal(configure('BIKE', 20_000)?.provider.vehicleFor(id, mode, 1000)?.maxLoadGrams, 20_000);
    }
  }
});

test('valida CASH por sede sin contratar y envía exactamente el saldo calculado por BOLT', async () => {
  const { provider, traffic } = fixture(() => Response.json(validate, { status: 201 }));
  const quote = await provider.quote(quoteInput);
  assert.ok(quote);
  assert.equal(quote.canCollectCash, true);
  assert.equal(quote.deliveryEtaSeconds, 720);
  assert.equal(quote.estimate.seconds, undefined);
  assert.equal(quote.costCOP, 7500);
  assert.deepEqual(traffic.map(request => request.endpoint), ['order-validate']);
  const [{ payload }] = traffic;
  assert.equal(payload.total_value, 30_000);
  assert.equal(payload.user_tip, 0);
  assert.equal(payload.payment_method, 'CASH');
  assert.equal((payload.client_info as Record<string, unknown>).phone, '3000000000');
  assert.equal((payload.action_points as Record<string, unknown>[])[0].picking_point_id, 123);
  const alternate = await provider.quote({ ...quoteInput, storeId: 'HUB_KENNEDY' });
  assert.ok(alternate);
  assert.equal((traffic[1].payload.action_points as Record<string, unknown>[])[0].external_picking_point_id, 'kennedy-mock');
});

test('el contacto de iPhone conserva el código de país separado y los errores locales no llegan a Cargo', async () => {
  const { provider, traffic } = fixture(() => Response.json(validate, { status: 201 }));
  const withCustomer = (changes: Partial<typeof shipped.customer>) => ({
    ...quoteInput, shipment: { ...shipped, customer: { ...shipped.customer!, ...changes } },
  });
  for (const [field, value] of [
    ['name', 'Nombre'], ['name', 'AB Ficticio'], ['name', 'Ana ' + 'x'.repeat(256)],
    ['phone', '6011234567'], ['phone', '+1 300 000 0000'], ['phone', '30000000000'], ['email', 'prueba@incompleto'],
  ]) {
    const input = withCustomer({[field]:value});
    assert.equal(provider.shipmentIssue(input)?.field, field);
    assert.equal(await provider.quote(input), null);
  }
  assert.equal(traffic.length, 0);
  const input = withCustomer({phone: '\u200e+57 (300) 000.00‑00', name: '  María   García Pérez  '});
  assert.equal(provider.shipmentIssue(input), null);
  assert.ok(await provider.quote(input));
  const client = traffic[0].payload.client_info as Record<string, unknown>;
  assert.equal(client.phone, '3000000000');
  assert.equal(client.phone_country_code, '57');
  assert.equal(client.first_name, 'María');
  assert.equal(client.last_name, 'García Pérez');
});

test('acepta HTTP 200 y la lista de modalidades de una cotización de Cargo', async () => {
  const { provider, traffic } = fixture(() => Response.json({
    ...validate,
    service_delivery: ['IMMEDIATE_DELIVERY'],
    raining_charge: 0,
    high_demand_charge: 0,
  }, { status: 200 }));
  const quote = await provider.quote(quoteInput);
  assert.ok(quote);
  assert.equal(quote.costCOP, validate.estimated_price);
  assert.equal(quote.deliveryEtaSeconds, validate.eta_for_immediate_delivery * 60);
  assert.deepEqual(traffic.map(request => request.endpoint), ['order-validate']);
});

test('admite el flete decimal de Cargo Colombia sin redondear el recaudo ni subestimar el presupuesto', async () => {
  const { provider, traffic } = fixture(() => Response.json({
    ...validate, service_delivery: ['IMMEDIATE_DELIVERY'], trip_distance: 1.86, eta_for_immediate_delivery: 30,
    estimated_price: 9033.6, rain_charge: false, raining_charge: 0, high_demand_charge: 0,
  }));
  const input = { ...quoteInput, storeId: 'HUB_KENNEDY', cashCOP: 29_600 };
  const quote = await provider.quote(input);
  assert.ok(quote);
  assert.equal(quote.costCOP, 9034);
  assert.equal(quote.deliveryEtaSeconds, 1800);
  assert.equal(traffic[0].payload.total_value, 29_600);
  assert.equal(await provider.quote({ ...input, cashCOP: 29_600.6 }), null);
  assert.deepEqual(traffic.map(call => call.endpoint), ['order-validate']);
});

test('Suba envía la indicación de entrega al cliente sin cambiar el recaudo ni las instrucciones de recogida', async () => {
  const order = structuredClone(INITIAL_ORDERS[0]);
  order.deliveryAddress.porteriaPolicy = 'LLAMAR_AL_LLEGAR';
  assert.equal(providerShipment(order, order).destination.porteriaPolicy, 'LLAMAR_AL_LLEGAR');
  for (const [policy, expected] of [
    ['LLAMAR_AL_LLEGAR', 'Llamar al cliente al llegar.'],
    ['SUBIR_A_PUERTA', 'Subir a la puerta del apartamento.'],
    ['DEJAR_EN_PORTERIA', 'Entregar en portería después de recibir el pago en efectivo.'],
    ['texto libre del cliente', undefined],
    ['constructor', undefined],
    [undefined, undefined],
  ] as const) {
    const { provider, traffic } = fixture(({ endpoint }) => endpoint === 'order-validate'
      ? Response.json(validate, { status: 201 })
      : Response.json({ external_order_id: reference, cargo_order_id: 1 }, { status: 201 }));
    const destination = { ...shipped.destination, details: 'Torre B, apto 402',
      porteriaPolicy: policy as ProviderShipmentContext['destination']['porteriaPolicy'] };
    const input = { ...quoteInput, shipment: { ...shipped, destination } };
    const quote = await provider.quote(input);
    assert.ok(quote);
    assert.equal((await provider.request({ ...input, quote, idempotencyKey: reference })).status, 'ACCEPTED');
    assert.deepEqual(traffic.map(call => call.endpoint), ['order-validate', 'order-create']);
    for (const { payload } of traffic) {
      const [pickup, dropoff] = payload.action_points as Record<string, unknown>[];
      assert.equal(pickup.instructions, undefined);
      assert.equal(dropoff.action_type, 'DROP_OFF');
      assert.equal(dropoff.instructions, expected, policy);
      assert.equal((payload.client_info as Record<string, unknown>).complement, destination.details);
      assert.equal(payload.total_value, quoteInput.cashCOP);
      assert.equal(payload.payment_method, 'CASH');
    }
  }
});

test('descarta Programado, efectivo sobre el límite, contacto incompleto, prescripción y sedes ajenas localmente', async () => {
  const { provider, traffic } = fixture(() => { assert.fail('No debe contactar al proveedor'); });
  for (const input of [
    { ...quoteInput, mode: 'PROGRAMADO' },
    { ...quoteInput, cashCOP: 50_001 },
    { ...quoteInput, cashCOP: 0 },
    { ...quoteInput, storeId: 'HUB_OTRA' },
    { ...quoteInput, shipment: { ...shipped, customer: undefined } },
    { ...quoteInput, shipment: { ...shipped, hasRestrictedItems: true } },
  ]) assert.equal(await provider.quote(input), null);
  assert.deepEqual(traffic, []);
});

test('agotar cotizaciones no consume el cupo de seguimiento ni inicia otra contratación', async () => {
  const { provider, traffic } = fixture(({ endpoint }) => {
    if (endpoint === 'order-validate') return Response.json(validate, { status: 201 });
    if (endpoint === 'order-create') return Response.json({ external_order_id: reference, cargo_order_id: 1 }, { status: 201 });
    return Response.json({ external_order_id: reference, state: 'finding_courier' });
  }, { BOLT_CARGO_QUOTE_DAILY_LIMIT: '1', BOLT_CARGO_TRACKING_DAILY_LIMIT: '1' });
  const quote = await provider.quote(quoteInput);
  assert.ok(quote);
  await assert.rejects(provider.quote({ ...quoteInput, dispatchId: 'otro-despacho' }), /Cupo de Cargo/);
  assert.equal((await provider.request({ ...quoteInput, quote, idempotencyKey: reference })).status, 'ACCEPTED');
  assert.equal((await provider.status(reference)).status, 'ACCEPTED');
  assert.equal((await provider.status(reference)).status, 'UNKNOWN');
  assert.deepEqual(traffic.map(({ endpoint }) => endpoint), ['order-validate', 'order-create', 'order-status']);
});

test('retiene una respuesta de validación no concluyente, con recargos o fuera de Turbo', async () => {
  for (const response of [
    { ...validate, service_delivery: 'SCHEDULED_DELIVERY' },
    { ...validate, service_delivery: ['SCHEDULED_DELIVERY'] },
    { ...validate, estimated_price: undefined },
    ...[0, -0.5, null, '9033.6', Number.MAX_SAFE_INTEGER + 1].map(estimated_price => ({ ...validate, estimated_price })),
    { ...validate, rain_charge: 1000 },
    { ...validate, high_demand_charge: true },
  ]) {
    const { provider, traffic } = fixture(() => Response.json(response, { status: 201 }));
    assert.equal(await provider.quote(quoteInput), null);
    assert.deepEqual(traffic.map(request => request.endpoint), ['order-validate']);
  }
});

test('vincula cotización a sede, despacho, contacto e importe; una aceptación no asigna repartidor', async () => {
  const { provider, traffic } = fixture(({ endpoint }) => endpoint === 'order-validate'
    ? Response.json(validate, { status: 201 })
    : Response.json({ external_order_id: reference, cargo_order_id: 1 }, { status: 201 }));
  const quote = await provider.quote(quoteInput);
  assert.ok(quote);
  const request = { ...quoteInput, quote, idempotencyKey: reference };
  for (const invalid of [
    { ...request, dispatchId: 'other-run' },
    { ...request, cashCOP: 45_000 },
    { ...request, shipment: { ...shipped, customer: { ...shipped.customer!, phone: '3000001234' } } },
    { ...request, quote: { ...quote, expiresAt: now } },
  ]) assert.equal((await provider.request(invalid)).status, 'REJECTED');
  assert.deepEqual(await provider.request(request), { status: 'ACCEPTED', reference, cargoOrderId: '1' });
  assert.deepEqual(traffic.map(({ endpoint }) => endpoint), ['order-validate', 'order-create']);
  assert.equal(traffic[1].payload.order_id, reference);
  assert.equal(traffic[1].payload.requires_handshake, false);
  assert.ok(!('handshake_code' in traffic[1].payload));
  assert.ok(!('requires_handshake' in traffic[0].payload));
});

test('Solo una transferencia aprobada sin recaudo solicita a Cargo un código propio', async () => {
  const { provider, traffic } = fixture(({ endpoint }) => endpoint === 'order-validate'
    ? Response.json(validate, { status: 201 })
    : Response.json({ external_order_id: reference, cargo_order_id: 1, requires_handshake: true }, { status: 201 }));
  const input = { ...quoteInput, cashCOP: 0, shipment: { ...shipped,
    destination: { ...shipped.destination, porteriaPolicy: 'DEJAR_EN_PORTERIA' as const },
    payment: { method: 'WOMPI_PSE', status: 'APROBADO', totalCOP: 30_000 } as const } };
  assert.equal(await provider.quote({ ...input, cashCOP: 1 }), null);
  for (const payment of [
    { ...input.shipment.payment, status: 'PENDIENTE' as const },
    { ...input.shipment.payment, method: 'WOMPI_CARD' as const },
    { ...input.shipment.payment, totalCOP: 0 },
  ]) assert.equal(await provider.quote({ ...input, shipment: { ...input.shipment, payment } }), null);
  assert.equal(traffic.length, 0);
  const quote = await provider.quote(input);
  assert.ok(quote);
  assert.equal((await provider.request({ ...input, quote, idempotencyKey: reference })).status, 'ACCEPTED');
  for (const { payload } of traffic) {
    assert.equal(payload.payment_method, 'ONLINE');
    assert.equal(payload.total_value, 30_000);
    assert.equal((payload.action_points as Record<string, unknown>[])[1].instructions,
      'Entregar en portería después de verificar el código de entrega.');
    assert.ok(!('handshake_code' in payload));
  }
  assert.deepEqual(traffic.map(x => x.payload.requires_handshake), [undefined, true]);
});

test('Kennedy vincula los dos minutos a la reserva privada sin cambiar la validación ni otras compras', async () => {
  const { provider, traffic } = fixture(({ endpoint, payload }) => endpoint === 'order-validate'
    ? Response.json(validate)
    : Response.json({ external_order_id: payload.order_id, cargo_order_id: 42, rappi_order_id: 1234 }, { status: 201 }));
  const shipment = { ...shipped, items: [{ ...shipped.items[0], quantity: 1 }], totalValueCOP: 10_000,
    destination: { ...shipped.destination, porteriaPolicy: 'LLAMAR_AL_LLEGAR' as const } };
  const fast = { ...shipment, kennedyFastPreparation: true as const };
  const input = { ...quoteInput, storeId: 'HUB_KENNEDY', cashCOP: 1_000, shipment: fast };
  const quote = await provider.quote(input);
  const ordinary = await provider.quote({ ...input, shipment });
  assert.ok(quote && ordinary);
  assert.notEqual(ordinary.id, quote.id);
  for (const { payload } of traffic) assert.ok(!('preparation_time' in payload));
  for (const changed of [{ quote, shipment }, { quote: ordinary, shipment: fast }]) {
    assert.equal((await provider.request({ ...input, ...changed, idempotencyKey: reference })).status, 'REJECTED');
  }
  assert.equal(traffic.length, 2);
  const created = await provider.request({ ...input, quote, idempotencyKey: reference });
  assert.deepEqual(created, { status: 'ACCEPTED', reference, cargoOrderId: '42', rappiOrderId: '1234' });
  assert.equal(traffic[2].payload.preparation_time, 2);
  assert.equal((traffic[2].payload.action_points as Record<string, unknown>[])[1].instructions, 'Llamar al cliente al llegar.');
  assert.equal(traffic[2].payload.total_value, 1_000);
  await provider.request({ ...input, shipment, quote: ordinary, idempotencyKey: 'ordinary' });
  assert.ok(!('preparation_time' in traffic[3].payload));
  assert.doesNotMatch(JSON.stringify(traffic), /kennedyFastPreparation/);
  assert.equal(await provider.quote({ ...input, storeId: 'HUB_SUBA' }), null);
  assert.equal(await provider.quote({ ...input, shipment: { ...fast, items: shipped.items } }), null);
});

test('solo la referencia correcta aporta el ID de Rappi y la hora del aviso de preparación', () => {
  const payload = { external_order_id: reference, state: 'created', cargo_order_id: 42,
    rappi_order_id: '1234', order_ready_at: new Date(now).toISOString() };
  const status = normalizeRappiCargoStatus(payload, reference);
  assert.equal(status.rappiOrderId, '1234');
  assert.equal(status.cargoOrderId, '42');
  assert.equal(status.cargoReadyAt, now);
  assert.deepEqual(normalizeRappiCargoStatus(payload, 'otra'), { status: 'UNKNOWN', reference: 'otra' });
  for (const rappi_order_id of [null, undefined, 0, -1, 1.2, true, '012', '../42', Number.MAX_SAFE_INTEGER + 1]) {
    const result = normalizeRappiCargoStatus({ ...payload, rappi_order_id, order_ready_at: 'invalid' }, reference);
    assert.equal(result.rappiOrderId, undefined);
    assert.equal(result.cargoReadyAt, undefined);
  }
});

test('order-ready usa el ID de Rappi, admite 201 vacío y distingue cupo agotado de respuesta ambigua', async () => {
  const { provider, traffic } = fixture(() => new Response(null, { status: 201 }), { BOLT_CARGO_BOOKING_DAILY_LIMIT: '1' });
  for (const invalid of ['', '0', '-1', '012', '1.5', '42/other', '1234?x=1', '1234\n', '1'.repeat(32)]) {
    assert.equal(await provider.markReady(invalid), 'REJECTED');
  }
  assert.equal(await provider.markReady('1234'), 'ACKNOWLEDGED');
  assert.equal(await provider.markReady('4567'), 'NOT_SENT');
  assert.deepEqual(traffic.map(call => call.endpoint), ['order-ready/1234']);
  for (const status of [400, 401, 404, 408, 500, 502, 0]) {
    const trial = fixture(() => {
      if (!status) throw new DOMException('simulated timeout', 'TimeoutError');
      return new Response('untrusted response', { status });
    });
    assert.equal(await trial.provider.markReady('1234'), [400, 401, 404].includes(status) ? 'REJECTED' : 'UNKNOWN');
    assert.deepEqual(trial.traffic.map(call => call.endpoint), ['order-ready/1234']);
  }
});

test('consulta la misma referencia tras un timeout y no crea otro despacho', async () => {
  const { provider, traffic } = fixture(({ endpoint }) => {
    if (endpoint === 'order-validate') return Response.json(validate, { status: 201 });
    if (endpoint === 'order-create') throw new DOMException('simulated timeout', 'TimeoutError');
    return Response.json({ external_order_id: 'unrelated-reference', state: 'in_progress' }, { status: 200 });
  });
  const quote = await provider.quote(quoteInput);
  assert.ok(quote);
  const request: Parameters<DispatchProvider['request']>[0] = { ...quoteInput, quote, idempotencyKey: reference };
  assert.deepEqual(await provider.request(request), { status: 'UNKNOWN', reference });
  assert.deepEqual(traffic.map(({ endpoint }) => endpoint), ['order-validate', 'order-create', 'order-status']);
  assert.deepEqual(traffic[2].payload, { external_order_id: reference });
});

test('una revisión conserva la custodia y evita cancelar la orden', async () => {
  const { provider, traffic } = fixture(() => Response.json({ external_order_id: reference, state: 'pending_review' }));
  assert.deepEqual(await provider.cancel(reference), { status: 'ASSIGNED', stage: 'PENDING_REVIEW', reference });
  assert.deepEqual(traffic.map(({ endpoint }) => endpoint), ['order-status']);
});

test('Cargo 3 cierra la entrega con historial coincidente, sin acreditar dinero', () => {
  const at = new Date(now).toISOString();
  const pickup = { order_id: 77, core_status: 'on_the_route', updated_at: new Date(now - 60000).toISOString() };
  const review = { order_id: '77', core_status: 'pending_review', updated_at: at };
  const base = { external_order_id: reference, cargo_order_id: 77, state: 'pending_review',
    order_status_id: 3, state_detail: 'pending_review', delivered_at: at, cancelled_at: null,
    order_update: [pickup, review], payment_method: 'CASH', collect_cash: 1, total_value: 1000 };
  const result = normalizeRappiCargoStatus(base, reference);
  assert.equal(result.stage, 'DELIVERED');
  assert.equal(result.cargoUpdatedAt, now);
  assert.equal(result.cashCollectionIndicated, undefined);
  assert.equal(normalizeRappiCargoStatus(base, 'otra-orden').status, 'UNKNOWN');
  for (const missingOrConflicting of [
    { order_status_id: 15 }, { order_status_id: undefined }, { state_detail: 'canceled_by_fraud' },
    { cargo_order_id: undefined }, { cargo_order_id: 78 }, { delivered_at: null }, { cancelled_at: at },
    { cancelation_reason: 'cancelled' }, { delivered_at: 'invalid' }, { delivered_at: pickup.updated_at },
    { order_update: [review] }, { order_update: [pickup, { ...review, order_id: 99 }] },
    { order_update: [pickup, review, { ...review, core_status: 'returned', updated_at: new Date(now + 1000).toISOString() }] },
  ]) {
    assert.equal(normalizeRappiCargoStatus({ ...base, ...missingOrConflicting }, reference).stage, 'PENDING_REVIEW');
  }
});

test('la fecha de entrega y la instrucción de efectivo no cierran por sí solas una revisión de Cargo', () => {
  const base = { external_order_id: reference, cargo_order_id: 77, payment_method: 'CASH',
    collect_cash: 1, delivered_at: new Date(now).toISOString(), total_value: 1000 };
  for (const [state, stage] of Object.entries({
    pending_review: 'PENDING_REVIEW', delivered_to_user: 'DELIVERED',
    failed_delivery: 'FAILED', failed_return: 'FAILED', return_in_store: 'FAILED', returned: 'RETURNED',
  })) {
    const result = normalizeRappiCargoStatus({ ...base, state }, reference);
    assert.equal(result.stage, stage);
    assert.equal(result.cashCollectionIndicated, undefined);
  }
});

test('un estado de entrega de Cargo no acredita efectivo ni liquidación bancaria', async () => {
  const { provider } = fixture(() => Response.json({
    external_order_id: reference,
    state: 'delivered_to_user',
    payment_method: 'CASH',
    collect_cash: 30_000,
    delivered_at: new Date(now).toISOString(),
  }));
  assert.deepEqual(await provider.status(reference), { status: 'ASSIGNED', stage: 'DELIVERED', reference });
});

test('Una indicación expresa de no recaudar impide acreditar efectivo', () => {
  const report = { external_order_id: reference, cargo_order_id: 1, state: 'delivered_to_user' };
  for (const fields of [{ payment_method: 'ONLINE' }, { collect_cash: 0 }]) {
    assert.equal(normalizeRappiCargoStatus({ ...report, ...fields }, reference).cashCollectionIndicated, false);
  }
});

test('la prueba no envía la cancelación de una orden que aún busca repartidor', async () => {
  const { provider, traffic } = fixture(() => { assert.fail('No debe contactar al proveedor'); });
  const observed = normalizeRappiCargoStatus({
    external_order_id: reference, cargo_order_id: 1, state: 'finding_courier',
  }, reference);
  assert.deepEqual(await provider.cancel(reference, { cargoOrderId: '1', observed }), { status: 'UNKNOWN', reference });
  assert.deepEqual(traffic, []);
});

test('una cancelación inconcluyente conserva el bloqueo del despacho', async () => {
  let calls = 0;
  const { provider, traffic } = fixture(({ endpoint }) => {
    calls++;
    if (endpoint === 'order-cancel') return Response.json({ successfull: false }, { status: 201 });
    return Response.json({ external_order_id: reference, state: calls === 1 ? 'finding_courier' : 'canceled' });
  });
  assert.deepEqual(await provider.cancel(reference), { status: 'UNKNOWN', reference });
  assert.deepEqual(traffic.map(({ endpoint }) => endpoint), ['order-status', 'order-cancel', 'order-status']);
});

test('Kennedy valida el recaudo total, el costo y el plazo antes de reservar, sin pedir un repartidor', async () => {
  const { provider, traffic } = fixture(() => Response.json(validate));
  const quote = await provider.quote({ ...quoteInput, storeId: 'HUB_KENNEDY' });
  assert.ok(quote);
  assert.equal(traffic[0].payload.total_value, quoteInput.cashCOP);
  assert.equal(traffic[0].payload.payment_method, 'CASH');
  const offer = { ...quote, expiresAt: Date.now() + 60_000 };
  const check = (changes: Partial<typeof offer>) => checkKennedyTurbo({ quote: async input => {
    assert.equal(input.mode, 'TURBO');
    assert.equal(input.storeId, 'HUB_KENNEDY');
    assert.equal(input.cashCOP, quoteInput.cashCOP);
    assert.deepEqual(input.shipment, shipped);
    return { ...offer, ...changes };
  } }, shipped, quoteInput.cashCOP, 7500);
  assert.equal(await check({}), undefined);
  assert.equal((await check({ costCOP: 7501 }))?.code, 'KENNEDY_CARGO_PRICE');
  assert.equal((await check({ deliveryEtaSeconds: 60 * 36 }))?.code, 'KENNEDY_CARGO_TIME');
  for (const changes of [{ expiresAt: 0 }, { canCollectCash: false }, { simulation: true }, { costCOP: 0 }]) {
    assert.equal((await check(changes))?.code, 'KENNEDY_CARGO_UNAVAILABLE');
  }
  const offline = await checkKennedyTurbo({ quote: async () => { throw Error('Sin conexión'); } }, shipped, quoteInput.cashCOP, 7500);
  assert.equal(offline?.code, 'KENNEDY_CARGO_UNAVAILABLE');
  assert.deepEqual(traffic.map(call => call.endpoint), ['order-validate']);
});
