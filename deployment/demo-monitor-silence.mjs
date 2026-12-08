// The demo gateway owns this state. Its timer runs independently of the scheduled worker.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const silenceMs = 12 * 60_000;
const cooldownMs = 10 * 60_000;
// Leave time for the request and clock skew inside the provider's 24-hour idempotency window.
const retryMs = 24 * 60 * 60_000 - 60_000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
const latest = (state, kind) => state.events.findLast(event => event.kind === kind);

function validEvent(event) {
  if (!event || !uuid.test(event.id) || !time(event.startedAt) ||
      !['live', 'drill'].includes(event.kind) ||
      !['waiting', 'pending', 'sent', 'reconcile'].includes(event.status)) return false;
  if (event.status === 'waiting' && (event.kind !== 'drill' || event.firstAttemptAt !== null)) return false;
  if (event.firstAttemptAt !== null && !time(event.firstAttemptAt)) return false;
  if (['sent', 'reconcile'].includes(event.status) && event.firstAttemptAt === null) return false;
  return event.status === 'sent' ? time(event.sentAt) : event.sentAt === null;
}

function read(file) {
  let state;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return {version: 1, lastSeenAt: null, events: []};
    throw error;
  }
  if (state?.version !== 1 || !(state.lastSeenAt === null || time(state.lastSeenAt)) ||
      !Array.isArray(state.events) || !state.events.every(validEvent) ||
      (state.lastSeenAt === null && state.events.length) ||
      new Set(state.events.map(e => e.id)).size !== state.events.length) throw Error('INVALID_WATCH_STATE');
  return state;
}

function save(file, state) {
  // Retain the latest receipt for each channel and every delivery that still needs attention.
  const drill = latest(state, 'drill');
  const live = latest(state, 'live');
  state.events = state.events.filter(e => e.status !== 'sent' || e === drill || e === live);
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(state), {flag: 'wx', mode: 0o600, flush: true});
    fs.renameSync(temp, file);
    const directory = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
  } finally { fs.rmSync(temp, {force: true}); }
}

function newEvent(kind, startedAt, status) {
  return {id: randomUUID(), kind, startedAt, status, firstAttemptAt: null, sentAt: null};
}

function detectMissingHeartbeat(state, instant) {
  if (state.lastSeenAt === null || instant - state.lastSeenAt < silenceMs ||
      latest(state, 'live')?.startedAt === state.lastSeenAt) return false;
  state.events.push(newEvent('live', state.lastSeenAt, 'pending'));
  return true;
}

function mayStart(state, instant) {
  const drill = latest(state, 'drill');
  return state.lastSeenAt !== null && instant >= state.lastSeenAt && instant - state.lastSeenAt < silenceMs &&
    state.events.every(e => e.status === 'sent') && (!drill || instant - drill.sentAt >= cooldownMs);
}

function publicEvent(event) {
  return event ? {id: event.id, startedAt: event.startedAt, status: event.status} : null;
}

export function createSilenceWatch({file, send, now = Date.now}) {
  if (!path.isAbsolute(file) || typeof send !== 'function') throw Error('INVALID_WATCH_CONFIG');
  let ticking = false;
  function clock() {
    const instant = now();
    if (!time(instant)) throw Error('INVALID_WATCH_CLOCK');
    return instant;
  }

  return {
    heartbeat() {
      const instant = clock(), state = read(file);
      if (state.lastSeenAt !== null && instant <= state.lastSeenAt) return;
      // A resumed worker must not erase a gap that crossed the deadline between two timer ticks.
      detectMissingHeartbeat(state, instant);
      state.lastSeenAt = instant;
      save(file, state);
    },
    snapshot() {
      const state = read(file);
      return {lastSeenAt: state.lastSeenAt, canStart: mayStart(state, clock()),
        live: publicEvent(latest(state, 'live')), drill: publicEvent(latest(state, 'drill'))};
    },
    start(previous) {
      const instant = clock(), state = read(file);
      if (previous !== (latest(state, 'drill')?.id ?? 'initial') || !mayStart(state, instant)) return false;
      // Its clock stops here. Real heartbeats keep updating lastSeenAt on the live channel.
      state.events.push(newEvent('drill', instant, 'waiting'));
      save(file, state);
      return true;
    },
    async tick() {
      if (ticking) return;
      ticking = true;
      try {
        const instant = clock(), state = read(file);
        let changed = detectMissingHeartbeat(state, instant);
        const drill = latest(state, 'drill');
        if (drill?.status === 'waiting' && instant - drill.startedAt >= silenceMs) {
          drill.status = 'pending';
          changed = true;
        }
        if (changed) save(file, state);
        for (const {id} of state.events.filter(e => e.status === 'pending')) {
          const current = read(file);
          const event = current.events.find(e => e.id === id);
          const attemptedAt = clock();
          event.firstAttemptAt ??= attemptedAt;
          const age = attemptedAt - event.firstAttemptAt;
          if (age < 0 || age >= retryMs) {
            event.status = 'reconcile';
            save(file, current);
            continue;
          }
          // Save the first attempt durably before handing the stable event to the mail provider.
          save(file, current);
          let status;
          try {
            await send({id, kind: event.kind, startedAt: event.startedAt});
            status = 'sent';
          } catch (error) {
            if (error?.code === 'RECONCILE' || error?.message === 'RECONCILE') status = 'reconcile';
            else continue;
          }
          // A heartbeat can arrive while mail is in flight; preserve any newer data and queued gaps.
          const updated = read(file);
          const delivered = updated.events.find(e => e.id === id);
          delivered.status = status;
          if (status === 'sent') delivered.sentAt = clock();
          save(file, updated);
        }
      } finally { ticking = false; }
    },
  };
}
