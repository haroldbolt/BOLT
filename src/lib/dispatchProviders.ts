import type { CargoLocationSample } from "./cargoLocation";
import { isKennedyTrialTransfer } from "./cargoPayment";
import type { Order, ChildShipment, PorteriaPolicy } from "../types";
import type { TransportVehicle } from "../types/transport";
import type { CargoCourierVehicleType, DispatchRun, ExternalRequest, PickupEstimate } from "../types/dispatch";

/** Only expose documented, specific vehicle types. BIKE can mean a bicycle or a motorcycle. */
export function cargoCourierVehicleType(value: unknown): CargoCourierVehicleType | undefined {
  const type = typeof value === "string" ? value.trim().toLowerCase() : undefined;
  switch (type) {
    case "motorbike": case "bicycle": case "car": case "cargo_van": case "truck": return type;
  }
}

/** A released courier does not end the booking. Project the new search without rewriting custody or order history. */
export function visibleDispatchStatus(run: DispatchRun, now: number = Date.now()): DispatchRun["status"] {
  const booking = run.external;
  const releasedAt = booking?.cargoCourierReleasedAt;
  if (run.status === "ASSIGNED" && run.providerId === "rappi-cargo" && !run.driverId && !run.transfer &&
      !run.releaseRequested && !run.pickedUpAt && booking?.providerId === run.providerId &&
      booking.simulation === false && booking.status === "ASSIGNED" && !booking.driver && !booking.cancellationPending &&
      !booking.providerStage && !booking.pickupEvidence && !booking.cargoCourierConflict && !!booking.cargoOrderId &&
      booking.key === run.id && booking.reference === run.id && releasedAt !== undefined &&
      Number.isSafeInteger(releasedAt) && releasedAt >= booking.startedAt && releasedAt <= now) return "SEARCHING";
  return run.status;
}

export interface ProviderQuote {
  id: string;
  providerId: string;
  expiresAt: number;
  costCOP: number;
  estimate: PickupEstimate;
  vehicle: TransportVehicle;
  canCollectCash: boolean;
  simulation: boolean;
  /** Store-to-customer estimate, distinct from pickup ETA. */
  deliveryEtaSeconds?: number;
}
export interface ProviderResult {
  status: "UNKNOWN" | "ACCEPTED" | "ASSIGNED" | "REJECTED" | "CANCELLED";
  reference?: string;
  driver?: ExternalRequest["driver"];
  stage?: ExternalRequest['providerStage'];
  cashCollectionIndicated?: boolean;
  cargoOrderId?: string;
  /** Rappi's courier order, distinct from Cargo's booking and BOLT's reference. */
  rappiOrderId?: string;
  cargoReadyAt?: number;
  cargoTrackingUrl?: string;
  /** Null revokes a previous code. Omission leaves an existing code untouched. */
  cargoHandshakeCode?: string | null;
  cargoUpdatedAt?: number;
  cargoSearching?: true;
  courierTimes?: ExternalRequest['courierTimes'];
  cargoPickedUpAt?: number;
  /** Only a Cargo v3 state eligible for the private trial's single cancellation attempt. */
  cargoTrialCancellationAllowed?: true;
  /** Matched, dated user cancellation before custody. A released rider is not a cancellation. */
  cargoUserCancelled?: true;
  cargoArrived?: true;
  /** Allowlisted location sample. Never persist in the dispatch ledger. */
  cargoLocation?: CargoLocationSample;
}

/** A just-completed order-status read, checked and claimed by the trial's single writer. */
export interface CargoTrialCancellation {
  cargoOrderId: string;
  observed: ProviderResult;
}

export interface ProviderShipmentContext {
  kennedyFastPreparation?: true;
  /** The server supplies payment facts on booking. Checkout estimates default to cash. */
  payment?: Pick<Order['payment'], 'method' | 'status'> & { totalCOP: number; kennedyTrialTransfer?: true; engativa?: true };
  destination: { address: string; city: string; coordinates: { lat: number; lng: number }; details?: string; porteriaPolicy?: PorteriaPolicy };
  items: { productId: string; name: string; quantity: number; unitPriceCOP: number }[];
  totalValueCOP: number;
  hasRestrictedItems: boolean;
  customer?: { name: string; email: string; phone: string };
}

