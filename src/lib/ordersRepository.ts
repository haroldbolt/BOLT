import { isDemoInventoryDeliveryOrder } from './demoInventoryDelivery';
import { sameCheckoutAttempt } from './checkoutAttempt';
import { customerMayCancelDelivery } from './orderCancellation';
import { scheduledPreparationAt } from './customerTrackingTiming';
import {FulfillmentStorage} from './fulfillmentStorage';
import { captureDispatchStages } from './dispatchStageWebhook';
import { allowsCargoPrepaidDelivery, usesCargoDelivery } from './cargoPayment';
import {newDispatchState, type DispatchState} from '../types/dispatch';
import { makeWarehouseAssignment } from './warehouseAssignment';
import { WAREHOUSES } from '../data/warehouseConfig';
import type { Store } from '../types';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { 
  Order, 
  ChildShipment, 
  DriverProfile, 
  FulfillmentStatus, 
  OrderStatusHistoryEntry, 
  OrderActor, 
  Product,
  OperationRole,
  GPSTelemetry
} from '../types';
import { INITIAL_ORDERS, INITIAL_DRIVERS } from '../data/seedData';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = process.env.BOLT_DATA_DIR || path.resolve(__dirname, '../data');

const ORDERS_FILE = path.join(DATA_DIR, 'persisted-orders.json');
const DRIVERS_FILE = path.join(DATA_DIR, 'persisted-drivers.json');
const AUDIT_FILE = path.join(DATA_DIR, 'persisted-audit.json');
const TELEMETRY_FILE = path.join(DATA_DIR, 'persisted-telemetry.json');

// Matriz autorizada de transiciones permitidas por estado
const ALLOWED_TRANSITIONS: Record<FulfillmentStatus, FulfillmentStatus[]> = {
  PENDIENTE_CONFIRMACION: ['CONFIRMADO', 'CANCELADO'],
  CONFIRMADO: ['EN_ALISTAMIENTO', 'CANCELADO'],
  EN_ALISTAMIENTO: ['LISTO_PARA_DESPACHO', 'CON_INCIDENCIA', 'CANCELADO'],
  LISTO_PARA_DESPACHO: ['REPARTIDOR_ASIGNADO', 'CON_INCIDENCIA', 'CANCELADO'],
  REPARTIDOR_ASIGNADO: ['EN_CAMINO', 'LISTO_PARA_DESPACHO', 'CON_INCIDENCIA', 'CANCELADO'],
  EN_CAMINO: ['ENTREGADO', 'CON_INCIDENCIA', 'CANCELADO'],
  CON_INCIDENCIA: ['EN_CAMINO', 'LISTO_PARA_DESPACHO', 'ENTREGADO', 'CANCELADO'],
  ENTREGADO: [], // Terminal
  CANCELADO: [], // Terminal
};

// Roles autorizados por transición
const ROLE_PERMISSIONS: Partial<Record<FulfillmentStatus, string[]>> = {
  CONFIRMADO: ['CLIENTE', 'BODEGA', 'ADMINISTRADOR', 'COORDINADOR', 'SISTEMA'],
  EN_ALISTAMIENTO: ['BODEGA', 'ALISTADOR', 'COORDINADOR', 'ADMINISTRADOR'],
  LISTO_PARA_DESPACHO: ['BODEGA', 'ALISTADOR', 'DESPACHADOR', 'COORDINADOR', 'ADMINISTRADOR'],
  REPARTIDOR_ASIGNADO: ['BODEGA', 'COORDINADOR', 'ADMINISTRADOR', 'SISTEMA'],
  EN_CAMINO: ['CONDUCTOR', 'BODEGA', 'COORDINADOR', 'ADMINISTRADOR'],
  ENTREGADO: ['CONDUCTOR', 'BODEGA', 'COORDINADOR', 'ADMINISTRADOR'],
  CON_INCIDENCIA: ['CONDUCTOR', 'BODEGA', 'COORDINADOR', 'ADMINISTRADOR', 'SISTEMA'],
  CANCELADO: ['CLIENTE', 'BODEGA', 'COORDINADOR', 'ADMINISTRADOR', 'SISTEMA', 'SOPORTE'],
};

export interface OrdersRepositoryOptions {
  dataDir?: string;
  ordersFile?: string;
  driversFile?: string;
  auditFile?: string;
  telemetryFile?: string;
}

function itemQuantities(items: Order['items']): Map<string, number> | null {
  const quantities = new Map<string, number>();
  for (const { productId, quantity } of items) {
    const total = (quantities.get(productId) ?? 0) + quantity;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || !Number.isSafeInteger(total)) return null;
    quantities.set(productId, total);
  }
  return quantities;
}

export class OrdersRepository {
  private orders: Order[] = [];
  private drivers: DriverProfile[] = [];
  private auditHistory: OrderStatusHistoryEntry[] = [];
  private telemetryHistory: Record<string, GPSTelemetry[]> = {};
  private initialized = false;
  private inTransaction = false;
  private transactionReservations: (() => void)[] = [];
  private unified = false;
  private committedRevision = 0;
  private trackDemoDispatchStages = false;
  private commitListeners = new Set<() => void>();
  public onCommit(listener: () => void) {
    this.commitListeners.add(listener);
    return () => this.commitListeners.delete(listener);
  }
  private didCommit() {
    this.committedRevision++;
    if (this.commitListeners.size) queueMicrotask(() => {
      for (const listener of this.commitListeners) listener();
    });
  }
  get inventoryCacheRevision() { return this.committedRevision; }
  private fulfillmentFile: string;
  public dispatchState: DispatchState = newDispatchState();

  // commit() serializa estas referencias sin ceder el hilo. Solo el punto de
  // recuperación anterior a una mutación necesita una copia en memoria.
  private currentState() {
    return {orders:this.orders, drivers:this.drivers, audit:this.auditHistory, telemetry:this.telemetryHistory, dispatch:this.dispatchState};
  }
  private restore(s:any) {this.orders=s.orders;this.drivers=s.drivers;this.auditHistory=s.audit;this.telemetryHistory=s.telemetry;this.dispatchState=s.dispatch}
  private persistUnified() {
    const snapshot = this.currentState();
    const outbox = this.trackDemoDispatchStages && snapshot.dispatch.demoStageOutbox;
    if (outbox) {
      // Some legacy writers call flush outside a transaction. A failed disk write
      // must never make a new notification visible to a worker already retrying.
      snapshot.dispatch = {...snapshot.dispatch, demoStageOutbox: {...outbox, events: {...outbox.events}}};
      captureDispatchStages(snapshot.orders, snapshot.dispatch);
    }
    new FulfillmentStorage(this.dataDir).commit(snapshot);
    if (outbox) this.dispatchState.demoStageOutbox = snapshot.dispatch.demoStageOutbox;
    this.unified=true;
    this.didCommit();
  }
  public enableDispatchStageOutbox() {
    this.trackDemoDispatchStages = true;
    if (this.dispatchState.demoStageOutbox) return;
    this.transaction(() => {
      this.dispatchState.demoStageOutbox = {activatedAt: Date.now(), events: {}};
      captureDispatchStages(this.orders, this.dispatchState, true);
    });
  }
  /** One synchronous writer (server lock). All dispatch/order/driver changes commit in one atomic rename. */
  public transaction<T>(fn:()=>T):T {
    if(this.inTransaction)return fn();
    const before=structuredClone(this.currentState()),previousRevision=new FulfillmentStorage(this.dataDir).read()?.revision||0;this.inTransaction=true;
    try {const value=fn();this.persistUnified();return value}
    catch(error){
      const durable=new FulfillmentStorage(this.dataDir).read();
      if((durable?.revision||0)>previousRevision) { this.restore(durable); this.didCommit(); }
      else {
        for(const release of this.transactionReservations.reverse()) release();
        if(JSON.stringify(this.currentState())!==JSON.stringify(before)) this.restore(before);
      }
      throw error;
    }
    finally {this.transactionReservations=[];this.inTransaction=false}
  }
  public flush() {if(!this.inTransaction)this.persistUnified()}
  public addDriver(driver:DriverProfile) {if(this.drivers.some(d=>d.id===driver.id))throw Error('Conductor duplicado');this.drivers.push(driver)}
  private dataDir: string;
  private ordersFile: string;
  private driversFile: string;
  private auditFile: string;
  private telemetryFile: string;

