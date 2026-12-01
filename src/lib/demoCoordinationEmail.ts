import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { RateWindow } from './apiRateLimit';
import { AdminMfaError } from './adminMfa';
import { providerQuota } from './providerQuota';

const FIVE_MINUTES = 5 * 60_000;
const COOLDOWN = 30_000;
const LIMIT_WINDOW = 15 * 60_000;
const MAX_FAILURES = 5;

export type DemoEmailPurpose = 'login' | 'step-up';
export interface DemoEmailBinding {
  email: string;
  revision: string;
  purpose: DemoEmailPurpose;
  sessionBinding?: string;
}

export interface DemoEmailChallenge {
  challenge: string;
  stage: 'email';
  ticketRequired: false;
  expiresAt: string;
}

type SendCode = (code: string, purpose: DemoEmailPurpose) => Promise<void>;
interface PendingEmail {
  handle: string;
  binding: DemoEmailBinding;
  expires: number;
  digest?: Buffer;
}

function invalid(): never {
  throw new AdminMfaError(401, 'MFA_EMAIL_INVALID', 'El código o la solicitud ya no son válidos. Revisa el correo más reciente.');
}

function unavailable(): never {
  throw new AdminMfaError(503, 'MFA_EMAIL_UNAVAILABLE', 'No pudimos enviar el código. Espera 30 segundos y vuelve a intentarlo.');
}

function limited(message: string): never {
  throw new AdminMfaError(429, 'MFA_EMAIL_RATE_LIMIT', message);
}

/** One demo account on a single writer. Restarting discards all outstanding codes and their HMAC key. */
export class DemoCoordinationEmail {
  private readonly key = randomBytes(32);
  private readonly sendLimits: RateWindow;
  private pending?: PendingEmail;
  private sending = false;
  private nextSendAt = 0;
  private failures = 0;
  private failuresUntil = 0;

  constructor(private readonly send: SendCode, private readonly now: () => number = Date.now) {
    this.sendLimits = new RateWindow(4096, LIMIT_WINDOW, now);
  }

  private checkFailures() {
    if (this.failuresUntil <= this.now()) this.failures = 0;
    if (this.failures >= MAX_FAILURES)
      limited('Alcanzaste el límite de intentos. Espera quince minutos antes de volver a ingresar.');
  }

  private byHandle(handle: string) {
    const pending = this.pending;
    if (!pending || pending.handle !== handle || pending.expires <= this.now()) return invalid();
    return pending;
  }

  bindingFor(handle: string): Readonly<DemoEmailBinding> {
    return { ...this.byHandle(handle).binding };
  }

  private digest(handle: string, code: string) {
    return createHmac('sha256', this.key).update(handle).update('\0').update(code).digest();
  }

  start(binding: DemoEmailBinding, ip: string): Promise<DemoEmailChallenge> {
    if (binding.email !== 'coordinacion@bolt-demo.invalid' || !binding.revision ||
        !['login', 'step-up'].includes(binding.purpose) || (binding.purpose === 'step-up') !== !!binding.sessionBinding)
      return Promise.reject(new AdminMfaError(401, 'MFA_EMAIL_SCOPE', 'Esta verificación requiere una solicitud de Coordinación.'));
    return this.issue({ ...binding }, randomBytes(32).toString('base64url'), ip);
  }

  async resend(handle: string, ip: string): Promise<DemoEmailChallenge> {
    const previous = this.byHandle(handle);
    return this.issue(previous.binding, previous.handle, ip);
  }

  private async issue(binding: DemoEmailBinding, handle: string, ip: string): Promise<DemoEmailChallenge> {
    this.checkFailures();
    const now = this.now();
    if (this.sending || now < this.nextSendAt)
      limited('Espera 30 segundos antes de pedir otro código.');
    if (this.sendLimits.take('ip:' + ip, 5) || this.sendLimits.take('cuenta:' + binding.email, 5))
      limited('Alcanzaste el límite de envíos. Espera quince minutos antes de pedir otro código.');

    this.sending = true;
    this.nextSendAt = now + COOLDOWN;
    const old = this.pending;
    const next: PendingEmail = { handle, binding, expires: now + FIVE_MINUTES };
    this.pending = next; // Invalidate the old code before contacting the provider.
    try {
      let code: string;
      do {
        code = randomInt(1_000_000).toString().padStart(6, '0');
      } while (old?.digest && timingSafeEqual(old.digest, this.digest(old.handle, code)));
      await this.send(code, binding.purpose);
      if (next.expires <= this.now()) return unavailable();
      next.digest = this.digest(handle, code);
      return { challenge: handle, stage: 'email', ticketRequired: false, expiresAt: new Date(next.expires).toISOString() };
    } catch (error) {
      if (error instanceof AdminMfaError) throw error;
      return unavailable();
    } finally {
      this.sending = false;
    }
  }

  verify(handle: string, code: string): DemoEmailBinding {
    this.checkFailures();
    const pending = this.byHandle(handle);
    if (!pending.digest) return invalid();
    if (typeof code !== 'string' || !/^\d{6}$/.test(code) ||
        !timingSafeEqual(this.digest(handle, code), pending.digest)) {
      if (!this.failures) this.failuresUntil = this.now() + LIMIT_WINDOW;
      this.failures++;
      if (this.failures >= MAX_FAILURES) {
        this.pending = undefined;
        this.failuresUntil = this.now() + LIMIT_WINDOW;
        this.checkFailures();
      }
      return invalid();
    }
    this.pending = undefined;
    this.failures = 0;
    return pending.binding;
  }
}

export function createDemoCoordinationEmail(env: NodeJS.ProcessEnv) {
  const to = env.BOLT_DEMO_COORDINATION_EMAIL_TO;
  const from = env.BOLT_CUSTOMER_MAIL_FROM;
  const key = env.BOLT_RESEND_API_KEY;
  if (env.BOLT_DEMO_R4_STAFF !== '1' || env.BOLT_DISPATCH_SIMULATION !== '1' ||
      !to || !/^[^\s<>,;@]+@[^\s<>,;@]+\.[^\s<>,;@]+$/.test(to) ||
      !from || /[\r\n]/.test(from) || !key) return unavailable();

  const quota = providerQuota('MAIL', env);
  return new DemoCoordinationEmail(async (code, purpose) => {
    const slot = quota.take(['personal:coordinacion']);
    if ('retryAfter' in slot) limited('Alcanzaste el límite de envíos de la demo. Intenta más tarde.');
    try {
      const action = purpose === 'login' ? 'entrar a Coordinación' : 'confirmar un cambio en Coordinación';
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json',
          'Idempotency-Key': 'bolt-demo-coordinacion/' + randomUUID() },
        body: JSON.stringify({
          from, to: [to], subject: 'BOLT Admin demo · Código de verificación',
          text: `Tu código para ${action} en la demo de BOLT Admin es:\n\n${code}\n\nVence en cinco minutos y solo se puede usar una vez. Si no solicitaste este código, ignora este correo.`,
        }),
      });
      if (!response.ok) { await response.body?.cancel(); return unavailable(); }
      const receipt = await response.json();
      if (typeof receipt?.id !== 'string' || !receipt.id) return unavailable();
    } finally {
      slot.release();
    }
  });
}
