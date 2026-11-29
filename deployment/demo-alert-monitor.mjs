/** Scheduled independently of BOLT. All real probes and mail are restricted to the demo. */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { notifyAvailability } from './notify-availability.mjs';

const origin = 'https://bolt-demo-demo.up.railway.app';
const control = origin + '/__demo/monitor-drill';
const receiver = 'https://mail-adapter.invalid/notification';
const fixture = 'https://rehearsal.invalid';
const resend = 'https://api.resend.com/emails';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const providerUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const retainMs = 24 * 60 * 60 * 1000;
const mount = '/monitor-data';

function validConfig(env) {
  return env.BOLT_MONITOR_ENABLED === 'demo' && env.BOLT_MONITOR_ORIGIN === origin &&
    (!env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT_NAME === 'demo') &&
    (!env.RAILWAY_PROJECT_ID || env.RAILWAY_PROJECT_ID === 'fa8cef43-906d-43f5-9cb1-1df83719c747') &&
    (!env.RAILWAY_ENVIRONMENT_ID || (env.RAILWAY_ENVIRONMENT_ID === 'dce615d0-3cae-42b2-bb0d-7677cc6c01e9' &&
      env.RAILWAY_VOLUME_MOUNT_PATH === mount)) &&
    env.BOLT_MONITOR_STATE_DIR === mount &&
    /^[^\s,;<>"@]+@[^\s,;<>"@]+\.[^\s,;<>"@]+$/.test(env.BOLT_MONITOR_TO ?? '') &&
    typeof env.BOLT_MONITOR_FROM === 'string' && env.BOLT_MONITOR_FROM.includes('@') && !/[\r\n]/.test(env.BOLT_MONITOR_FROM) &&
    /^[!-~]{32,1024}$/.test(env.BOLT_DEMO_MONITOR_TOKEN ?? '') &&
    typeof env.BOLT_MONITOR_RESEND_KEY === 'string' && env.BOLT_MONITOR_RESEND_KEY.length > 0;
}

async function saved(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

async function syncParent(file) {
  const directory = await fs.open(path.dirname(file), 'r');
  try { await directory.sync(); } finally { await directory.close(); }
}

async function save(file, value) {
  const temp = file + '.' + randomUUID();
  try {
    await fs.writeFile(temp, JSON.stringify(value), {flag:'wx', mode:0o600, flush:true});
    await fs.rename(temp, file);
    await syncParent(file);
  } finally { await fs.rm(temp, {force:true}); }
}

async function smallJson(response) {
  if (!response.ok || response.redirected || !response.body ||
      response.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    await response.body?.cancel(); throw Error('INVALID_RESPONSE');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    if ((size += chunk.byteLength) > 8192) throw Error('INVALID_RESPONSE');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function mailBody(event, drillId, env) {
  const signal = event.signal === 'down' ? 'Caída' : 'Recuperación';
  const where = drillId ? 'ensayo de disponibilidad' : 'disponibilidad de la demo';
  const reference = (drillId ?? event.id).slice(0, 8).toUpperCase();
  const time = new Intl.DateTimeFormat('es-CO', {
    dateStyle:'long', timeStyle:'medium', timeZone:'America/Bogota',
  }).format(new Date(event.timestamp));
  const text = drillId
    ? (event.signal === 'down' ? 'El monitor detectó la caída simulada del servicio de ensayo.' : 'El monitor detectó la recuperación del servicio de ensayo.')
    : (event.signal === 'down' ? 'La sonda externa detectó que la demo de BOLT no pasó las comprobaciones de disponibilidad.' : 'La demo de BOLT volvió a pasar las comprobaciones de disponibilidad.');
  return JSON.stringify({from:env.BOLT_MONITOR_FROM, to:[env.BOLT_MONITOR_TO],
    subject:`[${drillId ? 'PRUEBA BOLT DEMO' : 'BOLT DEMO'}] ${signal} · ${where} · ${reference}`,
    text:`${text}\n\nReferencia: ${reference}\nFecha en Bogotá: ${time}\nEntorno: demo.`});
}

async function deliver(event, drillId, settings) {
  const {env, root, request, now} = settings;
  if (event.service !== 'bolt-pets' || !uuid.test(event.id) ||
      !['down','recovered'].includes(event.signal) || !Number.isFinite(Date.parse(event.timestamp))) throw Error('INVALID_EVENT');
  return sendDemoEmailOnce(event.id, mailBody(event, drillId, env), {env, root, request, now});
}

// Both demo processes persist the first attempt before contacting the same provider.
export async function sendDemoEmailOnce(id, body, {env, root, request, now}) {
  if (!uuid.test(id)) throw Error('INVALID_EVENT');
  const file = path.join(root, 'delivery-' + id + '.json');
  const fingerprint = createHash('sha256').update(body).digest('hex');
  let attempt = await saved(file, null);
  if (!attempt) {
    attempt = {fingerprint, firstAttempt:now()};
    await save(file, attempt);
  }
  if (attempt.fingerprint !== fingerprint || !Number.isSafeInteger(attempt.firstAttempt)) throw Error('RECONCILE');
  if (attempt.providerId) {
    if (!providerUuid.test(attempt.providerId)) throw Error('RECONCILE');
    return;
  }
  // Resend retains keys for 24h; leave a minute of margin including the HTTP timeout.
  const age = now() - attempt.firstAttempt;
  if (age < 0 || age >= retainMs - 60_000) throw Error('RECONCILE');
  await syncParent(file);
  const answer = await request(resend, {method:'POST', redirect:'error', credentials:'omit',
    headers:{Authorization:'Bearer ' + env.BOLT_MONITOR_RESEND_KEY, 'Content-Type':'application/json',
      'Idempotency-Key':'bolt-demo-' + id},
    body, signal:AbortSignal.timeout(10_000)});
  const receipt = await smallJson(answer);
  if (!providerUuid.test(receipt?.id)) throw Error('INVALID_RECEIPT');
  await save(file, {...attempt, providerId:receipt.id});
}

async function sample(settings, drillId, healthy) {
  const target = drillId ? fixture : origin;
  let delivery;
  const result = await notifyAvailability({ BOLT_MONITOR_ORIGIN:target,
    BOLT_MONITOR_PROFILE:'private-demo', BOLT_MONITOR_STATE_FILE:path.join(settings.root, (drillId || 'live') + '.json'),
    BOLT_MONITOR_WEBHOOK_URL:receiver
  }, async (url, options) => {
    const address = new URL(url);
    if (address.href === receiver) {
      try {
        const event = JSON.parse(options.body);
        await deliver(event, drillId, settings);
        return new Response(null, {status:204});
      } catch (error) {
        delivery = error.message === 'RECONCILE' ? 'RECONCILE' : 'PENDING';
        return new Response(null, {status:503});
      }
    }
    if (address.origin !== target || options.method !== 'GET') throw Error('INVALID_PROBE');
    if (!drillId) return settings.request(url, options);
    if (!healthy) return new Response(null, {status:503});
    if (address.pathname === '/__demo/health') return Response.json({ready:true});
    if (address.pathname === '/api/v1/stores') return Response.json({error:'Acceso privado de demo requerido'}, {status:401});
    throw Error('INVALID_PROBE');
  });
  return {code:result.code, delivery};
}

async function pollDrill(settings) {
  const headers = {Authorization:'Bearer ' + settings.env.BOLT_DEMO_MONITOR_TOKEN, Accept:'application/json'};
  const options = () => ({headers, redirect:'error', credentials:'omit', signal:AbortSignal.timeout(8_000)});
  const command = await smallJson(await settings.request(control, options()));
  if (command?.drill === null) return 'IDLE';
  const drill = command?.drill;
  if (!uuid.test(drill?.id) || !Number.isFinite(Date.parse(drill.requestedAt)) ||
      !['requested','sent'].includes(drill.status)) throw Error('INVALID_DRILL');
  if (drill.status === 'sent') return 'IDLE';
  const stageFile = path.join(settings.root, 'stage-' + drill.id + '.json');
  let stage = await saved(stageFile, 0);
  if (!Number.isSafeInteger(stage) || stage < 0 || stage > 3) throw Error('INVALID_STAGE');
  // A restart between observation and saving a stage repeats that same observation; the monitor deduplicates it.
  while (stage < 3) {
    const healthy = stage !== 1;
    const observation = await sample(settings, drill.id, healthy);
    if (observation.delivery || observation.code !== (healthy ? 0 : 1)) return observation.delivery ?? 'PENDING';
    await save(stageFile, ++stage);
  }
  const ack = await settings.request(control, {...options(), method:'POST',
    headers:{...headers,'Content-Type':'application/json'}, body:JSON.stringify({id:drill.id,status:'sent'})});
  try {
    const confirmed = (await smallJson(ack))?.drill;
    if (confirmed?.id === drill.id && confirmed?.status === 'sent') return 'SENT';
  } catch { /* Retry the acknowledgement on the next poll without sending more emails. */ }
  return 'ACK_PENDING';
}

export async function runDemoAlertMonitor(env, {root=mount, request=fetch, now=Date.now} = {}) {
  if (!validConfig(env)) return {code:2, live:'CONFIGURATION_ERROR', drill:'SKIPPED'};
  const settings = {env, root, request, now};
  const observation = await sample(settings, null, true);
  const live = observation.delivery ?? (observation.code === 0 ? 'UP' : observation.code === 1 ? 'DOWN' : 'ERROR');
  // The gateway uses the monitored service. Its outage can never prevent the independent live probe above.
  let drill;
  try { drill = await pollDrill(settings); } catch { drill = 'CONTROL_UNAVAILABLE'; }
  const ok = ['UP','DOWN'].includes(live) && ['SENT','IDLE'].includes(drill);
  return {code:ok ? 0 : 3, live, drill};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!validConfig(process.env)) throw Error();
    if (process.argv[2] === '--locked') {
      const report = await runDemoAlertMonitor(process.env);
      console.log(JSON.stringify(report)); process.exitCode = report.code;
    } else {
      await fs.access(mount);
      // Kernel-owned lock is released even after SIGKILL; a crash cannot leave a stale writer lock behind.
      const worker = spawnSync('flock', ['--nonblock','--conflict-exit-code','75',path.join(mount,'.monitor.lock'),
        process.execPath,fileURLToPath(import.meta.url),'--locked'], {stdio:'inherit'});
      if (worker.error || worker.status === null) throw Error();
      process.exitCode = worker.status;
    }
  } catch {
    console.error(JSON.stringify({code:2, reason:'MONITOR_CONFIGURATION_OR_STORAGE_ERROR'}));
    process.exitCode = 2;
  }
}
