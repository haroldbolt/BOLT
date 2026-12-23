import type { TransportVehicle, TransportLoad } from "./transport";
export type Availability = "OFF_DUTY" | "AVAILABLE" | "OFFER_PENDING" | "BUSY";
export interface DispatchConfig {
  offerSeconds: number;
  searchSeconds: number;
  providerTimeoutSeconds: number;
  locationMaxAgeSeconds: number;
  heartbeatMaxAgeSeconds: number;
  locationAccuracyMeters: number;
  routeMaxAgeSeconds: number;
  routeTieSeconds: number;
  driverSessionHours: number;
  pinAttempts: number;
}
export const DEFAULT_DISPATCH_CONFIG: DispatchConfig = {
  offerSeconds: 30,
  searchSeconds: 180,
  providerTimeoutSeconds: 8,
  locationMaxAgeSeconds: 90,
  heartbeatMaxAgeSeconds: 90,
  locationAccuracyMeters: 100,
  routeMaxAgeSeconds: 60,
  routeTieSeconds: 10,
  driverSessionHours: 12,
  pinAttempts: 5,
};
export interface DriverAccount {
  userId: string;
  driverId: string;
  email: string;
  salt: string;
  passwordHash: string;
  enabled: boolean;
  storeIds: string[];
  status: Availability;
  heartbeatAt?: number;
  accuracy?: number;
  activeDispatchId?: string;
}
export interface PickupEstimate {
  kind: "ROUTE" | "GEOGRAPHIC";
  meters: number;
  seconds?: number;
  source: string;
  observedAt: number;
}
export interface DispatchOffer {
  id: string;
  dispatchId: string;
  driverId: string;
  createdAt: number;
  expiresAt: number;
  status: "PENDING" | "ACCEPTED" | "REJECTED" | "EXPIRED" | "RELEASED";
  estimate: PickupEstimate;
  vehicle: TransportVehicle;
}
/** Cargo's actual transport_media_type, distinct from the requested BIKE category. */
export type CargoCourierVehicleType = "motorbike" | "bicycle" | "car" | "cargo_van" | "truck";
export interface ExternalRequest {
  key: string;
  providerId: string;
  reference?: string;
  cargoOrderId?: string;
  /** Private to a single booking. UNKNOWN also covers a crash while the POST is in flight. */
  cargoReady?: {
    rappiOrderId?: string;
    state: 'WAITING' | 'UNKNOWN' | 'ACKNOWLEDGED' | 'REJECTED' | 'CONFLICT';
    attempts: number;
    retryAt?: number;
    acknowledgedAt?: number;
  };
  /** Private recipient link. Omit from staff, public dispatches, logs and notifications. */
  cargoTrackingUrl?: string;
  /** Private to the buyer of this exact prepaid shipment, cleared when transit ends. */
  cargoHandshakeCode?: string | null;
  cargoUpdatedAt?: number;
  /** Dated events for this Cargo order. Store arrival differs from arrival at the customer. */
  courierTimes?: { searchStartedAt?: number; assignedAt?: number; arrivedAtStore?: number };
  /** Do not restore a previous courier's times from a full history after reassignment. */
  previousCourierLastAt?: number;
  /** Provider event time, distinct from when BOLT reconciled the report. */
  cargoDeliveredAt?: number;
  /** Both Cargo and BOLT identifiers were checked on the actual delivery event. */
  cargoDeliveryMatched?: true;
  cargoArrivalReportedAt?: number;
  status:
    | "REQUESTING"
    | "UNKNOWN"
    | "ACCEPTED"
    | "ASSIGNED"
    | "REJECTED"
    | "CANCELLED";
  quoteId: string;
  providerName?: string;
  confirmedLoad?: TransportLoad;
  costCOP: number;
  startedAt: number;
  updatedAt: number;
  driver?: { id: string; name: string; firstName?: string; vehicleType?: CargoCourierVehicleType };
  /** A conflicting rider was reported in transit. Preserve custody but withhold the profile and GPS. */
  cargoCourierConflict?: true;
  /** A newer, dated search withdrew the previous courier, without cancelling the reservation. */
  cargoCourierReleasedAt?: number;
  estimate?: PickupEstimate;
  simulation: boolean;
  collected?: number;
  cancellationPending?: boolean;
  /** A history entry showed custody even though the current status omitted the stage. */
  trialCustodyReported?: true;
  /** First authenticated status event matched to this exact Cargo booking. */
  cargoWebhookReceivedAt?: number;
  providerStage?: 'PICKED_UP' | 'PENDING_REVIEW' | 'DELIVERED' | 'FAILED' | 'RETURNED';
  pickupEvidence?: { pickedUpAt: string; sourceReference: string };
  cashCollectionIndicated?: boolean;
  cashCollectionReference?: string;
  returnReference?: string;
  bankReceipt?: { reference: string; netCOP: number; deductionsCOP: number; recordedAt: number; actorId: string };
}
export interface DispatchRun {
  id: string;
  orderId: string;
  shipmentId?: string;
  code: string;
  status:
    | "PENDING"
    | "SEARCHING"
    | "OFFER_PENDING"
    | "ASSIGNED"
    | "PICKED_UP"
    | "DELIVERED"
    | "INCIDENT"
    | "CANCELLED"
    | "SEARCH_EXHAUSTED";
  createdAt: number;
  searchStartedAt?: number;
  assignedAt?: number;
  arrivedAt?: number;
  pickedUpAt?: number;
  deliveredAt?: number;
  offerId?: string;
  driverId?: string;
  providerId?: string;
  attempted: string[];
  reason?: string;
  estimate?: PickupEstimate;
  external?: ExternalRequest;
  cashDue: number;
  cashCollected: number;
  pinFailures: number;
  pinLockedUntil?: number;
  releaseRequested?: boolean;
  legacyReconciliation?: { fingerprint:string; at:number; actorId:string; pickupEvidence?: {pickedUpAt:string; sourceReference:string} };
  transfer?: {
    from: string;
    to: string;
    requestedBy: string;
    releasedAt?: number;
    acceptedAt?: number;
  };
}
export interface DispatchEvent {
  id: string;
  at: number;
  type: string;
  actorId: string;
  dispatchId?: string;
  detail?: string;
}
export interface DispatchStageEvent {
  eventId: string;
  stage: 'preparing' | 'ready' | 'picked_up';
  occurredAt: string;
  storeId: string;
  orderId: string;
  shipmentId?: string;
  dispatchId: string;
}
export interface DispatchStageOutbox {
  activatedAt: number;
  // Null marks stages already present at activation or acknowledged by the subscriber.
  events: Record<string, DispatchStageEvent | null>;
}
export interface DispatchState {
  deliveryPush?: import("../lib/deliveryWebPush").DeliveryPushState;
  demoStageOutbox?: DispatchStageOutbox;
  guestAccess?: import("../lib/guestOrderAccess").GuestOrderState;
  recoveries?: Record<string, import("../lib/trackingRecovery").RecoveryCase>;
  version: 1;
  counter: number;
  config: DispatchConfig;
  accounts: Record<string, DriverAccount>;
  sessions: Record<string, { driverId: string; expiresAt: number; scope?: string }>;
  runs: Record<string, DispatchRun>;
  offers: Record<string, DispatchOffer>;
  events: DispatchEvent[];
  guestHashes: Record<string, string>;
  guestSecret: string;
  settlements: Record<
    string,
    { driverId: string; amountCOP: number; adminId: string; at: number }
  >;
  loginFailures: Record<string, { count: number; until: number }>;
}
export function newDispatchState(): DispatchState {
  return {
    version: 1,
    counter: 0,
    config: { ...DEFAULT_DISPATCH_CONFIG },
    accounts: {},
    sessions: {},
    runs: {},
    offers: {},
    events: [],
    guestHashes: {},
    guestSecret: "",
    settlements: {},
    loginFailures: {},
  };
}
