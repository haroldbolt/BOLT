import { createHash } from 'node:crypto';
import type { Express, Request, Response, NextFunction } from 'express';
import { AdminMfaError } from './adminMfa';
import type { AdminAuthService } from './adminAuthService';
import { RateWindow } from './apiRateLimit';
import { actorToken, firstPartySessionsEnabled, staffSessionResponse } from './firstPartySession';

type RecentProof = Pick<AdminAuthService, 'isMfaRequired' | 'hasRecentMfa' | 'verifyStaffSession'>;

export function staffToken(req: Request) {
  return actorToken(req, 'staff');
}

function auditOnResponse(res: Response, operation: string, userId?: string) {
  // Only server-chosen operation names and internal actor IDs. Never record request bodies or bearer values.
  res.once('finish', () => console.info(JSON.stringify({
    event: 'admin_mfa', at: new Date().toISOString(), actor: userId ?? null, operation, status: res.statusCode,
  })));
}

/** Call after the operation's existing role/scope checks, before reading or writing commercial state. */
export function authorizeRecentMfa(auth: RecentProof, req: Request, res: Response, operation: string) {
  if (!auth.isMfaRequired()) return true;
  const token = staffToken(req);
  const actor = auth.verifyStaffSession(token);
  auditOnResponse(res, operation, actor?.userId);
  if (!actor || !token) {
    res.status(401).json({ error: 'Inicia sesión en BOLT Admin.' });
    return false;
  }
  if (!auth.hasRecentMfa(token)) {
    res.status(403).json({ code: 'MFA_RECENT_REQUIRED', error: actor.mfaMethod === 'email'
      ? 'Vuelve a verificar tu correo para realizar esta operación.' : 'Vuelve a verificar tu autenticador para realizar esta operación.' });
    return false;
  }
  return true;
}

function asynchronous(handler: (req: Request, res: Response) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => { void handler(req, res).catch(next); };
}

export function mountStaffMfa(app: Express, auth: AdminAuthService) {
  const base = '/api/v1/auth/mfa';
  const passwordAttempts = new RateWindow(50000, 300000);
  app.post('/api/v1/auth/login', (req, res, next) => {
    if ((auth.isMfaRequired() || firstPartySessionsEnabled()) && typeof req.body?.email === 'string') {
      const email = req.body.email.trim().toLowerCase();
      if (email.length > 254) return res.status(400).json({ error: 'Indica un correo válido.' });
      const wait = passwordAttempts.take(createHash('sha256').update(email).digest('hex'), 15);
      if (wait) return res.set('Retry-After', String(wait)).status(429).json({ code: 'RATE_LIMITED', error: 'Espera antes de volver a intentar.' });
    }
    next();
  });

  app.use(base, (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!auth.isMfaRequired()) return res.status(404).json({ error: 'Segundo factor sin habilitar.' });
    next();
  });
  app.post(base + '/enroll', (req, res) => {
    const { challenge, ticket } = req.body ?? {};
    auditOnResponse(res, 'begin_enrollment');
    if (!validValue(challenge) || (ticket !== undefined && typeof ticket !== 'string') || (ticket?.length ?? 0) > 256)
      return res.status(400).json({ error: 'Completa el reto y la autorización de enrolamiento.' });
    res.json(auth.beginMfaEnrollment(challenge, ticket ?? ''));
  });
  app.post(base + '/verify', asynchronous(async (req, res) => {
    const { challenge, code } = req.body ?? {};
    auditOnResponse(res, 'verify_challenge');
    if (!validValue(challenge) || !validValue(code)) return res.status(400).json({ error: 'Completa el reto y el código de verificación.' });
    const result = await auth.verifyForRequest(challenge, code, req.ip || req.socket.remoteAddress || 'unknown');
    res.status(result.mfa ? 202 : 200).json(result.mfa ? { mfa: result.mfa } : {
      ...staffSessionResponse(req, res, result.token!, old => auth.logout(old)), user: result.user, ...(result.backupCodes && { backupCodes: result.backupCodes }),
    });
  }));
  if (auth.demoEmailEnabled()) {
    app.post(base + '/email/resend', asynchronous(async (req, res) => {
      if (!validValue(req.body?.challenge)) return res.status(400).json({error:'Indica el reto de verificación.'});
      const mfa = await auth.resendEmail(req.body.challenge, req.ip || req.socket.remoteAddress || 'unknown', staffToken(req));
      res.status(202).json({mfa});
    }));
    app.post(base + '/email/verify', (req, res) => {
      const {challenge, code} = req.body ?? {};
      if (!validValue(challenge) || !validValue(code)) return res.status(400).json({error:'Indica el reto y el código del correo.'});
      const result = auth.verifyEmailLogin(challenge, code);
      res.json({...staffSessionResponse(req, res, result.token!, old => auth.logout(old)), user:result.user});
    });
    app.post(base + '/email/step-up/start', asynchronous(async (req, res) => {
      const mfa = await auth.startEmailStepUp(staffToken(req) ?? '', req.ip || req.socket.remoteAddress || 'unknown');
      res.status(202).json({mfa});
    }));
    app.post(base + '/email/step-up/verify', (req, res) => {
      const {challenge, code} = req.body ?? {};
      if (!validValue(challenge) || !validValue(code)) return res.status(400).json({error:'Indica el reto y el código del correo.'});
      auth.verifyEmailStepUp(staffToken(req) ?? '', challenge, code);
      res.status(204).end();
    });
  }
  app.post(base + '/step-up', (req, res) => {
    const token = staffToken(req);
    const actor = auth.verifyStaffSession(token);
    auditOnResponse(res, 'verify_sensitive_action', actor?.userId);
    if (!actor || !token) return res.status(401).json({ error: 'Inicia sesión en BOLT Admin.' });
    if (!validValue(req.body?.code)) return res.status(400).json({ error: 'Indica el código de tu autenticador.' });
    auth.verifyMfaForSession(token, req.body.code);
    res.status(204).end();
  });
  app.post(base + '/backup-codes', (req, res) => {
    if (!authorizeRecentMfa(auth, req, res, 'replace_backup_codes')) return;
    res.json({ backupCodes: auth.regenerateMfaBackupCodes(staffToken(req)!) });
  });
}

function validValue(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

export function sendStaffMfaError(error: unknown, res: Response) {
  if (!(error instanceof AdminMfaError)) return false;
  res.status(error.status).json({ code: error.code, error: error.message });
  return true;
}
