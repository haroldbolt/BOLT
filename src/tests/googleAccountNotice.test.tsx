import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AccountPage } from '../customer/AccountPages';
import { customerRequest } from '../customer/client';
import { initializeSessions } from '../lib/browserSessionPolicy';

test('la pantalla explica la verificación de Google y conserva los otros métodos de acceso', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  function page(query: string) {
    Object.defineProperty(globalThis, 'window', {
      configurable: true, value: { location: new URL('/cuenta' + query, 'http://127.0.0.1') },
    });
    return renderToStaticMarkup(<AccountPage />);
  }
  try {
    const refused = page('?proveedor=google&error=unable_to_get_user_info&error_description=mensaje-privado-del-proveedor');
    assert.match(refused, /no pudimos verificar tu identidad con Google/);
    assert.doesNotMatch(refused, /mensaje-privado-del-proveedor/);
    assert.match(refused, /Inicia sesión/);
    assert.match(refused, /Correo electrónico/);
    assert.match(refused, /Olvidé mi contraseña/);
    assert.doesNotMatch(page('?proveedor=google'), /no pudimos verificar/);
    assert.match(page('?proveedor=google&error=access_denied'), /No se completó la autorización/);
    assert.match(page('?error=oauth&error=unable_to_get_user_info'), /No se completó la autorización/);
    assert.match(page(''), /Crea tu cuenta/);
    assert.match(page(''), /¿Ya tienes cuenta\?/);
    assert.match(page('?verificado=1'), /Inicia sesión/);
    assert.match(page('?error=INVALID_TOKEN'), /Recupera tu acceso/);
    assert.match(page('?error=INVALID_TOKEN&volver=checkout'), /href="\/checkout"/);
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('el registro preserva el origen para la demo y traduce el rechazo del proxy', async ({ mock }) => {
  const route = '/api/customer-auth/sign-in/social';
  const request = mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (path === '/api/v1/session-policy') return Response.json({ firstPartySessions: true });
    assert.equal(path, route);
    assert.equal(options.mode, 'same-origin');
    assert.equal(options.referrerPolicy, 'strict-origin');
    assert.equal(new Headers(options.headers).get('X-Bolt-CSRF'), '1');
    return new Response('Origen no autorizado.', { status: 403 });
  });

  await initializeSessions();
  await assert.rejects(customerRequest(route, { provider: 'google' }), {
    status: 403,
    message: /BOLT no pudo validar la solicitud/,
  });
  assert.equal(request.mock.callCount(), 2);
});
