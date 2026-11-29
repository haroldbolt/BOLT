import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { notifyAvailability } from './notify-availability.mjs';

const adapter = 'https://mail-adapter.invalid/notification';
const resend = 'https://api.resend.com/emails';
const knownDemoHost = 'bolt-demo-demo.up.railway.app';
const mailbox = /^[^\s,;<>"@]+@[^\s,;<>"@]+\.[^\s,;<>"@]+$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const retryWindow = 24 * 60 * 60_000 - 60_000;

function configuration(env) {
  const url = new URL(env.BOLT_MONITOR_ORIGIN);
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const root = env.BOLT_MONITOR_STATE_DIR;
  const onRailway = Boolean(env.RAILWAY_PROJECT_ID || env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_ENVIRONMENT_NAME);
  if (env.NODE_ENV !== 'production' || env.BOLT_MONITOR_ENABLED !== 'production' ||
      url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      host === knownDemoHost || host === new URL(adapter).hostname || host === new URL(resend).hostname ||
      env.NODE_TLS_REJECT_UNAUTHORIZED === '0' || !root || !path.isAbsolute(root) || path.resolve(root) === '/' ||
      (onRailway && (env.RAILWAY_ENVIRONMENT_NAME !== 'production' || env.RAILWAY_VOLUME_MOUNT_PATH !== root)) ||
      !mailbox.test(env.BOLT_MONITOR_TO ?? '') || !mailbox.test(env.BOLT_MONITOR_FROM ?? '') ||
      typeof env.BOLT_MONITOR_RESEND_KEY !== 'string' || !/^[!-~]+$/.test(env.BOLT_MONITOR_RESEND_KEY)) {
    throw Error('INVALID_CONFIGURATION');
  }
  return { origin: url.origin, root };
}

async function storeReceipt(file, value) {
  const temp = file + '.' + randomUUID();
  try {
    await fs.writeFile(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true });
    await fs.rename(temp, file);
    const directory = await fs.open(path.dirname(file), 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  } finally {
    await fs.rm(temp, { force: true });
  }
}

async function providerReceipt(response) {
  if (!response.ok || response.redirected || !response.body ||
      response.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    await response.body?.cancel();
    throw Error('MAIL_NOT_ACKNOWLEDGED');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 8192) throw Error('MAIL_NOT_ACKNOWLEDGED');
    chunks.push(chunk);
  }
  const id = JSON.parse(Buffer.concat(chunks).toString('utf8'))?.id;
  if (!uuid.test(id)) throw Error('MAIL_NOT_ACKNOWLEDGED');
  return id;
}

async function deliver(event, env, root, request, now) {
  if (event.service !== 'bolt-pets' || !uuid.test(event.id) || !uuid.test(event.incidentId) ||
      !['down', 'recovered'].includes(event.signal) || !Number.isFinite(Date.parse(event.timestamp))) {
    throw Error('RECONCILE');
  }
  const reference = event.incidentId.slice(0, 8).toUpperCase();
  const label = event.signal === 'down' ? 'Caída' : 'Recuperación';
  const observation = event.signal === 'down'
    ? 'BOLT dejó de responder correctamente a las comprobaciones de disponibilidad.'
    : 'BOLT volvió a responder correctamente a las comprobaciones de disponibilidad.';
  const time = new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'long', timeStyle: 'medium', timeZone: 'America/Bogota',
  }).format(new Date(event.timestamp));
  const body = JSON.stringify({ from: env.BOLT_MONITOR_FROM, to: [env.BOLT_MONITOR_TO],
    subject: `[BOLT Producción] ${label} · ${reference}`,
    text: `${observation}\n\nReferencia: ${reference}\nHora de Bogotá: ${time}.` });
  const fingerprint = createHash('sha256').update(body).digest('hex');
  const file = path.join(root, 'production-delivery-' + event.id + '.json');
  let attempt;
  try { attempt = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw Error('RECONCILE');
    attempt = { fingerprint, firstAttempt: now() };
    await storeReceipt(file, attempt);
  }
  if (attempt?.fingerprint !== fingerprint || !Number.isSafeInteger(attempt.firstAttempt)) throw Error('RECONCILE');
  if ('providerId' in attempt) {
    if (!uuid.test(attempt.providerId)) throw Error('RECONCILE');
    return;
  }
  // The provider retains idempotency keys for 24 hours. After that, an operator must check its log.
  const age = now() - attempt.firstAttempt;
  if (age < 0 || age >= retryWindow) throw Error('RECONCILE');
  const response = await request(resend, { method: 'POST', redirect: 'error', credentials: 'omit',
    headers: { Authorization: 'Bearer ' + env.BOLT_MONITOR_RESEND_KEY, 'Content-Type': 'application/json',
      'Idempotency-Key': 'bolt-production-' + event.id }, body, signal: AbortSignal.timeout(10_000) });
  await storeReceipt(file, { ...attempt, providerId: await providerReceipt(response) });
}

export async function runProductionAlertMonitor(env, { request = fetch, now = Date.now } = {}) {
  let config;
  try { config = configuration(env); }
  catch { return { code: 2, report: { reason: 'INVALID_CONFIGURATION' } }; }
  const { root, origin } = config;
  let lock;
  try {
    // The child applies flock(2) to the same open file description. The kernel releases it on close or crash.
    lock = await fs.open(path.join(root, '.production-alert-monitor.lock'), 'a', 0o600);
    const acquired = spawnSync('flock', ['--nonblock', '--conflict-exit-code', '75', '3'],
      { stdio: ['ignore', 'ignore', 'ignore', lock.fd] });
    if (acquired.status === 75) return { code: 0, report: { notification: 'ALREADY_RUNNING' } };
    if (acquired.status !== 0) throw Error('LOCK_UNAVAILABLE');
    let reconcile = false;
    const result = await notifyAvailability({
      BOLT_MONITOR_ORIGIN: origin, BOLT_MONITOR_PROFILE: 'public', BOLT_MONITOR_CORRELATED: 'production',
      BOLT_MONITOR_STATE_FILE: path.join(root, 'production-availability.json'), BOLT_MONITOR_WEBHOOK_URL: adapter,
      BOLT_MONITOR_TIMEOUT_MS: env.BOLT_MONITOR_TIMEOUT_MS,
    }, async (url, options) => {
      const address = new URL(url);
      if (address.href === adapter && options.method === 'POST') {
        try {
          await deliver(JSON.parse(options.body), env, root, request, now);
          return new Response(null, { status: 204 });
        } catch (error) {
          reconcile = error.message === 'RECONCILE';
          return new Response(null, { status: 503 });
        }
      }
      if (address.origin !== origin || options.method !== 'GET' ||
          !['/api/v1/health', '/api/v1/stores'].includes(address.pathname)) throw Error('INVALID_PROBE');
      return request(url, options);
    });
    if (reconcile) result.report.notification = 'RECONCILE';
    return result;
  } catch {
    return { code: 2, report: { reason: 'MONITOR_STORAGE_OR_LOCK_ERROR' } };
  } finally {
    await lock?.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, report } = await runProductionAlertMonitor(process.env);
  console.log(JSON.stringify(report));
  process.exitCode = code;
}