  constructor(options?: OrdersRepositoryOptions) {
    this.dataDir = options?.dataDir || DATA_DIR;
    this.ordersFile = options?.ordersFile || (options?.dataDir ? path.join(options.dataDir, 'persisted-orders.json') : ORDERS_FILE);
    this.driversFile = options?.driversFile || (options?.dataDir ? path.join(options.dataDir, 'persisted-drivers.json') : DRIVERS_FILE);
    this.auditFile = options?.auditFile || (options?.dataDir ? path.join(options.dataDir, 'persisted-audit.json') : AUDIT_FILE);
    this.telemetryFile = options?.telemetryFile || (options?.dataDir ? path.join(options.dataDir, 'persisted-telemetry.json') : TELEMETRY_FILE);
    this.fulfillmentFile=path.join(this.dataDir,'persisted-fulfillment.json');
    this.init();
  }

  /**
   * Carga los datos desde el almacenamiento persistente en disco o desde los datos semilla
   */
  public init() {
    if(fs.existsSync(this.fulfillmentFile)) {
      const data=new FulfillmentStorage(this.dataDir).read();
      this.restore(data);this.unified=true;this.initialized=true;return;
    }
    if (!fs.existsSync(this.dataDir)) {
      try {
        fs.mkdirSync(this.dataDir, { recursive: true });
      } catch (e) {
        console.error('[OrdersRepository] No se pudo crear directorio de datos:', e);
      }
    }

    // 1. Cargar o Inicializar Pedidos
    if (fs.existsSync(this.ordersFile)) {
      try {
        const raw = fs.readFileSync(this.ordersFile, 'utf-8');
        this.orders = JSON.parse(raw);
      } catch (err) {
        throw Error('No se pudo leer el archivo de pedidos. Se requiere recuperar la fuente existente.');
      }
    } else {
      this.orders = JSON.parse(JSON.stringify(INITIAL_ORDERS));
      this.saveOrders();
    }

    // 2. Cargar o Inicializar Conductores
    if (fs.existsSync(this.driversFile)) {
      try {
        const raw = fs.readFileSync(this.driversFile, 'utf-8');
        this.drivers = JSON.parse(raw);
      } catch (err) {
        throw Error('No se pudo leer el archivo de conductores. Se requiere recuperar la fuente existente.');
      }
    } else {
      this.drivers = JSON.parse(JSON.stringify(INITIAL_DRIVERS));
      this.saveDrivers();
    }

    // 3. Cargar o Inicializar Auditoría
    if (fs.existsSync(this.auditFile)) {
      try {
        const raw = fs.readFileSync(this.auditFile, 'utf-8');
        this.auditHistory = JSON.parse(raw);
      } catch (err) {
        throw Error('No se pudo leer el archivo de auditoría. Se requiere recuperar la fuente existente.');
      }
    } else {
      this.auditHistory = [];
      this.saveAudit();
    }

    // 4. Cargar o Inicializar Telemetría GPS Persistente
    if (fs.existsSync(this.telemetryFile)) {
      try {
        const raw = fs.readFileSync(this.telemetryFile, 'utf-8');
        this.telemetryHistory = JSON.parse(raw);
      } catch (err) {
        throw Error('No se pudo leer el archivo de telemetría. Se requiere recuperar la fuente existente.');
      }
    } else {
      this.telemetryHistory = {};
      this.saveTelemetry();
    }

    // Normalizar IDs estables y estructuras iniciales si faltan
    this.normalizeInitialState();
    this.initialized = true;
  }

  private normalizeInitialState() {
    let modified = false;
    for (const order of this.orders) {
      if (!order.assignmentId) {
        order.assignmentId = `ASG-${order.id.replace('ORD-2026-', '')}`;
        modified = true;
      }
      if (!order.tripId) {
        order.tripId = `TRP-${order.id.replace('ORD-2026-', '')}`;
        modified = true;
      }
      if (!order.statusHistory) {
        order.statusHistory = [];
        modified = true;
      }
      if (order.childShipments && order.childShipments.length > 0) {
        for (let i = 0; i < order.childShipments.length; i++) {
          const child = order.childShipments[i];
          if (!child.assignmentId) {
            child.assignmentId = `ASG-${order.id.replace('ORD-2026-', '')}-${i + 1}`;
            modified = true;
          }
          if (!child.tripId) {
            child.tripId = `TRP-${order.id.replace('ORD-2026-', '')}-${i + 1}`;
            modified = true;
          }
          if (!child.statusHistory) {
            child.statusHistory = [];
            modified = true;
          }
        }
      }
    }
    if (modified) {
      this.saveOrders();
    }
  }

  private saveOrders() {
    if(this.inTransaction)return;
    if(this.unified || this.initialized){this.persistUnified();return;}
    try {
      const temp=this.ordersFile+'.tmp';
      fs.writeFileSync(temp, JSON.stringify(this.orders, null, 2), 'utf-8');
      fs.renameSync(temp,this.ordersFile);
    } catch (e) {
      console.error('[OrdersRepository] Error guardando pedidos en disco:', e);
      throw e;
    }
  }

  private saveDrivers() {
    if(this.inTransaction)return;
    if(this.unified || this.initialized){this.persistUnified();return;}
    try {
      fs.writeFileSync(this.driversFile, JSON.stringify(this.drivers, null, 2), 'utf-8');
    } catch (e) {
      console.error('[OrdersRepository] Error guardando conductores en disco:', e);
    }
  }

  private saveAudit() {
    if(this.inTransaction)return;
    if(this.unified || this.initialized){this.persistUnified();return;}
    try {
      fs.writeFileSync(this.auditFile, JSON.stringify(this.auditHistory, null, 2), 'utf-8');
    } catch (e) {
      console.error('[OrdersRepository] Error guardando historial de auditoría en disco:', e);
    }
  }

  private saveTelemetry() {
    if(this.inTransaction)return;
    if(this.unified || this.initialized){this.persistUnified();return;}
    try {
      fs.writeFileSync(this.telemetryFile, JSON.stringify(this.telemetryHistory, null, 2), 'utf-8');
    } catch (e) {
      console.error('[OrdersRepository] Error guardando telemetría en disco:', e);
    }
  }

  // ==========================================
  // CONSULTAS
  // ==========================================

  public getAllOrders(): Order[] {
    return [...this.orders];
  }

  public getOrderById(id: string): Order | undefined {
    return this.orders.find(o => o.id === id || o.orderNumber === id);
  }

  public getOrderByCreationRequest(id:string): Order | undefined {return this.orders.find(o=>o.creationRequestId===id)}