export function kennedyFastPreparation(order: Order, shipment: Order | ChildShipment) {
  if (order === shipment && isKennedyTrialTransfer(order)) return true;
  return order === shipment && order.kennedyShippingTrial?.fastPreparation === true &&
    !!order.kennedyCheckoutInvite && order.kennedyAutoCargo === true && order.cargoPackageCheck === true &&
    !order.cargoTrialState && order.storeId === 'HUB_KENNEDY' && order.deliveryMode === 'TURBO' &&
    !order.isSplitOrder && !order.childShipments?.length && order.payment.method === 'CASH_ON_DELIVERY' &&
    order.items.length === 1 && order.items[0].quantity === 1 && !order.items[0].requiresPrescription &&
    order.items[0].productId === order.kennedyShippingTrial.productId;
}

export function providerShipment(order: Order, shipment: Order | ChildShipment): ProviderShipmentContext {
  const { address, municipality, coordinates, details, porteriaPolicy } = order.deliveryAddress;
  // Cargo uses unit_price for merchandise reconciliation. The cash due is sent separately.
  const trial = order.kennedyShippingTrial;
  const items = shipment.items.map(({ productId, name, quantity, price }) => ({
    productId, name, quantity, unitPriceCOP: trial?.productId === productId ? trial.unitPriceCOP : price,
  }));
  return {
    ...(kennedyFastPreparation(order, shipment) && { kennedyFastPreparation: true as const }),
    payment: { method: order.payment.method, status: order.payment.status,
      ...(order === shipment && isKennedyTrialTransfer(order) && { kennedyTrialTransfer: true as const, ...(trial?.engativa && {engativa:true as const}) }),
      // There is no allocation of prepaid shipping/discounts between child shipments yet.
      totalCOP: 'shipmentId' in shipment || order.isSplitOrder ? 0 : order.totals.total },
    destination: { address, city: municipality || '', coordinates, details, porteriaPolicy },
    items,
    totalValueCOP: items.reduce((total, item) => total + item.unitPriceCOP * item.quantity, 0),
    hasRestrictedItems: shipment.items.some(item => item.requiresPrescription),
    customer: { name: order.customer.name, email: order.customer.email, phone: order.customer.phone },
  };
}

export interface DispatchProvider {
  id: string;
  name: string;
  simulation: boolean;
  capabilities: {
    quote: boolean;
    request: boolean;
    status: boolean;
    cancel: boolean;
    cashCollection: boolean;
  };
  vehicleFor?(storeId: string, mode: string, cashCOP: number, payment?: ProviderShipmentContext['payment']): TransportVehicle | undefined;
  quote(input: {
    dispatchId: string;
    storeId: string;
    mode: string;
    cashCOP: number;
    shipment?: ProviderShipmentContext;
  }): Promise<ProviderQuote | null>;
  request(input: {
    idempotencyKey: string;
    quote: ProviderQuote;
    dispatchId: string;
    cashCOP?: number;
    shipment?: ProviderShipmentContext;
  }): Promise<ProviderResult>;
  status(referenceOrKey: string): Promise<ProviderResult>;
  markReady?(rappiOrderId: string): Promise<'ACKNOWLEDGED' | 'NOT_SENT' | 'REJECTED' | 'UNKNOWN'>;
  cancel(referenceOrKey: string, trial?: CargoTrialCancellation): Promise<ProviderResult>;
}
/** No credentials, network calls or live services. State is keyed by the durable idempotency key. */
export class SimulatedDispatchProvider implements DispatchProvider {
  simulation = true;
  capabilities = {
    quote: true,
    request: true,
    status: true,
    cancel: true,
    cashCollection: false,
  };
  constructor(
    public id: string,
    public name: string,
    private fixture: ProviderQuote,
    public response: ProviderResult = {
      status: "ASSIGNED",
      driver: { id: "SIM-DRIVER", name: "Conductor simulado" },
    },
    public cancelResponse: ProviderResult = { status: "CANCELLED" },
  ) {}
  async quote() {
    return structuredClone(this.fixture);
  }
  async request(input: { idempotencyKey: string }) {
    return {
      ...structuredClone(this.response),
      reference: input.idempotencyKey,
    };
  }
  async status(key: string) {
    return { ...structuredClone(this.response), reference: key };
  }
  async cancel(key: string) {
    return { ...structuredClone(this.cancelResponse), reference: key };
  }
}
export const DISABLED_LIVE_PROVIDERS = [
  {
    id: "rappi",
    name: "Rappi",
    enabled: false,
    reason:
      "Pendientes convenio, credenciales, capacidades verificadas y homologación",
  },
  {
    id: "indrive",
    name: "inDrive",
    enabled: false,
    reason:
      "Pendientes convenio, credenciales, capacidades verificadas y homologación",
  },
];
