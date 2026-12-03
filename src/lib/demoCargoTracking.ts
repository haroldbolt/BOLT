import type { FulfillmentStatus } from '../types';
import type { CargoCustody, CargoLocationView } from './cargoLocation';
import { CargoLocationCache } from './cargoLocation';
import { normalizeRappiCargoStatus } from './rappiCargoProvider';

export type DemoPosition = 'reciente' | 'por-vencer' | 'caducada';
export type DemoDelivery = '1' | '2';

export interface DemoCargoSnapshot {
  delivery: DemoDelivery;
  status: FulfillmentStatus;
  origin: { name: string; coordinates: { lat: number; lng: number } };
  destination: { name: string; coordinates: { lat: number; lng: number } };
  cargoLocation?: CargoLocationView;
  locationMaxAgeSeconds: number;
  serverTime: string;
}

// Each read replays a fictitious receipt into a new, isolated cache. No repository or provider client is opened.
export function demoCargoSnapshot(delivery: DemoDelivery, position: DemoPosition, now = Date.now()): DemoCargoSnapshot {
  const maxAgeSeconds = 90;
  const snapshot: DemoCargoSnapshot = {
    delivery, status: delivery === '1' ? 'EN_CAMINO' : 'EN_ALISTAMIENTO',
    origin: { name: 'Bolt Pets Suba', coordinates: { lat: 4.7506, lng: -74.0862 } },
    destination: { name: 'Destino de prueba', coordinates: { lat: 4.7394, lng: -74.0798 } },
    locationMaxAgeSeconds: maxAgeSeconds, serverTime: new Date(now).toISOString(),
  };
  if (delivery === '2') return snapshot;

  const ageSeconds = { reciente: 2, 'por-vencer': maxAgeSeconds - 5, caducada: maxAgeSeconds + 1 }[position];
  const measuredAt = now - ageSeconds * 1000;
  const scope: CargoCustody = {
    orderId: 'DEMO-CARGO-SUBA', shipmentId: 'DEMO-CARGO-SUBA-1', runId: 'DEMO-CARGO-RUN-1',
    simulation: true, providerId: 'rappi-cargo-simulated', reference: 'DEMO-CARGO-REF-1',
    courierId: '101', bookingStartedAt: now - 600_000, custodyStartedAt: now - 300_000,
  };
  const reading = normalizeRappiCargoStatus({
    external_order_id: scope.reference, state: 'on_the_route', current_eta: 8,
    storeKeeper: { id: 101, lat: 4.7451, lng: -74.0826, timestamp: new Date(measuredAt).toISOString() },
  }, scope.reference);
  const cache = new CargoLocationCache();
  cache.record(scope, scope, reading, measuredAt, maxAgeSeconds);
  return { ...snapshot, cargoLocation: cache.view(scope, now, maxAgeSeconds) };
}