  public updatePrescriptionReview(orderId: string, review: Order['prescriptionReview']) {
    const order = this.getOrderById(orderId);
    if (!order) return { success: false as const, code: 404, error: 'Pedido no encontrado.' };
    if (order.fulfillmentStatus === 'CANCELADO' || order.fulfillmentStatus === 'ENTREGADO') {
      return { success: false as const, code: 409, error: 'El pedido ya está cerrado.' };
    }
    return this.transaction(() => {
      order.prescriptionReview = { ...order.prescriptionReview, ...review };
      if (review?.status === 'APROBADA' && order.transportConfirmation) this.startReservedPreparation(order);
      return { success: true as const, order };
    });
  }

  // No automatic reassignment and no public mutation endpoint. Authorized
  // operations must call this method explicitly, with a configured active store.
  public recordWarehouseAssignment(orderId:string, warehouse:Store, actor:OrderActor): Order {
    if(!['ADMINISTRADOR','COORDINADOR'].includes(actor.role)) throw Error('Operación no autorizada');
    const configured=WAREHOUSES.find(store=>store.id===warehouse.id);
    if(!configured) throw Error('Sede no configurada');
    warehouse=configured;
    if(!warehouse.isActive) throw Error('Sede inactiva');
    const order=this.getOrderById(orderId); if(!order) throw Error('Pedido no encontrado');
    if(order.storeId===warehouse.id) return order;
    const previous={...order};
    const initial=order.warehouseAssignment || { ...makeWarehouseAssignment(order.id,{id:order.storeId,name:order.storeName,customerName:order.storeName} as Store),revision:1};
    order.warehouseAssignment=makeWarehouseAssignment(order.id,warehouse,initial);
    order.storeId=warehouse.id; order.storeName=warehouse.name;
    try {this.saveOrders()} catch(error){Object.assign(order,previous);throw error}
    return order;
  }

  public getOrdersByStore(storeId: string): Order[] {
    return this.orders.filter(o => o.storeId === storeId);
  }

  public getOrdersByStatus(status: FulfillmentStatus): Order[] {
    return this.orders.filter(o => o.fulfillmentStatus === status);
  }

  public getAuditHistory(orderId?: string): OrderStatusHistoryEntry[] {
    if (orderId) {
      return this.auditHistory.filter(h => h.orderId === orderId);
    }
    return [...this.auditHistory];
  }

  public getAllDrivers(): DriverProfile[] {
    return [...this.drivers];
  }

  public getDriverById(id: string): DriverProfile | undefined {
    return this.drivers.find(d => d.id === id);
  }

  // ==========================================
  // CREACIÓN DE PEDIDO CON RESERVA ATÓMICA
  // ==========================================

