// Run outside BOLT. The scheduler must serialize invocations sharing a state file.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkAvailability } from './check-availability.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validIncidentState(state) {
  if (state.profile !== 'public' ||
      (state.last === 'down' ? !uuid.test(state.incidentId) : state.incidentId !== null)) return false;
  const ids = new Set();
  let previous;
  for (const event of state.pending) {
    if (!uuid.test(event.id) || ids.has(event.id) || !uuid.test(event.incidentId) ||
        !Number.isFinite(Date.parse(event.timestamp))) return false;
    if (previous) {
      const sameIncident = previous.incidentId === event.incidentId;
      if (previous.signal === event.signal) return false;
      if (event.signal === 'recovered' && !sameIncident) return false;
      if (event.signal === 'down' && sameIncident) return false;
    }
    ids.add(event.id);
    previous = event;
  }
  if (!previous) return true;
  return state.last === 'down'
    ? previous.signal === 'down' && previous.incidentId === state.incidentId
    : previous.signal === 'recovered';
}

async function readState(file, origin, profile, correlated) {
  // v1 predates profile selection. Older binaries must not open the private-demo state as a public monitor.
  const version = correlated ? 3 : profile === 'public' ? 1 : 2;
  try {
    const state = JSON.parse(await fs.readFile(file, 'utf8'));
    if (state.version !== version || state.origin !== origin || (state.profile ?? 'public') !== profile || !['up', 'down'].includes(state.last) ||
        !Array.isArray(state.pending) || state.pending.some(event =>
          !['down', 'recovered'].includes(event?.signal) || typeof event.id !== 'string' || typeof event.timestamp !== 'string')) {
      throw Error('Invalid monitor state');
    }
    if (correlated && !validIncidentState(state)) throw Error('Invalid production incident state');
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return { version, origin, profile, last: null, pending: [], ...(correlated && {incidentId: null}) };
    throw error;
  }
}

async function syncDirectory(file) {
  const directory = await fs.open(path.dirname(file), 'r');
  try { await directory.sync(); }
  finally { await directory.close(); }
}

async function save(file, state) {
  const temporary = file + '.' + randomUUID();
  const durable = state.version === 3;
  try {
    await fs.writeFile(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600, ...(durable && {flush: true}) });
    await fs.rename(temporary, file);
    if (durable) {
      // Commit the directory entry before an event is sent or acknowledged on the persistent volume.
      await syncDirectory(file);
    }
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export async function notifyAvailability(env, fetcher = fetch) {
  const file = env.BOLT_MONITOR_STATE_FILE ?? '';
  const correlated = env.BOLT_MONITOR_CORRELATED === 'production';
  const profile = env.BOLT_MONITOR_PROFILE ?? 'public';
  let receiver;
  let origin;
  try {
    receiver = new URL(env.BOLT_MONITOR_WEBHOOK_URL);
    if (receiver.protocol !== 'https:' || receiver.username || receiver.password || receiver.hash ||
        !path.isAbsolute(file) || (correlated && profile !== 'public')) throw Error();
    if (correlated) origin = new URL(env.BOLT_MONITOR_ORIGIN).origin;
  } catch {
    return { code: 2, report: { ok: false, reason: 'INVALID_CONFIGURATION' } };
  }
  let state;
  if (correlated) {
    // Never probe a replacement origin or consume another monitor's queue.
    try { state = await readState(file, origin, profile, true); }
    catch { return {code: 2, report: {ok: false, reason: 'MONITOR_STATE_ERROR'}}; }
  }
  const result = await checkAvailability(env, fetcher);
  if (result.code === 2) return result;
  state ??= await readState(file, new URL(env.BOLT_MONITOR_ORIGIN).origin, profile, false);
  const observed = result.report.ok ? 'up' : 'down';
  if (correlated && state.last === null && observed === 'down') {
    return {...result, report: {...result.report, notification: 'AWAITING_HEALTHY_BASELINE'}};
  }
  if (state.last !== observed) {
    if (observed === 'down' || state.last === 'down') {
      if (correlated && observed === 'down') state.incidentId = randomUUID();
      state.pending.push({ id: randomUUID(), signal: observed === 'down' ? 'down' : 'recovered',
        timestamp: result.report.checkedAt, ...(correlated && {incidentId: state.incidentId}) });
      if (correlated && observed === 'up') state.incidentId = null;
    }
    state.last = observed;
    await save(file, state);
  } else if (correlated && state.pending.length) {
    // A previous process may have stopped between rename and the directory sync.
    await syncDirectory(file);
  }

  // Persist before sending and retry the same event if the receiver's acknowledgement is lost.
  while (state.pending.length) {
    const event = state.pending[0];
    try {
      const response = await fetcher(receiver, {
        method: 'POST', redirect: 'error', credentials: 'omit',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': event.id },
        body: JSON.stringify({ service: 'bolt-pets', ...event }),
        signal: AbortSignal.timeout(Number(env.BOLT_MONITOR_TIMEOUT_MS ?? '5000')),
      });
      await response.body?.cancel();
      if (!response.ok) throw Error();
    } catch {
      return { code: 3, report: { ...result.report, notification: 'PENDING' } };
    }
    state.pending.shift();
    await save(file, state);
  }
  return result;
}

// The server bundle also imports this module. Only the standalone file is a CLI.
if (import.meta.url.endsWith('/notify-availability.mjs') && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { code, report } = await notifyAvailability(process.env);
    console.log(JSON.stringify(report));
    process.exitCode = code;
  } catch {
    console.log(JSON.stringify({ ok: false, reason: 'MONITOR_STATE_ERROR' }));
    process.exitCode = 2;
  }
}
