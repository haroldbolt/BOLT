import React, { useState } from 'react';
import { api } from '../../lib/api';
import { backendFetch, customerNavigationUrl } from '../../lib/backendRequest';
import { firstPartySessions } from '../../lib/browserSessionPolicy';
import { ensureGuestSession } from '../../lib/guestSessionClient';

const key = 'bolt_tracking_recovery_v1';
type RecoveryRequest = { id: string; reference: string; secret?: string };
function read(): RecoveryRequest | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    if (typeof value?.id === 'string' && typeof value.reference === 'string' &&
      (value.secret ? /^[a-f\d]{64}$/i.test(value.secret) : firstPartySessions())) return value;
  } catch {}
  return null;
}

async function request(path: string, body: object) {
  const response = await backendFetch('/api/v1/tracking-recovery' + path, {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'No se pudo consultar la solicitud.');
  return data;
}

export function TrackingRecovery() {
  const [reference, setReference] = useState('');
  const [pending, setPending] = useState(read);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const forget = () => {
    try { localStorage.removeItem(key); } catch {}
    setPending(null); setMessage('');
  };
  const begin = async () => {
    if (busy) return;
    setBusy(true); setMessage('');
    try {
      const input: RecoveryRequest = { id: crypto.randomUUID(), reference: reference.trim() };
      if (firstPartySessions()) await ensureGuestSession();
      else input.secret = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
      // Keep the same request id even if the response is lost.
      try { localStorage.setItem(key, JSON.stringify(input)); }
      catch { if (!firstPartySessions()) throw Error('Activa el almacenamiento de BOLT para conservar la solicitud de recuperación.'); }
      setPending(input);
      await request('', input);
      setMessage('Solicitud recibida. Presenta tu comprobante original a administración o solicita la revisión presencial del titular.');
    } catch (e) { setMessage(e instanceof Error ? e.message : 'No se pudo iniciar la solicitud.'); }
    finally { setBusy(false); }
  };
  const check = async () => {
    if (busy || !pending) return;
    setBusy(true); setMessage('');
    try {
      if (firstPartySessions()) await ensureGuestSession();
      // Beginning again with the same id also completes a submission interrupted before it reached the server.
      // Legacy approved cases may predate the current device session. Their original proof is only needed on status.
      if (!pending.secret) await request('', pending);
      const data = await request('/status', { id: pending.id, ...(pending.secret && { secret: pending.secret }) });
      if (data.status === 'APPROVED' && typeof data.orderId === 'string') {
        if (!firstPartySessions() && !data.guestAccessToken) throw Error('No pudimos comprobar el acceso a la compra.');
        api.saveOrderAccess(data.orderId, data.guestAccessToken);
        await api.getOrder(data.orderId, true);
        forget();
        window.location.assign(customerNavigationUrl('/pedido/' + encodeURIComponent(data.orderId)));
      } else setMessage(data.status === 'REJECTED' ? 'La solicitud fue rechazada. Contacta a administración.' : 'La solicitud sigue pendiente de verificación administrativa.');
    } catch (e) { setMessage(e instanceof Error ? e.message : 'No se pudo consultar la autorización.'); }
    finally { setBusy(false); }
  };
  return <main className="max-w-xl mx-auto p-6 space-y-5 text-slate-900">
    <a className="text-red-700 underline" href="/">Volver a BOLT</a>
    <h1 className="text-2xl font-black">Recuperar seguimiento privado</h1>
    <p>También puedes consultar una compra entregada o cancelada. El pedido conserva su estado.</p>
    {pending ? <>
      <p>Solicitud <strong>{pending.id}</strong></p>
      <p>Usa este navegador para consultar la respuesta de administración.</p>
      <button disabled={busy} className="bg-red-600 text-white rounded-xl p-3" onClick={() => void check()}>Comprobar autorización</button>
      <button disabled={busy} className="p-3 underline" onClick={forget}>Iniciar otra solicitud</button>
    </> : <form onSubmit={e => { e.preventDefault(); void begin(); }} className="space-y-3">
      <label className="block">Número o identificador de compra<input required className="block w-full border rounded-xl p-3" value={reference} onChange={e => setReference(e.target.value)} /></label>
      <button disabled={busy} className="bg-red-600 text-white rounded-xl p-3">Solicitar recuperación asistida</button>
    </form>}
    {message && <p role="status" className="bg-slate-100 p-4 rounded-xl">{message}</p>}
  </main>;
}