  public createOrder(orderData: Order, catalogProducts?: Product[], warehouse?: Store): { success: boolean; created?: boolean; order?: Order; error?: string; code?: string } {
    if (orderData.creationRequestId) {
      const prior = this.getOrderByCreationRequest(orderData.creationRequestId);
      if (prior) {
        const sameBinding = prior.checkoutAttemptVerifier || orderData.checkoutAttemptVerifier
          ? sameCheckoutAttempt(prior, orderData.checkoutAttemptVerifier) : true;
        const sameIntent = sameBinding && prior.creationRequestFingerprint === orderData.creationRequestFingerprint &&
          prior.customerAccountId === orderData.customerAccountId;
        return sameIntent ? { success: true, order: prior } : { success: false, code:'CHECKOUT_REVIEW_REQUIRED', error: 'La solicitud ya fue utilizada con otros datos.' };
      }
    }
    // 1. Validar que no exista un pedido con el mismo ID
    if (this.orders.some(o => o.id === orderData.id)) {
      return { success: false, error: `Pedido duplicado: ya existe un pedido con ID ${orderData.id}` };
    }

    const quantities = itemQuantities(orderData.items);
    if (!quantities?.size) return { success: false, error: 'Cantidad de unidades inválida.' };
    if(orderData.childShipments?.length) {
      const childQuantities = itemQuantities(orderData.childShipments.flatMap(child => child.items));
      if(!childQuantities || childQuantities.size !== quantities.size ||
        [...quantities].some(([id, quantity]) => childQuantities.get(id) !== quantity) ||
        orderData.childShipments.some(child => child.storeId && child.storeId !== orderData.storeId)) {
        return {success:false,error:'Los despachos no coinciden con las unidades o sede de la compra.'};
      }
    }
    // 2. Validar el total por variante antes de aplicar cualquier reserva.
    const reservations: { product: Product; before: Product['reservedStockByStore']; quantity: number }[] = [];
    if (catalogProducts) {
      for (const [id, quantity] of quantities) {
        const prod = catalogProducts.find(p => p.id === id);
        if (!prod) {
          return { success: false, error: `Producto no encontrado en catálogo: ${id}` };
        }
        const currentStock = prod.stockByStore[orderData.storeId] ?? 0;
        const currentReserved = prod.reservedStockByStore?.[orderData.storeId] ?? 0;
        const availableToSell = currentStock - currentReserved;

        if (!Number.isSafeInteger(availableToSell) || availableToSell < quantity) {
          return {
            success: false,
            code: 'INSUFFICIENT_STOCK',
            error: `Inventario insuficiente para ${prod.name} (${prod.sku}) en ${orderData.storeName}. Disponibles: ${Number.isSafeInteger(availableToSell) ? Math.max(0, availableToSell) : 0}`,
          };
        }
        reservations.push({ product: prod, before: prod.reservedStockByStore, quantity: currentReserved + quantity });
      }
    }

    // 3. Asignar IDs estables para GPS y telemetría
    const cleanId = orderData.id.replace('ORD-2026-', '');
    if (!orderData.assignmentId) {
      orderData.assignmentId = `ASG-${cleanId}`;
    }
    if (!orderData.tripId) {
      orderData.tripId = `TRP-${cleanId}`;
    }

    // Asignar IDs estables a los envíos divididos
    if (orderData.isSplitOrder && orderData.childShipments) {
      orderData.childShipments.forEach((child, idx) => {
        if (!child.assignmentId) child.assignmentId = `ASG-${cleanId}-${idx + 1}`;
        if (!child.tripId) child.tripId = `TRP-${cleanId}-${idx + 1}`;
        if (!child.childOrderId) child.childOrderId = `${orderData.id}-${String.fromCharCode(65 + idx)}`;
        if (!child.statusHistory) child.statusHistory = [];
      });
    }

    if(warehouse && warehouse.id===orderData.storeId) orderData.warehouseAssignment=makeWarehouseAssignment(orderData.id,warehouse);

    // 4. Registrar evento de auditoría inicial
    const initialActor: OrderActor = { role: 'CLIENTE', id: orderData.customer.email, name: orderData.customer.name };
    const historyEntry: OrderStatusHistoryEntry = {
      id: `HIST-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
      orderId: orderData.id,
      previousStatus: 'PENDIENTE_CONFIRMACION',
      newStatus: orderData.fulfillmentStatus,
      timestamp: new Date().toISOString(),
      actor: initialActor,
      reason: 'Creación y registro de pedido en el servidor autoritativo',
      metadata: {
        deliveryMode: orderData.deliveryMode,
        isSplitOrder: !!orderData.isSplitOrder,
        itemsCount: orderData.items.length,
        totalCOP: orderData.totals.total,
      },
    };

    orderData.statusHistory = [historyEntry];
    this.auditHistory.push(historyEntry);

    // 5. Guardar pedido y reserva. El catálogo recibido vive fuera de la instantánea de pedidos.
    const rollbackReservations = () => {
      for (const { product, before } of reservations) product.reservedStockByStore = before;
    };
    for (const { product, before, quantity } of reservations) {
      product.reservedStockByStore = { ...before, [orderData.storeId]: quantity };
    }
    if (this.inTransaction && reservations.length) this.transactionReservations.push(rollbackReservations);
    this.orders.unshift(orderData);
    try {this.saveOrders()} catch(error) {
      this.orders=this.orders.filter(o=>o!==orderData);
      this.auditHistory=this.auditHistory.filter(h=>h!==historyEntry);
      rollbackReservations();
      throw error;
    }
    this.saveAudit();

    return { success: true, created: true, order: orderData };
  }

  private canStartReservedPreparation(order: Order, now: number) {
    if (order.fulfillmentStatus !== 'CONFIRMADO' || order.deliveryReview?.status === 'PENDING') return false;
    const review = order.prescriptionReview?.status;
    if (review === 'PENDIENTE_REVISION' || review === 'RECHAZADA' || (order.items.some(item => item.requiresPrescription) && review !== 'APROBADA')) return false;
    if (order.deliveryMode !== 'PROGRAMADO') return true;
    const startsAt = scheduledPreparationAt(order);
    return startsAt !== null && now >= startsAt;
  }

  /** Advance reserved bookings from durable state, including after a worker restart. */
  public startDueScheduledPreparation(now: number) {
    const due = this.orders.filter(order => order.deliveryMode === 'PROGRAMADO' &&
      order.transportConfirmation && this.canStartReservedPreparation(order, now));
    if (due.length) {
      this.transaction(() => {
        for (const order of due) this.startReservedPreparation(order, now);
      });
    }
  }

  /** Called inside the reservation, accepted delivery review, or prescription approval transaction. */
  public startReservedPreparation(order: Order, now = Date.now()) {
    if (!this.canStartReservedPreparation(order, now)) return;
    const deliveries = order.childShipments?.length ? order.childShipments : [order];
    const confirmedAt = order.timestamps.confirmedAt ?? new Date(now).toISOString();
    order.timestamps.confirmedAt = confirmedAt;
    for (const delivery of deliveries) {
      if (delivery.fulfillmentStatus !== 'CONFIRMADO') continue;
      delivery.timestamps.confirmedAt ??= confirmedAt;
      const result = this.transitionStatus(order.id, 'EN_ALISTAMIENTO', { role: 'SISTEMA' }, {
        shipmentId: 'shipmentId' in delivery ? delivery.shipmentId : undefined,
        effectiveAt: now,
        reason: 'Inventario reservado en la sede. Alistamiento iniciado.',
      });
      if (!result.success) throw new Error(result.error);
      delivery.automaticPreparation = true;
    }
    if (order.childShipments?.length && deliveries[0].timestamps.prepStartedAt) {
      order.timestamps.prepStartedAt ??= deliveries[0].timestamps.prepStartedAt;
    }
  }

  // ==========================================
  // MÁQUINA DE ESTADOS AUTORIZADA Y VALIDADA
  // ==========================================

  public transitionStatus(
    orderId: string,
    newStatus: FulfillmentStatus,
    actor: OrderActor,
    options?: {
      shipmentId?: string;
      reason?: string;
      deliveryCode?: string;
      cargoProof?: { dispatchId: string; amount: number; reference: string };
      effectiveAt?: number;
      catalogProducts?: Product[];
      notes?: string;
    }
  ): { success: boolean; order?: Order; childShipment?: ChildShipment; error?: string; code?: number } {
    const order = this.orders.find(o => o.id === orderId || o.orderNumber === orderId);
    if (!order) {
      return { success: false, error: `Pedido no encontrado: ${orderId}`, code: 404 };
    }

    const { shipmentId, reason, deliveryCode, catalogProducts, notes } = options || {};
    // A Cargo closure is a separate authenticated transition. Never accept a local PIN
    // in its place, or trust the absence of a PIN as evidence of payment or delivery.
    const deliveryVerified = (target: Order | ChildShipment) => {
      const proof = options?.cargoProof;
      const run = target.assignmentId ? this.dispatchState.runs[target.assignmentId] : undefined;
      const ext = run?.external;
      if (!proof) return !usesCargoDelivery(run) &&
        !!target.secretDeliveryCode && !!deliveryCode && String(deliveryCode).trim() === target.secretDeliveryCode;
      if (actor.role !== 'ADMINISTRADOR' || !actor.id || !run || run.orderId !== order.id ||
          run.id !== proof.dispatchId || run.id !== target.assignmentId || run.shipmentId !== shipmentId ||
          ('shipmentId' in target && target.parentOrderId !== order.id) ||
          target.fulfillmentStatus !== 'EN_CAMINO' || run.status !== 'PICKED_UP' || !run.pickedUpAt ||
          run.driverId || run.transfer || run.releaseRequested || run.providerId !== 'rappi-cargo' ||
          !ext || ext.simulation || ext.providerId !== 'rappi-cargo' || ext.cancellationPending ||
          ext.status !== 'ASSIGNED' || ext.providerStage !== 'DELIVERED' || ext.key !== run.id ||
          ext.reference !== run.id || !ext.cargoOrderId || (!ext.cargoDeliveryMatched && !ext.cargoDeliveredAt) ||
          run.cashCollected !== 0 ||
          !Number.isSafeInteger(proof.amount) || proof.amount !== run.cashDue) return false;
      return order.payment.method === 'CASH_ON_DELIVERY'
        ? proof.amount > 0 && ext.cashCollectionIndicated !== false &&
          !!proof.reference.trim() && proof.reference.length <= 100
        : allowsCargoPrepaidDelivery(order) && proof.amount === 0 && !proof.reference;
    };
    if(order.deliveryReview?.status==='PENDING' && newStatus!=='PENDIENTE_CONFIRMACION' && newStatus!=='CANCELADO') return {success:false,code:409,error:'Confirma la entrega desde la revisión de solicitudes: requiere cotización física vigente y aceptación del cliente.'};
    if ((newStatus === 'EN_ALISTAMIENTO' || newStatus === 'LISTO_PARA_DESPACHO') &&
      (order.prescriptionReview?.status === 'PENDIENTE_REVISION' || order.prescriptionReview?.status === 'RECHAZADA')) {
      return { success: false, code: 409, error: 'La fórmula veterinaria requiere aprobación antes de preparar o despachar el pedido.' };
    }
    const now = options?.effectiveAt ?? Date.now();
    if (newStatus === 'EN_ALISTAMIENTO' && order.fulfillmentStatus === 'CONFIRMADO') {
      const startsAt = scheduledPreparationAt(order);
      if (startsAt !== null && now < startsAt) {
        return { success: false, code: 409, error: 'El pedido programado sigue reservado para su franja. El alistamiento comienza a la hora prevista.' };
      }
    }
    const nowIso = new Date(now).toISOString();

    // -------------------------------------------------------------
    if(order.isSplitOrder && order.childShipments?.length && !shipmentId) return {success:false,code:400,error:'Gestiona cada entrega por separado; el estado principal se calcula al completar todas.'};
    // CASO A: TRANSICIÓN DE ENVÍO HIJO EN PEDIDO DIVIDIDO (>60 KG)
    // -------------------------------------------------------------
    if (order.isSplitOrder && order.childShipments && shipmentId) {
      const child = order.childShipments.find(s => s.shipmentId === shipmentId);
      if (!child) {
        return { success: false, error: `Envío hijo no encontrado: ${shipmentId}`, code: 404 };
      }

      const currentStatus = child.fulfillmentStatus;

      // Idempotencia: si ya está en el estado solicitado, retornar exitoso sin reprocesar
      if (currentStatus === newStatus) {
        return { success: true, order, childShipment: child };
      }

      // Validar permisos del rol para el nuevo estado
      const rolePermitted = this.validateRolePermission(actor, newStatus);
      if (!rolePermitted) {
        return {
          success: false,
          error: `Acción no autorizada: El rol '${actor.role}' no tiene permiso para cambiar el estado a '${newStatus}'`,
          code: 403,
        };
      }

      // Regla cliente: el cliente no puede avanzar estados operativos ni marcar entrega
      if (actor.role === 'CLIENTE') {
        if (newStatus !== 'CANCELADO') {
          return {
            success: false,
            error: 'Los clientes solo pueden consultar o solicitar cancelación antes de despacho.',
            code: 403,
          };
        }
        if (!customerMayCancelDelivery(child)) {
          return {
            success: false,
            error: 'No se puede cancelar el envío una vez iniciado el alistamiento o despacho.',
            code: 400,
          };
        }
      }

      // Validar matriz de transiciones permitidas
      const allowed = ALLOWED_TRANSITIONS[currentStatus] || [];
      if (!allowed.includes(newStatus)) {
        return {
          success: false,
          error: `Transición inválida: No se permite cambiar de '${currentStatus}' a '${newStatus}'. Permitidos: ${allowed.join(', ') || 'Ninguno (terminal)'}`,
          code: 400,
        };
      }

      if (newStatus === 'ENTREGADO') {
        if (!deliveryVerified(child)) {
          return {
            success: false,
            error: options?.cargoProof ? 'No se pudo verificar el cierre de Cargo.' : 'Código secreto de entrega inválido. Verifique el código de 4 dígitos proporcionado por el cliente.',
            code: 403,
          };
        }
        child.timestamps.deliveredAt = nowIso;

        // Descontar inventario físico definitivo para los ítems de este envío
        if (catalogProducts) {
          for (const item of child.items) {
            const prod = catalogProducts.find(p => p.id === item.productId);
            if (prod) {
              if (prod.stockByStore) {
                prod.stockByStore[order.storeId] = Math.max(0, (prod.stockByStore[order.storeId] || 0) - item.quantity);
              }
              if (prod.reservedStockByStore) {
                prod.reservedStockByStore[order.storeId] = Math.max(0, (prod.reservedStockByStore[order.storeId] || 0) - item.quantity);
              }
            }
          }
        }
      }

      // Manejo de Cancelación y Gestión de Stock
      if (newStatus === 'CANCELADO') {
        child.timestamps.cancelledAt = nowIso;
        child.cancelReason = reason || 'Cancelación de envío hijo';

        // Comprobar si fue antes o después de despacho
        const wasDispatchedOrPacked = ['LISTO_PARA_DESPACHO', 'REPARTIDOR_ASIGNADO', 'EN_CAMINO', 'CON_INCIDENCIA'].includes(currentStatus);
        if (wasDispatchedOrPacked) {
          child.physicalReturnPending = true;
          // NO reponer stock automáticamente: requiere confirmación de inspección física
        } else {
          // Pre-despacho: liberar reserva de forma atómica inmediatamente
          if (catalogProducts) {
            for (const item of child.items) {
              const prod = catalogProducts.find(p => p.id === item.productId);
              if (prod && prod.reservedStockByStore) {
                prod.reservedStockByStore[order.storeId] = Math.max(0, (prod.reservedStockByStore[order.storeId] || 0) - item.quantity);
              }
            }
          }
        }
      }

      // Actualizar marcas de tiempo correspondientes
      if (newStatus === 'EN_ALISTAMIENTO' && !child.timestamps.prepStartedAt) child.timestamps.prepStartedAt = nowIso;
      if (newStatus === 'LISTO_PARA_DESPACHO' && !child.timestamps.prepCompletedAt) child.timestamps.prepCompletedAt = nowIso;
      if (newStatus === 'REPARTIDOR_ASIGNADO' && !child.timestamps.assignedAt) child.timestamps.assignedAt = nowIso;
      if (newStatus === 'EN_CAMINO' && !child.timestamps.pickedUpAt) child.timestamps.pickedUpAt = nowIso;

      // Aplicar nuevo estado al envío hijo
      child.fulfillmentStatus = newStatus;

      // Registrar auditoría
      const auditEntry: OrderStatusHistoryEntry = {
        id: `HIST-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
        orderId: order.id,
        shipmentId: child.shipmentId,
        previousStatus: currentStatus,
        newStatus,
        timestamp: nowIso,
        actor,
        reason: reason || `Transición a ${newStatus} en envío hijo ${child.shipmentIndex}`,
        metadata: {
          shipmentIndex: child.shipmentIndex,
          shipmentCount: child.shipmentCount,
          weightKg: child.weightKg,
          notes,
        },
      };

      if (!child.statusHistory) child.statusHistory = [];
      child.statusHistory.push(auditEntry);
      if (!order.statusHistory) order.statusHistory = [];
      order.statusHistory.push(auditEntry);
      this.auditHistory.push(auditEntry);

      // Sincronizar estado del pedido padre con base en el conjunto de hijos
      this.recalculateParentOrderStatus(order, nowIso);

      this.saveOrders();
      this.saveAudit();

      return { success: true, order, childShipment: child };
    }

