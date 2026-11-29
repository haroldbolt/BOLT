import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AlertDrillResult, ServiceAlertDrill } from '../components/admin-next/ServiceAlertDrill';
import { boltAdmin } from '../components/admin-next/adminClient';

test('el ensayo comienza por decisión de Coordinación y explica el alcance del receptor', () => {
  const html = renderToStaticMarkup(<ServiceAlertDrill token="fixture" />);
  assert.match(html, /Probar alertas/);
  assert.match(html, /receptor de prueba/);
  assert.doesNotMatch(html, /Ensayo completado|Verificado/);
});

test('el resultado distingue cada comprobación y muestra la fecha de Bogotá', () => {
  const checkedAt = '2026-01-01T01:30:00Z';
  const steps = { baseline: true, outageReceived: true, retryDeduplicated: true, recoveryReceived: true, securityReceived: false };
  const html = renderToStaticMarkup(<AlertDrillResult result={{ checkedAt, steps, passed: false }} />);
  assert.match(html, /Ensayo con verificaciones pendientes/);
  assert.match(html, /Recepción del aviso de seguridad<\/dt><dd>Sin verificar/);
  assert.equal(html.match(/<dd>Verificado<\/dd>/g)?.length, 4);
  assert.match(html, /31.*dic.*2025/);
  assert.doesNotMatch(html, /Ensayo completado/);
});

test('el cliente solicita el ensayo por POST en el propio backend sin enviar un destino', async context => {
  const call = context.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const { signal } = new AbortController();
  await boltAdmin.runAlertDrill('fixture', signal);
  assert.equal(call.mock.calls.length, 1);
  const [url, init] = call.mock.calls[0].arguments;
  assert.equal(url, '/api/v1/admin/observability/drill');
  assert.equal(init?.method, 'POST');
  assert.equal(init?.credentials, 'same-origin');
  assert.equal(init?.cache, 'no-store');
  assert.equal(init?.redirect, 'error');
  assert.equal(init?.body, undefined);
  assert.equal(init?.signal, signal);
});
