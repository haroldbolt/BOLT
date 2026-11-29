import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createSilenceWatch} from './demo-monitor-silence.mjs';

const minute = 60_000;
function fixture(t, deliver) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bolt-monitor-silence-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'watch.json');
  let instant = Date.UTC(2026, 10, 29, 15);
  const calls = [];
  const send = async event => { calls.push(event); if (deliver) await deliver(event); };
  const open = () => createSilenceWatch({file, now: () => instant, send});
  return {file, calls, open, now: () => instant, advance(ms) { instant += ms; }};
}

test('espera una señal auténtica y un ensayo acepta una sola solicitud por referencia', async t => {
  const f = fixture(t), w = f.open();
  await w.tick();
  assert.equal(w.start('initial'), false);
  assert.deepEqual(w.snapshot(), {lastSeenAt: null, canStart: false, live: null, drill: null});
  assert.equal(fs.existsSync(f.file), false);
  w.heartbeat();
  assert.equal(w.start('different'), false);
  assert.equal(w.start('initial'), true);
  const drill = w.snapshot().drill;
  assert.equal(drill.status, 'waiting');
  assert.equal(w.start('initial'), false);
  assert.deepEqual(f.calls, []);
  f.advance(6 * minute);
  w.heartbeat();
  f.advance(6 * minute - 1);
  await w.tick();
  assert.deepEqual(f.calls, []);
  w.heartbeat();
  f.advance(1);
  const restart = f.open();
  await restart.tick();
  assert.deepEqual(f.calls, [{kind: 'drill', id: drill.id, startedAt: drill.startedAt}]);
  assert.equal(restart.snapshot().drill.status, 'sent');
  assert.equal(restart.snapshot().live, null);
  assert.equal(restart.start(drill.id), false);
  f.advance(10 * minute);
  assert.equal(restart.start('initial'), false);
  assert.equal(restart.start(drill.id), true);
  assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
});

test('al detenerse el monitor el vigilante envía una sola alerta sin navegador ni botón', async t => {
  const f = fixture(t), w = f.open();
  w.heartbeat();
  const baseline = f.now();
  f.advance(12 * minute);
  assert.equal(w.snapshot().canStart, false);
  assert.equal(w.start('initial'), false);
  await w.tick();
  const first = w.snapshot().live;
  assert.equal(first.status, 'sent');
  assert.equal(first.startedAt, baseline);
  assert.equal(w.snapshot().drill, null);
  f.advance(3 * minute);
  await f.open().tick();
  assert.equal(f.calls.length, 1);
  w.heartbeat();
  f.advance(12 * minute);
  // A restart and a new heartbeat on the threshold happen before the next scheduled check.
  f.open().heartbeat();
  const next = w.snapshot().live;
  assert.notEqual(next.id, first.id);
  assert.equal(next.status, 'pending');
  assert.equal(f.calls.length, 1);
  await f.open().tick();
  assert.deepEqual(f.calls.map(e => e.id), [first.id, next.id]);
  assert.equal(w.snapshot().live.status, 'sent');
});

test('no duplica el envío en vuelo y conserva las señales que cruzan el siguiente plazo', async t => {
  let finish;
  const f = fixture(t, () => new Promise(resolve => { finish = resolve; })), w = f.open();
  w.heartbeat();
  f.advance(12 * minute);
  const sending = w.tick();
  await w.tick();
  assert.equal(f.calls.length, 1);
  w.heartbeat();
  f.advance(13 * minute);
  w.heartbeat();
  const next = w.snapshot().live;
  finish();
  await sending;
  assert.equal(w.snapshot().lastSeenAt, f.now());
  assert.equal(w.snapshot().live.id, next.id);
  assert.equal(w.snapshot().live.status, 'pending');
  const retry = f.open().tick();
  finish();
  await retry;
  assert.equal(f.calls.length, 2);
  assert.equal(w.snapshot().live.status, 'sent');
});

test('se conservan varias caídas pendientes y el mismo identificador tras perder el acuse', async t => {
  const receipts = new Set();
  let unavailable = true;
  const f = fixture(t, async ({id}) => {
    receipts.add(id);
    if (unavailable) throw Error('acuse perdido');
  });
  const w = f.open();
  w.heartbeat();
  f.advance(13 * minute);
  w.heartbeat();
  f.advance(13 * minute);
  w.heartbeat();
  await w.tick();
  assert.equal(receipts.size, 2);
  const firstAttempts = f.calls.slice();
  unavailable = false;
  await f.open().tick();
  assert.deepEqual(f.calls.slice(2), firstAttempts);
  assert.equal(receipts.size, 2);
  await w.tick();
  assert.equal(f.calls.length, 4);
  assert.equal(JSON.parse(fs.readFileSync(f.file)).events.length, 1);
});

test('un envío ambiguo fuera de la ventana requiere conciliación y no se vuelve a enviar', async t => {
  const f = fixture(t, () => { throw Error('sin acuse'); }), w = f.open();
  w.heartbeat();
  f.advance(12 * minute);
  await w.tick();
  assert.equal(f.calls.length, 1);
  f.advance(24 * 60 * minute);
  await f.open().tick();
  assert.equal(w.snapshot().live.status, 'reconcile');
  assert.equal(f.calls.length, 1);
  w.heartbeat();
  assert.equal(w.start('initial'), false);
});

test('un archivo ilegible detiene el envío y conserva la evidencia en disco', async t => {
  const f = fixture(t), w = f.open();
  fs.writeFileSync(f.file, '{"version":1,"events":[]}');
  assert.throws(() => w.snapshot(), /INVALID_WATCH_STATE/);
  assert.throws(() => w.heartbeat(), /INVALID_WATCH_STATE/);
  await assert.rejects(w.tick(), /INVALID_WATCH_STATE/);
  assert.equal(fs.readFileSync(f.file, 'utf8'), '{"version":1,"events":[]}');
  assert.deepEqual(f.calls, []);
});
