import { allocateCashCOP } from './orderAmounts';
import crypto from "node:crypto";
import { demoDriverPassword, isReviewDriver } from "./demoDriverSession";
import { driverLifetimeMs, firstPartySessionsEnabled, sessionCookieName } from "./firstPartySession";
import type {
  Order,
  ChildShipment,
  DriverProfile,
  Store,
  Product,
  OrderActor,
} from "../types";
import type {
  DispatchRun,
  DispatchOffer,
  DriverAccount,
  PickupEstimate,
  DispatchConfig,
} from "../types/dispatch";
import type { TransportConfig, TransportVehicle } from "../types/transport";
import { planTransport } from "./transportPlanner";
import { visibleDestination, visibleCoordinates } from "./orderViews";
import { bookedDeliveryWindow, TURBO_PICKUP_MINUTES } from "./customerTrackingTiming";
import { GuestOrderAccess } from "./guestOrderAccess";
import { OrdersRepository } from "./ordersRepository";
import type {
  DispatchProvider,
  ProviderQuote,
  ProviderResult,
} from "./dispatchProviders";
import { DISABLED_LIVE_PROVIDERS, cargoCourierVehicleType, kennedyFastPreparation, providerShipment, visibleDispatchStatus } from "./dispatchProviders";
import { CargoLocationCache, type CargoCustody, type CargoLocationView } from "./cargoLocation";
import { mergeCourierTimes } from "./adminShipmentTimes";
import { cargoTrackingLink } from "./cargoTrackingLink";
import { allowsCargoPrepaidDelivery, cargoHandshakeCode, isKennedyTrialTransfer } from "./cargoPayment";
import { DispatchError } from "./dispatchError";
export { DispatchError } from "./dispatchError";
const fail = (code: string, message: string, status = 409): never => {
  throw new DispatchError(status, code, message);
};
const hash = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const secret = () => crypto.randomBytes(32).toString("base64url");
const passwordHash = (password: string, salt: string) =>
  crypto.scryptSync(password, salt, 64).toString("hex");
const equal = (a: string, b: string) =>
  a.length === b.length &&
  crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const bookingDriver = ({ id, name, firstName, vehicleType }: NonNullable<ProviderResult["driver"]>) =>
  ({ id, name, ...(firstName && { firstName }), ...(vehicleType && { vehicleType }) });
