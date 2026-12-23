import { validateCargoContact } from './cargoContact';
import { cargoTrackingLink } from './cargoTrackingLink';
import { approvedTransfer, cargoHandshakeCode } from './cargoPayment';
import { KENNEDY_TRIAL_PRICE_COP } from './checkoutReadiness';
import { createHash } from 'node:crypto';
import { providerQuota } from './providerQuota';
import { validCargoCoordinates, type CargoLocationSample } from './cargoLocation';
import type { CargoTrialCancellation, DispatchProvider, ProviderQuote, ProviderResult, ProviderShipmentContext } from './dispatchProviders';
import { cargoCourierVehicleType } from './dispatchProviders';
import type { TransportVehicle } from '../types/transport';

const API_COLOMBIA = 'https://services.grability.rappi.com/api/cargo-api-gateway';
const PROVIDER_ID = 'rappi-cargo';
const QUOTE_TTL_MS = 60_000;
const TIMEOUT_MS = 5_000;

type CargoEndpoint = 'order-validate' | 'order-create' | 'order-status' | 'order-cancel' | 'order-ready';
class CargoRequestNotSent extends Error {}
class CargoRequestRejected extends Error {}

export interface RappiCargoSite {
  pickingPointId: number | string;
  vehicleType: 'BIKE';
  vehicle: TransportVehicle;
}

export interface RappiCargoConfig {
  token: string;
  maxCashCOP: number;
  sites: Readonly<Record<string, RappiCargoSite>>;
  fetch?: typeof fetch;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
}

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const positiveMoney = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const hasSurcharge = (value: unknown) => value !== undefined && value !== null && value !== 0 && value !== false;
const referenceValid = (value: string) => /^[\w.:-]{1,255}$/.test(value);
const cargoId = (value: unknown) =>
  positiveMoney(value) || typeof value === 'string' && /^[1-9]\d{0,30}$/.test(value) ? String(value) : undefined;
const draftHash = (dispatchId: string, value: Json) =>
  createHash('sha256').update(JSON.stringify([dispatchId, value])).digest('hex');

function cargoTimestamp(timestamp: unknown) {
  if (typeof timestamp !== 'string') return;
  const iso = /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;
  const time = iso.exec(timestamp);
  if (!time) return;
  const date = Date.parse(time[1] + 'T00:00:00Z');
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== time[1]) return;
  const millis = Date.parse(timestamp.replace(' ', 'T'));
  return Number.isFinite(millis) ? millis : undefined;
}

function readCargoPosition(courier: Json, eta: unknown): CargoLocationSample | undefined {
  const { lat, lng, timestamp } = courier;
  const measuredAt = cargoTimestamp(timestamp);
  if (typeof lat !== 'number' || typeof lng !== 'number' || !validCargoCoordinates(lat, lng) ||
      measuredAt === undefined) return;
  return {latitude: lat, longitude: lng, measuredAt,
    ...(typeof eta === 'number' && Number.isFinite(eta) && eta >= 0 && {etaMinutes: eta})};
}

