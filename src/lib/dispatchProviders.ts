import type { CargoLocationSample } from "./cargoLocation";
import type { Order, ChildShipment } from "../types";
import type { TransportVehicle } from "../types/transport";
import type { PickupEstimate } from "../types/dispatch";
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
  driver?: { id: string; name: string };
  stage?: 'PICKED_UP' | 'DELIVERED' | 'FAILED' | 'RETURNED';
  cashCollectionIndicated?: boolean;
  cargoOrderId?: string;
  cargoUpdatedAt?: number;
  cargoPickedUpAt?: number;
  cargoArrived?: true;
  /** Allowlisted location sample. Never persist in the dispatch ledger. */
  cargoLocation?: CargoLocationSample;
}

export interface ProviderShipmentContext {
  destination: { address: string; city: string; coordinates: { lat: number; lng: number }; details?: string };
  items: { productId: string; name: string; quantity: number; unitPriceCOP: number }[];
  totalValueCOP: number;
  hasRestrictedItems: boolean;
  customer?: { name: string; email: string; phone: string };
}

export function providerShipment(order: Order, shipment: Order | ChildShipment): ProviderShipmentContext {
  const { address, municipality, coordinates, details } = order.deliveryAddress;
  return {
    destination: { address, city: municipality || '', coordinates, details },
    items: shipment.items.map(({ productId, name, quantity, price }) => ({
      productId, name, quantity, unitPriceCOP: price,
    })),
    totalValueCOP: shipment.items.reduce((total, item) => total + item.price * item.quantity, 0),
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
  vehicleFor?(storeId: string, mode: string, cashCOP: number): TransportVehicle | undefined;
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
  cancel(referenceOrKey: string): Promise<ProviderResult>;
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
