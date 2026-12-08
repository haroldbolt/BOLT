import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { request } from 'node:http';
import type { Order } from '../types';
import type { DispatchStageEvent, DispatchState } from '../types/dispatch';
import type { OrdersRepository } from './ordersRepository';

// Called inside the fulfillment writer, before the same atomic rename as the transition.
export function captureDispatchStages(orders: Order[], state: DispatchState, baseline = false) {
  const outbox = state.demoStageOutbox;
  if (!outbox) return;
  for (const order of orders) {
    for (const target of order.childShipments?.length ? order.childShipments : [order]) {
      if (!target.assignmentId || !target.timestamps) continue;
      const run = state.runs[target.assignmentId];
      const shipmentId = target.shipmentId;
      if (!run || run.id !== target.assignmentId || run.orderId !== order.id || run.shipmentId !== shipmentId) continue;
      if (target !== order && (target.parentOrderId !== order.id || (target.storeId && target.storeId !== order.storeId))) continue;
      const storeId = target.storeId || order.storeId;
      if (!storeId) continue;
      const capture = (stage: DispatchStageEvent['stage'], timestamp?: string) => {
        if (!timestamp) return;
        const at = Date.parse(timestamp);
        if (!Number.isFinite(at)) return;
        // Imported historical runs can appear after activation. A newly verified pickup,
        // in contrast, can legitimately report physical custody from before activation.
        if (at < outbox.activatedAt && (run.legacyReconciliation || run.reason === 'LEGACY_ASSIGNMENT_REQUIRES_RECONCILIATION')) return;
        const key = JSON.stringify([order.id, shipmentId ?? null, run.id, stage]);
        const eventId = createHash('sha256').update(key).digest('hex');
        if (Object.hasOwn(outbox.events, eventId)) return;
        outbox.events[eventId] = baseline ? null : {
          eventId, stage, occurredAt: new Date(at).toISOString(), storeId,
          orderId: order.id, ...(shipmentId && {shipmentId}), dispatchId: run.id,
        };
      };
      capture('preparing', target.timestamps.prepStartedAt);
      capture('ready', target.timestamps.prepCompletedAt);
      if (run.pickedUpAt && ['PICKED_UP', 'DELIVERED', 'INCIDENT', 'CANCELLED'].includes(run.status) &&
          run.pickedUpAt === Date.parse(target.timestamps.pickedUpAt ?? '')) {
        capture('picked_up', target.timestamps.pickedUpAt);
      }
    }
  }
}

export const dispatchStageWebhookPath = '/bolt/dispatch-stages';
export function dispatchStageWebhookConfig(isolatedSimulation: boolean, env: NodeJS.ProcessEnv) {
  if (!isolatedSimulation) return;
  const portText = env.BOLT_DEMO_DISPATCH_WEBHOOK_PORT;
  const encoded = env.BOLT_DEMO_DISPATCH_WEBHOOK_SECRET;
  if (!portText && !encoded) return;
  const port = Number(portText);
  const secret = Buffer.from(encoded ?? '', 'base64');
  if (!/^\d+$/.test(portText ?? '') || port < 1 || port > 65535 ||
      secret.length < 32 || secret.toString('base64') !== encoded) {
    throw Error('Revisa el puerto y la firma del webhook privado de despachos.');
  }
  return { port, secret };
}

function signature(secret: Buffer, sentAt: string, body: string | Buffer) {
  return createHmac('sha256', secret).update(sentAt + '.').update(body).digest('hex');
}

/** A local subscriber must also commit eventId with its effect before returning 2xx. */
export function verifyDispatchStageSignature(secret: Buffer, sentAt: string, header: string, body: Buffer, now = Date.now()) {
  if (!/^\d{1,12}$/.test(sentAt) || Math.abs(Math.floor(now / 1000) - Number(sentAt)) > 300 ||
      !/^sha256=[a-f0-9]{64}$/.test(header)) return false;
  return timingSafeEqual(Buffer.from(signature(secret, sentAt, body), 'hex'), Buffer.from(header.slice(7), 'hex'));
}

function deliver(event: DispatchStageEvent, port: number, secret: Buffer, signal: AbortSignal): Promise<boolean> {
  const body = JSON.stringify(event);
  const sentAt = String(Math.floor(Date.now() / 1000));
  return new Promise(resolve => {
    // Literal loopback, fixed path and no redirects. The response cannot trigger an operation.
    const req = request({
      hostname: '127.0.0.1', port, method: 'POST', path: dispatchStageWebhookPath, signal,
      headers: {
        'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
        'X-Bolt-Sent-At': sentAt, 'X-Bolt-Signature': 'sha256=' + signature(secret, sentAt, body),
      },
    }, response => {
      const status = response.statusCode ?? 0;
      response.destroy();
      resolve(status >= 200 && status < 300);
    });
    req.on('error', () => resolve(false));
    req.end(body);
  });
}

export function startDispatchStageWebhook(repo: OrdersRepository, config: {port: number; secret: Buffer}) {
  repo.enableDispatchStageOutbox();
  const stopped = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let retryMs = 0;
  const pending = () => Object.values(repo.dispatchState.demoStageOutbox!.events).find(event => event !== null);
  function schedule() {
    if (stopped.signal.aborted || running || timer || !pending()) return;
    timer = setTimeout(flush, retryMs);
    timer.unref();
  }
  async function flush() {
    timer = undefined;
    running = true;
    try {
      const event = pending();
      if (!event) return;
      const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(3000)]);
      if (!await deliver(event, config.port, config.secret, signal)) throw Error();
      if (stopped.signal.aborted) return;
      repo.transaction(() => { repo.dispatchState.demoStageOutbox!.events[event.eventId] = null; });
      retryMs = 0;
    } catch {
      retryMs = Math.min(60_000, Math.max(1000, 2 * retryMs));
    } finally {
      running = false;
      schedule();
    }
  }
  const unsubscribe = repo.onCommit(schedule);
  schedule();
  return () => {
    stopped.abort();
    clearTimeout(timer);
    unsubscribe();
  };
}