export function normalizeRappiCargoStatus(payload: Json, reference: string): ProviderResult {
  if (payload.external_order_id !== reference) return { status: 'UNKNOWN', reference };
  const courier = payload.storeKeeper;
  const vehicleType = isJson(courier) && cargoCourierVehicleType(courier.transport_media_type);
  const driver = isJson(courier) && positiveMoney(courier.id)
    ? {
      id: String(courier.id),
      ...(nonEmpty(courier.first_name) && { firstName: courier.first_name.trim() }),
      ...(vehicleType && { vehicleType }),
      name: [courier.first_name, courier.last_name].filter(nonEmpty).join(' ').trim() || 'Repartidor de Rappi Cargo',
    }
    : undefined;
  const cargoOrderId = cargoId(payload.cargo_order_id);
  const rappiOrderId = cargoId(payload.rappi_order_id);
  const cargoReadyAt = cargoTimestamp(payload.order_ready_at);
  const history = Array.isArray(payload.order_update) ? payload.order_update : [];
  let cargoUpdatedAt: number | undefined;
  let cargoPickedUpAt: number | undefined;
  const courierTimes: NonNullable<ProviderResult['courierTimes']> = {};
  let lastOtherEventAt = -Infinity;
  for (const event of history) {
    if (!isJson(event) || (cargoOrderId && cargoId(event.order_id) !== cargoOrderId)) continue;
    const when = cargoTimestamp(event.updated_at);
    if (when === undefined) continue;
    if (event.core_status === payload.state) cargoUpdatedAt = Math.max(cargoUpdatedAt ?? when, when);
    else lastOtherEventAt = Math.max(lastOtherEventAt, when);
    if (event.core_status === 'on_the_route') cargoPickedUpAt = Math.min(cargoPickedUpAt ?? when, when);
    // Keep the latest search cycle of this Cargo order even when history is out of order.
    if (event.core_status === 'finding_courier') courierTimes.searchStartedAt = Math.max(courierTimes.searchStartedAt ?? when, when);
    if (event.core_status === 'in_progress') courierTimes.assignedAt = Math.max(courierTimes.assignedAt ?? when, when);
    if (event.core_status === 'in_store') courierTimes.arrivedAtStore = Math.max(courierTimes.arrivedAtStore ?? when, when);
  }
  const link = cargoOrderId && cargoTrackingLink(payload.tracking_url);
  const revoked = payload.requires_handshake === false || payload.payment_method === 'CASH' || payload.collect_cash === 1;
  const code = revoked ? null : cargoHandshakeCode(payload.handshake_code);
  const active = ['in_progress', 'in_store', 'on_the_route', 'arrive', 'finding_courier'].includes(String(payload.state));
  // A negative collection instruction blocks reconciliation. A positive one is not evidence of payment.
  const noCollection = payload.payment_method === 'ONLINE' || payload.collect_cash === 0;
  const result = { reference, ...(driver && { driver }), ...(cargoOrderId && { cargoOrderId }),
    ...(rappiOrderId && { rappiOrderId }),
    ...(cargoOrderId && cargoReadyAt !== undefined && { cargoReadyAt }),
    ...(cargoOrderId && active && code !== undefined && { cargoHandshakeCode: code }),
    ...(cargoOrderId && noCollection && { cashCollectionIndicated: false }),
    ...(link && { cargoTrackingUrl: link }),
    ...(cargoUpdatedAt !== undefined && { cargoUpdatedAt }),
    ...(cargoOrderId && Object.keys(courierTimes).length && { courierTimes }),
    ...(cargoPickedUpAt !== undefined && { cargoPickedUpAt }) };
  switch (payload.state) {
    case 'finding_courier':
      return { ...result, status: 'ACCEPTED', ...(cargoOrderId && cargoUpdatedAt !== undefined &&
        cargoUpdatedAt > lastOtherEventAt && cargoPickedUpAt === undefined && { cargoSearching: true as const }) };
    case 'scheduled':
    case 'schedule':
      return { ...result, status: 'ACCEPTED' };
    case 'created':
      return { ...result, status: 'ACCEPTED', cargoTrialCancellationAllowed: true };
    case 'in_progress':
    case 'in_store':
      return { ...result, status: driver ? 'ASSIGNED' : 'ACCEPTED', cargoTrialCancellationAllowed: true };
    case 'on_the_route':
    case 'arrive': {
      const point = driver && isJson(courier) ? readCargoPosition(courier, payload.current_eta) : undefined;
      return { ...result, status: 'ASSIGNED', stage: 'PICKED_UP', ...(point && { cargoLocation: point }),
        ...(payload.state === 'arrive' && { cargoArrived: true as const }) };
    }
    case 'delivered_to_user':
      return { ...result, status: 'ASSIGNED', stage: 'DELIVERED' };
    case 'pending_review': {
      // Cargo's status table ends the successful delivery flow at id 3.
      // Require matching custody and closing events. This never verifies cash.
      const completed = payload.order_status_id === 3 && cargoOrderId &&
        (payload.state_detail == null || payload.state_detail === 'pending_review') &&
        !payload.cancelled_at && !payload.cancelation_reason &&
        cargoPickedUpAt !== undefined && cargoUpdatedAt !== undefined &&
        cargoUpdatedAt > lastOtherEventAt && cargoUpdatedAt === cargoTimestamp(payload.delivered_at);
      return { ...result, status: 'ASSIGNED', stage: completed ? 'DELIVERED' : 'PENDING_REVIEW' };
    }
    case 'failed_delivery':
    case 'return_in_store':
    case 'failed_return':
      return { ...result, status: 'ASSIGNED', stage: 'FAILED' };
    case 'returned':
      return { ...result, status: 'ASSIGNED', stage: 'RETURNED' };
    case 'canceled': {
      // A generic booking cancellation can mean a replacement is needed. Only a
      // dated, consistent end-user cancellation can also close the private order.
      const byUser = payload.order_status_id === 14 && payload.cancelation_reason === 'cancel_by_user' &&
        payload.state_detail === 'canceled' && cargoOrderId && rappiOrderId && payload.delivered_at === null &&
        cargoUpdatedAt !== undefined && cargoUpdatedAt === cargoTimestamp(payload.cancelled_at) &&
        cargoUpdatedAt > lastOtherEventAt && history.every(event => isJson(event) &&
          cargoId(event.order_id) === cargoOrderId && cargoTimestamp(event.updated_at) !== undefined &&
          ['created', 'schedule', 'scheduled', 'finding_courier', 'in_progress', 'in_store', 'canceled'].includes(String(event.core_status)));
      return { ...result, status: 'CANCELLED', ...(byUser && { cargoUserCancelled: true as const }) };
    }
    case 'canceled_by_automation':
    case 'canceled_by_fraud':
      return { ...result, status: 'CANCELLED' };
    default:
      return { ...result, status: 'UNKNOWN' };
  }
}