const terminal = (s: string) => ["ENTREGADO", "CANCELADO"].includes(s);
const isTurbo = (order: Order) => order.deliveryMode === 'TURBO' || order.deliveryMode === 'TURBO_DIVIDIDO';
const actor = (id: string): OrderActor => ({ role: "CONDUCTOR", id });
function distance(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
) {
  const rad = Math.PI / 180,
    dlat = (b.lat - a.lat) * rad,
    dlng = (b.lng - a.lng) * rad;
  return (
    6371000 *
    2 *
    Math.asin(
      Math.sqrt(
        Math.sin(dlat / 2) ** 2 +
          Math.cos(a.lat * rad) *
            Math.cos(b.lat * rad) *
            Math.sin(dlng / 2) ** 2,
      ),
    )
  );
}
export interface DispatchDependencies {
  repo: OrdersRepository;
  stores: () => Store[];
  products: () => Product[];
  transport: () => TransportConfig;
  now?: () => number;
  sessionEnv?: NodeJS.ProcessEnv;
  providers?: DispatchProvider[];
  externalBudgetCOP?: number;
  ownFleetOnly?: boolean;
  cargoOnly?: boolean;
  allowLiveProviderBooking?: (order: Order) => boolean;
  cargoPushTracking?: boolean;
  simulation?: boolean;
  holdDispatch?: (order: Order) => boolean;
  simulationVehicle?: (order: Order) => TransportVehicle | undefined;
  isSimulationDriver?: (driverId: string) => boolean;
  routeEstimate?: (
    driver: DriverProfile,
    store: Store,
  ) => Promise<PickupEstimate | null>;
}
export class DispatchService {
  private inFlight = new Set<string>();
  private externalCancellations = new Set<string>();
  private providerPolls = new Set<string>();
  private nextProviderPoll = new Map<string, {nextAt: number; delayMs: number}>();
  private readonly cargoLocations = new CargoLocationCache();
  private async bounded<T>(promise: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(
            () => reject(Error("provider timeout")),
            this.state.config.providerTimeoutSeconds * 1000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer!);
    }
  }
  readonly guestAccess: GuestOrderAccess;
  private readonly cookieSessionScope?: string;

  constructor(private deps: DispatchDependencies) {
    const env = deps.sessionEnv ?? process.env;
    this.guestAccess = new GuestOrderAccess(deps.repo, () => this.now(), env);
    if (firstPartySessionsEnabled(env)) this.cookieSessionScope = sessionCookieName('driver', env);
  }

  /** Called under the fulfillment writer lock, before accepting requests. Custody lives on the account/run. */
  invalidateLegacyDriverSessions() {
    if (!this.cookieSessionScope || !Object.values(this.state.sessions).some(session => session.scope !== this.cookieSessionScope)) return;
    this.repo.transaction(() => {
      for (const [digest, session] of Object.entries(this.state.sessions)) {
        if (session.scope !== this.cookieSessionScope) delete this.state.sessions[digest];
      }
    });
  }

  private sessionKey(token: string) {
    return hash(this.cookieSessionScope ? this.cookieSessionScope + ':' + token : token);
  }
  private get repo() {
    return this.deps.repo;
  }
  private get state() {
    return this.repo.dispatchState;
  }
  private now = () => this.deps.now?.() ?? Date.now();
  private event(
    type: string,
    actorId: string,
    dispatchId?: string,
    detail?: string,
  ) {
    this.state.events.push({
      id: crypto.randomUUID(),
      at: this.now(),
      type,
      actorId,
      dispatchId,
      detail,
    });
  }
  private run(id: string) {
    const r = this.state.runs[id];
    if (!r) fail("NOT_FOUND", "Despacho no encontrado", 404);
    return r;
  }
  private target(r: DispatchRun, order = this.repo.getOrderById(r.orderId)): {
    order: Order;
    shipment: Order | ChildShipment;
  } {
    const shipment = r.shipmentId
      ? order?.childShipments?.find((s) => s.shipmentId === r.shipmentId)
      : order;
    if (!order || !shipment) fail("NOT_FOUND", "Despacho no encontrado", 404);
    return { order: order!, shipment: shipment! };
  }
  private account(id: string) {
    const a = this.state.accounts[id];
    if (!a?.enabled) fail("UNAUTHORIZED", "Sesión de conductor inválida", 401);
    return a;
  }
  private assertOwned(r: DispatchRun, id: string) {
    this.account(id);
    if (r.driverId !== id)
      fail("FORBIDDEN", "No tienes acceso a este despacho", 403);
  }
  private checkResult(r: { success: boolean; error?: string; code?: number }) {
    if (!r.success)
      fail(
        "INVALID_TRANSITION",
        r.error || "Transición rechazada",
        r.code || 409,
      );
  }
  private releaseDriver(r: DispatchRun) {
    if (r.driverId) {
      const a = this.state.accounts[r.driverId],
        d = this.repo.getDriverById(r.driverId);
      if (a?.activeDispatchId === r.id) {
        a.activeDispatchId = undefined;
        a.status = "OFF_DUTY";
      }
      if (d?.activeAssignmentId === r.id) {
        d.activeAssignmentId = undefined;
        d.activeOrderId = undefined;
        d.currentStatus = "FUERA_DE_TURNO";
        d.isOnline = false;
      }
    }
  }
  private unreserveOffer(o: DispatchOffer) {
    const a = this.state.accounts[o.driverId],
      d = this.repo.getDriverById(o.driverId);
    if (a?.activeDispatchId === o.dispatchId) {
      a.activeDispatchId = undefined;
      a.status = "AVAILABLE";
      if (d) {
        d.currentStatus = "DISPONIBLE";
        d.activeAssignmentId = undefined;
        d.activeOrderId = undefined;
      }
    }
  }
  /** Called in the same transaction as confirmed order creation. Never called during quote/cart edits. */
  registerOrder(order: Order, legacy = false) {
    if (Object.values(this.state.runs).some((r) => r.orderId === order.id))
      return;
    if (terminal(order.fulfillmentStatus)) return;
    order.purchaseCode ||= `BP-${String(++this.state.counter).padStart(6, "0")}`;
    if (!legacy) order.orderNumber = order.purchaseCode;
    if (!this.guestAccess.enabled && !order.customerAccountId) {
      if (!this.state.guestSecret) this.state.guestSecret = secret();
      this.state.guestHashes[order.id] = hash(this.guestToken(order));
    }
    if(order.deliveryReview?.status==='PENDING') {
      if(!this.state.events.some(e=>e.type==='DELIVERY_REVIEW_REQUESTED'&&e.detail===order.id)) this.event('DELIVERY_REVIEW_REQUESTED','CLIENTE',undefined,order.id);
      return; // Receipt/private tracking only. No run, offer, vehicle, PIN disclosure or collection.
    }
    const shipments = order.childShipments?.length
      ? order.childShipments
      : [order];
    // The confirmed checkout is the authority for amounts. Never charge total to every driver.
    const remaining =
      order.payment.method === "CASH_ON_DELIVERY"
        ? (order.payment.cashToCollect ?? order.totals.total)
        : 0;
    if (
      !Number.isSafeInteger(remaining) ||
      remaining < 0 ||
      remaining > order.totals.total
    )
      fail("CASH_INVALID", "Saldo contraentrega inválido");
    const amounts = remaining && !legacy ? allocateCashCOP(remaining,
      shipments.map(s=>"subtotal" in s ? s.subtotal : order.totals.subtotal)) : [];
    shipments.forEach((s, i) => {
      const id = s.assignmentId!;
      if (!id)
        fail(
          "ASSIGNMENT_ID_REQUIRED",
          "Falta identificador estable del despacho",
        );
      const code = `${order.purchaseCode}-E${String(i + 1).padStart(2, "0")}`;
      s.dispatchCode = code;
      const cash = amounts[i] ?? 0;
      // Quoted capacity is not an accepted driver assignment. Historical active drivers need explicit reconciliation.
      const legacyAssigned =
        legacy &&
        !!s.driver &&
        ["REPARTIDOR_ASIGNADO", "EN_CAMINO", "CON_INCIDENCIA"].includes(
          s.fulfillmentStatus,
        );
      if (!legacyAssigned) s.driver = undefined;
      this.state.runs[id] = {
        id,
        orderId: order.id,
        shipmentId: "shipmentId" in s ? s.shipmentId : undefined,
        code,
        status: terminal(s.fulfillmentStatus)
          ? s.fulfillmentStatus === "ENTREGADO"
            ? "DELIVERED"
            : "CANCELLED"
          : legacy
            ? "INCIDENT"
            : "PENDING",
        createdAt: this.now(),
        attempted: [],
        cashDue: legacy ? 0 : cash,
        cashCollected: 0,
        pinFailures: 0,
        reason: legacy
          ? "LEGACY_ASSIGNMENT_REQUIRES_RECONCILIATION"
          : undefined,
      };
      this.event("DISPATCH_CREATED", "SYSTEM", id);
    });
  }
  createOrder(order: Order, products: Product[], warehouse?: Store, guestSession?: string) {
    return this.repo.transaction(() => {
      const result = this.repo.createOrder(order, products, warehouse);
      if (result.success) {
        const saved = result.order!;
        const replay = saved.id !== order.id || (guestSession && this.state.guestAccess?.grants[saved.id]?.length);
        if (guestSession && replay && !this.guestAccess.allows(saved.id, guestSession))
          throw new DispatchError(409, 'CHECKOUT_REVIEW_REQUIRED', 'Recupera el seguimiento privado de la compra.');
        if (result.created) this.repo.startReservedPreparation(saved, this.now());
        this.registerOrder(saved);
        if (guestSession && !replay) this.guestAccess.grant(saved, guestSession, 'checkout');
      }
      return result;
    });
  }
  confirmPendingOrder(id:string,candidate:Order,actorId:string,customerAgreementReference:string,actorDetails:{role:'ADMINISTRADOR'|'BODEGA';name?:string}={role:'ADMINISTRADOR'}):{success:boolean;order?:Order;error?:string} {
    return this.repo.transaction(()=>{
      const order=this.repo.getOrderById(id);
      if(!order || order.fulfillmentStatus!=='PENDIENTE_CONFIRMACION' || order.deliveryReview?.status!=='PENDING') fail('REVIEW_NOT_PENDING','Esta solicitud ya no está pendiente.',409);
      const review=order!.deliveryReview!;
      const identity={id:order!.id,orderNumber:order!.orderNumber,purchaseCode:order!.purchaseCode,createdAt:order!.createdAt,creationRequestId:order!.creationRequestId,creationRequestFingerprint:order!.creationRequestFingerprint,checkoutAttemptVerifier:order!.checkoutAttemptVerifier,customerAccountId:order!.customerAccountId,secretDeliveryCode:order!.secretDeliveryCode,assignmentId:order!.assignmentId,tripId:order!.tripId,warehouseAssignment:order!.warehouseAssignment,statusHistory:order!.statusHistory};
      if(candidate.storeId!==order!.storeId) fail('WAREHOUSE_CHANGED','La revisión debe conservar la sede asignada.',409);
      if(JSON.stringify(candidate.items.map(i=>[i.productId,i.quantity,i.price]))!==JSON.stringify(order!.items.map(i=>[i.productId,i.quantity,i.price]))) fail('ITEMS_CHANGED','Los productos o precios cambiaron; solicita una nueva confirmación del cliente.',409);
      order!.deliveryReview={...review,status:'CONFIRMED',confirmedAt:new Date(this.now()).toISOString(),confirmedBy:actorId,customerAgreementReference,confirmationToken:candidate.transportConfirmation};
      const result=this.repo.transitionStatus(id,'CONFIRMADO',{...actorDetails,id:actorId},{reason:'Entrega verificada y aceptada por el cliente',notes:customerAgreementReference});
      this.checkResult(result);
      Object.assign(order!,candidate,identity,{fulfillmentStatus:'CONFIRMADO',payment:{...candidate.payment,status:'PENDIENTE',transactionId:undefined},deliveryReview:{...review,status:'CONFIRMED',confirmedAt:new Date(this.now()).toISOString(),confirmedBy:actorId,customerAgreementReference,confirmationToken:candidate.transportConfirmation}});
      if(order!.childShipments) order!.childShipments.forEach((s,i)=>{s.assignmentId=`${order!.assignmentId}-${i+1}`;s.tripId=`${order!.tripId}-${i+1}`;s.statusHistory=[]});
      this.repo.startReservedPreparation(order!, this.now());
      this.registerOrder(order!);
      this.event('DELIVERY_REVIEW_CONFIRMED',actorId,undefined,id);
      return {success:true,order:order!};
    });
  }
  guestToken(order: Order) {
    return crypto
      .createHmac("sha256", this.state.guestSecret)
      .update(`guest:${order.id}:${order.creationRequestId || ""}`)
      .digest("base64url");
  }
  authorizeGuest(orderId: string, token?: string) {
    const o = this.repo.getOrderById(orderId);
    return (
      !this.guestAccess.enabled && !!o && !o.customerAccountId &&
      !!token &&
      !!this.state.guestHashes[o.id] &&
      equal(hash(token), this.state.guestHashes[o.id])
    );
  }
  provision(
    input: {
      driver: DriverProfile;
      email: string;
      password: string;
      storeIds: string[];
    },
    adminId: string,
  ) {
    return this.repo.transaction(() => {
      const { driver, email, password, storeIds } = input;
      if (
        !driver?.id ||
        !/^[\w-]{1,100}$/.test(driver.id) ||
        !driver.name?.trim() ||
        !email?.includes("@") ||
        !password ||
        password.length < 12 ||
        password.length > 200 ||
        !Array.isArray(storeIds) ||
        !storeIds.length ||
        storeIds.some(
          (id) => !this.deps.stores().some((s) => s.id === id && s.isActive),
        )
      )
        fail(
          "INVALID_PROFILE",
          "Completa conductor, correo, contraseña de 12 caracteres y sedes autorizadas",
          400,
        );
      if (
        this.state.accounts[driver.id] ||
        Object.values(this.state.accounts).some(
          (a) => a.email === email.toLowerCase().trim(),
        )
      )
        fail("DUPLICATE_ACCOUNT", "El conductor o usuario ya está registrado");
      if (!this.repo.getDriverById(driver.id))
        this.repo.addDriver({
          ...driver,
          isOnline: false,
          currentStatus: "FUERA_DE_TURNO",
          activeOrderId: undefined,
          activeAssignmentId: undefined,
          currentLocation: {
            lat: 0,
            lng: 0,
            updatedAt: new Date(0).toISOString(),
          },
          cashBalance: 0,
        });
      const salt = crypto.randomBytes(16).toString("hex");
      this.state.accounts[driver.id] = {
        driverId: driver.id,
        userId: crypto.randomUUID(),
        email: email.toLowerCase().trim(),
        salt,
        passwordHash: passwordHash(password, salt),
        enabled: true,
        storeIds,
        status: "OFF_DUTY",
      };
      this.event("DRIVER_PROVISIONED", adminId, undefined, driver.id);
      return this.profile(driver.id);
    });
  }
  updateAccount(
    id: string,
    input: { enabled: boolean; storeIds: string[] },
    adminId: string,
  ) {
    return this.repo.transaction(() => {
      const a = this.state.accounts[id];
      if (!a) fail("NOT_FOUND", "Conductor no registrado", 404);
      if (a.activeDispatchId)
        fail(
          "ACTIVE_ASSIGNMENT",
          "Libera o transfiere la custodia antes de modificar al conductor",
        );
      if (
        typeof input.enabled !== "boolean" ||
        !Array.isArray(input.storeIds) ||
        !input.storeIds.length ||
        input.storeIds.some(
          (id) => !this.deps.stores().some((s) => s.id === id),
        )
      )
        fail("INVALID_PROFILE", "Sedes o estado inválidos", 400);
      a.enabled = input.enabled;
      a.storeIds = input.storeIds;
      a.status = "OFF_DUTY";
      const d = this.repo.getDriverById(id)!;
      d.isOnline = false;
      d.currentStatus = "FUERA_DE_TURNO";
      for (const [key, s] of Object.entries(this.state.sessions))
        if (s.driverId === id) delete this.state.sessions[key];
      this.event("DRIVER_UPDATED", adminId, undefined, id);
      return this.profile(id, true);
    });
  }
  /** The authenticated review launcher owns these two disposable identities, never live driver accounts. */
  rotateReviewDriver(id: string, email: string, exposedPassword: string, reviewKey: string | undefined) {
    if (!this.deps.simulation || !this.cookieSessionScope) throw Error("Se requiere una simulación aislada R5.");
    if (!isReviewDriver(id, email)) return false;
    const account = this.state.accounts[id];
    if (!account || account.email !== email.trim().toLowerCase() ||
        !equal(passwordHash(exposedPassword, account.salt), account.passwordHash)) return false;
    const replacement = demoDriverPassword(reviewKey, id, email);
    this.repo.transaction(() => {
      const salt = crypto.randomBytes(16).toString("hex");
      account.salt = salt;
      account.passwordHash = passwordHash(replacement, salt);
      for (const [digest, session] of Object.entries(this.state.sessions)) {
        if (session.driverId === id) delete this.state.sessions[digest];
      }
      this.event("DRIVER_REVIEW_CREDENTIAL_ROTATED", "simulation-setup", undefined, id);
    });
    return true;
  }

  login(email: string, password: string, previous?: string) {
    return this.repo.transaction(() => {
      const key = String(email || "")
          .trim()
          .toLowerCase(),
        f = this.state.loginFailures[key];
      if (f && f.count >= 5 && f.until > this.now())
        return {
          error: "Demasiados intentos. Intenta más tarde.",
          status: 429,
        };
      const a = Object.values(this.state.accounts).find(
        (a) => a.email === key && a.enabled,
      );
      const computed = passwordHash(
        String(password || "").slice(0, 200),
        a?.salt || "invalid-account-salt",
      );
      if (!a || !equal(computed, a.passwordHash)) {
        this.state.loginFailures[key] = {
          count: f && f.until > this.now() ? f.count + 1 : 1,
          until: this.now() + 15 * 60_000,
        };
        return { error: "Credenciales inválidas", status: 401 };
      }
      delete this.state.loginFailures[key];
      const token = secret();
      const configuredMs = this.state.config.driverSessionHours * 3_600_000;
      const lifetime = this.cookieSessionScope ? Math.min(configuredMs, driverLifetimeMs) : configuredMs;
      for (const [key, session] of Object.entries(this.state.sessions)) {
        if (session.expiresAt <= this.now()) delete this.state.sessions[key];
      }
      if (this.cookieSessionScope && previous) delete this.state.sessions[this.sessionKey(previous)];
      this.state.sessions[this.sessionKey(token)] = {
        driverId: a.driverId, expiresAt: this.now() + lifetime,
        ...(this.cookieSessionScope && { scope: this.cookieSessionScope }),
      };
      return { token, profile: this.profile(a.driverId) };
    });
  }
  authenticate(token?: string) {
    const s = token ? this.state.sessions[this.sessionKey(token)] : null;
    return s && s.scope === this.cookieSessionScope &&
      s.expiresAt > this.now() &&
      this.state.accounts[s.driverId]?.enabled
      ? s.driverId
      : null;
  }
  logout(token: string) {
    this.repo.transaction(() => {
      delete this.state.sessions[this.sessionKey(token)];
    });
  }
  profile(id: string, allowDisabled = false) {
    const a = allowDisabled ? this.state.accounts[id] : this.account(id),
      d = this.repo.getDriverById(id)!;
    const age = Math.max(
      0,
      (this.now() - Date.parse(d.currentLocation.updatedAt)) / 1000,
    );
    const vehicle = this.deps.transport().vehicles.find(v => v.driverId === id);
    return {
      userId: a.userId,
      driverId: id,
      name: d.name,
      email: a.email,
      enabled: a.enabled,
      status: a.status,
      storeIds: a.storeIds,
      activeDispatchId: a.activeDispatchId,
      vehicle: vehicle && {
        driverId: vehicle.driverId, storeIds: vehicle.storeIds, enabled: vehicle.enabled, modes: vehicle.modes,
        maxLoadGrams: vehicle.maxLoadGrams, cargoDimensionsCm: vehicle.cargoDimensionsCm,
        maxVolumeCm3: vehicle.maxVolumeCm3, packagingGrams: vehicle.packagingGrams, scheduledSlots: vehicle.scheduledSlots,
      },
      location: Date.parse(d.currentLocation.updatedAt)>0 ? {
        lat: d.currentLocation.lat, lng: d.currentLocation.lng, heading: d.currentLocation.heading,
        speed: d.currentLocation.speed, updatedAt: d.currentLocation.updatedAt,
        ageSeconds: age,
        stale: age > this.state.config.locationMaxAgeSeconds,
      } : undefined,
      heartbeatStale:
        !a.heartbeatAt ||
        this.now() - a.heartbeatAt >
          this.state.config.heartbeatMaxAgeSeconds * 1000,
    };
  }
  shift(id: string, action: string) {
    return this.repo.transaction(() => {
      const a = this.account(id),
        d = this.repo.getDriverById(id)!;
      if (!["START", "END"].includes(action))
        fail("INVALID_ACTION", "Turno inválido", 400);
      if (a.activeDispatchId)
        fail(
          "ACTIVE_ASSIGNMENT",
          "Finaliza o libera tu despacho antes de cambiar el turno",
        );
      a.status = action === "START" ? "AVAILABLE" : "OFF_DUTY";
      a.heartbeatAt = this.now();
      d.isOnline = action === "START";
      d.currentStatus = d.isOnline ? "DISPONIBLE" : "FUERA_DE_TURNO";
      this.event("SHIFT_" + action, id);
      return this.profile(id);
    });
  }
  heartbeat(id: string) {
    return this.repo.transaction(() => {
      const a = this.account(id);
      if (a.status === "OFF_DUTY")
        fail("OFF_DUTY", "Inicia turno antes de informar disponibilidad");
      a.heartbeatAt = this.now();
      return this.profile(id);
    });
  }
  location(
    id: string,
    p: {
      latitude: number;
      longitude: number;
      accuracy: number;
      timestamp: number;
    },
  ) {
    return this.repo.transaction(() => {
      const a = this.account(id),
        d = this.repo.getDriverById(id)!;
      if (a.status === "OFF_DUTY")
        fail("OFF_DUTY", "No se registra ubicación fuera de turno");
      if (
        !p ||
        ![p.latitude, p.longitude, p.accuracy, p.timestamp].every(
          Number.isFinite,
        ) ||
        Math.abs(p.latitude) > 90 ||
        Math.abs(p.longitude) > 180 ||
        p.accuracy < 0 ||
        p.timestamp > this.now() + 10000 ||
        p.timestamp < this.now() - 86400_000 ||
        p.timestamp < Date.parse(d.currentLocation.updatedAt)
      )
        fail(
          "INVALID_LOCATION",
          "Ubicación inválida o anterior al último dato",
          400,
        );
      d.currentLocation = {
        lat: p.latitude,
        lng: p.longitude,
        updatedAt: new Date(p.timestamp).toISOString(),
      };
      a.accuracy = p.accuracy;
      a.heartbeatAt = this.now();
      return this.profile(id);
    });
  }
  updateConfig(config: DispatchConfig, adminId: string) {
    return this.repo.transaction(() => {
      const keys = Object.keys(this.state.config);
      if (
        !config ||
        keys.some(
          (k) =>
            !Number.isSafeInteger((config as any)[k]) ||
            (config as any)[k] < 1 ||
            (config as any)[k] > 86400,
        ) ||
        config.offerSeconds > config.searchSeconds ||
        config.pinAttempts > 10 ||
        config.driverSessionHours > 48
      )
        fail("INVALID_CONFIG", "Parámetros operativos inválidos", 400);
      this.state.config = Object.fromEntries(
        keys.map((k) => [k, (config as any)[k]]),
      ) as any;
      this.event("CONFIG_CHANGED", adminId);
      return this.state.config;
    });
  }
  private fit(r: DispatchRun, v: TransportVehicle, cargo = false) {
    const { order, shipment } = this.target(r),
      mode = order.deliveryMode === "PROGRAMADO" ? "PROGRAMADO" : "TURBO";
    if (
      !v.enabled ||
      !v.storeIds.includes(order.storeId) ||
      !v.modes.includes(mode)
    )
      return null;
    const slot = order.scheduledWindow
      ? `${order.scheduledWindow.date}|${order.scheduledWindow.slotId}`
      : undefined;
    const fake = {
      id: v.driverId,
      isOnline: true,
      currentStatus: "DISPONIBLE",
    } as DriverProfile;
    const catalog = this.deps.products();
    const parcel = order.kennedyCheckoutParcel;
    const products = parcel && order.items.length === 1
      ? catalog.map(product => product.id === order.items[0].productId ? { ...product, transport: parcel } : product)
      : catalog;
    const plan = planTransport(
      shipment.items,
      products,
      order.storeId,
      mode,
      {
        config: {
          ...this.deps.transport(),
          maxDispatches: 1,
          vehicles: [{ ...v, externalOffer: undefined }],
          externalProviders: [],
        },
        drivers: [fake],
        orders: [],
        cargoVehicles: cargo ? [v] : undefined,
      },
      slot,
    );
    return plan.feasible && plan.shipments.length === 1
      ? plan.shipments[0]
      : null;
  }
  private prescriptionPending(order: Order, shipment: Order | ChildShipment) {
    return shipment.items.some((item) => item.requiresPrescription) &&
      order.prescriptionReview?.status !== "APROBADA";
  }
  private holdForPrescription(run: DispatchRun, order: Order, shipment: Order | ChildShipment) {
    if (!this.prescriptionPending(order, shipment)) return false;
    if (run.reason !== "PRESCRIPTION_REVIEW_REQUIRED") {
      this.repo.transaction(() => {
        run.status = "PENDING";
        run.searchStartedAt = undefined;
        run.reason = "PRESCRIPTION_REVIEW_REQUIRED";
        this.event("PRESCRIPTION_REVIEW_REQUIRED", "SYSTEM", run.id);
      });
    }
    return true;
  }
  private dispatchVehicle(order: Order, id: string) {
    const scopedVehicle = this.deps.simulation ? this.deps.simulationVehicle?.(order) : undefined;
    if (scopedVehicle) return scopedVehicle.driverId === id ? scopedVehicle : undefined;
    if (this.deps.simulation && this.deps.isSimulationDriver?.(id)) return undefined;
    return this.deps.transport().vehicles.find(vehicle => vehicle.driverId === id);
  }
  private eligible(r: DispatchRun, id: string, allowOffer = false) {
    const a = this.state.accounts[id],
      d = this.repo.getDriverById(id),
      { order } = this.target(r),
      v = this.dispatchVehicle(order, id),
      now = this.now(),
      c = this.state.config;
    if (
      (this.deps.simulation && this.deps.holdDispatch?.(order)) ||
      !a?.enabled ||
      !d ||
      !v ||
      !(
        a.status === "AVAILABLE" ||
        (allowOffer &&
          a.status === "OFFER_PENDING" &&
          a.activeDispatchId === r.id)
      ) ||
      !a.storeIds.includes(order.storeId) ||
      (a.activeDispatchId && a.activeDispatchId !== r.id) ||
      !a.heartbeatAt ||
      now - a.heartbeatAt > c.heartbeatMaxAgeSeconds * 1000 ||
      !Number.isFinite(Date.parse(d.currentLocation.updatedAt)) ||
      now - Date.parse(d.currentLocation.updatedAt) >
        c.locationMaxAgeSeconds * 1000 ||
      Date.parse(d.currentLocation.updatedAt) > now + 10000 ||
      a.accuracy === undefined ||
      a.accuracy > c.locationAccuracyMeters
    )
      return null;
    if (
      this.repo
        .getAllOrders()
        .some((o) =>
          (o.childShipments?.length ? o.childShipments : [o]).some(
            (s) =>
              s.assignmentId !== r.id &&
              s.driver?.id === id &&
              (!terminal(s.fulfillmentStatus) || s.physicalReturnPending),
          ),
        )
    )
      return null;
    return this.fit(r, v) ? { driver: d, vehicle: v } : null;
  }
  private dispatchWindowEnd(order: Order) {
    // Before pickup, a reserved Turbo has no absolute delivery deadline.
    if (isTurbo(order)) return Infinity;
    return order.scheduledWindow
      ? Date.parse(`${order.scheduledWindow.date}T${order.scheduledWindow.endTime}:00-05:00`)
      : Date.parse(order.originalPromiseWindow.end);
  }
  private ownTripFits(order: Order, pickupSeconds: number) {
    if (isTurbo(order)) {
      const trip = order.deliveryQuoteSnapshot?.afterPickupSeconds;
      // Older purchases do not separate the drive to the customer from the handoff at the store.
      return trip === undefined || (Number.isFinite(trip) && trip >= 0 && trip <= TURBO_PICKUP_MINUTES * 60);
    }
    return this.now() + (pickupSeconds + Math.max(0, order.estimatedDeliveryMinutes * 60)) * 1000 <= this.dispatchWindowEnd(order);
  }
  private providerEnabled(provider: DispatchProvider | undefined, simulation: boolean) {
    return provider && provider.simulation === simulation && simulation === !!this.deps.simulation &&
      (simulation || provider.id === 'rappi-cargo') ? provider : undefined;
  }
  private externalFitsWindow(order: Order, quote: ProviderQuote) {
    if (!quote.simulation) {
      return Number.isFinite(quote.deliveryEtaSeconds) && quote.deliveryEtaSeconds! > 0 &&
        (isTurbo(order) ? quote.deliveryEtaSeconds! <= TURBO_PICKUP_MINUTES * 60
          : this.now() + quote.deliveryEtaSeconds! * 1000 <= this.dispatchWindowEnd(order));
    }
    return quote.estimate.kind === 'ROUTE' && Number.isFinite(quote.estimate.seconds) &&
      quote.estimate.seconds! >= 0 && this.ownTripFits(order, quote.estimate.seconds!);
  }
  // A carrier booking and physical preparation are independent. Never infer readiness from a booking.
  private preparingTurbo(order: Order, shipment: Order | ChildShipment) {
    if (order.commercialAutoCargo === true) {
      return !this.deps.simulation && this.deps.cargoOnly && order === shipment && !order.kennedyCheckoutInvite &&
        !order.kennedyAutoCargo && !order.cargoTrialState && !order.kennedyShippingTrial && !order.cargoPackageCheck &&
        order.deliveryMode === 'TURBO' && !order.isSplitOrder && !order.childShipments?.length &&
        order.automaticPreparation === true && order.fulfillmentStatus === 'EN_ALISTAMIENTO' &&
        order.payment.method === 'CASH_ON_DELIVERY' && order.items.length > 0 && !order.items.some(i=>i.requiresPrescription);
    }
    return !this.deps.simulation && order === shipment && order.kennedyAutoCargo === true &&
      !!order.kennedyCheckoutInvite && (order.storeId === 'HUB_KENNEDY' || isKennedyTrialTransfer(order)) && order.deliveryMode === 'TURBO' &&
      !order.isSplitOrder && !order.childShipments?.length && order.automaticPreparation === true &&
      order.fulfillmentStatus === 'EN_ALISTAMIENTO' &&
      (order.payment.method === 'CASH_ON_DELIVERY' || isKennedyTrialTransfer(order)) &&
      order.items.length === 1 && order.items[0].quantity === 1 && !order.items[0].requiresPrescription;
  }

  // A restart without the invitation must not turn a ready trial into a public booking.
  private transferTrialBlocked(order: Order) {
    return (order.payment.method === 'KENNEDY_TRIAL_TRANSFER' || order.kennedyShippingTrial?.assumedTransfer === true) &&
      (this.deps.simulation || !isKennedyTrialTransfer(order) || !this.deps.allowLiveProviderBooking?.(order));
  }

  // This flag is written only by the server at checkout. An invitation alone must
  // never opt an existing purchase, a scheduled shipment or a split into the trial.
  private cargoTrial(run: DispatchRun, order = this.repo.getOrderById(run.orderId)) {
    if (!this.deps.simulation && order?.cargoTrialState && order.kennedyAutoCargo === true &&
        order.kennedyCheckoutInvite && order.storeId === "HUB_KENNEDY" && order.deliveryMode === "TURBO" &&
        !order.isSplitOrder && !order.childShipments?.length && !run.shipmentId &&
        order.id === run.orderId && order.assignmentId === run.id && order.payment.method === "CASH_ON_DELIVERY" &&
        order.items.length === 1 && order.items[0].quantity === 1 && !order.items[0].requiresPrescription) return order;
  }

  // Only the authenticated trial receipt needs the number shown in Cargo's history.
  trialCargoNumber(order: Order) {
    const run = order.cargoTrialState && order.assignmentId ? this.state.runs[order.assignmentId] : undefined;
    if (!run || !this.cargoTrial(run, order)) return;
    const e = run.external;
    if (e && !e.simulation && e.providerId === 'rappi-cargo' && e.reference === run.id && e.key === run.id &&
        e.cargoOrderId && /^[1-9]\d{0,30}$/.test(e.cargoOrderId)) return e.cargoOrderId;
  }

  private trialBeforePickup(run: DispatchRun, order: Order) {
    return !run.driverId && !run.transfer && run.pickedUpAt === undefined && !order.timestamps.pickedUpAt &&
      !run.external?.providerStage && !run.external?.pickupEvidence && !run.external?.trialCustodyReported && !order.driver &&
      run.cashCollected === 0 && !run.external?.collected && !order.payment.cashSettled &&
      order.payment.status === "PENDIENTE" &&
      ["EN_ALISTAMIENTO", "LISTO_PARA_DESPACHO", "REPARTIDOR_ASIGNADO"].includes(order.fulfillmentStatus);
  }

  private cancelledPrivateBooking(run: DispatchRun, order = this.repo.getOrderById(run.orderId)) {
    const e = run.external;
    return !this.deps.simulation && e?.simulation === false && e.providerId === 'rappi-cargo' &&
      e.status === 'CANCELLED' && !run.shipmentId && !!order && order.id === run.orderId &&
      order.assignmentId === run.id && kennedyFastPreparation(order, order);
  }

  private cancellationCandidate(run: DispatchRun) {
    const e = run.external;
    const order = this.repo.getOrderById(run.orderId);
    if (!order || order.deliveryReview?.status === 'PENDING' || !e || !this.cancelledPrivateBooking(run, order) ||
        !this.deps.allowLiveProviderBooking?.(order) ||
        e.key !== run.id || e.reference !== run.id || !e.cargoOrderId || e.cancellationPending ||
        e.cargoReady?.state === 'CONFLICT' || e.cargoCourierConflict || e.cashCollectionReference || e.bankReceipt ||
        e.cargoDeliveredAt || e.cargoDeliveryMatched || e.cargoArrivalReportedAt || e.returnReference ||
        run.offerId || run.releaseRequested || run.deliveredAt || order.timestamps.deliveredAt ||
        order.payment.transactionId || (order.payment.method !== 'CASH_ON_DELIVERY' && !isKennedyTrialTransfer(order)) ||
        run.cashDue !== order.payment.cashToCollect || !this.trialBeforePickup(run, order) ||
        (!['PENDING', 'SEARCHING', 'SEARCH_EXHAUSTED'].includes(run.status) &&
          !(run.status === 'ASSIGNED' && run.providerId === e.providerId)) ||
        Object.values(this.state.runs).some(other => other !== run && other.orderId === order.id)) return;
    return order;
  }

  // Executed inside the repository transaction, including after a restart.
  // Re-read custody and payment evidence after any asynchronous status request.
  private closeUserCancellation(run: DispatchRun, result: ProviderResult, actorId: string) {
    const e = run.external;
    if (!e || !result.cargoUserCancelled || result.status !== 'CANCELLED' || result.reference !== run.id ||
        !result.cargoOrderId || result.cargoOrderId !== e.cargoOrderId || !result.rappiOrderId ||
        (e.cargoReady?.rappiOrderId && result.rappiOrderId !== e.cargoReady.rappiOrderId) ||
        result.stage || result.cargoPickedUpAt !== undefined || result.cargoUpdatedAt === undefined ||
        this.staleCargoResult(e, result)) return;
    const order = this.cancellationCandidate(run);
    if (!order) return;
    this.checkResult(this.repo.transitionStatus(order.id, 'CANCELADO', { role: 'SISTEMA', id: actorId }, {
      effectiveAt: result.cargoUpdatedAt, reason: 'Cancelación del usuario confirmada por Rappi Cargo antes de la recogida.',
    }));
    this.markCancelled(run, order);
    run.reason = 'EXTERNAL_CANCELLED';
    e.cargoUpdatedAt = result.cargoUpdatedAt;
    delete run.assignedAt;
    delete run.providerId;
    delete e.driver;
    delete e.cargoTrackingUrl;
    delete e.cargoHandshakeCode;
    this.event('CARGO_USER_CANCELLED', actorId, run.id);
    return true;
  }

  private reviewTrial(run: DispatchRun, order: Order, reason: string) {
    if (order.cargoTrialState === "REVIEW" || order.cargoTrialState === "CANCELLED") return;
    order.cargoTrialState = "REVIEW";
    this.event("CARGO_TRIAL_REVIEW", "SYSTEM", run.id, reason);
  }

  // Run inside the same transaction as the external result. Catalog reservations
  // are projected from fulfillmentStatus, including any physical return hold.
  private closeTrial(run: DispatchRun, order: Order, confirmed: boolean) {
    this.checkResult(this.repo.transitionStatus(order.id, "CANCELADO", { role: "SISTEMA", id: "CARGO_TRIAL" }, {
      reason: confirmed ? "Rappi Cargo confirmó la cancelación de la prueba privada."
        : "Prueba privada cerrada sin reservar un despacho en Rappi Cargo.",
    }));
    this.markCancelled(run, order);
    if (confirmed) order.cargoTrialState = "CANCELLED";
    else this.reviewTrial(run, order, "NO_BOOKING");
    run.reason = confirmed ? "CARGO_TRIAL_CANCELLED" : "CARGO_TRIAL_NOT_BOOKED";
    this.event(run.reason, "SYSTEM", run.id);
  }

  async search(id: string, adminId = "SYSTEM") {
    if (this.inFlight.has(id)) return;
    this.inFlight.add(id);
    try {
      const r = this.run(id),
        { order, shipment } = this.target(r);
      if (order.cargoTrialState && (adminId !== "SYSTEM" || !this.cargoTrial(r, order) ||
          order.cargoTrialState !== "PENDING" || r.external || !this.trialBeforePickup(r, order))) return;
      if (this.cancelledPrivateBooking(r, order)) return;
      if (this.deps.simulation && this.deps.holdDispatch?.(order)) return;
      const cargoOnly = this.deps.cargoOnly || !!order.kennedyCheckoutInvite;
      const cargoScheduled = cargoOnly && order.deliveryMode === "PROGRAMADO";
      const cargoWindow = cargoScheduled
        ? bookedDeliveryWindow(order, Date.parse(order.timestamps?.confirmedAt ?? order.createdAt))
        : null;
      if (cargoWindow && this.now() < cargoWindow.opensAt) return;
      if (
        !cargoScheduled && order.scheduledWindow &&
        this.now() + Math.max(0, order.estimatedDeliveryMinutes * 60) * 1000 <
          Date.parse(
            `${order.scheduledWindow.date}T${order.scheduledWindow.startTime}:00-05:00`,
          )
      )
        return;
      if (
        r.external &&
        ["REQUESTING", "UNKNOWN", "ACCEPTED", "ASSIGNED"].includes(
          r.external.status,
        )
      )
        return;
      if (
        !["PENDING", "SEARCHING"].includes(r.status) || this.transferTrialBlocked(order) ||
        (shipment.fulfillmentStatus !== "LISTO_PARA_DESPACHO" &&
          !(this.preparingTurbo(order, shipment) && this.deps.allowLiveProviderBooking?.(order)))
      )
        return;
      if (this.holdForPrescription(r, order, shipment)) return;
      const windowEnd = cargoScheduled ? cargoWindow?.closesAt ?? -Infinity : this.dispatchWindowEnd(order);
      if (
        this.now() >= windowEnd ||
        (r.searchStartedAt !== undefined &&
          this.now() - r.searchStartedAt >=
            this.state.config.searchSeconds * 1000)
      ) {
        this.repo.transaction(() => {
          r.status = "SEARCH_EXHAUSTED";
          r.reason = "NO_CAPACITY_WITHIN_SEARCH_WINDOW";
          this.event("SEARCH_EXHAUSTED", "SYSTEM", id);
        });
        return;
      }
      if (r.status !== "SEARCHING" || r.searchStartedAt == null) {
        this.repo.transaction(() => {
          r.status = "SEARCHING";
          r.searchStartedAt ??= this.now();
        });
      }
      const store = this.deps
        .stores()
        .find((s) => s.id === order.storeId && s.isActive);
      if (!store) {
        this.repo.transaction(() => {
          r.status = "SEARCH_EXHAUSTED";
          r.reason = "WAREHOUSE_INACTIVE";
        });
        return;
      }
      const candidates: {
        id: string;
        vehicle: TransportVehicle;
        estimate: PickupEstimate;
      }[] = [];
      for (const a of cargoOnly ? [] : Object.values(this.state.accounts)) {
        if (r.attempted.includes(a.driverId)) continue;
        const c = this.eligible(r, a.driverId);
        if (!c) continue;
        let route: PickupEstimate | null = null;
        try {
          route = this.deps.routeEstimate
            ? await this.bounded(this.deps.routeEstimate(c.driver, store))
            : null;
        } catch {}
        const valid =
          route?.kind === "ROUTE" &&
          Number.isFinite(route.seconds) &&
          route.seconds! >= 0 &&
          route.observedAt <= this.now() &&
          this.now() - route.observedAt <=
            this.state.config.routeMaxAgeSeconds * 1000;
        const estimate: PickupEstimate = valid
          ? route!
          : {
              kind: "GEOGRAPHIC",
              meters: Math.round(
                distance(c.driver.currentLocation, store.coordinates),
              ),
              source: "HAVERSINE_ESTIMATE_NOT_ETA",
              observedAt: this.now(),
            };
        if ((valid || isTurbo(order)) && !this.ownTripFits(order, valid ? estimate.seconds! : 0)) continue;
        candidates.push({ id: a.driverId, vehicle: c.vehicle, estimate });
      }
      // Only comparable route times are ordered as ETA. Geographic fallback makes no promise of minutes.
      const allRouted = candidates.every((c) => c.estimate.kind === "ROUTE");
      candidates.sort(
        (a, b) =>
          (allRouted
            ? a.estimate.seconds! - b.estimate.seconds!
            : distance(
                this.repo.getDriverById(a.id)!.currentLocation,
                store.coordinates,
              ) -
              distance(
                this.repo.getDriverById(b.id)!.currentLocation,
                store.coordinates,
              )) || a.id.localeCompare(b.id),
      );
      const quotes: { provider: DispatchProvider; quote: ProviderQuote }[] = [];
      for (const p of this.deps.providers || []) {
        if (
          !this.providerEnabled(p, p.simulation) ||
          (p.simulation && this.deps.simulationVehicle?.(order)) ||
          (!p.simulation && ((this.deps.allowLiveProviderBooking && !this.deps.allowLiveProviderBooking(order)) ||
            candidates.some(candidate => this.eligible(r, candidate.id)) ||
            (order.deliveryMode === "PROGRAMADO" && !cargoOnly) ||
            shipment.items.some(item => item.requiresPrescription) ||
            !this.externalCostAllowed(r, 0, p))) ||
          !p.capabilities.quote ||
          !p.capabilities.request ||
          !p.capabilities.status ||
          r.attempted.includes("provider:" + p.id) ||
          (r.cashDue > 0 && !p.capabilities.cashCollection)
        )
          continue;
        const context = p.simulation ? undefined : providerShipment(order, shipment);
        if (!p.simulation) {
          const vehicle = p.vehicleFor?.(order.storeId, order.deliveryMode || "TURBO", r.cashDue, context?.payment);
          if (!vehicle || !this.fit(r, vehicle, true)) continue;
        }
        try {
          const q = await this.bounded(
            p.quote({
              dispatchId: id,
              storeId: order.storeId,
              mode: order.deliveryMode || "TURBO",
              cashCOP: r.cashDue,
              ...(context && { shipment: context }),
            }),
          );
          if (
            q &&
            q.simulation === p.simulation &&
            q.providerId === p.id &&
            q.expiresAt > this.now() &&
            Number.isSafeInteger(q.costCOP) &&
            q.costCOP >= 0 &&
            q.estimate.observedAt <= this.now() &&
            this.now() - q.estimate.observedAt <=
              this.state.config.routeMaxAgeSeconds * 1000 &&
            this.externalFitsWindow(order, q) &&
            this.fit(r, q.vehicle, !p.simulation) &&
            (!r.cashDue || q.canCollectCash) &&
            this.externalCostAllowed(r, q.costCOP, p)
          )
            quotes.push({ provider: p, quote: q });
        } catch {}
      }
      quotes.sort(
        (a, b) =>
          (a.quote.deliveryEtaSeconds ?? a.quote.estimate.seconds ?? Infinity) -
            (b.quote.deliveryEtaSeconds ?? b.quote.estimate.seconds ?? Infinity) ||
          a.provider.id.localeCompare(b.provider.id),
      );
      if (r !== this.state.runs[id] || r.status !== "SEARCHING") return;
      if (this.holdForPrescription(r, order, shipment)) return;
      if (
        this.now() >= windowEnd ||
        this.now() - r.searchStartedAt! >=
          this.state.config.searchSeconds * 1000
      ) {
        this.repo.transaction(() => {
          r.status = "SEARCH_EXHAUSTED";
          r.reason = "SEARCH_WINDOW_ELAPSED";
          this.event("SEARCH_EXHAUSTED", "SYSTEM", id);
        });
        return;
      }
      const own = candidates.find((c) => this.eligible(r, c.id)),
        external = quotes[0];
      // When estimates are not comparable, prefer an eligible own driver, without claiming external proximity.
      const useExternal =
        external &&
        (!own ||
          (external.provider.simulation && own.estimate.kind === "ROUTE" &&
            external.quote.estimate.seconds! +
              this.state.config.routeTieSeconds <
              own.estimate.seconds!));
      if (useExternal) {
        await this.requestExternal(r, external.provider, external.quote);
        return;
      }
      if (own)
        this.repo.transaction(() => {
          if (r.status !== "SEARCHING" || !this.eligible(r, own.id)) return;
          const offer: DispatchOffer = {
            id: crypto.randomUUID(),
            dispatchId: id,
            driverId: own.id,
            createdAt: this.now(),
            expiresAt: this.now() + this.state.config.offerSeconds * 1000,
            status: "PENDING",
            estimate: own.estimate,
            vehicle: own.vehicle,
          };
          this.state.offers[offer.id] = offer;
          r.offerId = offer.id;
          r.status = "OFFER_PENDING";
          r.estimate = own.estimate;
          r.attempted.push(own.id);
          r.reason = allRouted
            ? "LOWEST_COMPARABLE_PICKUP_ETA"
            : "GEOGRAPHIC_PICKUP_ESTIMATE";
          const a = this.account(own.id);
          a.status = "OFFER_PENDING";
          a.activeDispatchId = id;
          const d = this.repo.getDriverById(own.id)!;
          d.currentStatus = "OFERTA_PENDIENTE";
          d.activeAssignmentId = id;
          this.event("OFFER_CREATED", adminId, id, offer.id);
        });
      else {
        const reason = cargoOnly ? "CARGO_CAPACITY_UNAVAILABLE" : "NO_ELIGIBLE_CAPACITY";
        if (r.reason === reason) return;
        this.repo.transaction(() => {
          r.reason = reason;
          this.event(reason, "SYSTEM", id);
        });
      }
    } finally {
      this.inFlight.delete(id);
      const run = this.state.runs[id];
      // No booking record means requestExternal has not contacted the carrier.
      // Never release a reservation after an ambiguous order-create.
      if (adminId === "SYSTEM" && run && !run.external &&
          (run.status === "SEARCH_EXHAUSTED" || run.reason === "CARGO_CAPACITY_UNAVAILABLE")) {
        const trial = this.cargoTrial(run);
        if (trial?.cargoTrialState === "PENDING" && this.trialBeforePickup(run, trial))
          this.repo.transaction(() => this.closeTrial(run, trial, false));
      }
    }
  }
  private externalCostAllowed(r: DispatchRun, cost: number, provider: DispatchProvider) {
    const { order } = this.target(r);
    const budget = provider.simulation ? order.totals.shipping : this.deps.externalBudgetCOP;
    if (!Number.isSafeInteger(budget) || budget! < 0) return false;
    const contracted = Object.values(this.state.runs)
      .filter(
        (x) =>
          x.orderId === order.id &&
          x.id !== r.id &&
          x.external &&
          !["CANCELLED", "REJECTED"].includes(x.external.status),
      )
      .reduce((sum, x) => sum + x.external!.costCOP, 0);
    return cost + contracted <= budget!;
  }
  private async requestExternal(
    r: DispatchRun,
    p: DispatchProvider,
    q: ProviderQuote,
  ) {
    let request = false;
    this.repo.transaction(() => {
      if (
        r !== this.state.runs[r.id] ||
        r.status !== "SEARCHING" ||
        q.expiresAt <= this.now() ||
        !this.externalFitsWindow(this.target(r).order, q) ||
        (r.external &&
          !["REJECTED", "CANCELLED"].includes(r.external.status)) ||
        !this.externalCostAllowed(r, q.costCOP, p)
      )
        return;
      // A cancellation may arrive while the provider is quoting the trip.
      const target = this.target(r);
      if (this.transferTrialBlocked(target.order)) return;
      if (target.order.cargoTrialState && (target.order.cargoTrialState !== "PENDING" ||
          !this.cargoTrial(r, target.order) || !this.trialBeforePickup(r, target.order) ||
          r.external || p.id !== "rappi-cargo" || p.simulation || !p.capabilities.cancel)) return;
      if (target.shipment.fulfillmentStatus !== "LISTO_PARA_DESPACHO" &&
          !(p.id === 'rappi-cargo' && this.preparingTurbo(target.order, target.shipment) &&
            this.deps.allowLiveProviderBooking?.(target.order))) return;
      const confirmedLoad = this.fit(r, q.vehicle, !p.simulation);
      if (!confirmedLoad) return;
      const key = p.simulation ? `${r.id}:${crypto.randomUUID()}` : r.id;
      r.attempted.push("provider:" + p.id);
      r.external = {
        key,
        providerId: p.id,
        status: "REQUESTING",
        ...(!p.simulation && p.id === 'rappi-cargo' && kennedyFastPreparation(target.order, target.shipment) && {
          cargoReady: { state: 'WAITING' as const, attempts: 0 },
        }),
        quoteId: q.id,
        providerName: p.name,
        confirmedLoad,
        costCOP: q.costCOP,
        startedAt: this.now(),
        updatedAt: this.now(),
        simulation: p.simulation,
        estimate: p.simulation ? q.estimate : undefined,
      };
      r.reason = "EXTERNAL_REQUEST_PENDING";
      this.event("EXTERNAL_REQUESTED", "SYSTEM", r.id, p.id);
      request = true;
    });
    if (!request) return;
    const key = r.external!.key;
    const { order, shipment } = this.target(r);
    const pending = Promise.resolve().then(() => p.request({
      idempotencyKey: key,
      quote: q,
      dispatchId: r.id,
      ...(!p.simulation && { cashCOP: r.cashDue, shipment: providerShipment(order, shipment) }),
    }));
    // A timed-out call can still complete. Apply that response only to the same durable request key.
    void pending
      .then((result) => this.applyExternal(r.id, key, result))
      .catch(() => {});
    try {
      this.applyExternal(r.id, key, await this.bounded(pending));
    } catch {
      this.applyExternal(r.id, key, { status: "UNKNOWN" });
    }
    // Verify the new order now, without waiting for the normal polling interval.
    // If the provider cannot identify it yet, tick() will keep reading the same key.
    if (order.cargoTrialState === "PENDING") await this.reconcile(r.id);
    if (order.kennedyShippingTrial?.packageConfirmed) await this.notifyCargoReady(r.id);
  }

  /** A notification on the existing Rappi order, never a second booking. */
  async notifyCargoReady(id: string) {
    const run = this.state.runs[id];
    const e = run?.external;
    const ready = e?.cargoReady;
    if (!e || !ready || ready.state !== 'WAITING' || !ready.rappiOrderId ||
        (ready.retryAt ?? 0) > this.now() || this.deps.simulation || e.simulation ||
        run.id !== id || (run.providerId && run.providerId !== e.providerId) ||
        e.providerId !== 'rappi-cargo' || e.key !== id || e.reference !== id || !e.cargoOrderId ||
        !['ACCEPTED', 'ASSIGNED'].includes(e.status) || !['SEARCHING', 'ASSIGNED'].includes(run.status) ||
        run.shipmentId || run.driverId || run.transfer || run.releaseRequested || run.pickedUpAt !== undefined ||
        run.deliveredAt !== undefined || e.providerStage || e.pickupEvidence || e.cancellationPending ||
        e.cargoCourierConflict || this.externalCancellations.has(id)) return;
    const { order, shipment } = this.target(run);
    if (!kennedyFastPreparation(order, shipment) || order.id !== run.orderId || order.assignmentId !== id ||
        !order.kennedyShippingTrial?.packageConfirmed || !order.timestamps.prepCompletedAt ||
        !['LISTO_PARA_DESPACHO', 'REPARTIDOR_ASIGNADO'].includes(order.fulfillmentStatus) ||
        order.timestamps.pickedUpAt || !this.deps.allowLiveProviderBooking?.(order)) return;
    const provider = this.providerEnabled(this.deps.providers?.find(p => p.id === e.providerId), false);
    if (!provider?.markReady) return;

    // Claim synchronously on disk before the network call. A crash or ambiguous
    // response is reconciled via order_ready_at, never by replaying a possibly sent POST.
    const rappiId = ready.rappiOrderId;
    this.repo.transaction(() => {
      ready.state = 'UNKNOWN';
      ready.attempts++;
      delete ready.retryAt;
      this.event('CARGO_READY_REQUESTED', 'SYSTEM', id);
    });
    let result: Awaited<ReturnType<typeof provider.markReady>>;
    try { result = await provider.markReady(rappiId); }
    catch { result = 'UNKNOWN' as const; }
    const current = this.state.runs[id]?.external;
    const claim = current?.cargoReady;
    if (!current || current.key !== id || current.startedAt !== e.startedAt || current.cargoOrderId !== e.cargoOrderId ||
        claim?.rappiOrderId !== rappiId || claim.state !== 'UNKNOWN' || claim.attempts !== ready.attempts) return;
    this.repo.transaction(() => {
      if (result === 'NOT_SENT' && claim.attempts < 4) {
        claim.state = 'WAITING';
        claim.retryAt = this.now() + [5_000, 15_000, 60_000][claim.attempts - 1];
      } else {
        claim.state = result === 'NOT_SENT' ? 'REJECTED' : result;
        if (result === 'ACKNOWLEDGED') claim.acknowledgedAt = this.now();
      }
      this.event('CARGO_READY_' + result, 'SYSTEM', id);
    });
  }

  private staleCargoResult(booking: NonNullable<DispatchRun["external"]>, result: ProviderResult) {
    const at = result.cargoUpdatedAt;
    return !booking.simulation && at !== undefined && (!Number.isSafeInteger(at) ||
      at < booking.startedAt || at > this.now() || at < (booking.cargoUpdatedAt ?? 0));
  }

  // Cargo has already accepted this exact booking. The local search deadline
  // limits unconfirmed requests, not the time a courier may take to accept.
  private cargoAwaitingCourier(run: DispatchRun) {
    const e = run.external;
    if (!e || e.simulation || e.providerId !== "rappi-cargo" || e.status !== "ACCEPTED" ||
        e.key !== run.id || e.reference !== run.id || !e.cargoOrderId ||
        e.cancellationPending || e.providerStage || e.driver || e.pickupEvidence || e.trialCustodyReported ||
        run.driverId || run.transfer || run.releaseRequested || run.assignedAt !== undefined ||
        run.pickedUpAt !== undefined || run.deliveredAt !== undefined || run.cashCollected !== 0) return false;
    const { order, shipment } = this.target(run);
    return order.id === run.orderId && shipment.assignmentId === run.id && !order.cargoTrialState &&
      !terminal(order.fulfillmentStatus) && order.deliveryReview?.status !== "PENDING" &&
      !this.prescriptionPending(order, shipment) && !shipment.timestamps?.pickedUpAt &&
      (shipment.fulfillmentStatus === "LISTO_PARA_DESPACHO" || this.preparingTurbo(order, shipment));
  }

  private cargoClosingIncident(run: DispatchRun) {
    const e = run.external;
    return !!e && !e.simulation && e.providerId === "rappi-cargo" && e.key === run.id &&
      e.reference === run.id && !!e.cargoOrderId && !e.cancellationPending &&
      !run.driverId && !run.transfer && run.status === "INCIDENT" &&
      (e.providerStage === "FAILED" || e.providerStage === "DELIVERED") &&
      run.reason === "EXTERNAL_PROVIDER_" + e.providerStage + "_REQUIRES_RECONCILIATION";
  }

  private projectedCourierTimes(run: DispatchRun, result: ProviderResult) {
    const e = run.external!;
    if (!result.courierTimes || e.simulation || e.providerId !== "rappi-cargo" || run.driverId ||
        (e.cargoCourierReleasedAt !== undefined && !result.cargoSearching) ||
        e.cancellationPending || e.key !== run.id || (e.reference && e.reference !== run.id) ||
        result.reference !== run.id || !result.cargoOrderId || result.cargoOrderId !== e.cargoOrderId ||
        (result.status !== "ASSIGNED" && result.status !== "ACCEPTED")) return e.courierTimes;
    return mergeCourierTimes(e, result.courierTimes, Math.min(this.now(), run.pickedUpAt ?? Infinity,
      result.cargoPickedUpAt ?? Infinity, result.cargoUpdatedAt ?? Infinity));
  }

  applyExternal(id: string, key: string, result: ProviderResult, actorId = "SYSTEM") {
    this.repo.transaction(() => {
      const r = this.run(id),
        e = r.external;
      if (
        !e ||
        e.key !== key ||
        (!e.simulation && result.cargoOrderId && e.cargoOrderId && e.cargoOrderId !== result.cargoOrderId) ||
        (result.status === 'CANCELLED' && e.cargoReady?.rappiOrderId && result.rappiOrderId &&
          result.rappiOrderId !== e.cargoReady.rappiOrderId) ||
        this.staleCargoResult(e, result) ||
        ["CANCELLED", "REJECTED"].includes(e.status) ||
        ["DELIVERED", "CANCELLED"].includes(r.status)
      )
        return;
      const trial = !e.simulation && e.providerId === "rappi-cargo" ? this.cargoTrial(r) : undefined;
      if (trial) {
        if (e.key !== r.id || (e.reference && e.reference !== r.id) ||
            (result.reference && result.reference !== r.id)) return;
        if (result.cargoPickedUpAt !== undefined && !result.stage) e.trialCustodyReported = true;
        if (result.stage || result.cargoPickedUpAt !== undefined || !this.trialBeforePickup(r, trial)) {
          this.reviewTrial(r, trial, "CUSTODY_OR_INCIDENT");
          // A late pickup signal takes precedence over an in-flight cancellation.
          if (result.stage) e.cancellationPending = false;
          else return;
        }
        if (result.status === "CANCELLED" && (result.reference !== r.id || !result.cargoOrderId)) return;
        if (result.status === "REJECTED" && (e.cargoOrderId || e.status !== "REQUESTING")) return;
        if (trial.cargoTrialState === "REQUESTED" && !this.externalCancellations.has(key) && result.status !== "CANCELLED")
          this.reviewTrial(r, trial, "CANCELLATION_UNCONFIRMED");
      }
      // A courier can release the order while Cargo keeps the same reservation.
      // Without a newer dated change, a late poll must not erase or restore a profile.
      if (!e.simulation && e.providerId === "rappi-cargo" && !trial && !r.driverId && !e.cancellationPending &&
          e.key === r.id && e.reference === r.id && result.reference === r.id && result.cargoOrderId &&
          result.cargoOrderId === e.cargoOrderId && e.status === "ASSIGNED" && result.cargoUpdatedAt !== undefined) {
        if (result.cargoSearching && result.status === "ACCEPTED" && r.status === "ASSIGNED" &&
            !r.pickedUpAt && !e.providerStage && !e.pickupEvidence && !r.transfer && !r.releaseRequested &&
            result.cargoUpdatedAt > (e.cargoUpdatedAt ?? r.assignedAt ?? e.startedAt)) {
          e.previousCourierLastAt = e.cargoUpdatedAt ?? r.assignedAt ?? e.startedAt;
          delete e.courierTimes;
          delete e.driver;
          e.cargoCourierReleasedAt = e.cargoUpdatedAt = result.cargoUpdatedAt;
        } else if (e.cargoCourierReleasedAt && result.cargoUpdatedAt > e.cargoCourierReleasedAt &&
            result.status === "ASSIGNED" && result.driver &&
            ((!result.stage && !e.providerStage && r.status === "ASSIGNED") || result.stage === "PICKED_UP")) {
          e.driver = bookingDriver(result.driver);
          delete e.cargoCourierReleasedAt;
          this.event("DISPATCH_ASSIGNED", actorId, id, e.providerId);
        }
      }
      // A fresh assignment may supersede the courier only before custody begins.
      // After pickup a different ID must never inherit a customer's live tracking.
      if (!e.simulation && e.providerId === "rappi-cargo" && !r.driverId && !e.cancellationPending &&
          e.key === e.reference && result.reference === e.key && result.cargoOrderId &&
          result.cargoOrderId === e.cargoOrderId && e.status === "ASSIGNED" && result.status === "ASSIGNED" &&
          e.driver && result.driver && (!result.stage || result.stage === "PICKED_UP")) {
        if (r.status === "ASSIGNED" && r.pickedUpAt === undefined && !e.providerStage &&
            result.cargoUpdatedAt !== undefined && result.cargoUpdatedAt > (e.cargoUpdatedAt ?? r.assignedAt ?? e.startedAt) &&
            e.driver.id !== result.driver.id) {
          e.previousCourierLastAt = e.cargoUpdatedAt ?? r.assignedAt ?? e.startedAt;
          delete e.courierTimes;
          e.driver = bookingDriver(result.driver);
          e.updatedAt = this.now();
          this.event("DISPATCH_ASSIGNED", actorId, id, e.providerId);
        } else if (e.driver.id !== result.driver.id && result.stage === "PICKED_UP") {
          delete e.driver.firstName;
          delete e.driver.vehicleType;
          e.cargoCourierConflict = true;
          this.cargoLocations.remove(r.id);
        } else if (e.driver.id === result.driver.id && !e.cargoCourierConflict &&
            ((!r.pickedUpAt && !e.providerStage) || (e.providerStage === "PICKED_UP" && result.stage === "PICKED_UP"))) {
          // A matching poll or callback may complete a partial profile, even at the same event time.
          if (!e.driver.firstName && result.driver.firstName) e.driver.firstName = result.driver.firstName;
          const vehicleType = cargoCourierVehicleType(result.driver.vehicleType);
          if (vehicleType && (!e.driver.vehicleType || (result.cargoUpdatedAt !== undefined &&
              result.cargoUpdatedAt > (e.cargoUpdatedAt ?? e.startedAt)))) e.driver.vehicleType = vehicleType;
        }
      }
      const knownCargoId = e.cargoOrderId;
      if (!e.simulation && e.providerId === "rappi-cargo" && result.stage === "DELIVERED") {
        if (e.key !== r.id || (e.reference && e.reference !== r.id) || result.reference !== r.id ||
            !result.cargoOrderId || result.status !== "ASSIGNED") return;
        e.cargoDeliveryMatched = true;
      }
      e.cargoOrderId ??= result.cargoOrderId;
      if (!trial && result.courierTimes) e.courierTimes = this.projectedCourierTimes(r, result);
      if (!e.simulation && e.providerId === "rappi-cargo" && !trial && !e.cancellationPending &&
          e.key === r.id && (!e.reference || e.reference === r.id) && result.reference === r.id &&
          result.cargoOrderId && result.cargoOrderId === e.cargoOrderId &&
          (!e.providerStage || e.providerStage === "PICKED_UP")) {
        const ready = e.cargoReady;
        if (ready && ready.state !== 'CONFLICT' && ready.state !== 'ACKNOWLEDGED') {
          // Bind the write target only from a direct create/status response.
          if (result.rappiOrderId && ready.rappiOrderId && result.rappiOrderId !== ready.rappiOrderId) {
            ready.state = 'CONFLICT';
            this.event('CARGO_READY_ID_CONFLICT', actorId, id);
          } else {
            if (actorId === 'SYSTEM' && result.rappiOrderId) ready.rappiOrderId ??= result.rappiOrderId;
            const at = result.cargoReadyAt;
            if (at !== undefined && (!Number.isSafeInteger(at) || at < Math.floor(e.startedAt / 1000) * 1000 || at > this.now())) {
              ready.state = 'CONFLICT';
              this.event('CARGO_READY_TIME_CONFLICT', actorId, id);
            } else if (at !== undefined) {
              ready.state = 'ACKNOWLEDGED';
              ready.acknowledgedAt = at;
              this.event('CARGO_READY_CONFIRMED', actorId, id);
            } else if (result.cargoPickedUpAt !== undefined && !result.stage) {
              // An inconsistent pre-pickup state must not invite a second pickup.
              ready.state = 'CONFLICT';
              this.event('CARGO_READY_PICKUP_CONFLICT', actorId, id);
            }
          }
        }
        const link = cargoTrackingLink(result.cargoTrackingUrl);
        if (result.cargoHandshakeCode === null && e.cargoHandshakeCode) e.cargoHandshakeCode = null;
        const code = cargoHandshakeCode(result.cargoHandshakeCode);
        if (code && !r.driverId && r.cashDue === 0 &&
            (result.status === "ACCEPTED" || result.status === "ASSIGNED") &&
            (!result.stage || result.stage === "PICKED_UP") &&
            (e.cargoHandshakeCode === undefined || (result.cargoUpdatedAt !== undefined &&
              result.cargoUpdatedAt > (e.cargoUpdatedAt ?? e.startedAt)))) {
          const { order, shipment } = this.target(r);
          if (shipment.assignmentId === r.id && allowsCargoPrepaidDelivery(order)) e.cargoHandshakeCode = code;
        }
        if (link && (result.status === "ACCEPTED" || result.status === "ASSIGNED") &&
            (!result.stage || result.stage === "PICKED_UP") &&
            (!e.cargoTrackingUrl || (result.cargoUpdatedAt !== undefined &&
              result.cargoUpdatedAt > (e.cargoUpdatedAt ?? e.startedAt)))) e.cargoTrackingUrl = link;
      }
      if (!e.simulation && result.stage) {
        if ((e.providerStage === "DELIVERED" && result.stage !== "DELIVERED") || e.providerStage === "RETURNED" ||
            ((e.providerStage === "FAILED" || e.providerStage === "PENDING_REVIEW") && result.stage === "PICKED_UP")) return;
        // Older releases stored pending_review as FAILED. Only a matching, dated report from Cargo
        // can correct this incident. Keep physical custody, payment and any independent incident intact.
        if ((e.providerStage === "FAILED" || (e.providerStage === "DELIVERED" && r.status === "INCIDENT")) &&
            (result.stage === "PENDING_REVIEW" || result.stage === "DELIVERED")) {
          if (trial || !this.cargoClosingIncident(r) || result.reference !== r.id ||
              !knownCargoId || result.cargoOrderId !== knownCargoId || result.cargoUpdatedAt === undefined ||
              result.status !== "ASSIGNED") return;
          const { order, shipment } = this.target(r);
          if (shipment.assignmentId !== r.id || order.deliveryReview?.status === "PENDING") return;
          if (r.pickedUpAt === undefined) {
            // A missed pickup can be recovered only from Cargo's dated on_the_route event.
            this.applyCargoPickupEvidence(r, result);
            if (r.status !== "PICKED_UP") return;
          } else {
            if (shipment.fulfillmentStatus !== "EN_CAMINO" || e.status !== "ASSIGNED" ||
                r.pickedUpAt > result.cargoUpdatedAt || r.pickedUpAt < e.startedAt ||
                Date.parse(shipment.timestamps?.pickedUpAt ?? "") !== r.pickedUpAt) return;
            r.status = "PICKED_UP";
          }
          this.event("CARGO_CLOSING_STATE_RECOVERED", actorId, id, result.stage);
        }
        if (e.providerStage !== result.stage) {
          e.providerStage = result.stage;
          if (result.stage === "DELIVERED" && e.providerId === "rappi-cargo" &&
              result.reference === r.id && result.cargoOrderId && result.cargoOrderId === e.cargoOrderId &&
              result.cargoUpdatedAt !== undefined) e.cargoDeliveredAt = result.cargoUpdatedAt;
          if (result.stage !== "PICKED_UP") {
            delete e.cargoTrackingUrl;
            delete e.cargoHandshakeCode;
          }
          e.updatedAt = this.now();
          e.reference = result.reference || e.reference;
          if (result.stage === "FAILED" || result.stage === "RETURNED") r.status = "INCIDENT";
          r.reason = "EXTERNAL_PROVIDER_" + result.stage + "_REQUIRES_RECONCILIATION";
          this.event("EXTERNAL_PROVIDER_" + result.stage, actorId, r.id);
        }
        if (result.cashCollectionIndicated !== undefined) e.cashCollectionIndicated = result.cashCollectionIndicated;
        if (result.stage === "PICKED_UP" && result.cargoArrived) e.cargoArrivalReportedAt ??= this.now();
        e.cargoUpdatedAt = result.cargoUpdatedAt ?? e.cargoUpdatedAt;
        // Cargo can send the first courier identity after it has already confirmed pickup.
        // Fill the missing identity only for the same booking. Never replace an established courier here.
        if (result.stage === "PICKED_UP" && r.status === "PICKED_UP" && r.pickedUpAt !== undefined &&
            !r.driverId && !e.driver && !e.cargoCourierReleasedAt && !e.cancellationPending && e.providerId === "rappi-cargo" &&
            result.driver && result.cargoOrderId && result.cargoOrderId === e.cargoOrderId &&
            result.reference === e.key && e.reference === e.key) {
          e.driver = bookingDriver(result.driver);
        }
        if (result.stage === "PICKED_UP" || result.stage === "PENDING_REVIEW" || result.stage === "DELIVERED") {
          this.applyCargoPickupEvidence(r, result);
        }
        return;
      }
      if (!e.simulation && e.providerStage) {
        // The booking can end after pickup. Keep the custody evidence for reconciliation.
        if (result.status === "CANCELLED" && result.reference === r.id &&
            result.cargoOrderId && result.cargoOrderId === e.cargoOrderId) {
          delete e.cargoTrackingUrl;
          delete e.cargoHandshakeCode;
        }
        return;
      }
      if (
        !["UNKNOWN", "ACCEPTED", "ASSIGNED", "REJECTED", "CANCELLED"].includes(
          result.status,
        )
      )
        fail("INVALID_PROVIDER_STATUS", "Estado del proveedor inválido");
      if (
        (e.status === "ASSIGNED" &&
          ["UNKNOWN", "ACCEPTED", "REJECTED"].includes(result.status)) ||
        (e.status === "ACCEPTED" && result.status === "UNKNOWN")
      )
        return;
      e.cargoUpdatedAt = result.cargoUpdatedAt ?? e.cargoUpdatedAt;
      if (e.status === "ASSIGNED" && result.status === "ASSIGNED") return;
      if (result.status === "CANCELLED") {
        e.cancellationPending = false;
        if (result.cargoPickedUpAt !== undefined) e.trialCustodyReported = true;
      }
      if (result.status === "CANCELLED" || result.status === "REJECTED") {
        delete e.cargoTrackingUrl;
        delete e.cargoHandshakeCode;
      }
      e.status =
        result.status === "ASSIGNED" && !result.driver
          ? "ACCEPTED"
          : result.status;
      e.reference = result.reference || e.reference;
      e.updatedAt = this.now();
      if (result.status === "ASSIGNED" && result.driver) {
        const { order, shipment } = this.target(r);
        if (this.prescriptionPending(order, shipment)) {
          e.driver = bookingDriver(result.driver);
          r.status = "INCIDENT";
          r.reason = "EXTERNAL_ASSIGNMENT_REQUIRES_PRESCRIPTION_REVIEW";
          this.event("INCIDENT", "SYSTEM", id, r.reason);
          return;
        }
        const duringPreparation = this.preparingTurbo(order, shipment);
        if (
          !duringPreparation && shipment.fulfillmentStatus !== "LISTO_PARA_DESPACHO" &&
          r.status !== "ASSIGNED"
        ) {
          r.status = "INCIDENT";
          r.reason = "LATE_EXTERNAL_ASSIGNMENT_REQUIRES_RECONCILIATION";
          return;
        }
        e.driver = bookingDriver(result.driver);
        if (e.confirmedLoad) shipment.transportLoad = e.confirmedLoad;
        r.providerId = e.providerId;
        r.estimate = e.estimate;
        r.status = "ASSIGNED";
        r.assignedAt ??= this.now();
        if (!duringPreparation) this.checkResult(
          this.repo.transitionStatus(
            order.id,
            "REPARTIDOR_ASIGNADO",
            { role: "SISTEMA" },
            { shipmentId: r.shipmentId },
          ),
        );
        this.event("DISPATCH_ASSIGNED", "SYSTEM", id, e.providerId);
      } else if (
        result.status === "REJECTED" ||
        result.status === "CANCELLED"
      ) {
        const { order, shipment } = this.target(r);
        // Close directly from assignment. Do not add a fictitious return to the packing queue.
        if (this.cancelledPrivateBooking(r, order) && (r.status === 'INCIDENT' ||
            (knownCargoId && this.closeUserCancellation(r, result, actorId)))) {
          this.event('EXTERNAL_CANCELLED', actorId, id);
          return;
        }
        if (r.pickedUpAt) {
          r.status = "INCIDENT";
          r.reason = "EXTERNAL_CUSTODY_REQUIRES_RECONCILIATION";
        } else {
          if (shipment.fulfillmentStatus === "REPARTIDOR_ASIGNADO")
            this.checkResult(
              this.repo.transitionStatus(
                order.id,
                "LISTO_PARA_DESPACHO",
                { role: "SISTEMA" },
                { shipmentId: r.shipmentId },
              ),
            );
          if (trial) this.closeTrial(r, trial, result.status === "CANCELLED");
          else if (shipment.fulfillmentStatus === "CANCELADO") this.markCancelled(r, order);
          else r.status = "PENDING";
          r.providerId = undefined;
          r.assignedAt = undefined;
          if (!trial) r.reason = "EXTERNAL_" + result.status;
        }
        this.event("EXTERNAL_" + result.status, actorId, id);
      } else if (r.status === "INCIDENT") {
        // Earlier versions marked a confirmed, still searching booking as an
        // incident after 180s. Restore it only on a matched live update.
        if ((r.reason === "EXTERNAL_PENDING_RECONCILIATION" || r.reason === "EXTERNAL_ACCEPTED_AWAITING_DRIVER") &&
            result.status === "ACCEPTED" && result.reference === r.id && result.cargoOrderId &&
            result.cargoOrderId === knownCargoId && result.cargoPickedUpAt === undefined &&
            !result.driver && this.cargoAwaitingCourier(r)) {
          r.status = "SEARCHING";
          r.reason = "EXTERNAL_ACCEPTED_AWAITING_DRIVER";
          this.event("CARGO_SEARCH_RECOVERED", actorId, id);
        }
      } else {
        r.reason =
          result.status === "UNKNOWN"
            ? "EXTERNAL_RESULT_UNKNOWN_RECONCILE"
            : "EXTERNAL_ACCEPTED_AWAITING_DRIVER";
      }
    });
  }

  /** A callback must match the durable Cargo booking, including after BOLT restarts it under the same reference. */
  async receiveCargoWebhook(reference: string, result: ProviderResult) {
    const run = Object.hasOwn(this.state.runs, reference) ? this.state.runs[reference] : undefined;
    const booking = run?.external;
    if (this.deps.simulation || !run || !booking || booking.simulation || booking.providerId !== "rappi-cargo" ||
        booking.key !== reference || result.reference !== reference ||
        run.driverId || ["DELIVERED", "CANCELLED"].includes(run.status) ||
        booking.status === "REJECTED") return;
    if (booking.status === 'CANCELLED') {
      // A complete callback can follow a sparse poll. Never revive a stopped booking.
      if (result.cargoUserCancelled && this.cancellationCandidate(run)) this.repo.transaction(() => {
        if (this.closeUserCancellation(run, result, 'RAPPI_CARGO_WEBHOOK')) booking.cargoWebhookReceivedAt ??= this.now();
      });
      return;
    }
    const order = this.repo.getOrderById(run.orderId);
    const shipment = run.shipmentId ? order?.childShipments?.find(item => item.shipmentId === run.shipmentId) : order;
    if (shipment?.assignmentId !== run.id || order?.deliveryReview?.status === "PENDING" ||
        terminal(shipment.fulfillmentStatus)) return;
    if (!booking.cargoOrderId || !result.cargoOrderId) {
      // Bookings created before the ID was persisted can be bound by a trusted order-status read.
      await this.reconcile(run.id);
    }
    const current = this.state.runs[reference];
    const external = current?.external;
    if (!external || external.startedAt !== booking.startedAt || !result.cargoOrderId ||
        ["CANCELLED", "DELIVERED"].includes(current.status) || ["CANCELLED", "REJECTED"].includes(external.status) ||
        result.status === "UNKNOWN" ||
        external.cargoOrderId !== result.cargoOrderId || this.staleCargoResult(external, result) ||
        (result.status === 'CANCELLED' && external.cargoReady?.rappiOrderId && result.rappiOrderId &&
          result.rappiOrderId !== external.cargoReady.rappiOrderId)) return;
    const repeatedStage = external.providerStage && external.providerStage === result.stage &&
        !(result.cashCollectionIndicated === false && external.cashCollectionIndicated !== false) &&
        !(result.stage === "DELIVERED" && !external.cargoDeliveryMatched) &&
        !(result.cargoTrackingUrl && !external.cargoTrackingUrl && result.stage === "PICKED_UP") &&
        !(result.cargoHandshakeCode === null && external.cargoHandshakeCode) &&
        !(result.cargoHandshakeCode && external.cargoHandshakeCode === undefined && result.stage === "PICKED_UP" &&
          order && allowsCargoPrepaidDelivery(order)) &&
        !(result.stage === "DELIVERED" && this.cargoClosingIncident(current)) &&
        (result.cargoUpdatedAt ?? 0) <= (external.cargoUpdatedAt ?? 0) &&
        !(result.stage === "PICKED_UP" && result.driver && !external.cargoCourierConflict &&
          (result.driver.id !== external.driver?.id || (result.driver.firstName && !external.driver.firstName) ||
            (result.driver.vehicleType && !external.driver.vehicleType))) &&
        (result.cargoPickedUpAt === undefined || current.pickedUpAt !== undefined) &&
        (!result.cargoArrived || external.cargoArrivalReportedAt !== undefined);
    // A poll may have won the race. Record the first authenticated, matched callback even
    // in that case, without replaying the business transition or retaining the payload.
    const times = repeatedStage && !order?.cargoTrialState ? this.projectedCourierTimes(current, result) : external.courierTimes;
    if (!repeatedStage || external.cargoWebhookReceivedAt === undefined || times !== external.courierTimes) {
      this.repo.transaction(() => {
        if (!repeatedStage) this.applyExternal(current.id, reference, result, "RAPPI_CARGO_WEBHOOK");
        else if (times !== external.courierTimes) external.courierTimes = times;
        external.cargoWebhookReceivedAt ??= this.now();
      });
    }
    if (result.cargoLocation && this.tracksCargoLocations()) {
      const custody = this.cargoCustody(this.state.runs[reference]);
      if (custody) this.cargoLocations.record(custody, custody, result, this.now(), this.state.config.locationMaxAgeSeconds);
    }
  }

  private applyCargoPickupEvidence(run: DispatchRun, result: ProviderResult) {
    const booking = run.external!;
    const at = result.cargoPickedUpAt;
    if (at === undefined || !Number.isSafeInteger(at) || at < booking.startedAt || at > this.now() ||
        at > (result.cargoUpdatedAt ?? Infinity) ||
        !result.cargoOrderId || booking.cargoOrderId !== result.cargoOrderId ||
        run.pickedUpAt !== undefined || run.driverId || booking.cancellationPending) return;
    const { order, shipment } = this.target(run);
    if (shipment.assignmentId !== run.id || order.deliveryReview?.status === "PENDING" ||
        (!this.preparingTurbo(order, shipment) &&
          !["LISTO_PARA_DESPACHO", "REPARTIDOR_ASIGNADO"].includes(shipment.fulfillmentStatus)) ||
        this.prescriptionPending(order, shipment)) return;
    if (!booking.driver && !booking.cargoCourierReleasedAt && result.driver) booking.driver = bookingDriver(result.driver);
    booking.pickupEvidence = { pickedUpAt: new Date(at).toISOString(), sourceReference: "RAPPI_CARGO:" + result.cargoOrderId };
    this.completeCargoPickup(run, order, shipment, { role: "SISTEMA", id: "RAPPI_CARGO" }, at,
      "Recogida física reportada en el historial verificado de Rappi Cargo.");
  }
  private cargoMapEnabled() {
    const enabled = (this.deps.sessionEnv ?? process.env).BOLT_CARGO_TRACKING_MAP_ENABLED === '1';
    if (!enabled && !this.deps.cargoPushTracking) this.cargoLocations.clear();
    return enabled;
  }

  private tracksCargoLocations() {
    return this.deps.cargoPushTracking || this.cargoMapEnabled();
  }

  private cargoCustody(run?: DispatchRun, order = run && this.repo.getOrderById(run.orderId)): CargoCustody | undefined {
    const external = run?.external;
    if (!run || !order || !external || run.orderId !== order.id || run.driverId || run.transfer ||
        terminal(order.fulfillmentStatus) || order.deliveryReview?.status === 'PENDING' ||
        (!isTurbo(order) && order.deliveryMode !== 'PROGRAMADO') ||
        run.status !== 'PICKED_UP' || !run.pickedUpAt || !external.driver?.id ||
        external.status !== 'ASSIGNED' || external.cancellationPending ||
        (external.providerStage && external.providerStage !== 'PICKED_UP') ||
        external.simulation !== !!this.deps.simulation || run.providerId !== external.providerId ||
        external.providerId !== (external.simulation ? 'rappi-cargo-simulated' : 'rappi-cargo') ||
        !external.reference || external.reference !== external.key) return;
    const split = !!(order.isSplitOrder || order.childShipments?.length);
    const shipment = run.shipmentId ? order.childShipments?.find(child => child.shipmentId === run.shipmentId) : !split && order;
    if (!shipment || shipment.fulfillmentStatus !== 'EN_CAMINO' || shipment.assignmentId !== run.id) return;
    return {
      runId: run.id, orderId: run.orderId, shipmentId: run.shipmentId, providerId: external.providerId,
      simulation: external.simulation, reference: external.reference, bookingStartedAt: external.startedAt,
      courierId: external.driver.id, custodyStartedAt: run.pickedUpAt,
    };
  }

  /** Local projection only. Caller has already authorized the purchase and the selected shipment. */
  getCargoLocation(orderId: string, shipmentId?: string): CargoLocationView | undefined {
    if (!this.cargoMapEnabled()) return;
    const order = this.repo.getOrderById(orderId);
    if (!order) return;
    const assignment = shipmentId ? order.childShipments?.find(child => child.shipmentId === shipmentId)?.assignmentId : order.assignmentId;
    const run = assignment && Object.hasOwn(this.state.runs, assignment) ? this.state.runs[assignment] : undefined;
    if (!run || run.orderId !== orderId || run.shipmentId !== shipmentId) return;
    return this.cargoLocationForRun(run, order);
  }

  cargoLocationForRun(run: DispatchRun, order: Order) {
    const custody = this.cargoCustody(run, order);
    if (!custody || run.external?.cargoCourierConflict) {
      this.cargoLocations.remove(run.id);
      if (custody) return { status: 'UNAVAILABLE' as const, measuredAt: null };
      return;
    }
    return this.cargoLocations.view(custody, this.now(), this.state.config.locationMaxAgeSeconds);
  }

  async reconcile(id: string) {
    const r = this.run(id),
      e = r.external;
    if (!e || e.status === "REJECTED") return;
    const recovering = e.status === 'CANCELLED';
    if (recovering && !this.cancellationCandidate(r)) return;
    const p = this.providerEnabled(this.deps.providers?.find(provider => provider.id === e.providerId), e.simulation);
    if (!p?.capabilities.status || this.providerPolls.has(id)) return;
    this.providerPolls.add(id);
    const previousDelay = this.nextProviderPoll.get(id)?.delayMs ?? 15_000;
    let pollFailed = true;
    if (!p.simulation) this.nextProviderPoll.set(id, {nextAt: this.now() + 15_000, delayMs: 15_000});
    try {
      const custody = this.tracksCargoLocations() ? this.cargoCustody(r) : undefined;
      const {key, reference, startedAt, providerId, simulation} = e;
      const result = await this.bounded(p.status(simulation ? reference || key : key));
      pollFailed = result.status === "UNKNOWN";
      const current = this.state.runs[id];
      if (!current?.external || current.external.key !== key || current.external.startedAt !== startedAt ||
          current.external.providerId !== providerId || current.external.simulation !== simulation ||
          current.external.reference !== reference) return;
      if (current.external.cargoOrderId && result.cargoOrderId && current.external.cargoOrderId !== result.cargoOrderId) return;
      // A newer webhook can arrive while order-status is in flight. Do not let an
      // obsolete courier or timestamp invalidate a newer, already verified GPS fix.
      if (this.staleCargoResult(current.external, result)) return;
      if (recovering) {
        if (result.cargoUserCancelled) this.repo.transaction(() => this.closeUserCancellation(current, result, 'SYSTEM'));
        return;
      }
      // An undated pre-pickup read can lag a route webhook. It is not a
      // second custody report, even if it mentions a different courier.
      if (current.pickedUpAt !== undefined && !result.stage && result.status === "ASSIGNED" &&
          !result.cargoLocation && !simulation) return;
      const tracking = this.tracksCargoLocations();
      const alreadyInTransit = tracking && !custody && this.cargoCustody(current);
      this.applyExternal(id, key, result);
      const trial = !simulation && providerId === "rappi-cargo" ? this.cargoTrial(current) : undefined;
      // A booking can be accepted before Cargo permits cancellation. Keep polling without claiming the one shot.
      if (trial?.cargoTrialState === "PENDING" && result.cargoTrialCancellationAllowed === true &&
          !result.stage && result.cargoPickedUpAt === undefined &&
          result.reference === id && result.cargoOrderId && result.cargoOrderId === current.external.cargoOrderId &&
          (result.status === "ACCEPTED" || result.status === "ASSIGNED")) {
        await this.cancelBooking(id, "CARGO_TRIAL", result);
        return;
      }
      if (!tracking || alreadyInTransit) return;
      const after = this.cargoCustody(this.state.runs[id]);
      if (custody) {
        this.cargoLocations.record(custody, after, result, this.now(), this.state.config.locationMaxAgeSeconds);
      } else if (after && result.stage === 'PICKED_UP' && result.cargoOrderId &&
          result.cargoOrderId === current.external.cargoOrderId && result.driver?.id === after.courierId &&
          result.cargoLocation) {
        // This very response proved pickup or first identified its courier. Use
        // its first fresh post-pickup location without waiting another interval.
        this.cargoLocations.record(after, after, result, this.now(), this.state.config.locationMaxAgeSeconds);
      }
    } catch {
      /* Keep unknown/pending. Never book a second service on timeout. */
    } finally {
      // An eventual-consistency gap after order-create must not consume the whole
      // search window. Leave headroom for create/status/cancel within the read quota.
      const current = this.state.runs[id];
      if (recovering) {
        // Bound retries for a sparse callback or a stale read. Never rebook a cancelled trial.
        const delayMs = previousDelay * 2;
        this.nextProviderPoll.set(id, {nextAt: delayMs > 120_000 ? Infinity : this.now() + delayMs, delayMs});
      } else if (!p.simulation && current?.external?.startedAt === e.startedAt &&
          this.now() - e.startedAt < 30_000 && this.cargoTrial(current)?.cargoTrialState === "PENDING") {
        this.nextProviderPoll.set(id, {nextAt: this.now() + 8_000, delayMs: 8_000});
      } else if (pollFailed && !p.simulation && this.tracksCargoLocations()) {
        // Status/quotas use the same upstream request; a failing map never starts its own retry loop.
        const delayMs = Math.min(previousDelay * 2, 120_000);
        this.nextProviderPoll.set(id, {nextAt: this.now() + delayMs, delayMs});
      }
      this.providerPolls.delete(id);
    }
  }
  respond(id: string, offerId: string, action: "accept" | "reject") {
    const response = this.repo.transaction(() => {
      const o = this.state.offers[offerId];
      if (!o || o.driverId !== id)
        fail("FORBIDDEN", "Oferta no autorizada", 403);
      const r = this.run(o.dispatchId);
      this.account(id);
      if (o.status === "ACCEPTED" && action === "accept" && r.driverId === id)
        return { ok: true, dispatchId: r.id };
      if (o.status !== "PENDING" || r.offerId !== offerId)
        fail("OFFER_CLOSED", "La oferta ya no está disponible");
      if (o.expiresAt <= this.now() || action === "reject") {
        o.status = action === "reject" ? "REJECTED" : "EXPIRED";
        this.unreserveOffer(o);
        r.status = "PENDING";
        r.offerId = undefined;
        this.event("OFFER_" + o.status, id, r.id);
        return { ok: false, dispatchId: r.id };
      }
      const candidate = this.eligible(r, id, true),
        { order, shipment } = this.target(r);
      if (this.prescriptionPending(order, shipment))
        fail("PRESCRIPTION_REVIEW_REQUIRED", "Farmacia debe aprobar la fórmula antes de asignar el despacho");
      if (
        !candidate ||
        shipment.fulfillmentStatus !== "LISTO_PARA_DESPACHO" ||
        this.now() >= this.dispatchWindowEnd(order)
      )
        fail(
          "NO_LONGER_ELIGIBLE",
          "El conductor, vehículo o ventana ya no son elegibles",
        );
      shipment.transportLoad = this.fit(r, candidate!.vehicle)!;
      // An order created under a Cargo-only configuration can move to our fleet
      // later. Generate the local credential only when a driver accepts it.
      if (!shipment.secretDeliveryCode) {
        const used = new Set([order.secretDeliveryCode, ...(order.childShipments ?? []).map(s => s.secretDeliveryCode)]);
        do { shipment.secretDeliveryCode = crypto.randomInt(1000, 10000).toString(); } while (used.has(shipment.secretDeliveryCode));
      }
      this.checkResult(
        this.repo.assignDriver(order.id, id, { role: "SISTEMA" }, r.shipmentId),
      );
      o.status = "ACCEPTED";
      r.status = "ASSIGNED";
      r.driverId = id;
      r.assignedAt = this.now();
      r.providerId = "OWN";
      r.reason = undefined;
      const a = this.account(id);
      a.status = "BUSY";
      a.activeDispatchId = r.id;
      const d = this.repo.getDriverById(id)!;
      d.activeOrderId = order.id;
      d.activeAssignmentId = r.id;
      d.currentStatus = "EN_RUTA_A_HUB";
      this.event("DISPATCH_ASSIGNED", id, r.id);
      return { ok: true, dispatchId: r.id };
    });
    return response;
  }
  arrived(id: string, dispatchId: string) {
    return this.repo.transaction(() => {
      const r = this.run(dispatchId);
      this.assertOwned(r, id);
      if (r.status !== "ASSIGNED")
        fail("INVALID_STATE", "No hay una recogida asignada");
      r.arrivedAt ??= this.now();
      this.event("ARRIVED_HUB", id, r.id);
      return this.driverDispatch(r, id);
    });
  }
  private recordPickup(r: DispatchRun, actor: OrderActor, at = this.now(), reason?: string) {
    const transition = this.repo.confirmPickup(r.orderId, actor, r.shipmentId, at, reason);
    this.checkResult(transition);
    const shipment = transition.childShipment ?? transition.order;
    const persistedAt = Date.parse(shipment?.timestamps?.pickedUpAt ?? '');
    if (!Number.isFinite(persistedAt)) fail('PICKUP_EVIDENCE_REQUIRED', 'La entrega requiere una hora de recogida verificada.');
    r.status = 'PICKED_UP';
    r.pickedUpAt = persistedAt;
  }
  pickup(id: string, dispatchId: string, packages: number) {
    return this.repo.transaction(() => {
      const r = this.run(dispatchId);
      this.assertOwned(r, id);
      if (r.pickedUpAt !== undefined) return this.driverDispatch(r, id);
      if (r.status !== "ASSIGNED" || r.releaseRequested)
        fail("INVALID_STATE", "La recogida no está autorizada");
      const { order, shipment } = this.target(r);
      if (this.prescriptionPending(order, shipment))
        fail("PRESCRIPTION_REVIEW_REQUIRED", "Farmacia debe aprobar la fórmula antes de la recogida");
      const vehicle = this.dispatchVehicle(order, id);
      if (!vehicle || !this.fit(r, vehicle))
        fail(
          "CAPACITY_CHANGED",
          "La capacidad del vehículo debe volver a validarse antes de recoger",
        );
      if (packages !== shipment.items.reduce((n, i) => n + i.quantity, 0))
        fail(
          "PACKAGE_MISMATCH",
          "Confirma las unidades vendibles completas indicadas",
          400,
        );
      this.recordPickup(r, actor(id));
      this.repo.getDriverById(id)!.currentStatus = "EN_CAMINO_CLIENTE";
      this.event("PICKUP_CONFIRMED", id, r.id);
      return this.driverDispatch(r, id);
    });
  }
  deliver(id: string, dispatchId: string, pin: string, amount: number) {
    return this.finishDelivery(dispatchId, amount, id, { kind: "OWN", pin });
  }
  private finishDelivery(
    dispatchId: string,
    amount: number,
    id: string,
    proof: { kind: "OWN" | "SIMULATION"; pin: string } | { kind: "CARGO"; reference: string },
  ) {
    const result = this.repo.transaction(() => {
      const r = this.run(dispatchId);
      const external = proof.kind !== "OWN";
      if (!external) this.assertOwned(r, id);
      else if (!r.external || r.external.status !== "ASSIGNED")
        fail("INVALID_STATE", "Servicio externo no asignado");
      if (r.status === "DELIVERED") return { ok: true };
      if (r.status !== "PICKED_UP" || (r.transfer && !r.transfer.acceptedAt))
        fail("INVALID_STATE", "Confirma recogida y custodia antes de entregar");
      const cargo = proof.kind === "CARGO";
      if (!cargo && r.pinLockedUntil && r.pinLockedUntil > this.now())
        return { ok: false, status: 429 };
      if (
        !Number.isSafeInteger(amount) ||
        amount !== r.cashDue - r.cashCollected
      )
        fail(
          "CASH_MISMATCH",
          "El recaudo debe coincidir con el saldo autorizado para este despacho",
          400,
        );
      const { order, shipment } = this.target(r);
      if (!cargo && (typeof proof.pin !== "string" || !/^\d{4}$/.test(proof.pin) || !equal(proof.pin, shipment.secretDeliveryCode))) {
        r.pinFailures++;
        if (r.pinFailures >= this.state.config.pinAttempts)
          r.pinLockedUntil = this.now() + 15 * 60_000;
        this.event("DELIVERY_PIN_REJECTED", id, r.id);
        return { ok: false, status: 403 };
      }
      // Inventory is derived from existing persisted order state by CatalogOperations, not adjusted a second time.
      const deliveredAt = this.now();
      this.checkResult(cargo
        ? this.repo.transitionStatus(order.id, "ENTREGADO", { role: "ADMINISTRADOR", id }, {
            shipmentId: r.shipmentId, effectiveAt: deliveredAt,
            cargoProof: { dispatchId: r.id, amount, reference: proof.reference },
            reason: "Entrega confirmada por Rappi Cargo y verificada por coordinación.",
          })
        : this.repo.verifyDelivery(order.id, proof.pin, external ? { role: "ADMINISTRADOR", id } : actor(id),
            r.shipmentId, undefined, deliveredAt));
      r.status = "DELIVERED";
      r.deliveredAt = deliveredAt;
      r.cashCollected += amount;
      if (cargo && r.external) {
        if (proof.reference) r.external.cashCollectionReference = proof.reference;
        r.reason = undefined;
      }
      if (!external) this.repo.getDriverById(id)!.cashBalance += amount;
      this.reduceCollection(order, amount);
      // Delivered != settled at warehouse. Separate settlement ledger is explicit.
      order.payment.cashSettled = order.payment.method !== "CASH_ON_DELIVERY" &&
        order.payment.method !== "KENNEDY_TRIAL_TRANSFER";
      this.releaseDriver(r);
      this.event("DELIVERED", id, r.id);
      return { ok: true };
    });
    if (!result.ok)
      fail(
        "PIN_REJECTED",
        "No se pudo verificar el código de entrega",
        result.status,
      );
    return { ok: true };
  }
  incident(id: string, dispatchId: string, type: string) {
    return this.repo.transaction(() => {
      const r = this.run(dispatchId);
      this.assertOwned(r, id);
      if (!["ASSIGNED", "PICKED_UP", "INCIDENT"].includes(r.status))
        fail("INVALID_STATE", "Incidencia no aplicable");
      const { order } = this.target(r);
      this.checkResult(
        this.repo.reportIncident(
          order.id,
          actor(id),
          "DRIVER_INCIDENT",
          String(type || "NOVEDAD").slice(0, 200),
          r.shipmentId,
        ),
      );
      r.status = "INCIDENT";
      r.reason = "DRIVER_INCIDENT";
      this.event("INCIDENT", id, r.id);
    });
  }
  requestRelease(dispatchId: string, adminId: string) {
    return this.repo.transaction(() => {
      const r = this.run(dispatchId);
      if (r.pickedUpAt)
        fail(
          "CUSTODY_TRANSFER_REQUIRED",
          "Después de recoger se requiere transferencia de custodia autorizada",
        );
      if (r.external && !["CANCELLED", "REJECTED"].includes(r.external.status))
        fail(
          "EXTERNAL_CANCEL_REQUIRED",
          "Cancela y reconcilia primero el servicio externo",
        );
      if (r.status === "OFFER_PENDING") {
        const o = this.state.offers[r.offerId!]!;
        o.status = "RELEASED";
        this.unreserveOffer(o);
        r.status = "PENDING";
        r.offerId = undefined;
      } else if (["ASSIGNED","INCIDENT"].includes(r.status) && r.driverId) r.releaseRequested = true;
      else fail("INVALID_STATE", "No existe asignación que liberar");
      this.event("RELEASE_REQUESTED", adminId, r.id);
      return this.staffDispatch(r);
    });
  }
  confirmRelease(id: string, dispatchId: string) {
    return this.repo.transaction(() => {
      const r = this.run(dispatchId);
      this.assertOwned(r, id);
      if (!r.releaseRequested || r.pickedUpAt)
        fail("INVALID_STATE", "Liberación no autorizada");
      const { order, shipment } = this.target(r);
      this.checkResult(
        this.repo.transitionStatus(
          order.id,
          "LISTO_PARA_DESPACHO",
          { role: "SISTEMA" },
          { shipmentId: r.shipmentId },
        ),
      );
      this.releaseDriver(r);
      shipment.driver = undefined;
      r.driverId = undefined;
      r.providerId = undefined;
      r.assignedAt = undefined;
      r.status = "PENDING";
      r.releaseRequested = false;
      r.offerId = undefined;
      this.event("RELEASE_CONFIRMED", id, r.id);
    });
  }
  async cancelExternal(id: string, adminId: string) {
    if (this.cargoTrial(this.run(id))) fail("CARGO_TRIAL_MANAGED", "La prueba gestiona su propia cancelación.");
    return this.cancelBooking(id, adminId);
  }
  private async cancelBooking(id: string, adminId: string, observed?: ProviderResult) {
    const r = this.run(id);
    if (r.pickedUpAt || r.external?.providerStage)
      fail(
        "CUSTODY_TRANSFER_REQUIRED",
        "El proveedor ya reportó custodia o una incidencia. Verifica el estado antes de cancelar.",
      );
    const e = r.external;
    const p = e && this.providerEnabled(this.deps.providers?.find(provider => provider.id === e.providerId), e.simulation);
    if (!e || !p?.capabilities.cancel)
      fail(
        "CANCELLATION_UNAVAILABLE",
        "Cancelación no disponible; requiere reconciliación con el proveedor",
      );
    const key = e!.key;
    if (["CANCELLED", "REJECTED"].includes(e!.status) || this.externalCancellations.has(key)) return;
    const trial = observed && this.cargoTrial(r);
    if (observed && (!trial || trial.cargoTrialState !== "PENDING" || !this.trialBeforePickup(r, trial) ||
        e!.cancellationPending || e!.simulation || e!.providerId !== "rappi-cargo" || key !== r.id ||
        e!.reference !== key || !e!.cargoOrderId || e!.cargoOrderId !== observed.cargoOrderId)) return;
    this.externalCancellations.add(key);
    try {
      this.repo.transaction(() => {
        // Durable one-shot claim. A restart or a timeout must only trigger status reads.
        if (trial) trial.cargoTrialState = "REQUESTED";
        e!.cancellationPending = true;
        r.reason = "EXTERNAL_CANCELLATION_PENDING";
        this.event("EXTERNAL_CANCELLATION_REQUESTED", adminId, id);
      });
      let result: ProviderResult;
      try {
        result = await this.bounded(p!.cancel(e!.simulation ? e!.reference || key : key,
          observed && { cargoOrderId: e!.cargoOrderId!, observed }));
      } catch {
        result = { status: "UNKNOWN" };
      }
      const current = this.run(id);
      if (current.external?.key !== key || current.external.startedAt !== e!.startedAt ||
          ["CANCELLED", "REJECTED"].includes(current.external.status)) return;
      if (result.stage || result.status === "CANCELLED") {
        this.applyExternal(id, key, result, adminId);
      }
      if (trial && (current.external.providerStage || current.status === "CANCELLED")) return;
      if (trial || (!result.stage && result.status !== "CANCELLED")) {
        this.repo.transaction(() => {
          if (trial) this.reviewTrial(current, this.target(current).order, "CANCELLATION_UNCONFIRMED");
          current.reason = "EXTERNAL_CANCELLATION_UNCONFIRMED";
          this.event("CANCELLATION_UNCONFIRMED", adminId, id);
        });
      }
    } finally {
      this.externalCancellations.delete(key);
    }
  }
  restart(id: string, adminId: string) {
    this.repo.transaction(() => {
      const r = this.run(id);
      if (this.cargoTrial(r) || this.cancelledPrivateBooking(r))
        fail("CARGO_TRIAL_MANAGED", "La prueba no permite repetir el despacho.");
      if (r.status !== "SEARCH_EXHAUSTED")
        fail(
          "INVALID_STATE",
          "Solo se reinicia una búsqueda agotada sin asignación",
        );
      r.status = "PENDING";
      r.searchStartedAt = undefined;
      r.attempted = [];
      this.event("SEARCH_RESTARTED", adminId, id);
    });
  }
  confirmCargoPickup(id: string, adminId: string, input: {
    witnessedNow?: boolean; pickupEvidence?: { pickedUpAt?: string; sourceReference?: string };
  } = {}) {
    return this.repo.transaction(() => {
      const r = this.run(id);
      if (this.cargoTrial(r)) fail("CARGO_TRIAL_MANAGED", "La prueba no admite recogida manual.");
      const e = this.requireCargo(r);
      const evidence = input.pickupEvidence;
      if (r.pickedUpAt !== undefined) {
        if (evidence && (typeof evidence.pickedUpAt !== 'string' || Date.parse(evidence.pickedUpAt) !== r.pickedUpAt ||
            evidence.sourceReference !== e.pickupEvidence?.sourceReference)) {
          fail("PICKUP_EVIDENCE_CONFLICT", "La recogida ya quedó registrada con otra evidencia.");
        }
        return { ok: true };
      }
      const { order, shipment } = this.target(r);
      const reported = e.providerStage === 'PICKED_UP' || e.providerStage === 'DELIVERED';
      if (r.driverId || ['DELIVERED', 'CANCELLED'].includes(r.status) || e.cancellationPending ||
          ['PENDING_REVIEW', 'FAILED', 'RETURNED'].includes(e.providerStage ?? '') || ['REJECTED', 'CANCELLED'].includes(e.status) ||
          (!reported && !['ACCEPTED', 'ASSIGNED'].includes(e.status)) ||
          (!this.preparingTurbo(order, shipment) &&
            !['LISTO_PARA_DESPACHO', 'REPARTIDOR_ASIGNADO'].includes(shipment.fulfillmentStatus)) ||
          this.prescriptionPending(order, shipment)) {
        fail("INVALID_STATE", "Revisa la custodia del despacho antes de confirmar la recogida.");
      }
      const now = this.now();
      let pickedUpAt = now;
      if (evidence !== undefined) {
        const at = evidence?.pickedUpAt;
        const reference = evidence?.sourceReference;
        if (input.witnessedNow || typeof at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(at) ||
            typeof reference !== 'string' || !/^[\w./:-]{8,160}$/.test(reference)) {
          return fail("PICKUP_EVIDENCE_REQUIRED", "Registra la hora de recogida con zona horaria y la referencia de su soporte.", 400);
        }
        pickedUpAt = Date.parse(at);
        const latest = e.providerStage === 'DELIVERED' ? Math.min(now, e.updatedAt) : now;
        if (!Number.isFinite(pickedUpAt) || pickedUpAt < e.startedAt || pickedUpAt > latest) {
          fail("INVALID_PICKUP_TIME", "La recogida debe corresponder al período verificado de este despacho.", 400);
        }
        e.pickupEvidence = { pickedUpAt: new Date(pickedUpAt).toISOString(), sourceReference: reference };
      } else if (input.witnessedNow !== true || e.providerStage !== 'PICKED_UP') {
        fail("PICKUP_EVIDENCE_REQUIRED", "Acredita la recogida física al presenciarla o registra su hora real con soporte.");
      }
      const actor = { role: "ADMINISTRADOR" as const, id: adminId };
      this.completeCargoPickup(r, order, shipment, actor, pickedUpAt, "Coordinación verificó la recogida física por Rappi Cargo.");
      return { ok: true };
    });
  }

  private completeCargoPickup(run: DispatchRun, order: Order, shipment: Order | ChildShipment,
    actor: OrderActor, pickedUpAt: number, reason: string) {
    const booking = run.external!;
    if (this.preparingTurbo(order, shipment)) {
      // Verified physical pickup proves the bag was prepared by this instant, not at checkout.
      this.checkResult(this.repo.transitionStatus(order.id, "LISTO_PARA_DESPACHO", {role: "SISTEMA", id: "RAPPI_CARGO"}, {
        effectiveAt: pickedUpAt, reason: "Alistamiento acreditado por la recogida física verificada de Cargo.",
      }));
    }
    if (shipment.fulfillmentStatus === "LISTO_PARA_DESPACHO") {
      this.checkResult(this.repo.transitionStatus(order.id, "REPARTIDOR_ASIGNADO", actor, {
        shipmentId: run.shipmentId, effectiveAt: pickedUpAt, reason,
      }));
    }
    if (booking.confirmedLoad) shipment.transportLoad = booking.confirmedLoad;
    this.recordPickup(run, actor, pickedUpAt, reason);
    booking.status = "ASSIGNED";
    run.providerId = booking.providerId;
    run.assignedAt ??= pickedUpAt;
    run.reason = booking.providerStage === "DELIVERED" || booking.providerStage === "PENDING_REVIEW"
      ? "EXTERNAL_PROVIDER_" + booking.providerStage + "_REQUIRES_RECONCILIATION" : undefined;
    this.event("PICKUP_CONFIRMED", actor.id ?? "RAPPI_CARGO", run.id, "RAPPI_CARGO");
  }
  confirmCargoDelivery(id: string, amountCOP: number, collectionReference: string, adminId: string) {
    const r = this.run(id);
    const e = this.requireCargo(r);
    const reference = typeof collectionReference === "string" ? collectionReference.trim() : "";
    if (e.providerStage !== "DELIVERED" || (!e.cargoDeliveryMatched && !e.cargoDeliveredAt) ||
        (r.cashDue > 0 && e.cashCollectionIndicated === false) ||
        (r.cashDue > 0 && (!reference || reference.length > 100))) {
      fail("CARGO_PROOF_PENDING", "Verifica la entrega y registra la referencia del comprobante de recaudo de Cargo.");
    }
    if (r.status === "DELIVERED" && (e.cashCollectionReference ?? "") !== reference) {
      fail("RECEIPT_CONFLICT", "El despacho ya tiene otro comprobante de recaudo.");
    }
    return this.finishDelivery(id, amountCOP, adminId, { kind: "CARGO", reference });
  }
  recordCargoSettlement(id: string, reference: string, netCOP: number, deductionsCOP: number, adminId: string) {
    const receipt = typeof reference === "string" ? reference.trim() : "";
    return this.repo.transaction(() => {
      const r = this.run(id);
      const e = this.requireCargo(r);
      if (r.status !== "DELIVERED" || r.cashCollected <= 0 || !receipt || receipt.length > 100 ||
          !Number.isSafeInteger(netCOP) || netCOP <= 0 ||
          !Number.isSafeInteger(deductionsCOP) || deductionsCOP < 0 ||
          netCOP + deductionsCOP !== r.cashCollected) {
        fail("INVALID_SETTLEMENT", "Registra una liquidación verificada que concilie el neto y las deducciones con el efectivo recibido.", 400);
      }
      if (e.bankReceipt) {
        if (e.bankReceipt.reference !== receipt || e.bankReceipt.netCOP !== netCOP || e.bankReceipt.deductionsCOP !== deductionsCOP)
          fail("RECEIPT_CONFLICT", "El despacho ya tiene una liquidación con otros datos.");
        return { ok: true };
      }
      if (Object.values(this.state.runs).some(other => other.external?.bankReceipt?.reference === receipt)) {
        fail("RECEIPT_CONFLICT", "La referencia de esta línea de liquidación ya se utilizó.");
      }
      e.bankReceipt = { reference: receipt, netCOP, deductionsCOP, recordedAt: this.now(), actorId: adminId };
      const { order } = this.target(r);
      if (order.payment.cashToCollect === 0 && Object.values(this.state.runs).filter(other =>
          other.orderId === order.id && other.status !== "CANCELLED" && other.cashDue > 0)
        .every(other => other.external?.bankReceipt)) order.payment.cashSettled = true;
      this.event("CARGO_SETTLEMENT_RECORDED", adminId, id);
      return { ok: true };
    });
  }
  confirmCargoReturn(id: string, returnReference: string, adminId: string) {
    const reference = typeof returnReference === "string" ? returnReference.trim() : "";
    return this.repo.transaction(() => {
      const r = this.run(id);
      const e = this.requireCargo(r);
      if (e.returnReference === reference && reference) return { ok: true };
      if (e.providerStage !== "RETURNED" || e.returnReference || !reference || reference.length > 100 ||
          r.cashCollected !== 0 || ["DELIVERED", "CANCELLED"].includes(r.status)) {
        fail("RETURN_NOT_CONFIRMED", "Verifica el retorno físico y la situación del recaudo antes de liberar la mercancía.");
      }
      const { order, shipment } = this.target(r);
      this.checkResult(this.repo.transitionStatus(order.id, "CANCELADO", { role: "ADMINISTRADOR", id: adminId }, {
        shipmentId: r.shipmentId, reason: "Coordinación confirmó el retorno físico de Rappi Cargo",
      }));
      if (shipment.physicalReturnPending) {
        this.checkResult(this.repo.confirmPhysicalReturn(order.id, adminId, this.deps.products(), reference, r.shipmentId));
      }
      e.returnReference = reference;
      this.markCancelled(r, order);
      this.event("EXTERNAL_RETURN_CONFIRMED", adminId, r.id);
      return { ok: true };
    });
  }
  private requireCargo(run: DispatchRun) {
    const e = run.external;
    if (!e || e.simulation || e.providerId !== "rappi-cargo" || this.deps.simulation)
      return fail("INVALID_PROVIDER", "El despacho no pertenece a Rappi Cargo operativo.");
    return e;
  }

  /** Only a supervised simulator action; no public webhook impersonation. Live callbacks require provider verification. */
  externalProgress(
    id: string,
    action: string,
    adminId: string,
    pin?: string,
    amount = 0,
  ) {
    const r = this.run(id);
    if (
      !this.deps.simulation ||
      !r.external?.simulation ||
      r.external.status !== "ASSIGNED" ||
      r.external.cancellationPending
    )
      fail("SIMULATION_ONLY", "Acción disponible solo para servicio simulado");
    if (action === "delivered")
      return this.finishDelivery(id, amount, adminId, { kind: "SIMULATION", pin: String(pin) });
    return this.repo.transaction(() => {
      if (action === 'pickup' && r.pickedUpAt !== undefined) return { ok: true };
      if (action !== "pickup" || r.status !== "ASSIGNED")
        fail("INVALID_STATE", "Estado simulado inválido");
      const { order, shipment } = this.target(r);
      if (this.prescriptionPending(order, shipment))
        fail("PRESCRIPTION_REVIEW_REQUIRED", "Farmacia debe aprobar la fórmula antes de la recogida");
      this.recordPickup(r, { role: "ADMINISTRADOR", id: adminId });
      this.event("SIMULATED_PICKUP", adminId, id);
      return { ok: true };
    });
  }
  reconcileLegacy(
    dispatchId: string,
    input: { driverId?: string; cashDueCOP: number; note: string; pickupEvidence?: {pickedUpAt:string; sourceReference:string} },
    adminId: string,
  ) {
    return this.repo.transaction(() => {
      const r = this.run(dispatchId),
        { order, shipment } = this.target(r);
      const fingerprint=hash(JSON.stringify({driverId:input.driverId||null,cashDueCOP:input.cashDueCOP,note:input.note?.trim(),pickupEvidence:input.pickupEvidence||null}));
      if(r.legacyReconciliation){
        if(r.legacyReconciliation.fingerprint!==fingerprint)fail("RECONCILIATION_CONFLICT","La conciliación ya fue completada con otros datos. Revisa la auditoría.");
        return {ok:true,replayed:true};
      }
      if(shipment.fulfillmentStatus==="EN_CAMINO"&&!shipment.driver)fail("CUSTODY_REQUIRED","Resuelve primero la custodia física del pedido histórico");
      let historicalPickup=shipment.timestamps.pickedUpAt;
      if(shipment.fulfillmentStatus==="EN_CAMINO" && !historicalPickup){
        const evidence=input.pickupEvidence;
        const at=Date.parse(evidence?.pickedUpAt||"");
        if(!evidence || !Number.isFinite(at) || at>this.now() || at<Date.parse(order.createdAt) || !/^[\w./:-]{8,160}$/.test(evidence.sourceReference||""))
          fail("PICKUP_EVIDENCE_REQUIRED","Falta evidencia de la recogida histórica: fecha comprobada y referencia del soporte. Conservamos EN_CAMINO y la custodia pendiente.");
        historicalPickup=evidence!.pickedUpAt;
      }
      if (
        r.reason !== "LEGACY_ASSIGNMENT_REQUIRES_RECONCILIATION" ||
        terminal(shipment.fulfillmentStatus)
      )
        fail(
          "INVALID_LEGACY",
          "Solo aplica a un despacho histórico activo pendiente de conciliación",
        );
      if (
        !input.note?.trim() ||
        !Number.isSafeInteger(input.cashDueCOP) ||
        input.cashDueCOP < 0
      )
        fail(
          "RECONCILIATION_REQUIRED",
          "Confirma saldo pendiente e incidencia",
          400,
        );
      const other = Object.values(this.state.runs)
        .filter((x) => x.orderId === order.id && x.id !== r.id && x.status !== "CANCELLED")
        .reduce((n, x) => n + x.cashDue - x.cashCollected, 0);
      const outstanding =
        order.payment.method === "CASH_ON_DELIVERY"
          ? order.payment.cashToCollect || 0
          : 0;
      if (input.cashDueCOP + other > outstanding)
        fail("CASH_MISMATCH", "El saldo supera el pendiente de la compra");
      if (shipment.driver) {
        if (input.driverId !== shipment.driver.id)
          fail(
            "CUSTODY_MISMATCH",
            "La conciliación debe conservar al conductor previamente registrado",
          );
        const a = this.account(input.driverId!);
        if (a.activeDispatchId && a.activeDispatchId !== r.id)
          fail("DRIVER_BUSY", "El conductor tiene otro despacho");
        const v = this.deps
          .transport()
          .vehicles.find((v) => v.driverId === input.driverId);
        if (!v || !this.fit(r, v))
          fail(
            "CAPACITY_PENDING",
            "Configura y verifica el vehículo antes de conciliar",
          );
        a.status = "BUSY";
        a.activeDispatchId = r.id;
        r.driverId = input.driverId;
        r.providerId = "OWN";
        r.assignedAt = Date.parse(
          shipment.timestamps.assignedAt || new Date(this.now()).toISOString(),
        );
        const d = this.repo.getDriverById(input.driverId!)!;
        d.activeAssignmentId = r.id;
        d.activeOrderId = order.id;
        d.isOnline = true;
        d.currentStatus = historicalPickup
          ? "EN_CAMINO_CLIENTE"
          : "EN_RUTA_A_HUB";
        r.pickedUpAt = historicalPickup
          ? Date.parse(historicalPickup)
          : undefined;
        r.status = r.pickedUpAt ? "PICKED_UP" : "ASSIGNED";
      } else {
        if (shipment.fulfillmentStatus === "EN_CAMINO")
          fail(
            "CUSTODY_REQUIRED",
            "Resuelve primero la custodia física del pedido histórico",
          );
        r.status = "PENDING";
      }
      r.cashDue = input.cashDueCOP;
      r.legacyReconciliation={fingerprint,at:this.now(),actorId:adminId,...(input.pickupEvidence?{pickupEvidence:structuredClone(input.pickupEvidence)}:{})};
      r.reason = undefined;
      this.event("LEGACY_RECONCILED", adminId, r.id, input.note.slice(0, 200));
      return { ok: true };
    });
  }
  quoteDrivers() {
    return this.repo.getAllDrivers().map((d) => {
      const a = this.state.accounts[d.id];
      return {
        ...d,
        operationalEligible:
          !!a?.enabled &&
          a.status === "AVAILABLE" &&
          !!a.heartbeatAt &&
          this.now() - a.heartbeatAt <=
            this.state.config.heartbeatMaxAgeSeconds * 1000 &&
          this.now() - Date.parse(d.currentLocation.updatedAt) <=
            this.state.config.locationMaxAgeSeconds * 1000,
      };
    });
  }
  requestTransfer(id: string, to: string, adminId: string) {
    return this.repo.transaction(() => {
      const r = this.run(id);
      if (
        !r.pickedUpAt ||
        !r.driverId ||
        (r.external &&
          !["CANCELLED", "REJECTED"].includes(r.external.status)) ||
        !["PICKED_UP", "INCIDENT"].includes(r.status) ||
        r.transfer
      )
        fail(
          "INVALID_CUSTODY",
          "La transferencia requiere custodia propia activa",
        );
      if (!this.eligible(r, to))
        fail(
          "INELIGIBLE_DRIVER",
          "El receptor no tiene capacidad o disponibilidad comprobada",
        );
      r.transfer = { from: r.driverId!, to, requestedBy: adminId };
      const a = this.account(to);
      a.status = "OFFER_PENDING";
      a.activeDispatchId = id;
      this.repo.getDriverById(to)!.currentStatus = "OFERTA_PENDIENTE";
      this.event("CUSTODY_TRANSFER_REQUESTED", adminId, id);
      return r.transfer;
    });
  }
  releaseCustody(id: string, dispatchId: string) {
    return this.repo.transaction(() => {
      const r = this.run(dispatchId);
      this.assertOwned(r, id);
      if (!r.transfer || r.transfer.from !== id)
        fail("INVALID_CUSTODY", "No existe transferencia autorizada");
      r.transfer!.releasedAt ??= this.now();
      this.event("CUSTODY_RELEASED", id, dispatchId);
      return { ok: true };
    });
  }
  acceptCustody(id: string, dispatchId: string) {
    return this.repo.transaction(() => {
      const r = this.run(dispatchId),
        t = r.transfer;
      if (!t || t.to !== id || !t.releasedAt)
        fail(
          "INVALID_CUSTODY",
          "El conductor anterior debe confirmar la entrega de custodia",
        );
      if (t!.acceptedAt) return { ok: true };
      const c = this.eligible(r, id, true);
      if (!c)
        fail("INELIGIBLE_DRIVER", "Capacidad o disponibilidad no válidas");
      const { order, shipment } = this.target(r);
      this.releaseDriver(r);
      r.driverId = id;
      const d = this.repo.getDriverById(id)!;
      shipment.transportLoad = this.fit(r, c!.vehicle)!;
      shipment.driver = {
        id: d.id,
        name: d.name,
        phone: d.phone,
        vehiclePlate: d.vehiclePlate,
        vehicleType: d.vehicleType,
        rating: d.rating,
        photo: d.photo,
      };
      if (shipment.fulfillmentStatus === "CON_INCIDENCIA")
        this.checkResult(
          this.repo.transitionStatus(
            order.id,
            "EN_CAMINO",
            { role: "ADMINISTRADOR", id: t!.requestedBy },
            { shipmentId: r.shipmentId },
          ),
        );
      r.status = "PICKED_UP";
      t!.acceptedAt = this.now();
      const a = this.account(id);
      a.status = "BUSY";
      a.activeDispatchId = r.id;
      d.activeOrderId = order.id;
      d.activeAssignmentId = r.id;
      d.isOnline = true;
      d.currentStatus = "EN_CAMINO_CLIENTE";
      this.event("CUSTODY_ACCEPTED", id, r.id);
      return { ok: true };
    });
  }
  settlement(id: string) {
    this.account(id);
    return {
      driverId: id,
      cashHeldCOP: this.repo.getDriverById(id)!.cashBalance,
      collections: Object.values(this.state.runs)
        .filter((r) => r.driverId === id && r.cashCollected > 0)
        .map((r) => ({
          dispatchId: r.id,
          code: r.code,
          collectedCOP: r.cashCollected,
        })),
    };
  }
  settle(id: string, amount: number, receiptId: string, adminId: string) {
    return this.repo.transaction(() => {
      this.account(id);
      if (
        !receiptId ||
        receiptId.length > 100 ||
        !Number.isSafeInteger(amount) ||
        amount <= 0
      )
        fail("INVALID_SETTLEMENT", "Importe y recibo requeridos", 400);
      const prior = this.state.settlements[receiptId];
      if (prior) {
        if (prior.driverId !== id || prior.amountCOP !== amount)
          fail(
            "RECEIPT_CONFLICT",
            "El recibo ya se utilizó para otra operación",
          );
        return { ok: true };
      }
      const d = this.repo.getDriverById(id)!;
      if (amount > d.cashBalance)
        fail("CASH_MISMATCH", "El recibo supera el efectivo pendiente");
      d.cashBalance -= amount;
      this.state.settlements[receiptId] = {
        driverId: id,
        amountCOP: amount,
        adminId,
        at: this.now(),
      };
      this.event("CASH_SETTLED", adminId, id, receiptId);
      return { ok: true };
    });
  }
  private reduceCollection(order: Order, amount: number) {
    const balance = order.payment.method === "CASH_ON_DELIVERY"
      ? (order.payment.cashToCollect ?? order.totals.total)
      : 0;
    order.payment.cashToCollect = Math.max(0, balance - amount);
  }
  private markCancelled(run: DispatchRun, order: Order) {
    if (run.status === "CANCELLED") return;
    this.reduceCollection(order, Math.max(0, run.cashDue - run.cashCollected));
    run.status = "CANCELLED";
  }
  synchronizeOrders() {
    const runs = Object.values(this.state.runs);
    // Los históricos también se revisan. Un índice del barrido evita recorrer
    // todos los pedidos por cada despacho y se descarta al terminar el tick.
    const byOrder = new Map<string, Order>();
    if (runs.length > 1) {
      for (const order of this.repo.getAllOrders().reverse()) {
        byOrder.set(order.id, order);
        byOrder.set(order.orderNumber, order);
      }
    }
    const awaitingExternal = (r: DispatchRun) => r.external && !["CANCELLED", "REJECTED"].includes(r.external.status);
    const changed = runs.filter((r) => {
      const status = this.target(r, byOrder.get(r.orderId)).shipment.fulfillmentStatus;
      if (!terminal(status) || r.status === (status === "ENTREGADO" ? "DELIVERED" : "CANCELLED")) return false;
      return !(awaitingExternal(r) && r.status === "INCIDENT" && r.reason === "CANCELLED_ORDER_EXTERNAL_RECONCILIATION");
    });
    if (!changed.length) return;
    this.repo.transaction(() => {
      for (const r of changed) {
        if (awaitingExternal(r)) {
          r.status = "INCIDENT";
          r.reason = "CANCELLED_ORDER_EXTERNAL_RECONCILIATION";
          continue;
        }
        const offer = r.offerId ? this.state.offers[r.offerId] : undefined;
        if (offer?.status === "PENDING") {
          offer.status = "RELEASED";
          this.unreserveOffer(offer);
        }
        const { order, shipment } = this.target(r, byOrder.get(r.orderId));
        if (shipment.fulfillmentStatus === "ENTREGADO") r.status = "DELIVERED";
        else this.markCancelled(r, order);
        this.event("ORDER_STATE_SYNCHRONIZED", "SYSTEM", r.id);
      }
    });
  }
  async tick() {
    this.synchronizeOrders();
    this.repo.startDueScheduledPreparation(this.now());
    if (this.tracksCargoLocations()) {
      this.cargoLocations.sweep(id => this.cargoCustody(this.state.runs[id]), this.now(), this.state.config.locationMaxAgeSeconds);
    } else this.cargoLocations.clear();
    if (
      Object.values(this.state.offers).some(
        (o) => o.status === "PENDING" && o.expiresAt <= this.now(),
      )
    )
      this.repo.transaction(() => {
        for (const o of Object.values(this.state.offers)) {
          if (o.status === "PENDING" && o.expiresAt <= this.now()) {
            o.status = "EXPIRED";
            const r = this.run(o.dispatchId);
            this.unreserveOffer(o);
            r.status = "PENDING";
            r.offerId = undefined;
            this.event("OFFER_EXPIRED", "SYSTEM", r.id);
          }
        }
      });
    for (const r of Object.values(this.state.runs)) {
      if (["DELIVERED", "CANCELLED"].includes(r.status)) {
        this.nextProviderPoll.delete(r.id);
        continue;
      }
      if (r.external?.status === 'CANCELLED' && this.cancelledPrivateBooking(r)) {
        if (this.now() >= (this.nextProviderPoll.get(r.id)?.nextAt ?? 0)) await this.reconcile(r.id);
        continue;
      }
      if (
        r.external &&
        (["REQUESTING", "UNKNOWN", "ACCEPTED"].includes(r.external.status) ||
          r.external.cancellationPending || (!r.external.simulation && r.external.status === "ASSIGNED"))
      ) {
        if ((r.external.providerStage === "DELIVERED" && !this.cargoClosingIncident(r)) ||
            r.external.providerStage === "RETURNED") continue;
        if (
          this.now() - r.external.startedAt >
            this.state.config.searchSeconds * 1000 &&
          r.status !== "INCIDENT" && !r.external.providerStage &&
          r.external.status !== "ASSIGNED" &&
          !(r.status === "SEARCHING" && this.cargoAwaitingCourier(r))
        )
          this.repo.transaction(() => {
            r.status = "INCIDENT";
            r.reason = "EXTERNAL_PENDING_RECONCILIATION";
            this.event("INCIDENT", "SYSTEM", r.id);
          });
        if (r.external.simulation || this.now() >= (this.nextProviderPoll.get(r.id)?.nextAt ?? 0)) {
          await this.reconcile(r.id);
        }
        if (r.external.cargoReady?.state === 'WAITING') await this.notifyCargoReady(r.id);
        continue;
      }
      if (["PENDING", "SEARCHING"].includes(r.status)) await this.search(r.id);
    }
  }
  private estimateView(estimate?:PickupEstimate) {
    if(!estimate)return undefined;
    const ageSeconds=Math.max(0,(this.now()-estimate.observedAt)/1000),stale=ageSeconds>this.state.config.routeMaxAgeSeconds;
    return {kind:estimate.kind, meters:estimate.meters, source:estimate.source, observedAt:estimate.observedAt, ageSeconds, stale, seconds:stale?undefined:estimate.seconds};
  }
  canViewDeliveryContact(run: DispatchRun | undefined, driverId: string) {
    return !!run && run.driverId === driverId &&
      ["ASSIGNED", "PICKED_UP", "INCIDENT"].includes(run.status) &&
      !(run.transfer?.releasedAt && !run.transfer.acceptedAt);
  }
  private hasCurrentOffer(run: DispatchRun, driverId: string) {
    const offer = run.offerId ? this.state.offers[run.offerId] : undefined;
    return offer?.driverId === driverId && offer.dispatchId === run.id &&
      offer.status === "PENDING" && offer.expiresAt > this.now();
  }
  private pickupWarehouse(storeId: string) {
    const store = this.deps.stores().find(s => s.id === storeId);
    return store && {id:store.id, name:store.name, address:store.address, coordinates:visibleCoordinates(store.coordinates), verifiedEntrance:visibleCoordinates(store.verifiedEntrance)};
  }
  driverDispatch(r: DispatchRun, id: string) {
    const offer = r.offerId ? this.state.offers[r.offerId] : undefined;
    if (
      r.driverId !== id &&
      !this.hasCurrentOffer(r, id) &&
      !(r.transfer?.to === id && !r.transfer.acceptedAt)
    )
      fail("FORBIDDEN", "No tienes acceso a este despacho", 403);
    const { order, shipment } = this.target(r);
    const mayContact = this.canViewDeliveryContact(r, id);
    return {
      dispatchId: r.id,
      assignmentId: r.id,
      tripId: shipment.tripId,
      purchaseCode: order.purchaseCode,
      dispatchCode: r.code,
      orderId: order.id,
      shipmentId: r.shipmentId,
      status: r.status,
      offer:
        offer?.driverId === id
          ? { id: offer.id, expiresAt: offer.expiresAt, status: offer.status }
          : undefined,
      warehouse: this.pickupWarehouse(shipment.storeId || order.storeId),
      items: shipment.items.map((i) => ({
        productId: i.productId,
        name: i.name,
        presentation: i.presentation,
        quantity: i.quantity,
      })),
      sellablePackages: shipment.items.reduce((n, i) => n + i.quantity, 0),
      weightGrams: shipment.transportLoad?.grossWeightGrams,
      volumeCm3: shipment.transportLoad?.volumeCm3,
      warnings: [
        "Transportar unidades cerradas; verificar embalaje y precintos",
      ],
      destination: mayContact ? visibleDestination(order.deliveryAddress) : undefined,
      customerPhone: mayContact ? order.customer.phone : undefined,
      pickupEstimate: this.estimateView(r.estimate),
      cashToCollect: r.status === "CANCELLED" ? 0 : r.cashDue - r.cashCollected,
      releaseRequested: r.releaseRequested,
      transfer: r.transfer
        ? {
            from: r.transfer.from,
            to: r.transfer.to,
            released: !!r.transfer.releasedAt,
            accepted: !!r.transfer.acceptedAt,
          }
        : undefined,
      actions:
        r.transfer && !r.transfer.acceptedAt
          ? r.transfer.to === id
            ? r.transfer.releasedAt
              ? ["accept-custody"]
              : []
            : ["release-custody"]
          : offer?.status === "PENDING"
            ? ["accept", "reject"]
            : r.releaseRequested && !r.pickedUpAt
              ? ["release"]
              : r.status === "ASSIGNED"
              ? r.releaseRequested
                ? ["release"]
                : ["arrived-hub", "pickup", "incident"]
              : r.status === "PICKED_UP"
                ? ["delivered", "incident"]
                : [],
    };
  }
  driverAssignments(id: string) {
    this.account(id);
    return Object.values(this.state.runs)
      .filter(
        (r) =>
          (r.driverId === id &&
            !["DELIVERED", "CANCELLED"].includes(r.status)) ||
          this.hasCurrentOffer(r, id) ||
          (r.transfer?.to === id && !r.transfer.acceptedAt),
      )
      .map((r) => this.driverDispatch(r, id));
  }
  customerMessage(orderId: string) {
    const order=this.repo.getOrderById(orderId);
    if(order?.deliveryReview?.status==='PENDING' && order.fulfillmentStatus==='PENDIENTE_CONFIRMACION') return 'Solicitud recibida. La sede confirmará contigo el costo y la disponibilidad de entrega. No se ha realizado ningún cobro ni reservado un horario.';
    const runs = Object.values(this.state.runs).filter(
      (r) => r.orderId === orderId,
    );
    if (runs.some(r => r.status !== 'CANCELLED' && this.cancelledPrivateBooking(r, order)))
      return "Rappi Cargo canceló el despacho. La sede está verificando el estado de tu pedido.";
    if (runs.some(r => r.external?.providerStage === "PENDING_REVIEW" && !["CANCELLED", "DELIVERED"].includes(r.status)))
      return "Rappi Cargo está revisando el cierre de la entrega.";
    if (runs.some((r) => ["SEARCH_EXHAUSTED", "INCIDENT"].includes(r.status)))
      return "Estamos coordinando tu entrega. Te informaremos cuando tengamos una opción confirmada.";
    if (runs.some((r) => ["SEARCHING", "OFFER_PENDING"].includes(visibleDispatchStatus(r, this.now()))))
      return "Estamos confirmando un repartidor para tu entrega.";
    if (runs.some((r) => r.status === "PENDING"))
      return "Estamos preparando tu entrega; el repartidor aún no está confirmado.";
    if(runs.some(r=>r.status==='ASSIGNED'))return 'Repartidor confirmado. Estamos coordinando la recogida en la sede.';
    if(runs.some(r=>r.status==='PICKED_UP' && r.external?.providerStage !== 'DELIVERED'))return 'Tu entrega está en camino. Consulta el avance de cada despacho.';
    return undefined;
  }
  customerDispatches(orderId: string) {
    return Object.values(this.state.runs)
      .filter((r) => r.orderId === orderId)
      .map((r) => {
        const status = visibleDispatchStatus(r, this.now());
        const driverConfirmed = !!r.assignedAt && status !== "SEARCHING" &&
          (r.providerId !== "rappi-cargo" || !r.external?.cargoCourierConflict);
        return {
          id: r.id,
          code: r.code,
          shipmentId: r.shipmentId,
          status:
            status === "SEARCH_EXHAUSTED" || status === "INCIDENT"
              ? "REQUIERE_ATENCION"
              : status === "OFFER_PENDING" || status === "SEARCHING"
                ? "BUSCANDO_REPARTIDOR"
                : status,
          provider:
            r.providerId === "OWN"
              ? "Flota propia BOLT"
              : driverConfirmed && r.external?.status === "ASSIGNED"
                ? r.external.providerName || r.external.providerId
                : undefined,
          driverConfirmed,
          pickupEstimate: driverConfirmed ? this.estimateView(r.estimate) : undefined,
          cashToCollect: r.status === "CANCELLED" ? 0 : r.cashDue - r.cashCollected,
          events: this.state.events
            .filter(
              (e) =>
                e.dispatchId === r.id &&
                [
                  "DISPATCH_ASSIGNED",
                  "PICKUP_CONFIRMED",
                  "DELIVERED",
                  "INCIDENT",
                  "RELEASE_CONFIRMED",
                  "CUSTODY_ACCEPTED",
                ].includes(e.type),
            )
            .map(({ id, at, type }) => ({ id, at, type })),
        };
      });
  }
  historicalOrders() {
    return this.repo.getAllOrders().filter(order=>!order.deliveryReview).map(order=>{
      const runs=Object.values(this.state.runs).filter(r=>r.orderId===order.id);
      const closed=terminal(order.fulfillmentStatus);
      return {id:order.id,code:order.purchaseCode||order.orderNumber,storeId:order.storeId,status:order.fulfillmentStatus,
        classification:closed?'CLOSED':!runs.length?'UNREGISTERED':runs.some(r=>r.reason==='LEGACY_ASSIGNMENT_REQUIRES_RECONCILIATION')?'RECONCILIATION_PENDING':'REGISTERED',
        canRegister:!closed&&order.fulfillmentStatus!=='PENDIENTE_CONFIRMACION'&&!runs.length,
        dispatches:runs.map(r=>{const {shipment}=this.target(r);return {id:r.id,code:r.code,status:r.status,reason:r.reason,driverId:shipment.driver?.id,cashDueCOP:order.payment.method==='CASH_ON_DELIVERY'?order.payment.cashToCollect:null,pickedUpAt:shipment.timestamps.pickedUpAt,needsPickupEvidence:shipment.fulfillmentStatus==='EN_CAMINO'&&!shipment.timestamps.pickedUpAt,needsReconciliation:r.reason==='LEGACY_ASSIGNMENT_REQUIRES_RECONCILIATION',reconciledAt:r.legacyReconciliation?.at};})};
    });
  }
  registerHistoricalOrder(id:string,actorId:string) {
    return this.repo.transaction(()=>{
      const order=this.repo.getOrderById(id);if(!order)fail('NOT_FOUND','Pedido no encontrado',404);
      if(terminal(order!.fulfillmentStatus))return {registered:false,closed:true};
      if(order!.fulfillmentStatus==='PENDIENTE_CONFIRMACION')fail('ORDER_NOT_CONFIRMED','Primero verifica y confirma la compra mediante el flujo existente.');
      const before=Object.values(this.state.runs).some(r=>r.orderId===id);this.registerOrder(order!,true);
      if(!before)this.event('LEGACY_REGISTERED',actorId,undefined,id);
      return {registered:true,replayed:before};
    });
  }
  private staffDispatch(run: DispatchRun) {
    const {external, transfer} = run;
    const shipment = this.target(run).shipment;
    return {
      id:run.id, orderId:run.orderId, shipmentId:run.shipmentId, code:run.code, status:run.status,
      createdAt:run.createdAt, searchStartedAt:run.searchStartedAt, assignedAt:run.assignedAt,
      arrivedAt:run.arrivedAt, pickedUpAt:run.pickedUpAt, deliveredAt:run.deliveredAt,
      driverId:run.driverId, providerId:run.providerId, releaseRequested:run.releaseRequested,
      reason:run.reason, cashDue:run.cashDue, cashCollected:run.cashCollected,
      estimate:this.estimateView(run.estimate),
      transfer:transfer && {from:transfer.from, to:transfer.to, releasedAt:transfer.releasedAt, acceptedAt:transfer.acceptedAt},
      external:external && {
        key:external.key, reference:external.reference, providerId:external.providerId, providerName:external.providerName,
        status:external.status, simulation:external.simulation, startedAt:external.startedAt, updatedAt:external.updatedAt,
        providerStage:external.providerStage, cargoWebhookReceivedAt:external.cargoWebhookReceivedAt,
        costCOP:external.costCOP, cancellationPending:external.cancellationPending,
        cashCollectionIndicated:external.cashCollectionIndicated, cashCollectionReference:external.cashCollectionReference,
        returnReference:external.returnReference,
        driver:external.driver && {id:external.driver.id, name:external.driver.name},
        bankReceipt:external.bankReceipt && {
          netCOP:external.bankReceipt.netCOP, reference:external.bankReceipt.reference, recordedAt:external.bankReceipt.recordedAt,
          deductionsCOP:external.bankReceipt.deductionsCOP,
        },
      },
      fulfillmentStatus:shipment.fulfillmentStatus,
      items:shipment.items.map(({productId,name,presentation,quantity})=>({productId,name,presentation,quantity})),
      weightGrams:shipment.transportLoad?.grossWeightGrams,
      offers:Object.values(this.state.offers).filter(o => o.dispatchId === run.id)
        .map(o => ({id:o.id, dispatchId:o.dispatchId, driverId:o.driverId, createdAt:o.createdAt, expiresAt:o.expiresAt,
          status:o.status, estimate:this.estimateView(o.estimate)})),
    };
  }
  adminView() {
    return {
      pendingDeliveryReviews:this.repo.getAllOrders().filter(o=>o.deliveryReview?.status==='PENDING' && o.fulfillmentStatus==='PENDIENTE_CONFIRMACION').map(o=>({id:o.id,code:o.purchaseCode||o.orderNumber,storeId:o.storeId,storeName:o.storeName,items:o.items.map(({productId,name,presentation,quantity,price})=>({productId,name,presentation,quantity,price})),subtotal:o.totals.subtotal,requestedAt:o.createdAt,requestedMode:o.deliveryReview?.requestedMode})),
      historicalOrders:this.historicalOrders(),
      config: this.state.config,
      providers: DISABLED_LIVE_PROVIDERS.map(provider =>
        provider.id === "rappi" && this.deps.providers?.some(candidate => this.providerEnabled(candidate, false))
          ? { ...provider, name: "Rappi Cargo", enabled: true,
              reason: this.deps.cargoOnly ? "Despacho exclusivo de Turbo y Programado" : "Respaldo Turbo de la flota propia" }
          : provider),
      simulation: !!this.deps.simulation,
      drivers: Object.keys(this.state.accounts).map((id) =>
        ({...this.profile(id, true),cashHeldCOP:this.repo.getDriverById(id)?.cashBalance||0}),
      ),
      orders: this.repo
        .getAllOrders()
        .filter((o) =>
          Object.values(this.state.runs).some((r) => r.orderId === o.id),
        )
        .map((o) => ({
          id: o.id,
          code: o.purchaseCode,
          storeId: o.storeId,
          warehouse: this.pickupWarehouse(o.storeId),
          status: o.fulfillmentStatus,
          dispatches: Object.values(this.state.runs)
            .filter((r) => r.orderId === o.id)
            .map(r => this.staffDispatch(r)),
        })),
      metrics: this.metrics(),
      events: this.state.events.map(({id, at, type, actorId, dispatchId, detail}) => ({id, at, type, actorId, dispatchId, detail})),
    };
  }
  metrics() {
    const runs = Object.values(this.state.runs),
      assigned = runs.filter((r) => r.assignedAt),
      // Registration time is not the beginning of a historical assignment.
      // Keep those runs in operational totals, but exclude unmeasured intervals.
      measuredAssignments = assigned.filter((r) => !r.legacyReconciliation && Number.isFinite(r.assignedAt) && r.assignedAt! >= (r.searchStartedAt ?? r.createdAt)),
      picked = runs.filter((r) => r.arrivedAt && r.pickedUpAt && r.pickedUpAt >= r.arrivedAt);
    return {
      dispatches: runs.length,
      assigned: assigned.length,
      averageAssignmentSeconds: measuredAssignments.length
        ? measuredAssignments.reduce(
            (n, r) =>
              n + (r.assignedAt! - (r.searchStartedAt ?? r.createdAt)) / 1000,
            0,
          ) / measuredAssignments.length
        : null,
      averageWarehouseWaitSeconds: picked.length
        ? picked.reduce(
            (n, r) => n + (r.pickedUpAt! - r.arrivedAt!) / 1000,
            0,
          ) / picked.length
        : null,
      expiredOffers: Object.values(this.state.offers).filter(
        (o) => o.status === "EXPIRED",
      ).length,
      rejectedOffers: Object.values(this.state.offers).filter(
        (o) => o.status === "REJECTED",
      ).length,
      failedSearches: this.state.events.filter(
        (e) => e.type === "SEARCH_EXHAUSTED",
      ).length,
      incidents: this.state.events.filter((e) => e.type === "INCIDENT").length,
      unknownExternal: runs.filter((r) => r.external?.status === "UNKNOWN")
        .length,
    };
  }
}
