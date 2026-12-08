import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AdminMfaLogin } from '../components/admin-next/AdminMfa';
import { boltAdmin, type AdminMfaChallenge } from '../components/admin-next/adminClient';

function screen(expiresAt: number) {
  const challenge: AdminMfaChallenge = {
    stage: 'email', challenge: 'opaque-browser-challenge', expiresAt: new Date(expiresAt).toISOString(), ticketRequired: false,
  };
  return renderToStaticMarkup(<AdminMfaLogin initial={challenge} finish={() => assert.fail()} cancel={() => assert.fail()} />);
}

test('la pantalla de correo admite seis dígitos en móvil y separa la vinculación del autenticador', () => {
  const html = screen(Date.now() + 300_000);
  assert.match(html, /Te enviamos un código a tu correo/);
  assert.match(html, /autoComplete="one-time-code"/i);
  assert.match(html, /inputMode="numeric"/i);
  assert.match(html, /maxLength="6"/i);
  assert.match(html, />Entrar</);
  assert.match(html, />Reenviar código</);
  assert.doesNotMatch(html, /autenticador|respaldo|QR|opaque-browser-challenge|@/);
});

test('una pantalla con reto vencido devuelve al ingreso sin aceptar códigos', () => {
  const html = screen(Date.now() - 1000);
  assert.match(html, /El código venció/);
  assert.match(html, />Volver al ingreso</);
  assert.doesNotMatch(html, /<input|>Entrar<|>Reenviar código</);
});

test('el cliente envía el reto al backend y utiliza la sesión solo para revalidar', async t => {
  const requests: Array<{ path: string; body: unknown; authorization: string | null; mode: RequestCredentials | undefined }> = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push({ path: url, body: JSON.parse(String(init.body)), authorization: new Headers(init.headers).get('Authorization'), mode: init.credentials });
    return Response.json({});
  });
  const signal = new AbortController().signal;
  await boltAdmin.resendEmailCode(null, 'challenge-a', signal);
  await boltAdmin.verifyEmailCode('challenge-a', '012345', signal);
  await boltAdmin.startEmailStepUp('session-a', signal);
  await boltAdmin.resendEmailCode('session-a', 'challenge-b', signal);
  await boltAdmin.verifyEmailStepUp('session-a', 'challenge-b', '065432', signal);
  assert.deepEqual(requests.map(req => [req.path, req.body, req.authorization]), [
    ['/api/v1/auth/mfa/email/resend', { challenge: 'challenge-a' }, null],
    ['/api/v1/auth/mfa/email/verify', { challenge: 'challenge-a', code: '012345' }, null],
    ['/api/v1/auth/mfa/email/step-up/start', {}, 'Bearer session-a'],
    ['/api/v1/auth/mfa/email/resend', { challenge: 'challenge-b' }, 'Bearer session-a'],
    ['/api/v1/auth/mfa/email/step-up/verify', { challenge: 'challenge-b', code: '065432' }, 'Bearer session-a'],
  ]);
  assert.ok(requests.every(req => req.mode === 'same-origin'));
});