    // -------------------------------------------------------------
    // CASO B: TRANSICIÓN DEL PEDIDO COMPLETO (TURBO O PROGRAMADO)
    // -------------------------------------------------------------
    const currentStatus = order.fulfillmentStatus;

    // Idempotencia: si ya está en el estado solicitado, retornar exitoso
    if (currentStatus === newStatus) {
      return { success: true, order };
    }

    // Validar permisos del rol para el nuevo estado
    const rolePermitted = this.validateRolePermission(actor, newStatus);
    if (!rolePermitted) {
      return {
        success: false,
        error: `Acción no autorizada: El rol '${actor.role}' no tiene permiso para cambiar el estado a '${newStatus}'`,
        code: 403,
      };
    }

    // Regla de seguridad del cliente
    if (actor.role === 'CLIENTE') {
      if (newStatus !== 'CANCELADO') {
        return {
          success: false,
          error: 'Un botón de cliente no puede acreditar un pago ni marcar una entrega.',
          code: 403,
        };
      }
      if (!customerMayCancelDelivery(order)) {
        return {
          success: false,
          error: 'No se puede cancelar el pedido: la orden ya se encuentra en preparación o ruta.',
          code: 400,
        };
      }
    }

    // En pedidos divididos, no se puede forzar ENTREGADO directamente sobre el padre
    // mientras existan envíos hijos pendientes
    if (order.isSplitOrder && order.childShipments && order.childShipments.length > 0) {
      if (newStatus === 'ENTREGADO') {
        const pendingChildren = order.childShipments.filter(c => c.fulfillmentStatus !== 'ENTREGADO');
        if (pendingChildren.length > 0) {
          return {
            success: false,
            error: `No se puede marcar el pedido completo como entregado: faltan ${pendingChildren.length} envíos por entregar con sus respectivos códigos de seguridad.`,
            code: 400,
          };
        }
      }
    }

    // Validar matriz de transiciones permitidas
    const allowed = ALLOWED_TRANSITIONS[currentStatus] || [];
    if (!allowed.includes(newStatus)) {
      return {
        success: false,
        error: `Transición inválida: No se permite cambiar de '${currentStatus}' a '${newStatus}'. Permitidos: ${allowed.join(', ') || 'Ninguno (terminal)'}`,
        code: 400,
      };
    }

