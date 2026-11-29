import { useEffect, useRef, useState } from 'react';
import { formatDateBogota, formatTimeBogota } from '../../lib/formatters';
import { AdminRequestError, boltAdmin, type ServiceDrillReport } from './adminClient';

const checks: ReadonlyArray<[keyof ServiceDrillReport['steps'], string]> = [
  ['baseline', 'Disponibilidad inicial'],
  ['outageReceived', 'Recepción del aviso de caída'],
  ['retryDeduplicated', 'Reintento sin duplicar el aviso'],
  ['recoveryReceived', 'Recepción del aviso de recuperación'],
  ['securityReceived', 'Recepción del aviso de seguridad'],
];

export function AlertDrillResult({ result }: {result: ServiceDrillReport}) {
  return <div className="ba-drill-result">
    <p><strong>{result.passed ? 'Ensayo completado' : 'Ensayo con verificaciones pendientes'}</strong>
      {' · '}<time dateTime={result.checkedAt}>{formatDateBogota(result.checkedAt)} · {formatTimeBogota(result.checkedAt)} (Bogotá)</time>
    </p>
    <dl>{checks.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{result.steps[key] ? 'Verificado' : 'Sin verificar'}</dd></div>)}</dl>
  </div>;
}

function drillError(error: unknown) {
  if (error instanceof AdminRequestError) {
    if (error.status === 429) return 'Espera un momento antes de volver a probar las alertas.';
    if (error.status === 401 || error.status === 403) return 'Vuelve a iniciar sesión como Coordinación.';
    if (error.status === 404) return 'El ensayo está desactivado en esta demo.';
  }
  return 'No se pudo completar el ensayo. Vuelve a intentarlo.';
}

export function ServiceAlertDrill({ token }: {token: string}) {
  const request = useRef<AbortController | null>(null);
  const [view, setView] = useState<{ loading?: boolean; error?: string; result?: ServiceDrillReport }>({});
  useEffect(() => () => request.current?.abort(), []);

  async function run() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setView({ loading: true });
    try {
      const result = await boltAdmin.runAlertDrill(token, controller.signal);
      if (!controller.signal.aborted) setView({ result });
    } catch (error) {
      if (!controller.signal.aborted) setView({ error: drillError(error) });
    } finally {
      request.current = null;
    }
  }

  return <section className="ba-drill" aria-label="Ensayo de alertas">
    <div className="ba-panel-head">
      <div><h3>Ensayo de alertas</h3><p>Comprueba la caída simulada, la recuperación y el aviso de seguridad con un receptor de prueba.</p></div>
      <button className="ba-btn ba-btn-secondary" type="button" disabled={view.loading} onClick={run}>
        {view.loading ? 'Probando alertas…' : 'Probar alertas'}
      </button>
    </div>
    <div aria-live="polite" aria-busy={view.loading || undefined}>
      {view.error && <p className="ba-error" role="alert">{view.error}</p>}
      {view.result && <AlertDrillResult result={view.result} />}
    </div>
  </section>;
}
