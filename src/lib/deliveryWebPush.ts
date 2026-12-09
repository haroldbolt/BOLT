import { createECDH, createHash } from 'node:crypto';
import type { Express } from 'express';
import { sendNotification, type PushSubscription } from 'web-push';
import type { ChildShipment, Order } from '../types';
import type { DispatchRun } from '../types/dispatch';
import type { CargoLocationView } from './cargoLocation';
import { cargoApproach, cargoNotificationTimes, deliveryPushRank, deliveryPushTitles, type DeliveryPushStage } from './deliveryPushMilestones';
import type { OrdersRepository } from './ordersRepository';

export interface DeliveryPushConfig {
  subject: string;
  publicKey: string;
  privateKey: string;
}

type Receipt = { sent: number; retryRank?: number; retryAt?: number };
type Device = { subscription: PushSubscription; subscribedAt: number; receipts: Record<string, Receipt> };
export type DeliveryPushState = Record<string, Record<string, Device>>;

type PushAlert = {
  title: string;
  body: string;
  path: string;
  tag: string;
  ttl: number;
  topic: string;
};

type Send = (subscription: PushSubscription, alert: PushAlert) => Promise<unknown>;
type Signal = { stage: DeliveryPushStage; at: number };
type Job = {
  orderId: string;
  deviceId: string;
  device: Device;
  runId: string;
  signal: Signal;
  split: boolean;
};

const lifetimeMs = 30 * 24 * 60 * 60_000;
const ttlSeconds: Record<DeliveryPushStage, number> = {
  THREE_MINUTES: 45, ONE_MINUTE: 30, ARRIVED: 120, DELIVERED: 600,
};
const trustedPushHosts = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'];
const digest = (value: string) => createHash('sha256').update(value).digest('base64url');

function validKey(value: unknown, bytes: number) {
  return typeof value === 'string' && /^[\w-]+$/.test(value) && value.length === Math.ceil(bytes * 4 / 3) &&
    Buffer.from(value, 'base64url').length === bytes;
}

export function deliveryPushConfig(env: NodeJS.ProcessEnv): DeliveryPushConfig | undefined {
  const { BOLT_WEB_PUSH_SUBJECT: subject, BOLT_WEB_PUSH_PUBLIC_KEY: publicKey, BOLT_WEB_PUSH_PRIVATE_KEY: privateKey } = env;
  if (!subject && !publicKey && !privateKey) return;
  try {
    if (!subject || !/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(subject) ||
        !publicKey || !validKey(publicKey, 65) || !privateKey || !validKey(privateKey, 32)) throw Error();
    const pair = createECDH('prime256v1');
    pair.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    if (pair.getPublicKey().toString('base64url') !== publicKey) throw Error();
    return { subject, publicKey, privateKey };
  } catch {
    throw Error('Configura las dos claves VAPID de BOLT y un correo de contacto para Web Push.');
  }
}

function acceptedSubscription(value: unknown): PushSubscription | undefined {
  const subscription = value as Partial<PushSubscription> | undefined;
  const endpoint = subscription?.endpoint;
  const keys = subscription?.keys;
  const url = typeof endpoint === 'string' && endpoint.length <= 2048 ? URL.parse(endpoint) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash || url.port ||
      !trustedPushHosts.includes(url.hostname) || url.pathname === '/' ||
      !keys || !validKey(keys.p256dh, 65) || Buffer.from(keys.p256dh, 'base64url')[0] !== 4 ||
      !validKey(keys.auth, 16)) return;
  return { endpoint: url.href, keys: { auth: keys.auth, p256dh: keys.p256dh } };
}

function canSubscribe(order?: Order): order is Order {
  return !!order && !order.demoTrackingPreview && !order.demoCustomerCheckout &&
    (!order.deliveryReview || order.deliveryReview.status === 'CONFIRMED') &&
    ['TURBO', 'TURBO_DIVIDIDO', 'PROGRAMADO'].includes(order.deliveryMode ?? '') &&
    !['ENTREGADO', 'CANCELADO'].includes(order.fulfillmentStatus);
}

export class DeliveryWebPush {
  private running = false;

  constructor(
    private readonly repo: OrdersRepository,
    private readonly location: (run: DispatchRun, order: Order) => CargoLocationView | undefined,
    private readonly send: Send,
    private readonly now = Date.now,
  ) {}

  private get subscriptions() { return this.repo.dispatchState.deliveryPush; }

  subscribe(orderId: string, input: unknown) {
    const subscription = acceptedSubscription(input);
    if (!subscription || !canSubscribe(this.repo.getOrderById(orderId))) return false;
    const key = digest(subscription.endpoint);
    const existing = this.subscriptions?.[orderId]?.[key];
    if (existing && existing.subscription.keys.auth === subscription.keys.auth &&
      existing.subscription.keys.p256dh === subscription.keys.p256dh && this.now() - existing.subscribedAt < lifetimeMs) return true;
    const activeDevices = Object.values(this.subscriptions?.[orderId] ?? {}).filter(device => this.now() - device.subscribedAt < lifetimeMs);
    if (!existing && activeDevices.length >= 10) return false;
    this.repo.transaction(() => {
      const orders = this.repo.dispatchState.deliveryPush ??= {};
      const devices = orders[orderId] ??= {};
      devices[key] = { subscription, subscribedAt: this.now(), receipts: existing?.receipts ?? {} };
    });
    return true;
  }

  unsubscribe(orderId: string, endpoint: unknown) {
    if (typeof endpoint !== 'string' || endpoint.length > 2048) return;
    const parsed = URL.parse(endpoint);
    if (!parsed) return;
    const key = digest(parsed.href);
    const device = this.subscriptions?.[orderId]?.[key];
    if (device) this.remove(orderId, key, device);
  }

