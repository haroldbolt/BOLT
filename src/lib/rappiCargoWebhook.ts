import { createHash, timingSafeEqual } from 'node:crypto';
import express, { type Express } from 'express';
import type { DispatchService } from './dispatchService';
import { normalizeRappiCargoStatus } from './rappiCargoProvider';
import { rappiCargoWebhookPath } from './panelSessionRoutes.mjs';

const tokenHeader = 'x-bolt-cargo-token';
const digest = (secret: string) => createHash('sha256').update(secret).digest();

export function mountRappiCargoWebhook(app: Express, dispatch: DispatchService, secret: string) {
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(secret)) throw Error('Configura un secreto privado válido para el webhook de Rappi Cargo.');
  const expected = digest(secret);
  const readJson = express.json({ limit: '512kb' });
  app.post(rappiCargoWebhookPath, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const token = req.get(tokenHeader);
    if (!token || !timingSafeEqual(expected, digest(token))) return res.status(401).end();
    if (!req.is('application/json')) return res.status(415).end();
    readJson(req, res, error => {
      if (error) return res.status(error.status === 413 ? 413 : 400).end();
      next();
    });
  }, async (req, res) => {
    const payload: unknown = req.body;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return res.status(400).end();
    const body = payload as Record<string, unknown>;
    const reference = body.external_order_id;
    if (typeof reference !== 'string' || !/^[\w.:-]{1,255}$/.test(reference) || typeof body.state !== 'string') {
      return res.status(400).end();
    }
    const result = normalizeRappiCargoStatus(body, reference);
    try {
      if (result.status !== 'UNKNOWN') await dispatch.receiveCargoWebhook(reference, result);
      return res.status(200).end();
    } catch {
      // A transient failure can be retried. The payload may contain personal information.
      return res.status(503).end();
    }
  });
}
