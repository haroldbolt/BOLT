import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CustomerDispatches } from "../components/dispatch/CustomerDispatches";
import { DriverPanel } from "../components/dispatch/DriverPanel";
import { cargoDeliveryEvidence, CargoReconciliation, DispatchManager } from "../components/dispatch/DispatchManager";
import { pushService, PushNotificationService } from "../lib/notifications";
import { PushNotificationBanner } from "../components/notifications/PushNotificationBanner";
import { buildCustomerTracking } from "../lib/customerTracking";
import { INITIAL_ORDERS } from "../data/seedData";
import { api, bindPageAdminToken } from "../lib/api";
import { DeliveryReviewPanel } from "../components/admin-next/DeliveryReviewPanel";
import type { AdminOrder } from "../components/admin-next/adminClient";
import { dispatchClient, driverSession } from "../lib/dispatchClient";
const map = new Map();
globalThis.localStorage = {
  getItem: (k: string) => map.get(k) || null,
  setItem: (k: string, v: string) => map.set(k, v),
  removeItem: (k: string) => map.delete(k),
} as any;
globalThis.sessionStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
} as any;
const calls: any[] = [];
globalThis.fetch = (async (url: any, options: any) => {
  calls.push({ url, options });
  return { ok: true, json: async () => ({ id: "o", orderId: "o" }) };
}) as any;
api.setStoredAdminToken("admin-test");
api.saveOrderAccess("o", "guest-test");
driverSession.set("driver-test");
await dispatchClient.driver("profile");
assert.equal(calls.at(-1).options.headers.Authorization, "Bearer driver-test");
await api.getOrder("o", true);
assert(!new Headers(calls.at(-1).options.headers).get("Authorization"));
assert.equal(
  new Headers(calls.at(-1).options.headers).get("X-Order-Token"),
  "guest-test",
);
await dispatchClient.admin();
assert.equal(calls.at(-1).options.headers.Authorization, "Bearer admin-test");
const releaseLiveSession = bindPageAdminToken("live-admin-same-page");
await dispatchClient.admin();
assert.equal(calls.at(-1).options.headers.Authorization, "Bearer live-admin-same-page");
assert.equal(map.get("bolt_admin_token"), "admin-test");
await api.getOrder("o", true);
assert(!new Headers(calls.at(-1).options.headers).get("Authorization"));
releaseLiveSession();
await dispatchClient.admin();
assert.equal(calls.at(-1).options.headers.Authorization, "Bearer admin-test");

// An earlier order must never supply the map, PIN, courier or action on a newer purchase.
await assert.rejects(api.getOrder("other", true), /no corresponde/);
await assert.rejects(api.getTracking("other", undefined, true), /no corresponde/);
await assert.rejects(api.getTracking("o", "second-shipment", true), /no corresponde/);
assert.equal((await api.getTracking("o", undefined, true)).orderId, "o");
const first = { ...INITIAL_ORDERS[0], id: "o", orderNumber: "PRUEBA-ANTERIOR", fulfillmentStatus: "EN_ALISTAMIENTO" as const,
  timestamps: { confirmedAt: new Date().toISOString(), prepStartedAt: new Date().toISOString() } };
pushService.notifyTracking(buildCustomerTracking({ order: first, maxAgeSeconds: 60, simulation: false }), null);
const banner = (orderId?: string) => renderToStaticMarkup(<PushNotificationBanner orderId={orderId} onNavigateToOrder={() => {}} />);
assert.match(banner(), /PRUEBA-ANTERIOR/);
assert.match(banner("o"), /PRUEBA-ANTERIOR/);
assert.match(banner("o"), /Ver pedido/);
const privateOrder = { ...first, id: "private", orderNumber: "PRUEBA-KENNEDY" };
pushService.notifyTracking({ ...buildCustomerTracking({ order: privateOrder, maxAgeSeconds: 60, simulation: false }),
  adaptiveJourney: true }, null);
assert.match(banner("private"), /PRUEBA-KENNEDY/);
assert.doesNotMatch(banner("private"), /Ver pedido/);
assert.match(banner(), /Ver pedido/);
assert.equal(banner("other"), "");

const pendingDemo = {
  id: "demo-customer-order",
  demoCustomerCheckout: true,
  deliveryReview: { requestedMode: "TURBO" },
} as AdminOrder;
const demoReview = renderToStaticMarkup(<DeliveryReviewPanel isDemo order={pendingDemo} token="scoped-test" onConfirmed={() => {}} />);
assert.match(demoReview, /Confirmar entrega de prueba/);
assert.doesNotMatch(demoReview, /Referencia de aceptación/);
const liveReview = renderToStaticMarkup(<DeliveryReviewPanel isDemo={false} order={pendingDemo} token="live-test" onConfirmed={() => {}} />);
assert.match(liveReview, /Consultar disponibilidad/);
assert.doesNotMatch(liveReview, /Confirmar entrega de prueba/);
driverSession.set("");
assert.match(renderToStaticMarkup(<DriverPanel />), /Ingresar como conductor/);
assert(!renderToStaticMarkup(<DriverPanel />).includes("Carlos"));
assert.match(
  renderToStaticMarkup(
    <DispatchManager authenticated={false} onAuthenticate={() => {}} />,
  ),
  /Inicia una sesión administrativa/,
);
const order: any = {
  ...structuredClone(INITIAL_ORDERS[0]),
  id: "o",
  dispatches: [
    {
      id: "d1",
      code: "BP-000001-E01",
      status: "DELIVERED",
      driverConfirmed: true,
      provider: "Flota propia BOLT",
      events: [],
    },
    {
      id: "d2",
      code: "BP-000001-E02",
      status: "BUSCANDO_REPARTIDOR",
      driverConfirmed: false,
      events: [{ id: "evt", at: Date.now(), type: "DISPATCH_ASSIGNED" }],
    },
  ],
};
const html = renderToStaticMarkup(
  <CustomerDispatches order={order} onSelect={() => {}} />,
);
const cargoFixture = { id: 'demo-cargo', status: 'ASSIGNED', fulfillmentStatus: 'REPARTIDOR_ASIGNADO',
  cashDue: 0, cashCollected: 0, external: { providerId: 'rappi-cargo', simulation: false, status: 'ASSIGNED' as const } };
