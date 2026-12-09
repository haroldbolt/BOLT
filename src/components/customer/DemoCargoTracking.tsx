import { useEffect, useState } from 'react';
import { CargoTrackingView } from './CargoTrackingView';
import type { DemoCargoSnapshot, DemoDelivery, DemoPosition } from '../../lib/demoCargoTracking';

const control = 'min-h-11 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700 disabled:opacity-50';
const selectedControl = `${control} aria-pressed:border-red-700 aria-pressed:bg-red-50 aria-pressed:text-red-800`;

export function DemoCargoTracking() {
  const [delivery, setDelivery] = useState<DemoDelivery>('1');
  const [position, setPosition] = useState<DemoPosition>('reciente');
  const [offlineSimulation, setOfflineSimulation] = useState(false);
  const [networkOnline, setNetworkOnline] = useState(navigator.onLine);
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<DemoCargoSnapshot | null>(null);
  const [error, setError] = useState<'connection' | 'access' | null>(null);
  const offline = offlineSimulation || !networkOnline;
  const selected = snapshot?.delivery === delivery ? snapshot : null;

  useEffect(() => {
    const update = () => setNetworkOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    if (offline) return;
    const request = new AbortController();
    async function load() {
      try {
        const params = new URLSearchParams({ entrega: delivery, posicion: position });
        const response = await fetch('/api/v1/simulation/seguimiento-cargo?' + params, {
          credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', signal: request.signal,
        });
        const accessDenied = [401, 403, 404].includes(response.status);
        if (!response.ok && !accessDenied) throw Error('Servicio no disponible');
        if (accessDenied || !response.headers.get('content-type')?.includes('application/json')) {
          if (!request.signal.aborted) { setSnapshot(null); setError('access'); }
          return;
        }
        const next: DemoCargoSnapshot = await response.json();
        if (!request.signal.aborted && next.delivery === delivery) {
          setSnapshot(next);
          setError(null);
        }
      } catch {
        if (!request.signal.aborted) setError('connection');
      }
    }
    void load();
    return () => request.abort();
  }, [delivery, position, offline, attempt]);

  function chooseDelivery(next: DemoDelivery) {
    if (next === delivery) return;
    setSnapshot(null);
    setError(null);
    setDelivery(next);
  }

  function showPosition(next: DemoPosition) {
    setPosition(next);
    setAttempt(n => n + 1);
  }

  return <main className="min-h-dvh bg-slate-50 px-4 pb-12 pt-6 text-slate-950 sm:pt-10">
    <div className="mx-auto max-w-xl space-y-5">
      <a className="inline-flex min-h-11 items-center text-sm font-bold text-red-700 underline" href="/__demo">Volver a la demo</a>
      <header className="space-y-1">
        <p className="text-sm font-semibold text-slate-600">BOLT Cliente · Turbo Dividido</p>
        <h1 className="text-3xl font-bold">Seguimiento de tu pedido</h1>
        <p>Dos entregas desde Bolt Pets Suba.</p>
      </header>
      <nav aria-label="Entregas del pedido" className="flex gap-2">
        {(['1', '2'] as const).map(id => <button key={id} type="button" className={selectedControl} aria-pressed={delivery === id}
          onClick={() => chooseDelivery(id)}>Entrega {id}</button>)}
      </nav>
      <section aria-label={'Entrega ' + delivery} className="space-y-2">
        <h2 className="text-lg font-bold">Entrega {delivery} de 2</h2>
        {selected?.cargoLocation ? <CargoTrackingView key={delivery} status={selected.status} cargoLocation={selected.cargoLocation}
          locationMaxAgeSeconds={selected.locationMaxAgeSeconds} serverTime={selected.serverTime}
          origin={selected.origin} destination={selected.destination} offline={offline || error === 'connection'} schematicOnly />
          : selected ? <p role="status" className="rounded-2xl border border-slate-200 bg-white p-4 font-semibold">Preparando tu pedido en Bolt Pets Suba.</p>
          : <p role="status">{error === 'access' ? 'Ingresa como Coordinación en BOLT Admin para ver el ensayo.'
            : offline || error === 'connection' ? 'Sin conexión. Restablece la conexión para ver esta entrega.' : 'Consultando el estado de tu entrega…'}</p>}
      </section>
      <section aria-labelledby="demo-controls" className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
        <h2 id="demo-controls" className="text-lg font-bold">Controles del ensayo</h2>
        <p className="text-sm text-slate-700">Usa datos ficticios de Suba. El mapa esquemático muestra la última posición recibida.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={control} disabled={offline} onClick={() => setAttempt(n => n + 1)}>Actualizar</button>
          <button type="button" className={control} onClick={() => setOfflineSimulation(v => !v)}>
            {offlineSimulation ? 'Restablecer conexión' : 'Simular pérdida de conexión'}
          </button>
        </div>
        {delivery === '1' && <div className="flex flex-wrap gap-2">
          <button type="button" className={selectedControl} aria-pressed={position === 'reciente'} disabled={offline}
            onClick={() => showPosition('reciente')}>Recibir ubicación reciente</button>
          <button type="button" className={selectedControl} aria-pressed={position === 'por-vencer'} disabled={offline}
            onClick={() => showPosition('por-vencer')}>Caducar en 5 segundos</button>
          <button type="button" className={selectedControl} aria-pressed={position === 'caducada'} disabled={offline}
            onClick={() => showPosition('caducada')}>Simular caducidad</button>
        </div>}
      </section>
    </div>
  </main>;
}