    if (newStatus === 'ENTREGADO') {
      if (!deliveryVerified(order)) {
        return {
          success: false,
          error: options?.cargoProof ? 'No se pudo verificar el cierre de Cargo.' : 'Código secreto de entrega inválido. Verifique los 4 dígitos suministrados por el cliente.',
          code: 403,
        };
      }
      order.timestamps.deliveredAt = nowIso;
      if (order.payment.method === 'CASH_ON_DELIVERY') {
        order.payment.cashSettled = true;
        order.payment.status = 'APROBADO';
      }

      // Descontar inventario físico definitivo
      if (catalogProducts) {
        for (const item of order.items) {
          const prod = catalogProducts.find(p => p.id === item.productId);
          if (prod) {
            if (prod.stockByStore) {
              prod.stockByStore[order.storeId] = Math.max(0, (prod.stockByStore[order.storeId] || 0) - item.quantity);
            }
            if (prod.reservedStockByStore) {
              prod.reservedStockByStore[order.storeId] = Math.max(0, (prod.reservedStockByStore[order.storeId] || 0) - item.quantity);
            }
          }
        }
      }
    }

    // Manejo de Cancelación y Gestión de Stock
    if (newStatus === 'CANCELADO') {
      order.timestamps.cancelledAt = nowIso;
      order.cancelReason = reason || 'Cancelación de pedido';

      const wasDispatchedOrPacked = ['LISTO_PARA_DESPACHO', 'REPARTIDOR_ASIGNADO', 'EN_CAMINO', 'CON_INCIDENCIA'].includes(currentStatus);
      if (wasDispatchedOrPacked) {
        order.physicalReturnPending = true;
        // Mercancía ya empacada o en tránsito: NO retornar a disponible sin confirmación física
      } else {
        // Pre-despacho: liberar stock reservado inmediatamente
        if (catalogProducts) {
          for (const item of order.items) {
            const prod = catalogProducts.find(p => p.id === item.productId);
            if (prod && prod.reservedStockByStore) {
              prod.reservedStockByStore[order.storeId] = Math.max(0, (prod.reservedStockByStore[order.storeId] || 0) - item.quantity);
            }
          }
        }
      }

      // Si tiene hijos, cancelar hijos no entregados
      if (order.childShipments) {
        order.childShipments.forEach(c => {
          if (c.fulfillmentStatus !== 'ENTREGADO') {
            c.fulfillmentStatus = 'CANCELADO';
            c.timestamps.cancelledAt = nowIso;
            c.cancelReason = order.cancelReason;
            if (wasDispatchedOrPacked) {
              c.physicalReturnPending = true;
            }
          }
        });
      }
    }

    // Actualizar timestamps
    if (!order.timestamps) order.timestamps = {};
    if (newStatus === 'EN_ALISTAMIENTO' && !order.timestamps.prepStartedAt) order.timestamps.prepStartedAt = nowIso;
    if (newStatus === 'LISTO_PARA_DESPACHO' && !order.timestamps.prepCompletedAt) order.timestamps.prepCompletedAt = nowIso;
    if (newStatus === 'REPARTIDOR_ASIGNADO' && !order.timestamps.assignedAt) order.timestamps.assignedAt = nowIso;
    if (newStatus === 'EN_CAMINO' && !order.timestamps.pickedUpAt) order.timestamps.pickedUpAt = nowIso;

    // Aplicar nuevo estado al pedido
    order.fulfillmentStatus = newStatus;

    // Registrar auditoría
    const auditEntry: OrderStatusHistoryEntry = {
      id: `HIST-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
      orderId: order.id,
      previousStatus: currentStatus,
      newStatus,
      timestamp: nowIso,
      actor,
      reason: reason || `Transición autorizada a ${newStatus}`,
      metadata: {
        paymentStatus: order.payment.status,
        deliveryMode: order.deliveryMode,
        driverId: order.driver?.id,
        notes,
      },
    };

    if (!order.statusHistory) order.statusHistory = [];
    order.statusHistory.push(auditEntry);
    this.auditHistory.push(auditEntry);

    this.saveOrders();
    this.saveAudit();

    return { success: true, order };
  }

  // ==========================================
  // CONFIRMACIÓN DE DEVOLUCIÓN FÍSICA A BODEGA
  // ==========================================

  public confirmPhysicalReturn(
    orderId: string,
    inspectorName: string,
    catalogProducts: Product[],
    notes?: string,
    shipmentId?: string
  ): { success: boolean; order?: Order; error?: string } {
    const order = this.orders.find(o => o.id === orderId || o.orderNumber === orderId);
    if (!order) return { success: false, error: 'Pedido no encontrado' };

    const target=order.childShipments?.length ? order.childShipments.find(c=>c.shipmentId===shipmentId) : order;
    if(!target || target.fulfillmentStatus!=='CANCELADO' || !target.physicalReturnPending) return {success:false,error:'Selecciona una entrega cancelada con devolución física pendiente.'};
    const nowIso=new Date().toISOString();
    for(const item of target.items) {
      const p=catalogProducts.find(p=>p.id===item.productId);
      if(p) p.reservedStockByStore[order.storeId]=Math.max(0,(p.reservedStockByStore[order.storeId]||0)-item.quantity);
    }
    target.physicalReturnPending=false; target.physicalReturnConfirmedAt=nowIso; target.physicalReturnConfirmedBy=inspectorName;

    const auditEntry: OrderStatusHistoryEntry = {
      id: `HIST-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
      orderId: order.id,
      previousStatus: order.fulfillmentStatus,
      newStatus: order.fulfillmentStatus,
      timestamp: nowIso,
      actor: { role: 'BODEGA', name: inspectorName },
      reason: `Devolución física inspeccionada y reingresada a inventario disponible. Notas: ${notes || 'Mercancía en perfecto estado.'}`,
      shipmentId,
      metadata: { physicalReturnCleared: true },
    };

    order.statusHistory?.push(auditEntry);
    this.auditHistory.push(auditEntry);

    this.saveOrders();
    this.saveAudit();

