import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { notifyAvailability } from './notify-availability.mjs';
import { runAvailabilityDrill } from './availability-drill.mjs';

test('ensayos simultáneos comprueban cada aviso con su propio estado y sin tráfico externo', async t => {
  const requests = t.mock.method(globalThis, 'fetch', () => { throw new Error('La prueba debe usar el receptor interno'); });
  const runs = await Promise.all([runAvailabilityDrill(), runAvailabilityDrill()]);
  for (const run of runs) {
    assert.equal(run.passed, true);
    assert.equal(new Date(run.checkedAt).toISOString(), run.checkedAt);
    assert.deepEqual(run.steps, {
      baseline: true, outageReceived: true, retryDeduplicated: true, recoveryReceived: true, securityReceived: true,
    });
    assert.deepEqual(Object.keys(run).sort(), ['checkedAt','passed','steps']);
  }
  assert.equal(requests.mock.callCount(), 0);
});

test('una caída recibida con la cola de reintento perdida no se presenta como un ensayo exitoso', async t => {
  const rename = fs.rename.bind(fs);
  let damagedState;
  t.mock.method(fs, 'rename', async (source, destination) => {
    const directory = path.dirname(destination);
    if (!damagedState && path.basename(directory).startsWith('bolt-availability-drill-')) {
      const state = JSON.parse(await fs.readFile(source, 'utf8'));
      if (state.pending[0]?.signal === 'down') {
        state.pending.length = 0;
        await fs.writeFile(source, JSON.stringify(state));
        damagedState = directory;
      }
    }
    await rename(source, destination);
  });
  const run = await runAvailabilityDrill();
  assert.equal(run.steps.baseline, true);
  assert.equal(run.steps.outageReceived, true);
  assert.equal(run.steps.retryDeduplicated, false);
  assert.equal(run.passed, false);
  assert.ok(damagedState);
  await assert.rejects(fs.access(damagedState), {code: 'ENOENT'});
});


test('un estado histórico v1 es público y nunca se reutiliza para el monitor privado de esa misma instalación', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bolt-monitor-profile-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const origin = 'https://app.drill.invalid';
  const file = path.join(dir, 'state.json');
  const settings = { BOLT_MONITOR_ORIGIN: origin, BOLT_MONITOR_STATE_FILE: file, BOLT_MONITOR_WEBHOOK_URL: 'https://receiver.drill.invalid' };
  const original = JSON.stringify({ version:1, origin, last:'down', pending:[] });
  await fs.writeFile(file, original);
  const transport = async (_url, options) => new Response(null, {status: options.method === 'POST' ? 204 : 503});
  assert.equal((await notifyAvailability(settings, transport)).code, 1);
  const privateProfile = { ...settings, BOLT_MONITOR_PROFILE:'private-demo' };
  await assert.rejects(notifyAvailability(privateProfile, transport), /Invalid monitor state/);
  assert.equal(await fs.readFile(file, 'utf8'), original);

  await fs.rm(file);
  assert.equal((await notifyAvailability(privateProfile, transport)).code, 1);
  const demoState = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(demoState.profile, 'private-demo');
  assert.equal(demoState.version, 2);
  await assert.rejects(notifyAvailability(settings, transport), /Invalid monitor state/);
});
