import type { CustomerTracking, CustomerTrackingCoordinates } from '../types/customerTracking';
import { estimateRoadTravel, haversine } from './deliveryService';
import { deliveryPushTitles } from './deliveryPushMilestones';

const titles = {
  PREPARING: 'En preparación',
  READY: 'Pedido preparado',
  PICKED_UP: 'Entregado al conductor',
  ON_THE_WAY: 'En camino',
  ...deliveryPushTitles,
} as const;

type DeliveryStage = keyof typeof titles;

export interface PushNotification {
  id: string;
  orderId: string;
  title: string;
  message: string;
  type: DeliveryStage;
  timestamp: number;
  read: boolean;
  compact?: true;
}

type NotificationStorage = Pick<Storage, 'getItem' | 'setItem'>;
type Listener = () => void;
export const notificationLifetime = 7000;
const recentStageMs = 60_000;
const arrivalRadiusMeters = 50;
const maximumApproachReadingAgeMs = 45_000;

function validCoordinates(point: CustomerTrackingCoordinates | null | undefined): point is CustomerTrackingCoordinates {
  return !!point && Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 &&
    Number.isFinite(point.lng) && Math.abs(point.lng) <= 180 && (point.lat !== 0 || point.lng !== 0);
}

function approachStage(tracking: CustomerTracking, serverNow: number): DeliveryStage | undefined {
  const destination = tracking.destination.coordinates;
  if (!validCoordinates(destination)) return;
  const maxAge = Math.min(maximumApproachReadingAgeMs, tracking.locationMaxAgeSeconds * 1000);
  const fresh = (timestamp: number | null) => typeof timestamp === 'number' && Number.isFinite(timestamp) &&
    timestamp <= serverNow && serverNow - timestamp <= maxAge;
  let minutes: number | undefined;
  const cargo = tracking.cargoLocation;
  const gps = tracking.telemetry;
  if (cargo?.status === 'LIVE' && fresh(cargo.measuredAt) && validCoordinates(cargo.coordinates)) {
    minutes = cargo.etaMinutes;
    if (minutes === 0 && haversine(cargo.coordinates, destination) <= arrivalRadiusMeters) return 'ARRIVED';
  } else if (tracking.locationStatus === 'LIVE' && gps && fresh(gps.timestamp) &&
      Number.isFinite(gps.accuracy) && gps.accuracy >= 0 && gps.accuracy <= 40) {
    const point = { lat: gps.latitude, lng: gps.longitude };
    if (!validCoordinates(point)) return;
    if (haversine(point, destination) + gps.accuracy <= arrivalRadiusMeters) return 'ARRIVED';
    minutes = estimateRoadTravel(point, destination).travelSeconds / 60;
  }
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) return;
  if (minutes <= 1) return 'ONE_MINUTE';
  if (minutes <= 3) return 'THREE_MINUTES';
}

function deliveryStages(tracking: CustomerTracking): DeliveryStage[] {
  if (tracking.isSplitOrder && !tracking.shipmentId) return [];
  const { timing } = tracking;
  const status = tracking.cargoStatus ?? tracking.status;
  if (timing.source === 'SIMULATION' || status === 'PENDIENTE_CONFIRMACION' ||
    status === 'CANCELADO' || status === 'CON_INCIDENCIA' || status === 'PENDIENTE_REVISION') return [];

  const serverNow = Date.parse(timing.serverTime);
  if (!Number.isFinite(serverNow)) return [];
  const recent = (value: string | number | null | undefined) => {
    const time = typeof value === 'number' ? value : Date.parse(value ?? '');
    return Number.isFinite(time) && time <= serverNow && serverNow - time <= recentStageMs;
  };
  const stages: DeliveryStage[] = [];
  if (status !== 'CONFIRMADO' && recent(timing.stages.prepStartedAt)) stages.push('PREPARING');
  if (status !== 'CONFIRMADO' && status !== 'EN_ALISTAMIENTO' && recent(timing.stages.prepCompletedAt)) stages.push('READY');
  if (status === 'EN_CAMINO' || status === 'ENTREGADO') {
    if (recent(timing.stages.pickedUpAt)) stages.push('PICKED_UP', 'ON_THE_WAY');
  }
  if (status === 'EN_CAMINO') {
    const approach = recent(tracking.cargoMilestones?.arrivedAt) ? 'ARRIVED' : approachStage(tracking, serverNow);
    if (approach) stages.push(approach);
  }
  if (status === 'ENTREGADO' && recent(tracking.cargoMilestones?.deliveredAt ?? timing.stages.deliveredAt)) stages.push('DELIVERED');
  return stages;
}

