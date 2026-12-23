import type { DeliveryMode, FulfillmentStatus, Order, ScheduledDeliveryWindow } from './index';
import type { DispatchService } from '../lib/dispatchService';
import type { CargoLocationView } from '../lib/cargoLocation';
import type { CargoCourierVehicleType } from './dispatch';

export type CustomerTrackingCoordinates = { lat: number; lng: number };

export type TrackingStage = 'confirmedAt' | 'prepStartedAt' | 'prepCompletedAt' |
  'assignedAt' | 'pickedUpAt' | 'deliveredAt' | 'cancelledAt';
export type CargoDeliveryStatus = Extract<FulfillmentStatus, 'EN_CAMINO' | 'ENTREGADO' | 'CON_INCIDENCIA'> | 'PENDIENTE_REVISION';

export interface CustomerTrackingTiming {
  serverTime: string;
  startedAt: string | null;
  dueAt: string | null;
  source: 'BOOKED_WINDOW' | 'PHYSICAL_PICKUP' | 'VERIFIED_QUOTE' | 'SIMULATION' | null;
  stages: Record<TrackingStage, string | null>;
}

export interface CustomerTrackingTelemetry {
  pointId?: string;
  orderId: string;
  shipmentId?: string;
  latitude: number;
  longitude: number;
  accuracy: number;
  heading?: number;
  speed?: number;
  timestamp: number;
  sequenceNumber: number;
  secondsAgo: number;
}

export interface CustomerTracking {
  orderId: string;
  orderNumber: string;
  shipmentId?: string;
  status: FulfillmentStatus;
  cargoStatus?: CargoDeliveryStatus;
  /** Server-selected view, only for the buyer of this invitation's private shipment. */
  adaptiveJourney?: true;
  cargoCourierFirstName?: string;
  cargoCourierVehicleType?: CargoCourierVehicleType;
  /** Confirmed, active Cargo dispatch of the authorized buyer, independent of the map link. */
  cargoPhase?: 'SEARCHING' | 'ASSIGNED' | 'PICKED_UP';
  /** Only on the authorized buyer's snapshot for this active shipment. */
  cargoTrackingUrl?: string;
  cargoMilestones?: { arrivedAt?: number; deliveredAt?: number };
  canCancel?: boolean;
  deliveryMode?: DeliveryMode;
  scheduledWindow?: ScheduledDeliveryWindow;
  timing: CustomerTrackingTiming;
  locationStatus: 'LIVE' | 'STALE' | 'UNAVAILABLE' | 'NOT_IN_TRANSIT';
  locationStale: boolean;
  lastLocationAt: string | null;
  locationMaxAgeSeconds: number;
  simulation: boolean;
  telemetry: CustomerTrackingTelemetry | null;
  cargoLocation?: CargoLocationView;
  trail?: { coordinates: CustomerTrackingCoordinates[]; source: 'RECORDED_GPS' };
  origin: { name: string; address?: string; coordinates: CustomerTrackingCoordinates | null } | null;
  destination: { address: string; coordinates: CustomerTrackingCoordinates | null };
  cargo: { units: number; productWeightGrams: number; grossWeightGrams: number } | null;
  warehouse?: Order['warehouse'];
  warehouseAssignment?: Order['warehouseAssignment'];
  hubCoordinates: CustomerTrackingCoordinates | null;
  customerCoordinates: CustomerTrackingCoordinates | null;
  driver: Omit<NonNullable<Order['driver']>, 'id'> | null;
  secretDeliveryCode?: string;
  isSplitOrder: boolean;
  shipmentCount: number;
  childShipments?: { shipmentId: string; shipmentIndex: number; fulfillmentStatus: FulfillmentStatus }[];
  dispatchStatusMessage?: string;
  dispatches?: ReturnType<DispatchService['customerDispatches']>;
  estimatedMinutes?: number;
}