    return { success: true, order };
  }

  // ==========================================
  // ASIGNACIÓN DE CONDUCTOR
  // ==========================================

  public assignDriver(
    orderId: string,
    driverId: string,
    actor: OrderActor,
    shipmentId?: string
  ): { success: boolean; order?: Order; childShipment?: ChildShipment; error?: string; code?: number } {
    const order = this.orders.find(o => o.id === orderId || o.orderNumber === orderId);
    if (!order) return { success: false, error: 'Pedido no encontrado', code: 404 };

    const target=shipmentId ? order.childShipments?.find(c=>c.shipmentId===shipmentId) : order;
    const externalDriver=target?.transportLoad?.vehicle.externalOffer?.driver;
    const driver = this.drivers.find(d => d.id === driverId) || (externalDriver?.id===driverId ? externalDriver : undefined);
    if(!driver) return {success:false,error:'Conductor no encontrado',code:404};
    if(target?.transportLoad && target.transportLoad.driverId!==driverId) return {success:false,error:'Este despacho tiene capacidad confirmada con otro vehículo. Requiere una nueva validación operativa antes de reasignarlo.',code:409};
    const driverPayload = {
      id: driver.id,
      name: driver.name,
      phone: driver.phone,
      vehiclePlate: driver.vehiclePlate,
      vehicleType: driver.vehicleType,
      rating: driver.rating,
      photo: driver.photo,
    };

    const nowIso = new Date().toISOString();

    if (order.isSplitOrder && order.childShipments && shipmentId) {
      const child = order.childShipments.find(s => s.shipmentId === shipmentId);
      if (!child) return { success: false, error: `Envío hijo no encontrado: ${shipmentId}`, code: 404 };

      const previous=child.driver; child.driver=driverPayload;
      const result=this.transitionStatus(orderId, 'REPARTIDOR_ASIGNADO', actor, {
        shipmentId,
        reason: `Conductor ${driver.name} asignado al envío hijo ${child.shipmentIndex}`,
      });
      if(!result.success) child.driver=previous;
      return result;
    }

    const previous=order.driver; order.driver = driverPayload;
    const result=this.transitionStatus(orderId, 'REPARTIDOR_ASIGNADO', actor, {
      reason: `Conductor ${driver.name} asignado al pedido ${order.orderNumber}`,
    });
    if(!result.success) order.driver=previous;
    return result;
  }

  // ==========================================
  // CONFIRMACIÓN DE RECOGIDA (PICKUP) EN HUB
  // ==========================================

  public confirmPickup(
    orderId: string,
    actor: OrderActor,
    shipmentId?: string,
    effectiveAt?: number,
    reason = 'Recogida física verificada en bodega con precintos intactos. Inicio de recorrido.',
  ): { success: boolean; order?: Order; childShipment?: ChildShipment; error?: string; code?: number } {
    return this.transitionStatus(orderId, 'EN_CAMINO', actor, {
      shipmentId, effectiveAt,
      reason,
    });
  }

  // ==========================================
  // VERIFICACIÓN DE ENTREGA CON PIN SECRETO
  // ==========================================

  public verifyDelivery(
    orderId: string,
    deliveryCode: string,
    actor: OrderActor,
    shipmentId?: string,
    catalogProducts?: Product[],
    effectiveAt?: number,
  ): { success: boolean; order?: Order; childShipment?: ChildShipment; error?: string; code?: number } {
    return this.transitionStatus(orderId, 'ENTREGADO', actor, {
      shipmentId, effectiveAt,
      deliveryCode,
      catalogProducts,
      reason: 'Entrega física completada y verificada mediante PIN secreto de 4 dígitos suministrado por el cliente.',
    });
  }

  public completeDemoInventoryDelivery(orderId: string, actor: OrderActor) {
    if (actor.role !== 'ADMINISTRADOR') {
      return { success: false, code: 403, error: 'Solo Coordinación puede simular esta entrega.' };
    }
    const order = this.orders.find(candidate => candidate.id === orderId);
    if (!order || !isDemoInventoryDeliveryOrder(order)) {
      return { success: false, code: 404, error: 'Pedido de prueba no disponible.' };
    }
    if (order.fulfillmentStatus === 'ENTREGADO' && order.deliveryReview?.status === 'SIMULATED') {
      return { success: true, order };
    }
    if (order.fulfillmentStatus !== 'PENDIENTE_CONFIRMACION' || order.deliveryReview?.status !== 'PENDING' ||
        Object.values(this.dispatchState.runs).some(run => run.orderId === order.id)) {
      return { success: false, code: 409, error: 'El pedido de prueba debe estar pendiente de confirmación y sin despacho.' };
    }
    const review = order.deliveryReview;
    return this.transaction(() => {
      const timestamp = new Date().toISOString();
      const entry: OrderStatusHistoryEntry = {
        id: `HIST-${order.id}-demo-delivery`, orderId: order.id,
        previousStatus: order.fulfillmentStatus, newStatus: 'ENTREGADO',
        timestamp, actor,
        reason: 'Entrega simulada sin cobro para comprobar el descuento de inventario.',
        metadata: { simulated: true },
      };
      order.fulfillmentStatus = 'ENTREGADO';
      order.timestamps.deliveredAt = timestamp;
      order.deliveryReview = { ...review, status: 'SIMULATED' };
      (order.statusHistory ??= []).push(entry);
      this.auditHistory.push(entry);
      // El inventario se calcula desde el estado persistido del pedido.
      return { success: true, order };
    });
  }

  // ==========================================
  // REPORTE DE INCIDENCIA
  // ==========================================

  public reportIncident(
    orderId: string,
    actor: OrderActor,
    incidentType: string,
    description: string,
    shipmentId?: string
  ): { success: boolean; order?: Order; error?: string } {
    const order = this.orders.find(o => o.id === orderId || o.orderNumber === orderId);
    if (!order) return { success: false, error: 'Pedido no encontrado' };

    const incident = {
      id: `INC-${Date.now()}`,
      type: incidentType,
      description,
      createdAt: new Date().toISOString(),
      resolved: false,
    };

    if (!order.incidents) order.incidents = [];
    order.incidents.push(incident);

    return this.transitionStatus(orderId, 'CON_INCIDENCIA', actor, {
      shipmentId,
      reason: `Novedad reportada: [${incidentType}] ${description}`,
    });
  }

  // ==========================================
  // MÉTODOS AUXILIARES
  // ==========================================

  private recalculateParentOrderStatus(order: Order, nowIso: string) {
    if (!order.childShipments || order.childShipments.length === 0) return;

    const children = order.childShipments;
    const allDelivered = children.every(c => c.fulfillmentStatus === 'ENTREGADO');
    const allCancelled = children.every(c => c.fulfillmentStatus === 'CANCELADO');

    if (allDelivered) {
      order.fulfillmentStatus = 'ENTREGADO';
      order.timestamps.deliveredAt = nowIso;
      if (order.payment.method === 'CASH_ON_DELIVERY') {
        order.payment.cashSettled = true;
        order.payment.status = 'APROBADO';
      }
    } else if (allCancelled) {
      order.fulfillmentStatus = 'CANCELADO';
      order.timestamps.cancelledAt = nowIso;
    } else if (children.every(c => ['ENTREGADO','CANCELADO'].includes(c.fulfillmentStatus))) {
      order.fulfillmentStatus='CON_INCIDENCIA';
    } else if (children.some(c => c.fulfillmentStatus === 'CON_INCIDENCIA')) {
      order.fulfillmentStatus='CON_INCIDENCIA';
    } else if (children.some(c => c.fulfillmentStatus === 'EN_CAMINO')) {
      order.fulfillmentStatus = 'EN_CAMINO';
    } else if (children.some(c => c.fulfillmentStatus === 'REPARTIDOR_ASIGNADO')) {
      order.fulfillmentStatus = 'REPARTIDOR_ASIGNADO';
    } else if (children.some(c => c.fulfillmentStatus === 'LISTO_PARA_DESPACHO')) {
      order.fulfillmentStatus = 'LISTO_PARA_DESPACHO';
    } else if (children.some(c => c.fulfillmentStatus === 'EN_ALISTAMIENTO')) {
      order.fulfillmentStatus = 'EN_ALISTAMIENTO';
    } else { order.fulfillmentStatus='CONFIRMADO'; }
  }

  private validateRolePermission(actor: OrderActor, newStatus: FulfillmentStatus): boolean {
    // SISTEMA y ADMINISTRADOR tienen permiso universal sobre el ciclo operativo
    if (actor.role === 'SISTEMA' || actor.role === 'ADMINISTRADOR') return true;

    const allowedRoles = ROLE_PERMISSIONS[newStatus] || [];
    return allowedRoles.includes(actor.role);
  }

  // ==========================================
  // GESTIÓN Y PERSISTENCIA DE TELEMETRÍA GPS REAL
  // ==========================================

  public recordTelemetry(
    point: GPSTelemetry,
    actor: OrderActor,
    sameDeliveryArea?: (point: {lat: number; lng: number}, destination: {lat: number; lng: number}) => boolean,
  ): { success: boolean; code?: number; error?: string; point?: GPSTelemetry } {
    if (!point || !point.orderId) {
      return { success: false, code: 400, error: 'Identificador de pedido obligatorio en telemetría' };
    }

    const order = this.orders.find(o => o.id === point.orderId || o.orderNumber === point.orderId);
    if (!order) {
      return { success: false, code: 404, error: `Pedido no encontrado: ${point.orderId}` };
    }

    // Identificar la entidad objetivo (pedido completo o envío hijo de orden dividida)
    let targetStatus: FulfillmentStatus = order.fulfillmentStatus;
    let expectedDriverId = order.driver?.id;
    let expectedAssignmentId = order.assignmentId;
    let expectedTripId = order.tripId;

    if (point.shipmentId && order.childShipments && order.childShipments.length > 0) {
      const child = order.childShipments.find(c => c.shipmentId === point.shipmentId);
      if (!child) {
        return { success: false, code: 404, error: `Envío hijo no encontrado: ${point.shipmentId}` };
      }
      targetStatus = child.fulfillmentStatus;
      expectedDriverId = child.driver?.id || expectedDriverId;
      expectedAssignmentId = child.assignmentId || expectedAssignmentId;
      expectedTripId = child.tripId || expectedTripId;
    }

    // 1. Validación de ciclo de vida: Solo se permite telemetría activa en estado EN_CAMINO
    if (targetStatus === 'ENTREGADO') {
      return {
        success: false,
        code: 400,
        error: 'No se puede registrar telemetría de un pedido ya entregado. El recorrido ha finalizado.',
      };
    }
    if (targetStatus === 'CANCELADO') {
      return {
        success: false,
        code: 400,
        error: 'El pedido fue cancelado. El recorrido ha finalizado.',
      };
    }
    if (targetStatus !== 'EN_CAMINO') {
      return {
        success: false,
        code: 400,
        error: `El pedido está en estado ${targetStatus}. La transmisión GPS solo se permite en estado EN_CAMINO.`,
      };
    }

    // 2. Validación de autorización del conductor
    if (actor.role === 'CONDUCTOR') {
      const currentActorId = actor.id || point.driverId;
      if (currentActorId && expectedDriverId && currentActorId !== expectedDriverId) {
        return {
          success: false,
          code: 403,
          error: `Conductor no autorizado (${currentActorId}). El envío está asignado a ${expectedDriverId}.`,
        };
      }
    } else if (actor.role !== 'SISTEMA' && actor.role !== 'ADMINISTRADOR' && actor.role !== 'COORDINADOR') {
      return {
        success: false,
        code: 403,
        error: `Rol no autorizado (${actor.role}) para emitir coordenadas de telemetría.`,
      };
    }

    // Validar asignación y viaje si están definidos
    if (expectedAssignmentId && point.assignmentId && point.assignmentId !== expectedAssignmentId) {
      return {
        success: false,
        code: 400,
        error: `Asignación no coincide: recibido ${point.assignmentId}, esperado ${expectedAssignmentId}.`,
      };
    }
    if (expectedTripId && point.tripId && point.tripId !== expectedTripId) {
      return {
        success: false,
        code: 400,
        error: `Identificador de viaje no coincide: recibido ${point.tripId}, esperado ${expectedTripId}.`,
      };
    }

    const { latitude: lat, longitude: lng } = point;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return { success: false, code: 400, error: 'Coordenadas GPS inválidas.' };
    }
    // La caja histórica conserva los puntos de tránsito. Cajicá, entre otras
    // zonas habilitadas, puede extenderse fuera de esa caja.
    const inMetroArea = lat >= 4.40 && lat <= 4.90 && lng >= -74.30 && lng <= -73.90;
    if (!inMetroArea && !sameDeliveryArea?.({lat, lng}, order.deliveryAddress.coordinates)) {
      return {
        success: false,
        code: 400,
        error: 'Ubicación GPS fuera de la zona de este despacho.',
      };
    }

    // 4. Validación de precisión del sensor GPS
    if (typeof point.accuracy !== 'number' || isNaN(point.accuracy) || point.accuracy < 0 || point.accuracy > 200) {
      return {
        success: false,
        code: 400,
        error: `Precisión GPS insuficiente (${point.accuracy}m). Se rechazan lecturas con error superior a 200m.`,
      };
    }

    // 5. Validación de orden cronológico y secuencia ascendente
    const streamKey = point.shipmentId ? `${order.id}:${point.shipmentId}` : order.id;
    const history = this.telemetryHistory[streamKey] || [];

    if (history.length > 0) {
      const lastPoint = history[history.length - 1];

      // Rechazar secuencias fuera de orden o duplicadas
      if (point.sequenceNumber <= lastPoint.sequenceNumber) {
        return {
          success: false,
          code: 409,
          error: `Número de secuencia duplicado o retrasado: recibido #${point.sequenceNumber}, último registrado #${lastPoint.sequenceNumber}.`,
        };
      }

      // Rechazar marcas temporales regresivas
      if (point.timestamp < lastPoint.timestamp) {
        return {
          success: false,
          code: 400,
          error: `Marca temporal regresiva: timestamp recibido (${point.timestamp}) es anterior al último registrado (${lastPoint.timestamp}).`,
        };
      }
    }

    const pointWithId: GPSTelemetry = {
      ...point,
      pointId: point.pointId || `GPS-${Date.now()}-${point.sequenceNumber}`,
      driverId: point.driverId || expectedDriverId || 'DRV-CARLOS-01',
      assignmentId: point.assignmentId || expectedAssignmentId || `ASG-${order.id}`,
      tripId: point.tripId || expectedTripId || `TRP-${order.id}`,
    };

    if (!this.telemetryHistory[streamKey]) {
      this.telemetryHistory[streamKey] = [];
    }
    this.telemetryHistory[streamKey].push(pointWithId);

    // Si es un envío hijo, guardar también bajo la orden general para compatibilidad
    if (point.shipmentId && !this.telemetryHistory[order.id]) {
      this.telemetryHistory[order.id] = [pointWithId];
    } else if (point.shipmentId) {
      this.telemetryHistory[order.id].push(pointWithId);
    }

    // Actualizar ubicación física del conductor en su perfil
    const driverIdToUpdate = pointWithId.driverId;
    const driver = this.drivers.find(d => d.id === driverIdToUpdate);
    if (driver) {
      driver.currentLocation = {
        lat: pointWithId.latitude,
        lng: pointWithId.longitude,
        heading: pointWithId.heading,
        speed: pointWithId.speed,
        updatedAt: new Date(pointWithId.timestamp || Date.now()).toISOString(),
      };
      this.saveDrivers();
    }

    this.saveTelemetry();
    return { success: true, point: pointWithId };
  }

  public getLatestTelemetry(orderId: string, shipmentId?: string): GPSTelemetry | null {
    const streamKey = shipmentId ? `${orderId}:${shipmentId}` : orderId;
    const history = this.telemetryHistory[streamKey];
    if (history && history.length > 0) {
      return history[history.length - 1];
    }
    return null;
  }

  public getTelemetryHistory(orderId: string, shipmentId?: string, maxPoints?: number): GPSTelemetry[] {
    const streamKey = shipmentId ? `${orderId}:${shipmentId}` : orderId;
    const history = this.telemetryHistory[streamKey];
    if (history && history.length > 0) {
      return maxPoints === undefined ? [...history] : history.slice(-maxPoints);
    }
    return [];
  }
}

export const ordersRepository = new OrdersRepository();
