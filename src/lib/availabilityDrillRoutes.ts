import type { Express, RequestHandler } from 'express';
import { runAvailabilityDrill } from '../../deployment/availability-drill.mjs';

// One exercise at a time for the whole isolated installation; polling the report remains read-only.
export function mountAvailabilityDrill(app: Express, requireCoordinator: RequestHandler) {
  let inProgress = false;
  let nextStart = 0;
  app.post('/api/v1/admin/observability/drill', requireCoordinator, async (req, res) => {
    if (Object.keys(req.query).length || Object.keys(req.body ?? {}).length) {
      return res.status(400).json({error:'El ensayo utiliza su escenario de prueba predefinido.'});
    }
    const now = Date.now();
    if (inProgress || now < nextStart) {
      const wait = Math.max(1, Math.ceil((nextStart - now) / 1000));
      return res.set('Retry-After', String(wait)).status(429).json({error:'Espera antes de repetir el ensayo.'});
    }
    inProgress = true;
    nextStart = now + 30_000;
    try {
      return res.json(await runAvailabilityDrill());
    } catch {
      return res.status(503).json({error:'No se pudo completar el ensayo de monitoreo.'});
    } finally {
      inProgress = false;
    }
  });
}
