import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AdminMfaLogin } from '../components/admin-next/AdminMfa';
import type { AdminMfaChallenge } from '../components/admin-next/adminClient';
import { checkAdminRecentVerification, onAdminRecentVerification } from '../lib/adminRecentVerification';

test('staff enrollment, assisted re-enrollment and login show distinct inputs without opening a workspace', () => {
  const challenge = randomUUID();
  function screen(stage: AdminMfaChallenge['stage'], ticketRequired: boolean) {
    return renderToStaticMarkup(<AdminMfaLogin initial={{
      stage, ticketRequired, challenge, expiresAt: new Date(Date.now() + 300000).toISOString(),
    }} finish={() => assert.fail()} cancel={() => assert.fail()} />);
  }
  assert.match(screen('enroll', true), /Autorización de vinculación/);
  assert.doesNotMatch(screen('enroll', false), /Autorización de vinculación/);
  assert.match(screen('enroll', false), /código de respaldo fue aceptado/);
  assert.match(screen('verify', false), /Usar un código de respaldo/);
  assert.doesNotMatch(screen('verify', false), new RegExp(challenge));
});

test('a recent-factor error notifies only its active staff session and leaves the error readable', async () => {
  let shown = 0;
  const token = randomUUID();
  const remove = onAdminRecentVerification(token, () => { shown++; });
  const error = () => Response.json({ code: 'MFA_RECENT_REQUIRED' }, { status: 403 });
  const headers = { Authorization: 'Bearer ' + token };
  try {
    await checkAdminRecentVerification(error(), { headers: { Authorization: 'Bearer ' + randomUUID() } });
    await checkAdminRecentVerification(Response.json({ code: 'STORE_FORBIDDEN' }, { status: 403 }), { headers });
    assert.equal(shown, 0);
    const denied = error();
    await checkAdminRecentVerification(denied, { headers });
    assert.equal((await denied.json()).code, 'MFA_RECENT_REQUIRED');
    assert.equal(shown, 1);
  } finally { remove(); }
  await checkAdminRecentVerification(error(), { headers });
  assert.equal(shown, 1);
});