  private remove(orderId: string, key: string, device: Device) {
    if (this.subscriptions?.[orderId]?.[key] !== device) return;
    this.repo.transaction(() => {
      const devices = this.subscriptions![orderId];
      delete devices[key];
      if (Object.keys(devices).length === 0) delete this.subscriptions![orderId];
    });
  }

  private signal(order: Order, shipment: Order | ChildShipment, run: DispatchRun, now: number): Signal | undefined {
    if (run.orderId !== order.id || run.shipmentId !== (order === shipment ? undefined : (shipment as ChildShipment).shipmentId) ||
        run.driverId || shipment.fulfillmentStatus === 'CANCELADO') return;
    const reported = cargoNotificationTimes(run);
    if (reported?.deliveredAt !== undefined) return { stage: 'DELIVERED', at: reported.deliveredAt };
    if (shipment.fulfillmentStatus === 'CON_INCIDENCIA' || shipment.fulfillmentStatus === 'ENTREGADO') return;
    if (reported?.arrivedAt !== undefined) return { stage: 'ARRIVED', at: reported.arrivedAt };
    if (run.external?.providerId !== 'rappi-cargo' || run.external.simulation) return;
    const maxAge = this.repo.dispatchState.config.locationMaxAgeSeconds * 1000;
    return cargoApproach(this.location(run, order), now, maxAge);
  }

  private pending(now: number) {
    const jobs: Job[] = [];
    for (const [orderId, devices] of Object.entries(this.subscriptions ?? {})) {
      const order = this.repo.getOrderById(orderId);
      const finished = order?.timestamps.deliveredAt ?? order?.timestamps.cancelledAt;
      for (const [deviceId, device] of Object.entries(devices)) {
        if (!order || now - device.subscribedAt >= lifetimeMs ||
            (finished && now - Date.parse(finished) >= ttlSeconds.DELIVERED * 1000)) {
          this.remove(orderId, deviceId, device);
          continue;
        }
        for (const shipment of order.childShipments?.length ? order.childShipments : [order]) {
          const run = shipment.assignmentId && this.repo.dispatchState.runs[shipment.assignmentId];
          const signal = run ? this.signal(order, shipment, run, now) : undefined;
          if (!run || !signal || signal.at < device.subscribedAt || signal.at > now ||
              now - signal.at >= ttlSeconds[signal.stage] * 1000) continue;
          const rank = deliveryPushRank[signal.stage];
          const receipt = device.receipts[run.id];
          if (rank <= (receipt?.sent ?? 0) || rank < (receipt?.retryRank ?? 0) ||
              (receipt?.retryRank === rank && (receipt.retryAt ?? 0) > now)) continue;
          jobs.push({ orderId, deviceId, device, runId: run.id, signal, split: !!order.childShipments?.length });
          if (jobs.length >= 8) return jobs;
        }
      }
    }
    return jobs;
  }

  private async deliver(job: Job) {
    const { orderId, deviceId, device, runId, signal } = job;
    if (this.subscriptions?.[orderId]?.[deviceId] !== device) return;
    const rank = deliveryPushRank[signal.stage];
    const topic = digest(runId).slice(0, 32);
    const ttl = ttlSeconds[signal.stage] - Math.floor((this.now() - signal.at) / 1000);
    if (ttl <= 0) return;
    let sent = false;
    try {
      await this.send(device.subscription, {
        title: job.split && signal.stage === 'DELIVERED' ? 'Una entrega de tu pedido llegó' : deliveryPushTitles[signal.stage],
        body: 'Abre Bolt Cliente para ver el estado de tu pedido.',
        path: '/pedido/' + encodeURIComponent(orderId),
        tag: 'bolt-' + topic + '-' + rank,
        topic,
        ttl,
      });
      sent = true;
    } catch (error) {
      const status = (error as { statusCode?: number } | null)?.statusCode;
      if (status === 404 || status === 410) return this.remove(orderId, deviceId, device);
    }
    if (this.subscriptions?.[orderId]?.[deviceId] !== device) return;
    this.repo.transaction(() => {
      device.receipts[runId] = sent ? { sent: rank } : {
        sent: device.receipts[runId]?.sent ?? 0, retryRank: rank, retryAt: this.now() + 15_000,
      };
    });
  }

  async tick() {
    if (this.running || !this.subscriptions) return;
    this.running = true;
    try {
      const results = await Promise.allSettled(this.pending(this.now()).map(job => this.deliver(job)));
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    } finally { this.running = false; }
  }
}

export function sendDeliveryPush(config: DeliveryPushConfig): Send {
  return (subscription, { ttl, topic, ...payload }) =>
    sendNotification(subscription, JSON.stringify(payload), {
      vapidDetails: config, TTL: ttl, topic, urgency: 'high', timeout: 8000,
    });
}

export function mountDeliveryWebPush(app: Express, push: DeliveryWebPush, config: DeliveryPushConfig) {
  const path = '/api/v1/orders/:orderId/delivery-push';
  app.route(path).all((req, res, next) => {
    if ((req as typeof req & { authorizedOrderId?: string }).authorizedOrderId !== req.params.orderId) {
      return res.status(403).json({ error: 'El acceso del cliente es necesario para configurar los avisos.' });
    }
    next();
  }).get((_req, res) => {
    res.json({ publicKey: config.publicKey });
  }).post((req, res) => {
    if (!push.subscribe(req.params.orderId, req.body)) {
      return res.status(409).json({ error: 'No se pudieron activar los avisos para este pedido.' });
    }
    res.status(204).end();
  }).delete((req, res) => {
    push.unsubscribe(req.params.orderId, req.body?.endpoint);
    res.status(204).end();
  });
}
