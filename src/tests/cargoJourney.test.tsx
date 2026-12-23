import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { CargoJourney } from '../components/customer/CargoJourney';
import { OrderDeliveryTime } from '../components/customer/OrderDeliveryTime';
import { INITIAL_ORDERS } from '../data/seedData';
import { buildCustomerTracking } from '../lib/customerTracking';
import type { CustomerTracking } from '../types/customerTracking';

const now = Date.parse('2026-01-04T17:30:00Z');
const url = 'https://cargo-tracking.rappi.com.co/eta/' + 'd'.repeat(18);
const pickedUpAt = new Date(now - 120_000).toISOString();
const base = buildCustomerTracking({
  order: { ...INITIAL_ORDERS[0], fulfillmentStatus: 'EN_ALISTAMIENTO', deliveryMode: 'TURBO',
    timestamps: { confirmedAt: new Date(now - 600_000).toISOString() }, driver: undefined },
  now, simulation: false, maxAgeSeconds: 30,
});
const live: CustomerTracking = {
  ...base, status: 'EN_CAMINO', cargoPhase: 'PICKED_UP', cargoTrackingUrl: url,
  cargoCourierFirstName: 'Ana', cargoCourierVehicleType: 'motorbike',
  timing: { ...base.timing, source: 'PHYSICAL_PICKUP', startedAt: pickedUpAt, dueAt: null,
    stages: { ...base.timing.stages, pickedUpAt } },
  cargoLocation: { status: 'LIVE', measuredAt: now - 2_000, etaMinutes: 7,
    coordinates: { lat: 4.63, lng: -74.14 } },
};
function render(tracking: CustomerTracking, failure?: 'offline' | 'stale') {
  return renderToStaticMarkup(<CargoJourney tracking={tracking} number="BP-PRUEBA" title="Seguimiento"
    offline={failure === 'offline'} stale={failure === 'stale'} embedded={false} onBack={() => {}} onRefresh={() => {}}
    deliveryTime={<OrderDeliveryTime compact mode="TURBO" status={tracking.status} timing={tracking.timing} now={now} />}>
    Detalles del pedido
  </CargoJourney>);
}

test('el mapa de BOLT se carga sin abrir la página de Cargo y admite una reserva sin enlace', () => {
  const result = render({ ...base, cargoPhase: 'SEARCHING' });
  assert.match(result, /Cargando mapa de entrega/);
  assert.match(result, /Buscando repartidor/);
  assert.doesNotMatch(result, /iframe|cargo-tracking|Ver en Rappi|Desde la recogida/);
  const ready = render({ ...base, status: 'LISTO_PARA_DESPACHO', cargoPhase: 'ASSIGNED',
    cargoCourierFirstName: 'Ana', cargoCourierVehicleType: 'bicycle', cargoTrackingUrl: url });
  assert.match(ready, /Ana/);
  assert.match(ready, /Bicicleta/);
  assert.match(ready, /Ver en Rappi/);
  assert.doesNotMatch(ready, /iframe|Mapa de BOLT|Desde la recogida|GPS ·/);
});

test('solo la recogida confirmada inicia Turbo. La estimación GPS vence sin reiniciar el reloj', () => {
  const result = render(live);
  assert.match(result, /Motocicleta/);
  assert.match(result, /Llegada estimada en 7 min/);
  assert.match(result, /Desde la recogida.*02:00/);
  assert.doesNotMatch(result, /iframe|Gracias por tu pedido/);
  for (const measuredAt of [now - 33_000, now + 60_000, null]) {
    const late = render({ ...live, cargoLocation: { ...live.cargoLocation!, measuredAt } });
    assert.match(late, /Esperando una ubicación reciente/);
    assert.match(late, /02:00/);
    assert.doesNotMatch(late, /Llegada estimada|GPS ·/);
  }
  const missing = render({ ...live, timing: { ...live.timing, source: null } });
  assert.doesNotMatch(missing, /Desde la recogida/);
});

test('una desconexión o fallo de actualización oculta la identidad, el GPS y el enlace privado', () => {
  for (const failure of ['offline', 'stale'] as const) {
    const result = render(live, failure);
    assert.match(result, /Último estado confirmado/);
    assert.doesNotMatch(result, /Ana|Motocicleta|GPS ·|Llegada estimada|cargo-tracking|Ver en Rappi/);
  }
});

test('la autorización de la reserva, la búsqueda y la preparación son independientes', () => {
  const confirmed = render({ ...base, status: 'CONFIRMADO' });
  assert.match(confirmed, /La tienda recibió tu pedido/);
  assert.doesNotMatch(confirmed, /Buscando repartidor|listo para recoger/);
  const preparing = render({ ...live, status: 'EN_ALISTAMIENTO', cargoPhase: 'ASSIGNED', timing: base.timing });
  assert.match(preparing, /Ana aceptó tu entrega/);
  assert.match(preparing, /preparando tu pedido/);
  assert.doesNotMatch(preparing, /listo para recoger|Desde la recogida|GPS ·|Llegada estimada/);
  assert.match(preparing, /<dialog[^>]*>.*Ver en Rappi.*<\/dialog>/);
  const reassigned = render({ ...live, status: 'LISTO_PARA_DESPACHO', cargoPhase: 'SEARCHING', timing: base.timing });
  assert.match(reassigned, /Buscando repartidor/);
  assert.match(reassigned, /listo para recoger/);
  assert.doesNotMatch(reassigned, /Ana|Motocicleta|Llegada estimada|GPS ·/);
});

test('un estado en camino sin identidad verificable no se confunde con preparación ni conserva el GPS', () => {
  const result = render({ ...live, cargoStatus: 'EN_CAMINO', cargoPhase: undefined });
  assert.match(result, /Tu pedido está en camino/);
  assert.doesNotMatch(result, /preparando|Ana|Motocicleta|Llegada estimada|GPS ·/);
});

test('la ficha usa la hora de la muestra y no otro contador ni una llegada futura', () => {
  const timing = { ...live.timing, dueAt: new Date(now + 18 * 60_000).toISOString() };
  const result = render({ ...live, timing });
  assert.match(result, /Alrededor de las 12:37/);
  assert.doesNotMatch(result, /Quedan|18:00/);
  assert.match(render({ ...live, timing: { ...timing, serverTime: new Date(now + 20_000).toISOString() } }), /Alrededor de las 12:37/);
  const arrived = render({ ...live, cargoMilestones: { arrivedAt: now } });
  assert.match(arrived, /Tu repartidor ya llegó/);
  assert.doesNotMatch(arrived, /Llegada estimada|fue entregado/);
  for (const at of [now + 10_000, now - 600_000]) {
    assert.doesNotMatch(render({ ...live, cargoMilestones: { arrivedAt: at } }), /Tu repartidor ya llegó/);
  }
});
