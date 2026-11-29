// Fixed, in-process transport for the private rehearsal. No requests go to a real service or on-call channel.
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createServiceMonitoring } from '../src/lib/serviceMonitoring.ts';
import { notifyAvailability } from './notify-availability.mjs';

const origin = 'https://service.drill.invalid';
const receiver = 'https://receiver.drill.invalid/availability';
const securityReceiver = 'https://receiver.drill.invalid/security';

async function verifySecurityNotice() {
  const now = Date.now();
  const notices = [];
  const monitoring = createServiceMonitoring({
    env: { BOLT_ALERT_WEBHOOK_URL: securityReceiver },
    clock: () => now,
    log: () => {},
    request: async (url, options) => {
      if (String(url) !== securityReceiver || options.method !== 'POST') return new Response(null, {status: 404});
      notices.push(JSON.parse(options.body));
      return new Response(null, {status: 204});
    },
  });
  // Exercise the same completed HTTP responses observed by the auth middleware, on a private monitor instance.
  for (let i = 0; i < 5; i++) {
    const response = Object.assign(new EventEmitter(), { statusCode: 401, writableFinished: true });
    monitoring.middleware({ originalUrl: '/api/v1/auth/login', method: 'POST' }, response, () => {});
    response.emit('finish');
  }
  await nextTurn(); // Let the fixed in-process receiver acknowledge the asynchronous notification.
  const [notice] = notices;
  return notices.length === 1 && monitoring.snapshot().alerts.sent === 1 &&
    notice.service === 'bolt-pets' && notice.area === 'auth' && notice.signal === 'auth_rejections_burst' &&
    notice.timestamp === new Date(now).toISOString() &&
    Object.keys(notice).every(key => ['service', 'area', 'signal', 'timestamp'].includes(key));
}

export async function runAvailabilityDrill() {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'bolt-availability-drill-'));
  let healthy = true;
  const attempts = [];
  const receipts = new Map();
  async function transport(url, options) {
    const target = new URL(url);
    if (target.origin === origin && options.method === 'GET') {
      if (!healthy) return new Response(null, {status: 503});
      if (target.pathname === '/api/v1/stores') return Response.json([{ id: 'fixture', name: 'Sede de ensayo', isActive: true }]);
      if (target.pathname === '/api/v1/health') return Response.json({
        status: 'ok', service: 'Bolt Pets Authoritative Backend', timezone: 'America/Bogota',
        timestamp: new Date().toISOString(), storesCount: 1,
      });
    }
    if (target.href !== receiver || options.method !== 'POST') return new Response(null, {status: 404});
    const event = JSON.parse(options.body);
    const id = new Headers(options.headers).get('Idempotency-Key');
    if (!id || id !== event.id || event.service !== 'bolt-pets' || !['down','recovered'].includes(event.signal) ||
        !Number.isFinite(Date.parse(event.timestamp)) ||
        !Object.keys(event).every(key => ['id', 'service', 'signal', 'timestamp'].includes(key))) {
      return new Response(null, {status: 400});
    }
    if (receipts.has(id) && receipts.get(id) !== options.body) return new Response(null, {status: 409});
    receipts.set(id, options.body);
    attempts.push(event);
    // The receiver recorded the first delivery, but the sender never received the acknowledgement.
    if (attempts.length === 1) throw new Error('Acuse de ensayo interrumpido');
    return new Response(null, {status: 204});
  }
  try {
    const settings = { BOLT_MONITOR_ORIGIN: origin, BOLT_MONITOR_WEBHOOK_URL: receiver,
      BOLT_MONITOR_STATE_FILE: path.join(temporary, 'state.json') };
    const sample = () => notifyAvailability(settings, transport);
    const initial = await sample();
    const baseline = initial.code === 0 && initial.report.ok && attempts.length === 0;
    healthy = false;
    const interrupted = await sample();
    const outageReceived = interrupted.code === 3 && interrupted.report.notification === 'PENDING' &&
      attempts.length === 1 && attempts[0].signal === 'down';
    const retried = await sample();
    const stillDown = await sample();
    const retryDeduplicated = retried.code === 1 && stillDown.code === 1 && attempts.length === 2 &&
      receipts.size === 1 && attempts[0].id === attempts[1].id && attempts[1].signal === 'down';
    healthy = true;
    const restored = await sample();
    const stillUp = await sample();
    const recoveryReceived = restored.code === 0 && stillUp.code === 0 && attempts.length === 3 &&
      receipts.size === 2 && attempts[2].signal === 'recovered' && attempts[2].id !== attempts[0].id;
    const steps = { baseline, outageReceived, retryDeduplicated, recoveryReceived, securityReceived: await verifySecurityNotice() };
    return { checkedAt: new Date().toISOString(), steps, passed: Object.values(steps).every(Boolean) };
  } finally {
    await fs.rm(temporary, {recursive: true, force: true});
  }
}
