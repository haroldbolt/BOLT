/** Completely isolated fleet, orders, auth, vehicles and provider fixtures. No production writes. */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { demoDriverPassword } from "../lib/demoDriverSession";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { INITIAL_ORDERS, INITIAL_STORES } from "../data/seedData";
import {
  fixtureProduct,
  fixtureConfig,
  fixtureDrivers,
} from "./transportFixtures";
import {
  SimulatedDispatchProvider,
  type ProviderQuote,
  type DispatchProvider,
} from "../lib/dispatchProviders";
import type { Order } from "../types";
import { generateScheduledSlots } from "../lib/deliveryService";
import { sameEnabledGpsArea } from "../lib/serverGeography";
import municipalFixtures from "./municipal-coverage-fixtures.json";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "bolt-dispatch-"));
process.env.BOLT_DATA_DIR = path.join(root, "singleton");
const { OrdersRepository } = await import("../lib/ordersRepository");
const { DispatchService } = await import("../lib/dispatchService");
let n = 0;
const tests: Array<[string, () => any]> = [];
const test = (name: string, fn: () => any) => tests.push([name, fn]);
function setup(
  options: {
    providers?: any[];
    simulation?: boolean;
    sessionEnv?: NodeJS.ProcessEnv;
    ownFleetOnly?: boolean;
    externalBudgetCOP?: number;
    routeEstimate?: any;
  } = {},
) {
  const dir = path.join(root, String(++n));
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "persisted-orders.json"), "[]");
  fs.writeFileSync(
    path.join(dir, "persisted-drivers.json"),
    JSON.stringify(
      fixtureDrivers.map((d) => ({
        ...d,
        currentLocation: {
          lat: 0,
          lng: 0,
          updatedAt: new Date(0).toISOString(),
        },
      })),
    ),
  );
  const repo = new OrdersRepository({ dataDir: dir });
  let now = Date.parse("2026-11-07T15:00:00Z");
  const product = fixtureProduct("test-food", 20000),
    config = fixtureConfig();
  config.maxDispatches = null;
  const store = INITIAL_STORES.find((s) => s.id === "HUB_SUBA")!;
  const service = new DispatchService({
    repo,
    stores: () => INITIAL_STORES,
    products: () => [product],
    transport: () => config,
    now: () => now,
    ...options,
  });
  const ids = fixtureDrivers
    .filter((d) => d.id.includes("SUBA"))
    .map((d) => d.id);
  function provision(id = ids[0], offset = 0) {
    service.provision(
      {
        driver: repo.getDriverById(id)!,
        email: id + "@fixture.test",
        password: "Fixture-only-Password!",
        storeIds: ["HUB_SUBA"],
      },
      "fixture-admin",
    );
    assert.equal(service.profile(id).location,undefined,"No GPS sample must be shown as a pending location, not epoch coordinates");
    service.shift(id, "START");
    service.location(id, {
      latitude: store.coordinates.lat + offset,
      longitude: store.coordinates.lng,
      accuracy: 5,
      timestamp: now,
    });
    return id;
  }
  function order(count = 1, cash = false, overrides: Partial<Pick<Order,
    'deliveryAddress' | 'deliveryMode' | 'scheduledWindow' | 'payment' | 'fulfillmentStatus' |
    'transportConfirmation' | 'estimatedDeliveryMinutes'>> = {}): Order {
    const base = structuredClone(INITIAL_ORDERS[0]);
    const id = "TEST-" + crypto.randomUUID(),
      item = {
        productId: product.id,
        sku: product.sku,
        name: product.name,
        brand: "TEST",
        presentation: product.presentation,
        price: 10000,
        quantity: 1,
        image: "",
        weightKg: product.weightKg,
        requiresPrescription: false,
      };
    Object.assign(base, {
      id,
      creationRequestId: crypto.randomUUID(),
      creationRequestFingerprint: "fixture",
      purchaseCode: undefined,
      assignmentId: undefined,
      tripId: undefined,
      storeId: "HUB_SUBA",
      driver: undefined,
      transportLoad: undefined,
      fulfillmentStatus: "LISTO_PARA_DESPACHO",
      items: [{ ...item, quantity: count }],
      isSplitOrder: count > 1,
      deliveryMode: "TURBO",
      scheduledWindow: undefined,
      secretDeliveryCode: "1234",
      statusHistory: [],
      timestamps: {},
      createdAt: new Date(now).toISOString(),
      originalPromiseWindow: {
        start: new Date(now).toISOString(),
        end: new Date(now + 3600_000).toISOString(),
      },
      totals: {
        subtotal: count * 10000,
        shipping: 10000,
        serviceFee: 0,
        tip: 0,
        discount: 0,
        total: count * 10000 + 10000,
        totalWeightKg: count * product.weightKg,
      },
      payment: {
        method: cash ? "CASH_ON_DELIVERY" : "CARD",
        status: cash ? "PENDIENTE" : "APROBADO",
        cashToCollect: cash ? count * 10000 + 10000 : 0,
      },
      ...overrides,
    });
    base.childShipments =
      count > 1
        ? Array.from({ length: count }, (_, i) => ({
            shipmentId: id + "-S" + i,
            shipmentIndex: i + 1,
            shipmentCount: count,
            parentOrderId: id,
            storeId: "HUB_SUBA",
            items: [{ ...item }],
            weightKg: product.weightKg,
            weightGrams: product.transport!.weightGrams,
            subtotal: 10000,
            cashToCollect: 0,
            fulfillmentStatus: "LISTO_PARA_DESPACHO",
            secretDeliveryCode: String(1234 + i),
            estimatedDeliveryMinutes: 10,
            timestamps: {},
          }))
        : undefined;
    assert.equal(service.createOrder(base, [product], store).success, true);
    return repo.getOrderById(id)!;
  }
  function runs(o: Order) {
    return Object.values(repo.dispatchState.runs).filter(
      (r) => r.orderId === o.id,
    );
  }
  return {
    repo,
    service,
    config,
    product,
    store,
    ids,
    dir,
    provision,
    order,
    runs,
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
    restart: () => new OrdersRepository({ dataDir: dir }),
  };
}
test("Cash checkout prepares Turbo immediately and releases a scheduled reservation at its window lead time after restart", async () => {
  const x = setup();
  const turbo = x.order(1, true, { fulfillmentStatus: "CONFIRMADO" });
  assert.equal(turbo.fulfillmentStatus, "EN_ALISTAMIENTO");

  const slot = generateScheduledSlots(new Date(x.now())).at(-1)!;
  const scheduled = x.order(1, true, {
    fulfillmentStatus: "CONFIRMADO", deliveryMode: "PROGRAMADO", scheduledWindow: slot,
    transportConfirmation: "confirmed-fixture", estimatedDeliveryMinutes: 25,
  });
  const startsAt = Date.parse(`${slot.date}T${slot.startTime}:00-05:00`) - 25 * 60_000;
  assert.equal(scheduled.fulfillmentStatus, "CONFIRMADO");
  assert.equal(scheduled.timestamps.prepStartedAt, undefined);
  assert.equal(x.product.reservedStockByStore.HUB_SUBA, 2);
  assert.equal(x.repo.transitionStatus(scheduled.id, "EN_ALISTAMIENTO", { role: "BODEGA" }, { effectiveAt: x.now() }).code, 409);
  x.advance(startsAt - x.now() - 1);
  await x.service.tick();
  assert.equal(x.repo.getOrderById(scheduled.id)?.fulfillmentStatus, "CONFIRMADO");

  const repo = x.restart();
  const service = new DispatchService({
    repo, stores: () => INITIAL_STORES, products: () => [x.product], transport: () => x.config, now: x.now,
  });
  x.advance(1);
  await service.tick();
  await service.tick();
  const prepared = x.restart().getOrderById(scheduled.id)!;
  assert.equal(prepared.fulfillmentStatus, "EN_ALISTAMIENTO");
  assert.equal(prepared.timestamps.prepStartedAt, new Date(startsAt).toISOString());
  assert.equal(prepared.scheduledWindow?.slotId, slot.slotId);
  assert.equal(prepared.payment.cashToCollect, scheduled.totals.total);
  assert.equal(x.product.reservedStockByStore.HUB_SUBA, 2);
  assert.equal(prepared.statusHistory?.filter(event => event.newStatus === "EN_ALISTAMIENTO").length, 1);
});
test("Closest eligible driver is measured to pickup warehouse, stable codes and no early driver disclosure", async () => {
  const x = setup();
  x.provision(x.ids[0], 0.02);
  x.provision(x.ids[1], 0.001);
  const o = x.order(),
    r = x.runs(o)[0];
  assert.match(o.purchaseCode!, /^BP-\d{6}$/);
  assert.equal(r.code, o.purchaseCode + "-E01");
  await x.service.search(r.id);
  assert.equal(x.repo.dispatchState.offers[r.offerId!].driverId, x.ids[1]);
  assert.equal(r.estimate?.kind, "GEOGRAPHIC");
  assert.equal(r.estimate?.seconds, undefined);
  assert.equal(o.driver, undefined);
  assert.equal(x.service.customerDispatches(o.id)[0].driverConfirmed, false);
});
test("Route ETA overrides geographic distance; stale routes fall back explicitly", async () => {
  const x = setup({
    routeEstimate: async (d: any) => ({
      kind: "ROUTE",
      meters: 1000,
      seconds: d.id.endsWith("1") ? 80 : 20,
      source: "TEST_ROUTE",
      observedAt: Date.parse("2026-11-07T15:00:00Z"),
    }),
  });
  x.provision(x.ids[0], 0);
  x.provision(x.ids[1], 0.02);
  const r = x.runs(x.order())[0];
  await x.service.search(r.id);
  assert.equal(x.repo.dispatchState.offers[r.offerId!].driverId, x.ids[1]);
  assert.equal(r.estimate!.seconds, 20);
});
test("Una reserva Turbo sigue asignable tras 50 minutos en bodega, siempre que el trayecto tras recoger sea viable", async () => {
  const x = setup({ ownFleetOnly: true });
  const order = x.order();
  const run = x.runs(order)[0];
  order.timestamps.prepCompletedAt = new Date(x.now()).toISOString();
  order.originalPromiseWindow.end = new Date(x.now() + 20 * 60_000).toISOString();
  order.deliveryQuoteSnapshot = {
    quoteId: 'fixture', estimatedMinutes: 20, totalSeconds: 1200, afterPickupSeconds: 36 * 60,
    geographicDistanceMeters: 400, roadDistanceMeters: 500, configVersion: 'fixture', assignedStoreId: order.storeId,
  };
  await x.service.search(run.id);
  x.advance(50 * 60_000);
  await x.service.search(run.id);
  assert.equal(run.status, 'SEARCH_EXHAUSTED', 'cada intento de búsqueda conserva su límite');
  x.service.restart(run.id, 'coord');
  const driver = x.provision();
  await x.service.search(run.id);
  assert.equal(run.offerId, undefined, 'un trayecto de 36 minutos desde la recogida sigue excediendo Turbo');
  order.deliveryQuoteSnapshot.afterPickupSeconds = 15 * 60;
  await x.service.search(run.id);
  assert.ok(run.offerId);
  assert.equal(x.service.respond(driver, run.offerId, 'accept').ok, true);
  assert.equal(run.pickedUpAt, undefined);
});
test("Cargo puede recoger una reserva Turbo antigua con una cotización vigente para el trayecto", async () => {
  const providers: DispatchProvider[] = [];
  const x = setup({ providers, externalBudgetCOP: 6000 });
  const order = x.order();
  const run = x.runs(order)[0];
  order.timestamps.prepCompletedAt = new Date(x.now()).toISOString();
  order.originalPromiseWindow.end = new Date(x.now() + 10 * 60_000).toISOString();
  x.advance(50 * 60_000);
  const vehicle = x.config.vehicles.find(v => v.driverId === x.ids[0])!;
  let etaMinutes = 36;
  let bookings = 0;
  providers.push({
    id: 'rappi-cargo', name: 'Proveedor de prueba', simulation: false,
    capabilities: { quote: true, request: true, cancel: true, status: true, cashCollection: true },
    vehicleFor: () => vehicle,
    quote: async () => ({
      id: 'reserva-ficticia', providerId: 'rappi-cargo', simulation: false, vehicle,
      expiresAt: x.now() + 60_000, costCOP: 5500, canCollectCash: true, deliveryEtaSeconds: etaMinutes * 60,
      estimate: { kind: 'GEOGRAPHIC', meters: 700, source: 'FIXTURE', observedAt: x.now() },
    }),
    request: async () => { bookings++; return { status: 'ACCEPTED', reference: run.id }; },
    status: async () => ({ status: 'ACCEPTED' }),
    cancel: async () => assert.fail('no se cancela la prueba'),
  });
  await x.service.search(run.id);
  assert.equal(bookings, 0, 'rechaza una cotización superior a 35 minutos');
  etaMinutes = 15;
  await x.service.search(run.id);
  assert.equal(bookings, 1);
  assert.equal(run.external?.status, 'ACCEPTED');
  assert.equal(run.pickedUpAt, undefined);
});
test("Closer incompatible, unavailable and stale drivers are excluded", async () => {
  const x = setup();
  x.provision(x.ids[0], 0);
  x.provision(x.ids[1], 0.01);
  x.config.vehicles.find((v) => v.driverId === x.ids[0])!.maxLoadGrams = 10000;
  const r = x.runs(x.order())[0];
  await x.service.search(r.id);
  assert.equal(x.repo.dispatchState.offers[r.offerId!].driverId, x.ids[1]);
  const y = setup();
  y.provision();
  y.advance(100_000);
  const r2 = y.runs(y.order())[0];
  await y.service.search(r2.id);
  assert.equal(r2.offerId, undefined);
  assert.equal(r2.reason, "NO_ELIGIBLE_CAPACITY");
});
test("Reject and expiry seek next eligible candidate; bounded search does not promise Turbo forever", async () => {
  const x = setup();
  x.provision(x.ids[0]);
  x.provision(x.ids[1], 0.001);
  const r = x.runs(x.order())[0];
  await x.service.search(r.id);
  x.service.respond(x.ids[0], r.offerId!, "reject");
  await x.service.search(r.id);
  assert.equal(x.repo.dispatchState.offers[r.offerId!].driverId, x.ids[1]);
  x.advance(31_000);
  await x.service.tick();
  assert.equal(
    Object.values(x.repo.dispatchState.offers).filter(
      (o) => o.status === "EXPIRED",
    ).length,
    1,
  );
  x.advance(180_000);
  await x.service.tick();
  assert.equal(r.status, "SEARCH_EXHAUSTED");
  assert.equal(x.service.metrics().failedSearches, 1);
});
test("Concurrent acceptance and retry cannot duplicate assignments, codes or reserves", async () => {
  const x = setup();
  x.provision();
  x.provision(x.ids[1]);
  const o = x.order(),
    r = x.runs(o)[0];
  await Promise.all([x.service.search(r.id), x.service.search(r.id)]);
  const offer = x.repo.dispatchState.offers[r.offerId!];
  const results = await Promise.allSettled([
    Promise.resolve().then(() =>
      x.service.respond(offer.driverId, offer.id, "accept"),
    ),
    Promise.resolve().then(() =>
      x.service.respond(x.ids[1], offer.id, "accept"),
    ),
    Promise.resolve().then(() =>
      x.service.respond(offer.driverId, offer.id, "accept"),
    ),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
  assert.equal(Object.keys(x.repo.dispatchState.offers).length, 1);
  assert.equal(x.service.metrics().assigned, 1);
  assert.equal(x.repo.getOrderById(o.id)!.driver!.id, offer.driverId);
  assert.equal(
    x.service.createOrder(o, [x.product], x.store).order!.purchaseCode,
    o.purchaseCode,
  );
  assert.equal(x.product.reservedStockByStore.HUB_SUBA, 1);
  assert.equal(
    x.service.adminView().events.filter((e) => e.type === "DISPATCH_ASSIGNED")
      .length,
    1,
  );
});
test("Cargo con aviso tardío exige hora acreditada, conserva origen y cierre tras reintento y reinicio", () => {
  const x = setup();
  const order = x.order(1, false, { payment: { method: "WOMPI_PSE", status: "APROBADO" } });
  const run = x.runs(order)[0];
  run.external = {
    key: run.id, reference: run.id, cargoOrderId: '72', providerId: 'rappi-cargo', status: 'ACCEPTED', quoteId: 'fixture-quote',
    costCOP: 0, startedAt: x.now(), updatedAt: x.now(), simulation: false,
  };
  x.advance(5000);
  const physical = x.now();
  const evidence = { pickedUpAt: new Date(physical).toISOString(), sourceReference: 'ACTA-SUBA-01' };
  x.advance(10 * 60_000);
  x.service.applyExternal(run.id, run.id, { reference: run.id, cargoOrderId: '72', status: 'ASSIGNED', stage: 'DELIVERED' });
  x.advance(2 * 60_000);
  const confirm = (input?: Parameters<typeof x.service.confirmCargoPickup>[2]) => x.service.confirmCargoPickup(run.id, 'coord', input);
  assert.throws(() => confirm(), { code: 'PICKUP_EVIDENCE_REQUIRED' });
  assert.throws(() => confirm({ witnessedNow: true }), { code: 'PICKUP_EVIDENCE_REQUIRED' });
  assert.throws(() => confirm({ pickupEvidence: { ...evidence, pickedUpAt: new Date(x.now()).toISOString() } }), { code: 'INVALID_PICKUP_TIME' });
  assert.equal(run.pickedUpAt, undefined);
  confirm({ pickupEvidence: evidence });
  assert.equal(run.pickedUpAt, physical);
  assert.equal(order.timestamps.pickedUpAt, evidence.pickedUpAt);
  assert.equal(order.statusHistory?.find(event => event.newStatus === 'EN_CAMINO')?.timestamp, evidence.pickedUpAt);
  x.advance(60_000);
  confirm({ pickupEvidence: evidence });
  assert.throws(() => confirm({ pickupEvidence: { ...evidence, sourceReference: 'OTRA-ACTA' } }), { code: 'PICKUP_EVIDENCE_CONFLICT' });
  assert.equal(x.repo.dispatchState.events.filter(event => event.type === 'PICKUP_CONFIRMED' && event.dispatchId === run.id).length, 1);
  x.service.confirmCargoDelivery(run.id, run.cashDue, '', 'coord');
  const stored = x.restart();
  assert.equal(stored.dispatchState.runs[run.id].pickedUpAt, physical);
  assert.equal(stored.getOrderById(order.id)?.timestamps.deliveredAt, new Date(x.now()).toISOString());
  assert.deepEqual(stored.dispatchState.runs[run.id].external?.pickupEvidence, evidence);
});

test("Cargo en efectivo por envío exige respaldo del despacho y nunca el PIN de la flota", () => {
  const x = setup();
  const order = x.order(2, true);
  const runs = x.runs(order);
  for (const [i, run] of runs.entries()) {
    run.external = {
      key: run.id, reference: run.id, cargoOrderId: String(111 + i), providerId: 'rappi-cargo',
      status: 'ACCEPTED', quoteId: 'fixture-quote', costCOP: 0, startedAt: x.now(), updatedAt: x.now(), simulation: false,
    };
    const matched = { reference: run.id, cargoOrderId: run.external.cargoOrderId, status: 'ASSIGNED' as const };
    x.service.applyExternal(run.id, run.id, { ...matched, stage: 'PICKED_UP', cargoHandshakeCode: '0425' });
    x.service.confirmCargoPickup(run.id, 'coord', { witnessedNow: true });
    assert.equal(run.external.cargoHandshakeCode, undefined);
    const child = order.childShipments![i];
    assert.equal(x.repo.verifyDelivery(order.id, child.secretDeliveryCode, {role:'ADMINISTRADOR', id:'coord'}, child.shipmentId).success, false);
    const confirm = () => x.service.confirmCargoDelivery(run.id, run.cashDue, 'recibo-' + i, 'coord');
    assert.throws(confirm, { code: 'CARGO_PROOF_PENDING' });
    x.service.applyExternal(run.id, run.id, { ...matched, stage: 'DELIVERED' });
    const wrong = x.repo.transitionStatus(order.id, 'ENTREGADO', { role:'ADMINISTRADOR', id:'coord' }, {
      shipmentId: child.shipmentId,
      cargoProof: { dispatchId: runs[1-i].id, amount: run.cashDue, reference: 'otro' },
    });
    assert.equal(wrong.success, false);
    run.pinLockedUntil = x.now() + 60_000;
    confirm();
    confirm();
    assert.equal(run.cashCollected, run.cashDue);
    assert.equal(child.fulfillmentStatus, 'ENTREGADO');
    if (!i) assert.notEqual(order.fulfillmentStatus, 'ENTREGADO');
  }
  assert.equal(order.fulfillmentStatus, 'ENTREGADO');
  assert.equal(order.payment.cashToCollect, 0);
  assert.equal(order.payment.cashSettled, false);
});

test("Authentication, privacy, assignment ownership and PIN attempt limit", async () => {
  const x = setup();
  x.provision();
  x.provision(x.ids[1]);
  assert.equal(
    x.service.login(x.ids[0] + "@fixture.test", "wrong").status,
    401,
  );
  const login = x.service.login(
    x.ids[0] + "@fixture.test",
    "Fixture-only-Password!",
  );
  assert.equal(x.service.authenticate(login.token), x.ids[0]);
  assert.equal(x.service.authenticate(x.ids[0]), null);
  const o = x.order(),
    r = x.runs(o)[0];
  assert.equal(x.service.authorizeGuest(o.id, o.purchaseCode), false);
  assert.equal(x.service.authorizeGuest(o.id, x.service.guestToken(o)), true);
  await x.service.search(r.id);
  x.service.respond(x.ids[0], r.offerId!, "accept");
  assert.throws(() => x.service.driverDispatch(r, x.ids[1]));
  const dto = JSON.stringify(x.service.driverDispatch(r, x.ids[0]));
  assert(!dto.includes("1234"));
  assert(!dto.includes("secretDeliveryCode"));
  assert.throws(() => x.service.pickup(x.ids[1], r.id, 1));
  x.service.pickup(x.ids[0], r.id, 1);
  for (let i = 0; i < 5; i++)
    assert.throws(() => x.service.deliver(x.ids[0], r.id, "0000", 0));
  assert.throws(() => x.service.deliver(x.ids[0], r.id, "1234", 0));
  assert(
    x.repo.dispatchState.events.every(
      (e) => e.detail !== "0000" && !("deliveryCode" in e),
    ),
  );
});
test("Una oferta vencida deja de autorizar el detalle aunque todavía no haya corrido el planificador", async () => {
  const x = setup();
  const driver = x.provision();
  const order = x.order();
  const [run] = x.runs(order);
  await x.service.search(run.id);
  const offered = x.service.driverDispatch(run,driver);
  assert.equal(offered.destination,undefined);
  assert.equal(offered.customerPhone,undefined);
  assert.equal(x.service.driverAssignments(driver).length,1);
  x.advance(31_000);
  assert.equal(x.service.driverAssignments(driver).length,0);
  assert.throws(() => x.service.driverDispatch(run,driver), {status:403});
});

test("Grouped dispatches, independent PINs, partial completion, cash exactly once and warehouse wait metrics", async () => {
  const x = setup();
  x.provision();
  x.provision(x.ids[1], 0.001);
  const o = x.order(2, true),
    [a, b] = x.runs(o);
  assert.equal(a.cashDue + b.cashDue, o.totals.total);
  for (const r of [a, b]) {
    await x.service.search(r.id);
    const offer = x.repo.dispatchState.offers[r.offerId!];
    x.service.respond(offer.driverId, offer.id, "accept");
    x.service.arrived(offer.driverId, r.id);
    x.advance(2000);
    x.service.pickup(offer.driverId, r.id, 1);
  }
  x.service.deliver(a.driverId!, a.id, "1234", a.cashDue);
  assert.notEqual(o.fulfillmentStatus, "ENTREGADO");
  const completed = x.service.driverDispatch(a, a.driverId!);
  assert.equal(completed.destination, undefined);
  assert.equal(completed.customerPhone, undefined);
  assert.deepEqual(x.service.driverDispatch(b, b.driverId!).destination, o.deliveryAddress);
  const balance = x.repo.getDriverById(a.driverId!)!.cashBalance;
  x.service.deliver(a.driverId!, a.id, "1234", a.cashDue);
  assert.equal(x.repo.getDriverById(a.driverId!)!.cashBalance, balance);
  assert.throws(() =>
    x.service.deliver(b.driverId!, b.id, "1235", o.totals.total),
  );
  x.service.deliver(b.driverId!, b.id, "1235", b.cashDue);
  assert.equal(o.fulfillmentStatus, "ENTREGADO");
  assert.equal(o.payment.cashToCollect, 0);
  assert.equal(o.payment.cashSettled, false);
  assert.equal(x.service.metrics().averageWarehouseWaitSeconds, 2);
});
test("Restart persists assignments, sessions, codes, cash and offers; transactions roll back", async () => {
  const x = setup();
  x.provision();
  const o = x.order(),
    r = x.runs(o)[0];
  await x.service.search(r.id);
  x.service.respond(x.ids[0], r.offerId!, "accept");
  const token = x.service.login(
    x.ids[0] + "@fixture.test",
    "Fixture-only-Password!",
  ).token;
  const restart = x.restart();
  assert.equal(restart.getOrderById(o.id)!.purchaseCode, o.purchaseCode);
  assert.equal(restart.dispatchState.runs[r.id].driverId, x.ids[0]);
  assert(Object.keys(restart.dispatchState.sessions).length);
  const prior = fs.readFileSync(
    path.join(x.dir, "persisted-fulfillment.json"),
    "utf8",
  );
  assert.throws(() =>
    restart.transaction(() => {
      restart.dispatchState.counter = 999;
      throw Error("interrupt");
    }),
  );
  assert.equal(
    fs.readFileSync(path.join(x.dir, "persisted-fulfillment.json"), "utf8"),
    prior,
  );
  assert.equal(restart.dispatchState.counter, 1);
});
test("Release requires previous driver confirmation; custody transfer requires both drivers", async () => {
  const x = setup();
  x.provision();
  x.provision(x.ids[1], 0.001);
  const r = x.runs(x.order())[0];
  await x.service.search(r.id);
  x.service.respond(x.ids[0], r.offerId!, "accept");
  x.service.requestRelease(r.id, "admin");
  assert.throws(() => x.service.pickup(x.ids[0], r.id, 1));
  x.service.confirmRelease(x.ids[0], r.id);
  await x.service.search(r.id);
  x.service.respond(x.ids[1], r.offerId!, "accept");
  x.service.pickup(x.ids[1], r.id, 1);
  assert.throws(() => x.service.requestRelease(r.id, "admin"));
  x.service.shift(x.ids[0], "START");
  x.service.location(x.ids[0], {
    latitude: x.store.coordinates.lat,
    longitude: x.store.coordinates.lng,
    accuracy: 5,
    timestamp: x.now(),
  });
  x.service.requestTransfer(r.id, x.ids[0], "admin");
  assert.throws(() => x.service.acceptCustody(x.ids[0], r.id));
  x.service.releaseCustody(x.ids[1], r.id);
  for (const driverId of x.ids.slice(0, 2)) {
    const detail = x.service.driverDispatch(r, driverId);
    assert.equal(detail.destination, undefined);
    assert.equal(detail.customerPhone, undefined);
  }
  x.service.acceptCustody(x.ids[0], r.id);
  assert.ok(x.service.driverDispatch(r, x.ids[0]).destination);
  assert.throws(() => x.service.driverDispatch(r, x.ids[1]));
  assert.equal(r.driverId, x.ids[0]);
  assert.equal(r.status, "PICKED_UP");
  assert.equal(x.repo.getDriverById(x.ids[1])!.activeAssignmentId, undefined);
});
function provider(
  x: ReturnType<typeof setup>,
  status: any = "ASSIGNED",
  seconds = 10,
) {
  const q: ProviderQuote = {
    id: "SIM-QUOTE",
    providerId: "fixture-provider",
    expiresAt: x.now() + 3600_000,
    costCOP: 5000,
    estimate: {
      kind: "ROUTE",
      meters: 1000,
      seconds,
      source: "SIMULATION",
      observedAt: x.now(),
    },
    vehicle: {
      ...x.config.vehicles.find((v) => v.driverId === x.ids[0])!,
      driverId: "SIM-EXT",
    },
    canCollectCash: false,
    simulation: true,
  };
  return new SimulatedDispatchProvider(
    "fixture-provider",
    "Proveedor FICTICIO",
    q,
    {
      status,
      driver:
        status === "ASSIGNED"
          ? { id: "SIM-EXT-DRIVER", name: "Simulado" }
          : undefined,
    },
  );
}
test("External quote is not assignment; unknown result blocks fallback; late assigned result reconciles once", async () => {
  const providers: any[] = [];
  const x = setup({ providers, simulation: true });
  providers.push(provider(x, "UNKNOWN"));
  const o = x.order(),
    r = x.runs(o)[0];
  await x.service.search(r.id);
  assert.equal(r.external!.status, "UNKNOWN");
  assert.equal(x.service.customerDispatches(o.id)[0].driverConfirmed, false);
  const key = r.external!.key;
  x.advance(1000);
  await x.service.search(r.id);
  assert.equal(r.external!.key, key);
  providers[0].response = { status: "ACCEPTED" };
  await x.service.reconcile(r.id);
  assert.equal(r.external!.status, "ACCEPTED");
  assert.equal(r.status, "SEARCHING");
  providers[0].response = {
    status: "ASSIGNED",
    driver: { id: "sim-late", name: "Simulado tardío" },
  };
  await x.service.reconcile(r.id);
  await x.service.reconcile(r.id);
  assert.equal(r.status, "ASSIGNED");
  assert.equal(
    x.service.adminView().events.filter((e) => e.type === "DISPATCH_ASSIGNED")
      .length,
    1,
  );
  assert.equal(x.service.customerDispatches(o.id)[0].driverConfirmed, true);
});
test("External rejection, cancellation certainty, late stale response, unsupported COD and live providers disabled", async () => {
  const providers: any[] = [];
  const x = setup({ providers, simulation: true });
  const p = provider(x, "REJECTED");
  providers.push(p);
  const r = x.runs(x.order())[0];
  await x.service.search(r.id);
  assert.equal(r.external!.status, "REJECTED");
  x.service.applyExternal(r.id, r.external!.key, {
    status: "ASSIGNED",
    driver: { id: "late", name: "Late" },
  });
  assert.notEqual(r.status, "ASSIGNED");
  const y = setup({ providers, simulation: false });
  await y.service.search(y.runs(y.order())[0].id);
  assert.equal(y.runs(y.repo.getAllOrders()[0])[0].external, undefined);
  const z = setup({ providers, simulation: true });
  await z.service.search(z.runs(z.order(1, true))[0].id);
  assert.equal(z.runs(z.repo.getAllOrders()[0])[0].external, undefined);
});
test("Mixed own/external grouped purchase and own tie priority", async () => {
  const ps: any[] = [];
  const x = setup({
    providers: ps,
    simulation: true,
    routeEstimate: async () => ({
      kind: "ROUTE",
      meters: 2000,
      seconds: 10,
      source: "TEST",
      observedAt: Date.parse("2026-11-07T15:00:00Z"),
    }),
  });
  x.provision();
  ps.push(provider(x, "ASSIGNED", 10));
  const o = x.order(2),
    [a, b] = x.runs(o);
  await x.service.search(a.id);
  assert(a.offerId);
  x.service.respond(x.ids[0], a.offerId!, "accept");
  await x.service.search(b.id);
  assert.equal(b.providerId, "fixture-provider");
  assert.equal(x.service.adminView().orders[0].dispatches.length, 2);
  assert.equal(
    o.childShipments!.every((s) => s.storeId === "HUB_SUBA"),
    true,
  );
});
test("Dispatch accepts 50 kg gross including packaging and rejects one gram over", async () => {
  for (const extraGrams of [0, 1]) {
    const x = setup();
    const driverId = x.provision();
    const vehicle = x.config.vehicles.find(v => v.driverId === driverId)!;
    const transport = x.product.transport!;
    transport.weightGrams = 50000 - vehicle.packagingGrams - transport.packagingGrams + extraGrams;
    x.product.weightKg = transport.weightGrams / 1000;
    x.product.presentation = x.product.weightKg + " kg";
    const [run] = x.runs(x.order());
    await x.service.search(run.id);
    if (extraGrams === 0) assert(run.offerId);
    else assert.equal(run.offerId, undefined);
  }
});

test("First-party driver migration clears legacy sessions, caps lifetime and preserves active custody through restart and reauthentication", async () => {
  const x = setup();
  const id = x.provision();
  const order = x.order();
  const [run] = x.runs(order);
  await x.service.search(run.id);
  x.service.respond(id, run.offerId!, "accept");
  x.service.pickup(id, run.id, 1);
  const credentials = [id + "@fixture.test", "Fixture-only-Password!"] as const;
  const old = x.service.login(...credentials).token!;
  x.repo.transaction(() => { x.repo.dispatchState.config.driverSessionHours = 36; });
  const open = (r5: boolean) => new DispatchService({
    repo: x.restart(), stores: () => INITIAL_STORES, products: () => [x.product], transport: () => x.config,
    sessionEnv: r5 ? { BOLT_FIRST_PARTY_SESSIONS: '1', BOLT_SESSION_ENV:'trial' } : {}, now: x.now,
  });
  const active = open(true);
  assert.equal(active.authenticate(old), null);
  active.invalidateLegacyDriverSessions();
  assert.equal(open(false).authenticate(old), null);
  const first = active.login(...credentials);
  assert.equal(first.profile?.activeDispatchId, run.id);
  const replaced = active.login(...credentials, first.token);
  assert.equal(active.authenticate(first.token), null);
  assert.equal(active.authenticate(replaced.token), id);
  assert.equal(open(false).authenticate(replaced.token), null);
  const fresh = open(true);
  x.advance(12 * 3_600_000 - 1);
  assert.equal(fresh.authenticate(replaced.token), id);
  x.advance(1);
  assert.equal(fresh.authenticate(replaced.token), null);
  const again = fresh.login(...credentials);
  assert.equal(again.profile?.activeDispatchId, run.id);
  assert.equal(fresh.driverAssignments(id).some(assignment => assignment.dispatchId === run.id), true);
  fresh.logout(again.token!);
  assert.equal(open(true).authenticate(again.token), null);
  const saved = x.restart().dispatchState;
  assert.equal(saved.runs[run.id].status, "PICKED_UP");
  assert.equal(saved.runs[run.id].driverId, id);
  assert.equal(saved.accounts[id].activeDispatchId, run.id);
});

test("An authenticated R5 simulation retires only the two previously displayed fixture passwords without changing custody or a newer credential", async () => {
  const x = setup({ simulation:true, sessionEnv:{ BOLT_FIRST_PARTY_SESSIONS:'1' } });
  const key = randomBytes(32).toString('base64');
  const [first, second] = x.ids;
  const before = randomUUID(), manual = randomUUID(), obsolete = randomUUID();
  const fixture = (id:string, index:number, password:string) => ({
    driver:x.repo.getDriverById(id)!, email:'conductor' + index + '@simulation.test', storeIds:['HUB_SUBA'], password,
  });
  const a = fixture(first, 1, before), b = fixture(second, 2, manual);
  x.service.provision(a, 'review');
  x.service.provision(b, 'review');
  const firstSession = x.service.login(a.email, before).token!;
  const secondSession = x.service.login(b.email, manual).token!;
  x.service.shift(first, 'START');
  x.service.location(first, { latitude:x.store.coordinates.lat, longitude:x.store.coordinates.lng, accuracy:5, timestamp:x.now() });
  const [run] = x.runs(x.order());
  await x.service.search(run.id);
  x.service.respond(first, run.offerId!, 'accept');
  x.service.pickup(first, run.id, 1);
  assert.throws(() => x.service.rotateReviewDriver(first, a.email, before, undefined));
  assert.equal(x.service.rotateReviewDriver(first, 'other@example.invalid', before, key), false);
  assert.equal(x.service.rotateReviewDriver(first, a.email, before, key), true);
  assert.equal(x.service.rotateReviewDriver(second, b.email, obsolete, key), false);
  assert.equal(x.service.rotateReviewDriver(first, a.email, before, key), false);
  assert.equal(x.service.authenticate(firstSession), null);
  assert.equal(x.service.authenticate(secondSession), second);
  assert.equal(x.service.login(a.email, before).status, 401);
  const derived = demoDriverPassword(key, first, a.email);
  assert.equal(x.service.login(a.email, derived).profile?.activeDispatchId, run.id);
  assert.equal(x.service.login(b.email, manual).profile?.driverId, second);
  const saved = x.restart().dispatchState;
  assert.equal(saved.runs[run.id].driverId, first);
  assert.equal(saved.runs[run.id].status, 'PICKED_UP');
  assert.equal(saved.events.filter(event => event.type === 'DRIVER_REVIEW_CREDENTIAL_ROTATED').length, 1);
  assert.ok(!JSON.stringify(saved).includes(derived));
  assert.ok(!JSON.stringify(saved).includes(key));
});

test("HTTP routes authenticate real driver/admin sessions and deny cross-driver and visible-code access", async () => {
  const express = (await import("express")).default;
  const { mountDispatchRoutes, mountOrderAccess } = await import(
    "../lib/dispatchRoutes"
  );
  const { AdminAuthService } = await import("../lib/adminAuthService");
  const x = setup();
  x.provision();
  x.provision(x.ids[1], 0.01);
  const o = x.order(),
    r = x.runs(o)[0];
  await x.service.search(r.id);
  const auth = new AdminAuthService(path.join(x.dir, "admin-test.json"), { mode: "isolated" });
  const admin = auth.setupMasterAdmin({
    email: "admin@fixture.test",
    name: "Fixture Admin",
    password: "Isolated-admin-123!",
  });
  assert(admin.success);
  const app = express();
  app.use(express.json());
  const gate = (req: any, res: any, next: any) => {
    const session = auth.verifySession(
      req.get("Authorization")?.replace(/^Bearer /, ""),
    );
    if (!session) return res.status(401).json({ error: "Unauthorized" });
    req.adminSession = session;
    next();
  };
  mountDispatchRoutes(app, x.service, x.repo, gate);
  mountOrderAccess(app, x.service, (t) => auth.verifySession(t));
  app.get("/api/v1/orders/:orderId", (req, res) =>
    res.json({ id: req.params.orderId }),
  );
  const server = await new Promise<any>((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
    server.on("error", reject);
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const call = (url: string, method = "GET", body?: any, headers: any = {}) =>
    fetch(base + url, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  try {
    assert.equal(
      (
        await call("/api/v1/driver/profile", "GET", undefined, {
          "x-driver-id": x.ids[0],
          "x-actor-role": "ADMINISTRADOR",
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await call("/api/v1/admin/dispatch", "GET", undefined, {
          "x-actor-role": "ADMINISTRADOR",
        })
      ).status,
      401,
    );
    const login = await (
      await call("/api/v1/driver/auth/login", "POST", {
        email: x.ids[0] + "@fixture.test",
        password: "Fixture-only-Password!",
      })
    ).json();
    const other = await (
      await call("/api/v1/driver/auth/login", "POST", {
        email: x.ids[1] + "@fixture.test",
        password: "Fixture-only-Password!",
      })
    ).json();
    assert.equal(
      (
        await call("/api/v1/driver/assignments/" + r.id, "GET", undefined, {
          Authorization: "Bearer " + other.token,
          "x-driver-id": x.ids[0],
        })
      ).status,
      403,
    );
    const assignments = await (
      await call("/api/v1/driver/assignments", "GET", undefined, {
        Authorization: "Bearer " + login.token,
      })
    ).json();
    assert.equal(assignments.assignments.length, 1);
    assert(!JSON.stringify(assignments).includes("secretDeliveryCode"));
    assert.equal(
      (
        await call(
          "/api/v1/driver/assignments/" + r.id + "/accept",
          "POST",
          { offerId: r.offerId, driverId: x.ids[1] },
          { Authorization: "Bearer " + login.token },
        )
      ).status,
      200,
    );
    assert.equal(r.driverId, x.ids[0]);
    assert.equal(
      (
        await call("/api/v1/orders/" + o.id, "GET", undefined, {
          "X-Order-Token": o.purchaseCode,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call("/api/v1/orders/" + o.id, "GET", undefined, {
          Authorization: "Bearer " + login.token,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call("/api/v1/orders/" + o.id, "GET", undefined, {
          "X-Order-Token": x.service.guestToken(o),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await call("/api/v1/admin/dispatch", "GET", undefined, {
          Authorization: "Bearer " + admin.token,
        })
      ).status,
      200,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
test("Provider timeout remains unknown until late response; no duplicate external request on retry", async () => {
  const ps: any[] = [];
  const x = setup({ providers: ps, simulation: true });
  x.repo.dispatchState.config.providerTimeoutSeconds = 1;
  const p = provider(x, "UNKNOWN");
  let complete: (v: any) => void = () => {};
  let requests = 0;
  p.request = async () => {
    requests++;
    return await new Promise((resolve) => {
      complete = resolve;
    });
  };
  ps.push(p);
  const r = x.runs(x.order())[0];
  await x.service.search(r.id);
  assert.equal(r.external!.status, "UNKNOWN");
  await x.service.search(r.id);
  assert.equal(requests, 1);
  complete({
    status: "ASSIGNED",
    reference: "SIM-LATE",
    driver: { id: "late", name: "Simulado" },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(r.status, "ASSIGNED");
  assert.equal(requests, 1);
});

test("Confirmed external cancellation releases once; unknown cancellation blocks reassignment", async () => {
  const ps: any[] = [];
  const x = setup({ providers: ps, simulation: true });
  const p = provider(x);
  ps.push(p);
  const o = x.order(),
    r = x.runs(o)[0];
  await x.service.search(r.id);
  const code = r.code,
    key = r.external!.key;
  p.cancelResponse = { status: "UNKNOWN" };
  await x.service.cancelExternal(r.id, "admin");
  assert.equal(r.status, "ASSIGNED");
  assert.equal(r.reason, "EXTERNAL_CANCELLATION_UNCONFIRMED");
  p.cancelResponse = { status: "CANCELLED" };
  await x.service.cancelExternal(r.id, "admin");
  assert.equal(r.status, "PENDING");
  assert.equal(o.fulfillmentStatus, "LISTO_PARA_DESPACHO");
  x.service.applyExternal(r.id, key, {
    status: "ASSIGNED",
    driver: { id: "late", name: "late" },
  });
  assert.equal(r.status, "PENDING");
  assert.equal(r.code, code);
});
test("No stock/purchase mutations in selection; pause and missing dimensions reject capacity", async () => {
  const x = setup();
  x.provision();
  const o = x.order(),
    r = x.runs(o)[0],
    before = x.product.reservedStockByStore.HUB_SUBA;
  delete (x.product.transport as any).dimensionsCm;
  await x.service.search(r.id);
  assert.equal(r.offerId, undefined);
  assert.equal(x.repo.getAllOrders().length, 1);
  assert.equal(x.product.reservedStockByStore.HUB_SUBA, before);
  x.advance(190_000);
  await x.service.tick();
  assert.equal(r.status, "SEARCH_EXHAUSTED");
});
test("Cancellation and delivered history are not automatically migrated; legacy reconciliation preserves custody", async () => {
  const x = setup();
  x.provision();
  const o = x.order(),
    r = x.runs(o)[0];
  await x.service.search(r.id);
  x.service.respond(x.ids[0], r.offerId!, "accept");
  x.service.pickup(x.ids[0], r.id, 1);
  const code = r.code;
  delete x.repo.dispatchState.runs[r.id];
  x.repo.transaction(() => x.service.registerOrder(o, true));
  const migrated = x.runs(o)[0];
  assert.equal(migrated.status, "INCIDENT");
  assert.equal(migrated.cashDue, 0);
  assert.equal(migrated.code, code);
  x.repo.dispatchState.accounts[x.ids[0]].activeDispatchId = undefined;
  x.service.reconcileLegacy(
    migrated.id,
    {
      driverId: x.ids[0],
      cashDueCOP: 0,
      note: "TEST: verify physical custody",
    },
    "admin",
  );
  assert.equal(migrated.status, "PICKED_UP");
  assert.equal(migrated.driverId, x.ids[0]);
});
test("Incident before pickup releases only after driver confirmation; stale estimates are labeled in both panels", async()=>{
 const x=setup();x.provision();const o=x.order(),r=x.runs(o)[0];await x.service.search(r.id);x.service.respond(x.ids[0],r.offerId!,"accept");x.advance(61000);
 assert.equal(x.service.driverDispatch(r,x.ids[0]).pickupEstimate?.stale,true);assert.equal(x.service.adminView().orders[0].dispatches[0].estimate?.stale,true);
 x.service.incident(x.ids[0],r.id,"TEST: vehicle issue before pickup");x.service.requestRelease(r.id,"admin");assert.deepEqual(x.service.driverDispatch(r,x.ids[0]).actions,["release"]);x.service.confirmRelease(x.ids[0],r.id);assert.equal(r.status,"PENDING");assert.equal(r.driverId,undefined);assert.equal(o.items[0].quantity,1);
});
test("A driver can report GPS to an enabled Cajicá destination beyond the legacy metro bounds", async () => {
  const x = setup();
  const destination = municipalFixtures.find((fixture) => fixture.name === "Cajicá")!;
  assert.ok(destination.coordinates.lat > 4.90);
  const driverId = x.provision();
  const slot = {
    slotId: "cajica-gps-fixture",
    date: "2026-11-07",
    dateLabel: "7 de noviembre",
    startTime: "10:00",
    endTime: "12:00",
    displayWindow: "10:00 a. m. a 12:00 p. m.",
  };
  for (const vehicle of x.config.vehicles) {
    vehicle.scheduledSlots = [`${slot.date}|${slot.slotId}`];
  }
  const order = x.order(1, false, {
    deliveryMode: "PROGRAMADO",
    scheduledWindow: slot,
    deliveryAddress: {
      address: destination.address,
      municipality: destination.municipality,
      coordinates: destination.coordinates,
      details: "",
      porteriaPolicy: "DEJAR_EN_PORTERIA",
    },
  });
  const dispatch = x.runs(order)[0];
  await x.service.search(dispatch.id);
  assert.ok(dispatch.offerId);
  x.service.respond(driverId, dispatch.offerId, "accept");
  x.service.pickup(driverId, dispatch.id, 1);
  const tripId = x.repo.getOrderById(order.id)?.tripId;
  assert.ok(tripId);
  const point = {
    orderId: order.id, driverId, assignmentId: dispatch.id, tripId,
    latitude: destination.coordinates.lat, longitude: destination.coordinates.lng,
    accuracy: 8, timestamp: x.now(), sequenceNumber: 1,
  };
  const actor = { role: "CONDUCTOR" as const, id: driverId };
  assert.equal(x.repo.recordTelemetry(point, { ...actor, id: x.ids[1] }, sameEnabledGpsArea).code, 403);
  assert.equal(x.repo.recordTelemetry({ ...point, latitude: 8 }, actor, sameEnabledGpsArea).code, 400);
  assert.equal(x.repo.recordTelemetry({ ...point, accuracy: 250 }, actor, sameEnabledGpsArea).code, 400);
  assert.equal(x.repo.recordTelemetry(point, actor, sameEnabledGpsArea).success, true);
  assert.equal(x.repo.getLatestTelemetry(order.id)?.latitude, destination.coordinates.lat);
});
test("An unknown status cannot undo a confirmed provider acceptance", async () => {
  const providers: SimulatedDispatchProvider[] = [];
  const x = setup({ providers, simulation: true });
  const p = provider(x, "ACCEPTED");
  providers.push(p);
  const r = x.runs(x.order())[0];
  await x.service.search(r.id);
  const reference = r.external!.reference;
  p.status = async () => ({ status: "UNKNOWN", reference: "outdated" });
  await x.service.reconcile(r.id);
  assert.equal(r.external!.status, "ACCEPTED");
  assert.equal(r.external!.reference, reference);
  assert.equal(r.reason, "EXTERNAL_ACCEPTED_AWAITING_DRIVER");
});
test("A late external cancellation cannot revoke the replacement driver's assignment", async () => {
  const providers: SimulatedDispatchProvider[] = [];
  const x = setup({ providers, simulation: true });
  const p = provider(x);
  providers.push(p);
  const o = x.order(), r = x.runs(o)[0];
  await x.service.search(r.id);
  let finishCancellation!: (result: { status: "CANCELLED"; reference: string }) => void;
  const pending = new Promise<{ status: "CANCELLED"; reference: string }>(resolve => { finishCancellation = resolve; });
  let calls = 0;
  p.cancel = async () => {
    calls++;
    return pending;
  };
  const cancellation = x.service.cancelExternal(r.id, "admin");
  const repeated = x.service.cancelExternal(r.id, "admin");
  try {
    p.response = { status: "CANCELLED" };
    await x.service.reconcile(r.id);
    const driver = x.provision();
    await x.service.search(r.id);
    assert.ok(r.offerId);
    x.service.respond(driver, r.offerId, "accept");
    assert.equal(r.providerId, "OWN");
  } finally {
    finishCancellation({ status: "CANCELLED", reference: "late-cancellation" });
    await Promise.all([cancellation, repeated]);
  }
  assert.equal(calls, 1);
  assert.equal(r.status, "ASSIGNED");
  assert.equal(r.providerId, "OWN");
  assert.equal(o.fulfillmentStatus, "REPARTIDOR_ASIGNADO");
  assert.equal(x.service.adminView().events.filter(e => e.type === "EXTERNAL_CANCELLED").length, 1);
});
test("Tras el rechazo de Cargo la flota propia conserva su acreditación independiente", async () => {
  const x = setup();
  const driver = x.provision();
  const order = x.order(1, true);
  const run = x.runs(order)[0];
  order.secretDeliveryCode = '';
  run.external = { key: run.id, reference: run.id, providerId: 'rappi-cargo', status: 'REJECTED',
    startedAt: x.now(), updatedAt: x.now(), quoteId: 'rejected', costCOP: 0, simulation: false };
  await x.service.search(run.id);
  x.service.respond(driver, run.offerId!, 'accept');
  x.service.pickup(driver, run.id, 1);
  assert.match(order.secretDeliveryCode, /^\d{4}$/);
  x.service.deliver(driver, run.id, order.secretDeliveryCode, run.cashDue);
  assert.equal(order.fulfillmentStatus, 'ENTREGADO');
});
test("Delivering a zero-charge cash order cannot create an outstanding collection", async () => {
  const x = setup();
  const driver = x.provision();
  const o = x.order(1, true, { payment: { method: "CASH_ON_DELIVERY", status: "PENDIENTE", cashToCollect: 0 } });
  const r = x.runs(o)[0];
  await x.service.search(r.id);
  x.service.respond(driver, r.offerId!, "accept");
  x.service.pickup(driver, r.id, 1);
  x.service.deliver(driver, r.id, o.secretDeliveryCode, 0);
  assert.equal(o.fulfillmentStatus, "ENTREGADO");
  assert.equal(o.payment.cashToCollect, 0);
  assert.equal(x.repo.getDriverById(driver)?.cashBalance, 0);
});
test("A cancelled shipment leaves no cash to collect and releases only its own share once", async () => {
  const x = setup();
  const driver = x.provision();
  const o = x.order(2, true), [active, cancelled] = x.runs(o);
  assert.equal(x.repo.transitionStatus(o.id, "CANCELADO", { role: "ADMINISTRADOR" }, { shipmentId: cancelled.shipmentId }).success, true);
  x.service.synchronizeOrders();
  x.service.synchronizeOrders();
  assert.equal(o.payment.cashToCollect, active.cashDue);
  assert.equal(x.service.customerDispatches(o.id).find(r => r.id === cancelled.id)?.cashToCollect, 0);
  await x.service.search(active.id);
  x.service.respond(driver, active.offerId!, "accept");
  x.service.pickup(driver, active.id, 1);
  x.service.deliver(driver, active.id, o.childShipments![0].secretDeliveryCode, active.cashDue);
  assert.equal(o.payment.cashToCollect, 0);
  assert.equal(x.repo.getDriverById(driver)?.cashBalance, active.cashDue);
});
test("Only an approved prescription lets the shipment receive an offer and be picked up", async () => {
  const providers: SimulatedDispatchProvider[] = [];
  const x = setup({ providers, simulation: true });
  const driver = x.provision();
  const o = x.order(), r = x.runs(o)[0];
  o.items[0].requiresPrescription = true;
  o.prescriptionReview = { status: "PENDIENTE_REVISION" };
  const p = provider(x);
  providers.push(p);
  await x.service.search(r.id);
  assert.equal(r.reason, "PRESCRIPTION_REVIEW_REQUIRED");
  assert.equal(r.searchStartedAt, undefined);
  assert.equal(r.external, undefined);
  assert.equal(r.offerId, undefined);
  o.prescriptionReview = { status: "APROBADA" };
  await x.service.search(r.id);
  assert.ok(r.offerId);
  o.prescriptionReview = { status: "RECHAZADA" };
  assert.throws(() => x.service.respond(driver, r.offerId!, "accept"), { code: "PRESCRIPTION_REVIEW_REQUIRED" });
  o.prescriptionReview = { status: "APROBADA" };
  x.service.respond(driver, r.offerId, "accept");
  o.prescriptionReview = { status: "PENDIENTE_REVISION" };
  assert.throws(() => x.service.pickup(driver, r.id, 1), { code: "PRESCRIPTION_REVIEW_REQUIRED" });
  o.prescriptionReview = { status: "APROBADA" };
  x.service.pickup(driver, r.id, 1);
  assert.equal(r.status, "PICKED_UP");
});
test("Rechecking a search with no capacity neither rewrites the journal nor hides newly eligible drivers", async () => {
  const x = setup();
  const order = x.order();
  const run = x.runs(order)[0];
  await x.service.tick();
  assert.equal(run.reason, "NO_ELIGIBLE_CAPACITY");
  const revision = x.repo.inventoryCacheRevision;
  const started = run.searchStartedAt;
  for (let i = 0; i < 5; i++) {
    x.advance(1000);
    await x.service.tick();
  }
  assert.equal(x.repo.inventoryCacheRevision, revision);
  assert.equal(x.repo.dispatchState.events.filter(e => e.type === "NO_ELIGIBLE_CAPACITY").length, 1);
  const restored = x.restart().dispatchState.runs[run.id];
  assert.equal(restored.reason, run.reason);
  assert.equal(restored.searchStartedAt, started);
  x.provision();
  await x.service.tick();
  assert.equal(run.status, "OFFER_PENDING");
  assert.ok(run.offerId);
});

test("Pending external cancellation does not rewrite the same custody incident every tick", async () => {
  const providers: SimulatedDispatchProvider[] = [];
  const x = setup({providers, simulation:true});
  providers.push(provider(x, "UNKNOWN"));
  const order = x.order();
  const run = x.runs(order)[0];
  await x.service.search(run.id);
  x.repo.transaction(() => { order.fulfillmentStatus = "CANCELADO"; });
  x.service.synchronizeOrders();
  assert.equal(run.status, "INCIDENT");
  const revision = x.repo.inventoryCacheRevision;
  x.service.synchronizeOrders();
  assert.equal(x.repo.inventoryCacheRevision, revision);
  assert.equal(x.restart().dispatchState.runs[run.id].reason, "CANCELLED_ORDER_EXTERNAL_RECONCILIATION");
  x.service.applyExternal(run.id, run.external!.key, {status:"CANCELLED"});
  assert.equal(run.status, "CANCELLED");
});

test("A synchronization sweep resolves visible and internal codes and rereads restored split shipments", () => {
  const x = setup();
  const standalone = x.order();
  const split = x.order(2);
  const single = x.runs(standalone)[0];
  const [first, second] = x.runs(split);
  x.repo.transaction(() => { single.orderId = standalone.orderNumber; });
  assert.throws(() => x.repo.transaction(() => {
    split.childShipments![0].fulfillmentStatus = "ENTREGADO";
    throw new Error("rollback fixture");
  }), /rollback fixture/);
  x.service.synchronizeOrders();
  assert.equal(x.repo.dispatchState.runs[first.id].status, "PENDING");
  x.repo.transaction(() => {
    x.repo.getOrderById(standalone.id)!.fulfillmentStatus = "CANCELADO";
    x.repo.getOrderById(split.id)!.childShipments![1].fulfillmentStatus = "ENTREGADO";
  });
  x.service.synchronizeOrders();
  const restored = x.restart().dispatchState.runs;
  assert.equal(restored[single.id].status, "CANCELLED");
  assert.equal(restored[first.id].status, "PENDING");
  assert.equal(restored[second.id].status, "DELIVERED");
});

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log("PASS", name);
  } catch (e) {
    failed++;
    console.error("FAIL", name, e);
  }
}
console.log(`${tests.length - failed}/${tests.length} dispatch cases passed`);
if (failed) process.exitCode = 1;
else fs.rmSync(root, { recursive: true, force: true });
