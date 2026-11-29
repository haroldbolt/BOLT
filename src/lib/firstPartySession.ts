import type { Request, Response } from 'express';
import { scopedSessionCookieName } from './panelSessionRoutes.mjs';

type CookieActor = 'staff' | 'driver' | 'guest';
export const staffIdleMs = 20 * 60_000;
export const staffLifetimeMs = 8 * 3_600_000;
export const driverLifetimeMs = 12 * 3_600_000;

export function firstPartySessionsEnabled(env = process.env) {
  return env.BOLT_FIRST_PARTY_SESSIONS === '1';
}

export function sessionCookieName(actor: CookieActor, env = process.env) {
  return scopedSessionCookieName(actor, env) as string;
}

export function readSessionCookie(req: Request, actor: CookieActor): string | undefined {
  const prefix = sessionCookieName(actor) + '=';
  const entries = (req.get('Cookie') ?? '').split(';').map(entry => entry.trim()).filter(entry => entry.startsWith(prefix));
  if (entries.length !== 1) return;
  const value = entries[0].slice(prefix.length);
  return /^[A-Za-z0-9_-]{1,512}$/.test(value) ? value : undefined;
}

const attributes = { path: '/', httpOnly: true, secure: true, sameSite: 'lax' } as const;

export function setSessionCookie(res: Response, actor: CookieActor, value: string, maxAgeMs: number) {
  res.cookie(sessionCookieName(actor), value, { ...attributes, maxAge: maxAgeMs });
}

export function clearSessionCookie(res: Response, actor: CookieActor) {
  res.clearCookie(sessionCookieName(actor), attributes);
}

export function legacyBearer(req: Request) {
  return /^Bearer ([^\s]{1,512})$/.exec(req.get('Authorization') ?? '')?.[1];
}

/** A shared order URL on a device with several signed-in actors defaults to the customer. */
export function selectedStaffOrder(req: Request) {
  return firstPartySessionsEnabled() && req.get('X-Bolt-Actor') === 'staff';
}

export function actorToken(req: Request, actor: 'staff' | 'driver') {
  if (!firstPartySessionsEnabled()) return legacyBearer(req);
  if (req.get('Authorization')) return;
  if (actor === 'staff' && /^\/api\/v1\/orders(?:[/?]|$)/i.test(req.originalUrl) && !selectedStaffOrder(req)) return;
  return readSessionCookie(req, actor);
}

/** A successful login replaces only the prior session for this actor on this device. */
export function staffSessionResponse(req: Request, res: Response, token: string, revoke: (old: string) => void) {
  if (!firstPartySessionsEnabled()) return { token };
  const old = readSessionCookie(req, 'staff');
  if (old && old !== token) revoke(old);
  setSessionCookie(res, 'staff', token, staffLifetimeMs);
  return {};
}