function isDeliveryNotification(value: unknown): value is PushNotification {
  if (!value || typeof value !== 'object') return false;
  const item = value as PushNotification;
  return typeof item.id === 'string' && item.id.startsWith('delivery:') &&
    typeof item.orderId === 'string' && Object.hasOwn(titles, item.type) &&
    item.title === titles[item.type] && typeof item.message === 'string' && Number.isFinite(item.timestamp);
}

export class PushNotificationService {
  private readonly listeners = new Set<Listener>();
  private readonly seen = new Set<string>();
  private readonly storage?: NotificationStorage;
  private notifications: PushNotification[] = [];
  private latest: PushNotification | null = null;
  private customerScope: string | null = null;

  constructor(storage?: NotificationStorage) {
    try {
      this.storage = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    } catch { /* The current tab still receives delivery updates. */ }
    this.restore();
  }

  private get storageKey() {
    return this.customerScope
      ? `bolt_customer_notification_receipts_v1_${this.customerScope}`
      : 'bolt_pets_notifications_v1';
  }

  setCustomerScope(userId: string | null) {
    if (this.customerScope === userId) return;
    this.customerScope = userId;
    this.notifications = [];
    this.latest = null;
    this.seen.clear();
    this.restore();
    this.publish();
  }

  private restore() {
    try {
      const data = JSON.parse(this.storage?.getItem(this.storageKey) ?? 'null');
      if (Array.isArray(data?.seen)) {
        for (const id of data.seen) if (typeof id === 'string' && id.startsWith('delivery:')) this.seen.add(id);
      }
      if (!this.customerScope && Array.isArray(data?.notifications)) {
        this.notifications = data.notifications.filter(isDeliveryNotification);
      }
    } catch { /* Keep the current in-memory list if storage is unavailable. */ }
  }

  private persist() {
    try {
      // Signed-in users persist delivery receipts only, never private notification bodies.
      this.storage?.setItem(this.storageKey, JSON.stringify({
        notifications: this.customerScope ? [] : this.notifications,
        seen: [...this.seen],
      }));
    } catch { /* Storage failures must not interrupt an active order. */ }
  }

  notifyTracking(tracking: CustomerTracking, customerScope: string | null) {
    if (customerScope !== this.customerScope) return;
    const stages = deliveryStages(tracking);
    if (!stages.length) return;
    this.restore();
    const idFor = (stage: DeliveryStage) =>
      `delivery:${encodeURIComponent(tracking.orderId)}:${encodeURIComponent(tracking.shipmentId ?? '')}:${stage}`;
    const shipment = tracking.childShipments?.find(item => item.shipmentId === tracking.shipmentId);
    const message = shipment ? `Entrega ${shipment.shipmentIndex} · Pedido ${tracking.orderNumber}` : `Pedido ${tracking.orderNumber}`;
    const timestamp = Date.now();
    const additions: PushNotification[] = [];

    for (const type of stages) {
      const id = idFor(type);
      if (this.seen.has(id)) continue;
      this.seen.add(id);
      if (type === 'ONE_MINUTE' || type === 'ARRIVED') this.seen.add(idFor('THREE_MINUTES'));
      if (type === 'ARRIVED') this.seen.add(idFor('ONE_MINUTE'));
      additions.unshift({ id, orderId: tracking.orderId, title: titles[type], message, type, timestamp, read: false });
    }
    if (!additions.length) return;
    this.notifications = [...additions, ...this.notifications].slice(0, 30);
    this.latest = tracking.adaptiveJourney ? { ...additions[0], compact: true } : additions[0];
    this.persist();
    this.playChime();
    this.publish();
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private publish() {
    for (const listener of this.listeners) {
      try { listener(); } catch (error) { console.error('No se pudo actualizar un aviso de entrega:', error); }
    }
  }

  getActiveNotification() {
    return this.latest && Date.now() - this.latest.timestamp < notificationLifetime ? this.latest : null;
  }

  getNotifications(): PushNotification[] {
    return [...this.notifications];
  }

  getUnreadCount() {
    return this.notifications.filter(item => !item.read).length;
  }

  markAllAsRead() {
    if (!this.getUnreadCount()) return;
    this.notifications = this.notifications.map(item => ({ ...item, read: true }));
    this.persist();
    this.publish();
  }

  private playChime() {
    try {
      const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioContext) return;
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(659.25, ctx.currentTime);
      osc.frequency.setValueAtTime(830.61, ctx.currentTime + 0.1);
      gain.gain.setValueAtTime(0.15, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.onended = () => { void ctx.close().catch(() => {}); };
      osc.start();
      osc.stop(ctx.currentTime + 0.45);
    } catch { /* Browsers may require a gesture before playing audio. */ }
  }
}

export const pushService = new PushNotificationService();