function dropOffInstructions(policy: ProviderShipmentContext['destination']['porteriaPolicy'], cashCOP: number) {
  switch (policy) {
    case 'LLAMAR_AL_LLEGAR': return 'Llamar al cliente al llegar.';
    case 'SUBIR_A_PUERTA': return 'Subir a la puerta del apartamento.';
    case 'DEJAR_EN_PORTERIA': return cashCOP > 0
      ? 'Entregar en portería después de recibir el pago en efectivo.'
      : 'Entregar en portería después de verificar el código de entrega.';
  }
}

/** Live Colombia adapter. Instantiate only through verified operational configuration. */
export class RappiCargoProvider implements DispatchProvider {
  readonly id = PROVIDER_ID;
  readonly name = 'Rappi Cargo';
  readonly simulation = false;
  readonly capabilities = { quote: true, request: true, status: true, cancel: true, cashCollection: true };
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #quotas: Record<CargoEndpoint, ReturnType<typeof providerQuota>>;

  constructor(private readonly config: RappiCargoConfig) {
    this.#fetch = config.fetch ?? fetch;
    this.#now = config.now ?? Date.now;
    const booking = providerQuota('CARGO_BOOKING', config.env, this.#now);
    this.#quotas = {
      'order-validate': providerQuota('CARGO_QUOTE', config.env, this.#now),
      'order-create': booking,
      'order-cancel': booking,
      'order-ready': booking,
      'order-status': providerQuota('CARGO_TRACKING', config.env, this.#now),
    };
  }

  private paymentAllowed(cashCOP: number, payment?: ProviderShipmentContext['payment']) {
    if (payment?.kennedyTrialTransfer === true) {
      return payment.method === 'KENNEDY_TRIAL_TRANSFER' && payment.status === 'PENDIENTE' &&
        payment.totalCOP === KENNEDY_TRIAL_PRICE_COP && cashCOP === 0;
    }
    if (payment && payment.method !== 'CASH_ON_DELIVERY') {
      return approvedTransfer(payment) && cashCOP === 0 && positiveMoney(payment.totalCOP);
    }
    return positiveMoney(cashCOP) && cashCOP <= this.config.maxCashCOP;
  }

  supports(storeId: string, mode: string, cashCOP: number, payment?: ProviderShipmentContext['payment']) {
    if (payment?.kennedyTrialTransfer && (storeId !== (payment.engativa ? 'HUB_ALAMOS' : 'HUB_KENNEDY') || mode !== 'TURBO')) return false;
    return Object.hasOwn(this.config.sites, storeId) &&
      (mode === 'TURBO' || mode === 'TURBO_DIVIDIDO' || mode === 'PROGRAMADO') &&
      this.config.sites[storeId].vehicle.modes.includes(mode === 'TURBO_DIVIDIDO' ? 'TURBO' : mode) &&
      this.paymentAllowed(cashCOP, payment);
  }

  vehicleFor(storeId: string, mode: string, cashCOP: number, payment?: ProviderShipmentContext['payment']): TransportVehicle | undefined {
    return this.supports(storeId, mode, cashCOP, payment) ? structuredClone(this.config.sites[storeId].vehicle) : undefined;
  }

  private async post(endpoint: CargoEndpoint, dispatchId: string, payload: Json | undefined, ...okStatuses: number[]): Promise<Json> {
    let slot: ReturnType<ReturnType<typeof providerQuota>['take']>;
    try { slot = this.#quotas[endpoint].take([dispatchId]); }
    catch { throw new CargoRequestNotSent('Cupo de Cargo sin verificar.'); }
    if ('retryAfter' in slot) throw new CargoRequestNotSent('Cupo de Cargo agotado temporalmente.');
    try {
      const path = endpoint === 'order-ready' ? endpoint + '/' + dispatchId : endpoint;
      const response = await this.#fetch(API_COLOMBIA + '/v3/' + path + '/', {
        method: 'POST',
        headers: { 'user-token': this.config.token, Accept: 'application/json', ...(payload && { 'Content-Type': 'application/json' }) },
        ...(payload && { body: JSON.stringify(payload) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
      if (response.status >= 400 && response.status < 500 && response.status !== 408)
        throw new CargoRequestRejected('Cargo respondió HTTP ' + response.status);
      if (!okStatuses.includes(response.status)) throw Error('Cargo respondió HTTP ' + response.status);
      if (endpoint === 'order-ready') return {}; // Cargo V3 acknowledges with an empty 201.
      const body: unknown = await response.json().catch(() => null);
      if (!isJson(body)) throw Error('Cargo devolvió un formato inesperado.');
      return body;
    } finally {
      slot.release();
    }
  }

  private orderData(site: RappiCargoSite, cashCOP: number, shipment?: ProviderShipmentContext) {
    if (!this.paymentAllowed(cashCOP, shipment?.payment))
      return {error: 'Revisa el pago y el monto de esta entrega.'};
    if (!shipment || shipment.hasRestrictedItems || !shipment.items.length ||
        shipment.items.some(item => !nonEmpty(item.productId) || !nonEmpty(item.name) ||
          !positiveMoney(item.quantity) || !positiveMoney(item.unitPriceCOP)))
      return {error: 'Revisa los productos del carrito. Esta entrega requiere productos sin receta, con cantidad y precio válidos.'};
    const result = validateCargoContact(shipment.customer);
    if (result.ok === false) return {field: result.field, error: result.error};
    const { destination } = shipment;
    const { lat, lng } = destination.coordinates;
    if (!nonEmpty(destination.address) || !nonEmpty(destination.city) ||
        destination.address.length > 255 || destination.city.length > 255 ||
        !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
      return {error: 'Selecciona el municipio y confirma la dirección en el mapa.'};
    if (destination.details && destination.details.length > 255)
      return {error: 'Escribe los detalles de tu dirección en 255 caracteres o menos.'};
    const point = site.pickingPointId;
    const instructions = dropOffInstructions(destination.porteriaPolicy, cashCOP);
    const trialTransfer = shipment.payment?.kennedyTrialTransfer === true;
    const prepaid = shipment.payment && (approvedTransfer(shipment.payment) || trialTransfer) ? shipment.payment : undefined;
    const fast = shipment.kennedyFastPreparation === true;
    if (trialTransfer && !fast)
      return {error: 'La transferencia de prueba requiere la preparación rápida de Kennedy.'};
    if (fast && (site !== this.config.sites[trialTransfer && shipment.payment?.engativa ? "HUB_ALAMOS" : "HUB_KENNEDY"] || (prepaid && !trialTransfer) ||
        shipment.items.length !== 1 || shipment.items[0].quantity !== 1))
      return {error: 'La preparación rápida requiere una unidad y el pago configurado para la prueba de Kennedy.'};
    const payload = {
      total_value: prepaid ? prepaid.totalCOP : cashCOP,
      user_tip: 0,
      vehicle_type: site.vehicleType,
      payment_method: prepaid ? 'ONLINE' : 'CASH',
      partner_channel: 'ECOMMERCE',
      action_points: [
        {
          ...(typeof point === 'number' ? { picking_point_id: point } : { external_picking_point_id: point }),
          action_type: 'PICK_UP',
          location_type: 'STORE',
          products: shipment.items.map(item => ({
            product_id: item.productId, name: item.name, units: item.quantity, unit_price: item.unitPriceCOP,
          })),
        },
        { action_type: 'DROP_OFF', location_type: 'CLIENT', products: [], ...(instructions && { instructions }) },
      ],
      client_info: {
        ...result.contact, address: destination.address, city: destination.city, lat, lng,
        ...(destination.details && { complement: destination.details }),
      },
    };
    // Cargo accepts preparation_time on creation only. Bind it to the quote locally.
    return { payload, booking: fast ? { ...payload, preparation_time: 2 } : payload };
  }

  shipmentIssue(input: Omit<Parameters<DispatchProvider['quote']>[0], 'dispatchId'>) {
    const {storeId, mode, cashCOP, shipment} = input;
    if (!this.paymentAllowed(cashCOP, shipment?.payment))
      return {error: 'El total está fuera del rango de pago en efectivo para esta entrega. Revisa el carrito.'};
    if (!this.supports(storeId, mode, cashCOP, shipment?.payment))
      return {error: 'La sede no tiene habilitada esta modalidad de entrega. Actualiza la cotización.'};
    const result = this.orderData(this.config.sites[storeId], cashCOP, shipment);
    // Never expose a request payload or contact data in a rejection.
    return result.error ? {field: result.field, error: result.error} : null;
  }

  acceptsShipment(input: Omit<Parameters<DispatchProvider['quote']>[0], 'dispatchId'>) {
    return this.shipmentIssue(input) === null;
  }

  async quote(input: Parameters<DispatchProvider['quote']>[0]): Promise<ProviderQuote | null> {
    if (!this.supports(input.storeId, input.mode, input.cashCOP, input.shipment?.payment)) return null;
    if (input.shipment?.kennedyFastPreparation && input.mode !== 'TURBO') return null;
    const site = this.config.sites[input.storeId];
    const { payload, booking } = this.orderData(site, input.cashCOP, input.shipment);
    if (!payload || !booking) return null;
    const result = await this.post('order-validate', input.dispatchId, payload, 200, 201);
    const minutes = result.eta_for_immediate_delivery;
    const distance = result.trip_distance;
    // Cargo quotes fractional COP. Reserve whole pesos conservatively for the carrier budget only.
    const costCOP = typeof result.estimated_price === 'number' ? Math.ceil(result.estimated_price) : undefined;
    const offered = result.service_delivery;
    const immediate = offered === 'IMMEDIATE_DELIVERY' || (Array.isArray(offered) && offered.includes('IMMEDIATE_DELIVERY'));
    if (result.active !== true || !immediate ||
        typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0 ||
        typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0 ||
        !positiveMoney(costCOP) ||
        [result.rain_charge, result.raining_charge, result.high_demand_charge].some(hasSurcharge)) return null;
    const now = this.#now();
    return {
      id: draftHash(input.dispatchId, booking),
      providerId: this.id,
      expiresAt: now + QUOTE_TTL_MS,
      costCOP,
      // The provider returns distance and ETA to the destination, neither are pickup estimates.
      estimate: { kind: 'GEOGRAPHIC', meters: Math.round(distance * 1000), source: PROVIDER_ID, observedAt: now },
      deliveryEtaSeconds: Math.ceil(minutes * 60),
      vehicle: structuredClone(site.vehicle),
      canCollectCash: true,
      simulation: false,
    };
  }

  async request(input: Parameters<DispatchProvider['request']>[0]): Promise<ProviderResult> {
    const reference = input.idempotencyKey;
    if (!referenceValid(reference) || input.quote.providerId !== this.id ||
        input.quote.expiresAt <= this.#now()) return { status: 'REJECTED' };
    const [storeId, ...otherStores] = input.quote.vehicle.storeIds;
    const site = !otherStores.length && Object.hasOwn(this.config.sites, storeId) ? this.config.sites[storeId] : undefined;
    const payload = site && input.cashCOP !== undefined ? this.orderData(site, input.cashCOP, input.shipment).booking : null;
    if (!payload || draftHash(input.dispatchId, payload) !== input.quote.id) return { status: 'REJECTED' };
    try {
      // Cargo generates and verifies the recipient code. Never send a local fleet PIN.
      const result = await this.post('order-create', reference, {
        ...payload, order_id: reference, requires_handshake: payload.payment_method === 'ONLINE',
      }, 201);
      const cargoOrderId = cargoId(result.cargo_order_id);
      const rappiOrderId = cargoId(result.rappi_order_id);
      if (result.external_order_id === reference && (cargoOrderId || rappiOrderId)) {
        const link = cargoOrderId && cargoTrackingLink(result.tracking_url);
        return { status: 'ACCEPTED', reference, ...(cargoOrderId && { cargoOrderId }),
          ...(rappiOrderId && { rappiOrderId }), ...(link && { cargoTrackingUrl: link }) };
      }
    } catch (error) {
      if (error instanceof CargoRequestNotSent) return { status: 'REJECTED', reference };
      // After an ambiguous response, reconcile the same reference and do not attempt another creation.
    }
    return this.status(reference);
  }

  async status(reference: string): Promise<ProviderResult> {
    if (referenceValid(reference)) {
      try {
        const result = await this.post('order-status', reference, { external_order_id: reference }, 200);
        return normalizeRappiCargoStatus(result, reference);
      } catch {
        // An HTTP failure is not evidence that this booking can be replaced.
      }
    }
    return { status: 'UNKNOWN', reference };
  }

  async markReady(rappiOrderId: string): Promise<'ACKNOWLEDGED' | 'NOT_SENT' | 'REJECTED' | 'UNKNOWN'> {
    // This endpoint takes rappi_order_id, never cargo_order_id or BOLT's external reference.
    if (!cargoId(rappiOrderId)) return 'REJECTED';
    try {
      await this.post('order-ready', rappiOrderId, undefined, 201);
      return 'ACKNOWLEDGED';
    } catch (error) {
      if (error instanceof CargoRequestNotSent) return 'NOT_SENT';
      if (error instanceof CargoRequestRejected) return 'REJECTED';
      return 'UNKNOWN';
    }
  }

  async cancel(reference: string, trial?: CargoTrialCancellation): Promise<ProviderResult> {
    // DispatchService persists the one-shot claim immediately after its status read.
    // Do not insert another asynchronous gap between the claim and order-cancel.
    const prior = trial ? trial.observed : await this.status(reference);
    const unknown: ProviderResult = { status: 'UNKNOWN', reference };
    if (trial && (!referenceValid(reference) || prior.reference !== reference ||
        !cargoId(trial.cargoOrderId) || prior.cargoOrderId !== trial.cargoOrderId ||
        prior.cargoPickedUpAt !== undefined)) return unknown;
    if (prior.stage) return prior;
    if (trial && prior.cargoTrialCancellationAllowed !== true) return unknown;
    if (prior.status !== 'ACCEPTED' && prior.status !== 'ASSIGNED') return unknown;
    let acknowledged = false;
    try {
      const reply = await this.post('order-cancel', reference, {
        external_order_id: reference,
        partner_cancelation_reason: trial ? 'CANCELED_BY_END_USER' : 'WILL_USE_OTHER_PROVIDER',
      }, 201);
      acknowledged = reply.successfull === true;
    } catch {
      // Prevent automatic reassignment when cancellation or custody cannot be established.
    }
    const after = await this.status(reference);
    if (trial && (after.reference !== reference || after.cargoOrderId !== trial.cargoOrderId)) return unknown;
    if (after.stage || ((acknowledged || trial) && after.status === 'CANCELLED')) return after;
    return unknown;
  }
}
