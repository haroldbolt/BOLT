import type { ProviderResult } from './dispatchProviders';

/** A Cargo reading is not signed BOLT Conductor telemetry. */
export interface CargoLocationSample {
  latitude: number;
  longitude: number;
  measuredAt: number;
  etaMinutes?: number;
}

export interface CargoLocationView {
  status: 'LIVE' | 'STALE' | 'UNAVAILABLE';
  measuredAt: number | null;
  coordinates?: {lat: number; lng: number};
  etaMinutes?: number;
}

/** Captured from BOLT's confirmed booking and custody, never from a client. */
export interface CargoCustody {
  runId: string;
  orderId: string;
  shipmentId?: string;
  providerId: string;
  simulation: boolean;
  reference: string;
  bookingStartedAt: number;
  courierId: string;
  custodyStartedAt: number;
}

function sameCustody(a: CargoCustody, b: CargoCustody) {
  return a.runId === b.runId && a.orderId === b.orderId && a.shipmentId === b.shipmentId &&
    a.providerId === b.providerId && a.simulation === b.simulation && a.reference === b.reference &&
    a.bookingStartedAt === b.bookingStartedAt && a.courierId === b.courierId && a.custodyStartedAt === b.custodyStartedAt;
}

export function validCargoCoordinates(lat: unknown, lng: unknown) {
  return typeof lat === 'number' && Number.isFinite(lat) && Math.abs(lat) <= 90 &&
    typeof lng === 'number' && Number.isFinite(lng) && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0);
}

function fresh(measuredAt: number, now: number, maxAgeSeconds: number) {
  return Number.isFinite(maxAgeSeconds) && maxAgeSeconds > 0 &&
    measuredAt <= now && now - measuredAt <= maxAgeSeconds * 1000;
}

interface CacheEntry {
  custody: CargoCustody;
  /** A provider courier change or terminal report requires new confirmed custody. */
  blocked?: boolean;
  measuredAt?: number;
  receivedAt?: number;
  sample?: CargoLocationSample;
}

/** Lives only in this DispatchService process. Never serialize or log its entries. */
export class CargoLocationCache {
  private entries = new Map<string, CacheEntry>();

  clear() { this.entries.clear(); }
  remove(runId: string) { this.entries.delete(runId); }

  record(before: CargoCustody, after: CargoCustody | undefined, result: ProviderResult, now: number, maxAgeSeconds: number) {
    if (!after || !sameCustody(before, after)) {
      const previous = this.entries.get(before.runId);
      if (previous && sameCustody(previous.custody, before)) this.remove(before.runId);
      return;
    }
    if (result.reference !== after.reference || result.status === 'UNKNOWN') return;
    // A status read can still show the search or store visit after a newer route callback.
    // Keep its existing expiry and leave courier changes and terminal reports authoritative.
    if (!result.stage && !result.cargoLocation && (result.status === 'ACCEPTED' ||
        (result.status === 'ASSIGNED' && result.driver?.id === after.courierId))) return;
    let entry = this.entries.get(after.runId);
    if (!entry || !sameCustody(entry.custody, after)) {
      entry = { custody: { ...after } };
      this.entries.set(after.runId, entry);
    }
    if (entry.blocked) return;
    if (result.status === 'REJECTED' || result.status === 'CANCELLED' ||
        (result.stage && result.stage !== 'PICKED_UP') ||
        (result.driver && result.driver.id !== after.courierId)) {
      this.entries.set(after.runId, { custody: { ...after }, blocked: true });
      return;
    }
    const point = result.cargoLocation;
    // Out-of-order readings (including invalid old coordinates) cannot displace a newer one.
    if (point && entry.measuredAt !== undefined && point.measuredAt < entry.measuredAt) return;
    if (!result.driver || result.status !== 'ASSIGNED' || !point ||
        !validCargoCoordinates(point.latitude, point.longitude) ||
        !Number.isFinite(point.measuredAt) || point.measuredAt < after.custodyStartedAt || point.measuredAt > now) {
      delete entry.sample;
      return;
    }
    // Replays do not extend GPS or ETA lifetime or restore cleared coordinates.
    if (entry.measuredAt !== undefined && point.measuredAt <= entry.measuredAt) return;
    if (!fresh(point.measuredAt, now, maxAgeSeconds)) return;
    entry.measuredAt = point.measuredAt;
    entry.receivedAt = now;
    entry.sample = {
      latitude: point.latitude, longitude: point.longitude, measuredAt: point.measuredAt,
      ...(typeof point.etaMinutes === 'number' && Number.isFinite(point.etaMinutes) && point.etaMinutes >= 0 &&
        {etaMinutes: point.etaMinutes}),
    };
  }

  view(scope: CargoCustody, now: number, maxAgeSeconds: number): CargoLocationView {
    const entry = this.entries.get(scope.runId);
    if (!entry || !sameCustody(entry.custody, scope)) {
      this.remove(scope.runId);
      return {status: 'UNAVAILABLE', measuredAt: null};
    }
    if (entry.blocked || entry.measuredAt === undefined) {
      return {status: 'UNAVAILABLE', measuredAt: null};
    }
    if (!fresh(entry.measuredAt, now, maxAgeSeconds)) delete entry.sample;
    if (!entry.sample) return {status: 'STALE', measuredAt: entry.measuredAt};
    return {
      status: 'LIVE', measuredAt: entry.measuredAt,
      coordinates: {lat: entry.sample.latitude, lng: entry.sample.longitude},
      ...(entry.sample.etaMinutes !== undefined && {etaMinutes: entry.sample.etaMinutes}),
    };
  }

  /** Remove records whose booking ended or changed, and discard expired precise data even with no viewers. */
  sweep(custodyFor: (runId: string) => CargoCustody | undefined, now: number, maxAgeSeconds: number) {
    for (const [runId, entry] of this.entries) {
      const custody = custodyFor(runId);
      if (!custody || !sameCustody(entry.custody, custody)) this.remove(runId);
      else if (entry.measuredAt !== undefined && !fresh(entry.measuredAt, now, maxAgeSeconds)) delete entry.sample;
    }
  }
}
