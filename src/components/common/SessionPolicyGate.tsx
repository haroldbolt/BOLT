import { useEffect, useState, type ReactNode } from 'react';
import { initializeSessions } from '../../lib/browserSessionPolicy';

export function SessionPolicyGate({ children, pending }: { children: ReactNode; pending?: ReactNode }) {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    if (state !== 'loading') return;
    let active = true;
    initializeSessions().then(() => { if (active) setState('ready'); }, () => { if (active) setState('error'); });
    return () => { active = false; };
  }, [state]);
  if (state === 'ready') return <>{children}</>;
  if (state === 'loading' && pending) return <>{pending}</>;
  return <main className="min-h-dvh grid place-content-center gap-4 p-6 text-slate-900">
    {state === 'loading' ? <p role="status">Comprobando el acceso a BOLT…</p> : <>
      <p role="alert">No pudimos comprobar la sesión segura de BOLT.</p>
      <button type="button" className="min-h-11 underline" onClick={() => setState('loading')}>Volver a intentar</button>
    </>}
  </main>;
}