for (const providerStage of [undefined, 'PICKED_UP', 'DELIVERED'] as const) {
  const cargo = renderToStaticMarkup(<CargoReconciliation busy={false} action={() => {}} dispatch={{
    ...cargoFixture, external: { ...cargoFixture.external, providerStage },
  }} />);
  assert.match(cargo, /Referencia del soporte de recogida/);
  assert.equal(cargo.includes('Confirmar recogida física ahora'), providerStage === 'PICKED_UP');
}
for (const pickedUpAt of [undefined, Date.now()]) {
  const review = renderToStaticMarkup(<CargoReconciliation busy={false} action={() => {}} dispatch={{
    ...cargoFixture, pickedUpAt, cashDue: 1_000, external: { ...cargoFixture.external, providerStage: 'PENDING_REVIEW' },
  }} />);
  assert.match(review, /Pendiente de revisión/);
  assert.match(review, /Recaudo por verificar/);
  assert.match(review, /Sin aviso directo de Rappi verificado/);
  assert.doesNotMatch(review, /<button|<form|Incidencia|Confirmar entrega|liquidación bancaria registrada/i);
}
const reported = renderToStaticMarkup(<CargoReconciliation busy={false} action={() => {}} dispatch={{
  ...cargoFixture, status: 'PICKED_UP', pickedUpAt: Date.parse('2026-12-15T15:00:00Z'), cashDue: 1_000,
  external: { ...cargoFixture.external, providerStage: 'DELIVERED', cargoWebhookReceivedAt: Date.parse('2026-12-15T15:53:00Z') },
}} />);
assert.match(reported, /Primer aviso directo de Rappi verificado.*10:53.*Bogotá/);
assert.match(reported, /Entrega reportada por Cargo/);
assert.match(reported, /Recaudo por verificar/);
assert.match(reported, /Confirmar entrega/);
assert.doesNotMatch(reported, /Sin aviso directo|Liquidación bancaria registrada/);
assert.match(reported, /La entrega en efectivo no requiere código/);
assert.doesNotMatch(reported, /PIN del cliente|name="deliveryCode"|Rappi lo valida/i);
assert.match(reported, /<input(?=[^>]*name="collectedCOP")[^>]*required/);
assert.match(reported, /<input(?=[^>]*name="collectionReference")[^>]*required/);
const withoutCollection = renderToStaticMarkup(<CargoReconciliation busy={false} action={() => {}} dispatch={{
  ...cargoFixture, status: 'PICKED_UP', pickedUpAt: Date.parse('2026-12-15T15:00:00Z'),
  external: { ...cargoFixture.external, providerStage: 'DELIVERED' },
}} />);
assert.match(withoutCollection, /Confirmar entrega/);
assert.doesNotMatch(withoutCollection, /PIN del cliente|name="deliveryCode"|name="collectedCOP"|name="collectionReference"|Recaudo por verificar/i);
assert.match(withoutCollection, /Si hay código de entrega, Rappi lo valida con el cliente/);
const evidence = new FormData();
evidence.set('deliveryCode', '1234');
evidence.set('collectedCOP', '1000');
evidence.set('collectionReference', ' RECIBO-FICTICIO ');
assert.deepEqual(cargoDeliveryEvidence(evidence, 1_000), { collectedCOP: 1_000, collectionReference: 'RECIBO-FICTICIO' });
assert.deepEqual(cargoDeliveryEvidence(evidence, 0), { collectedCOP: 0, collectionReference: '' });
for (const external of [{ ...cargoFixture.external, cancellationPending: true }, { ...cargoFixture.external, simulation: true }]) {
  const cargo = renderToStaticMarkup(<CargoReconciliation busy={false} action={() => {}} dispatch={{ ...cargoFixture, external }} />);
  assert.doesNotMatch(cargo, /Registrar una recogida anterior|Confirmar recogida física ahora/);
}
assert.match(html, /1 de 2 entregas completadas/);
assert.match(html, /Repartidor pendiente de confirmar/);
assert(!html.includes(order.secretDeliveryCode));
const storage = {
  getItem: (k: string) => map.get(k) || null,
  setItem: (k: string, v: string) => map.set(k, v),
};
const n = new PushNotificationService(storage);
const tracking = buildCustomerTracking({
  order: { ...order, isSplitOrder: false, childShipments: undefined, fulfillmentStatus: "LISTO_PARA_DESPACHO",
    timestamps: { ...order.timestamps, prepCompletedAt: new Date().toISOString() } },
  maxAgeSeconds: 60, simulation: false,
});
n.notifyTracking(tracking, null);
n.notifyTracking(tracking, null);
assert.equal(n.getNotifications().length, 1);
const restarted = new PushNotificationService(storage);
restarted.notifyTracking(tracking, null);
assert.equal(restarted.getNotifications().length, 1);
console.log(
  "PASS panels: role-specific tokens, private guest access, login gates, grouped partial status and persistent notification deduplication",
);
