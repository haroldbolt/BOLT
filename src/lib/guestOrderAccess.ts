import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Order } from '../types';
import type { OrdersRepository } from './ordersRepository';
import { DispatchError } from './dispatchError';
import { sessionCookieName } from './firstPartySession';

const day = 86_400_000;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const validProof = (value?: string): value is string => !!value && /^[a-zA-Z0-9_-]{43}$/.test(value);
const denied = () => new DispatchError(403, 'ORDER_ACCESS_REQUIRED', 'Comprueba el acceso privado o solicita recuperación asistida.');
const required = () => new DispatchError(428, 'CHECKOUT_SESSION_REQUIRED', 'Prepara la sesión de compra en este navegador.');
export interface GuestSession { issuedAt: number; lastUsedAt: number; }
export interface GuestGrant {
  version: 1; verifier: string; orderId: string; scope: 'order' | 'closed-read';
  source: 'checkout' | 'exchange' | 'recovery'; issuedAt: number; expiresAt: number; revokedAt?: number;
}
export interface GuestOrderState {
  version: 1; activatedAt: number; exchangeUntil: number; accountLinksImported?: boolean;
  sessions: Record<string, GuestSession>;
  grants: Record<string, GuestGrant[]>;
  consumed: Record<string, { verifier: string; at: number; tokenHash: string }>;
}

function closedAt(order: Order): number | undefined {
  if (!['ENTREGADO', 'CANCELADO', 'DEVUELTO'].includes(order.fulfillmentStatus)) return undefined;
  const stamp = order.fulfillmentStatus === 'ENTREGADO' ? order.timestamps?.deliveredAt : order.timestamps?.cancelledAt;
  const event = order.statusHistory?.filter(e => !e.shipmentId && e.newStatus === order.fulfillmentStatus).at(-1);
  // An undated terminal order requires current assisted verification.
  const at = Date.parse(stamp || event?.timestamp || '');
  return Number.isFinite(at) ? at : 0;
}
function exchangeDeadline(raw?: string) {
  if (!raw) return 0;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(raw) || !Number.isFinite(Date.parse(raw))) {
    throw Error('BOLT_GUEST_LEGACY_EXCHANGE_UNTIL requiere una fecha ISO absoluta con zona horaria.');
  }
  return Date.parse(raw);
}

export class GuestOrderAccess {
  private readonly scope: string;
  constructor(private readonly repo: OrdersRepository, private readonly now = Date.now, env = process.env) {
    this.scope = sessionCookieName('guest', env);
  }
  private sessionKey(token: string) { return digest(this.scope + ':' + token); }
  private get state() { return this.repo.dispatchState.guestAccess; }
  get enabled() { return !!this.state; }

  activate(enabled: boolean, until = process.env.BOLT_GUEST_LEGACY_EXCHANGE_UNTIL) {
    if (!enabled) {
      if (this.state) throw Error('Este almacén de permisos v3 requiere BOLT_FIRST_PARTY_SESSIONS=1.');
      return;
    }
    const deadline = exchangeDeadline(until);
    if (!this.state) {
      const at = this.now();
      this.repo.transaction(() => {
        this.repo.dispatchState.guestAccess = {
          version: 1, activatedAt: at, exchangeUntil: Math.min(deadline || Infinity, at + 30 * day),
          sessions: {}, grants: {}, consumed: {},
        };
      });
    } else if (deadline && deadline < this.state.exchangeUntil) {
      this.repo.transaction(() => { this.state!.exchangeUntil = deadline; });
    }
  }
  private live(id?: string) {
    const s = id && this.state?.sessions[id];
    return !!s && this.now() >= s.issuedAt && this.now() < Math.min(s.issuedAt + 7 * day, s.lastUsedAt + day);
  }
  sessionId(raw?: string, renew = false): string | undefined {
    if (!validProof(raw)) return;
    const id = this.sessionKey(raw);
    if (!this.live(id)) return;
    if (renew && this.state!.sessions[id].lastUsedAt !== this.now()) {
      this.repo.transaction(() => { this.state!.sessions[id].lastUsedAt = this.now(); });
    }
    return id;
  }
  prepare(raw?: string) {
    const existing = this.sessionId(raw, true);
    if (existing) return { token: raw!, maxAge: this.state!.sessions[existing].issuedAt + 7 * day - this.now() };
    const token = randomBytes(32).toString('base64url');
    const at = this.now();
    this.repo.transaction(() => {
      const sessions = this.state!.sessions;
      for (const id of Object.keys(sessions)) if (!this.live(id)) delete sessions[id];
      sessions[this.sessionKey(token)] = { issuedAt: at, lastUsedAt: at };
    });
    return { token, maxAge: 7 * day };
  }
  private activeGrant(order: Order, verifier?: string) {
    if (!this.live(verifier) || order.customerAccountId) return;
    const at = this.now(), closed = closedAt(order);
    return this.state?.grants[order.id]?.find(g =>
      g.version === 1 && g.orderId === order.id && ['order','closed-read'].includes(g.scope) &&
      g.verifier === verifier && g.revokedAt === undefined && at >= g.issuedAt && at < g.expiresAt &&
      (closed === undefined || g.scope === 'closed-read' || at < closed + 2 * day));
  }
  allows(id: string, verifier?: string, write = false) {
    const order = this.repo.getOrderById(id);
    const grant = order && this.activeGrant(order, verifier);
    return !!grant && (!write || (grant.scope === 'order' && closedAt(order!) === undefined));
  }
  list(verifier?: string) {
    if (!this.live(verifier)) return [];
    return this.repo.getAllOrders().filter(o => !!this.activeGrant(o, verifier));
  }
  // Called inside the purchase, exchange or recovery transaction.
  grant(order: Order, verifier: string | undefined, source: GuestGrant['source'], verifiedAt = this.now()) {
    if (!this.live(verifier)) throw required();
    if (order.customerAccountId) throw denied();
    const closed = closedAt(order);
    const restored = source === 'recovery' && closed !== undefined && verifiedAt >= closed;
    const expiresAt = Math.min(verifiedAt + 30 * day, closed === undefined ? Infinity : (restored ? verifiedAt : closed) + 2 * day);
    if (expiresAt <= this.now()) throw denied();
    const grants = this.state!.grants[order.id] ||= [];
    grants.push({version: 1, verifier: verifier!, orderId: order.id, scope: closed !== undefined ? 'closed-read' : 'order', source, issuedAt: verifiedAt, expiresAt});
  }
  exchange(id: string, token: string | undefined, verifier: string | undefined, until = process.env.BOLT_GUEST_LEGACY_EXCHANGE_UNTIL) {
    if (!this.live(verifier)) throw required();
    if (!validProof(token) || !until || this.now() >= Math.min(exchangeDeadline(until), this.state!.exchangeUntil)) throw denied();
    return this.repo.transaction(() => {
      const order = this.repo.getOrderById(id);
      if (!order || order.customerAccountId) throw denied();
      const used = this.state!.consumed[order.id], tokenHash = digest(token);
      if (used) {
        if (used.verifier !== verifier || used.tokenHash !== tokenHash || !this.activeGrant(order, verifier)) throw denied();
        return { orderId: order.id };
      }
      const expected = this.repo.dispatchState.guestHashes[order.id];
      if (!expected || !/^[a-f\d]{64}$/.test(expected) || !timingSafeEqual(Buffer.from(expected), Buffer.from(tokenHash))) throw denied();
      this.grant(order, verifier, 'exchange');
      this.state!.consumed[order.id] = { verifier: verifier!, at: this.now(), tokenHash };
      delete this.repo.dispatchState.guestHashes[order.id];
      return { orderId: order.id };
    });
  }
  recover(order: Order, verifier: string, verifiedAt: number) {
    // A successful verification replaces access from a lost device.
    for (const grant of this.state!.grants[order.id] || []) grant.revokedAt ??= this.now();
    delete this.repo.dispatchState.guestHashes[order.id];
    this.grant(order, verifier, 'recovery', verifiedAt);
  }
  get needsHistoricalLinks() { return !!this.state && !this.state.accountLinksImported; }
  importHistoricalLinks(links: {order_id:string; user_id:string}[]) {
    if (!this.needsHistoricalLinks) return;
    this.repo.transaction(() => {
      const orders = new Map(this.repo.getAllOrders().map(order => [order.id, order]));
      for (const {order_id, user_id} of links) {
        const order = orders.get(order_id);
        if (!order) continue;
        if (order.customerAccountId && order.customerAccountId !== user_id) throw Error('La titularidad histórica necesita revisión antes del canje.');
        this.publishOwner(order, user_id);
      }
      this.state!.accountLinksImported = true;
    });
  }
  private publishOwner(order: Order, userId: string) {
    order.customerAccountId = userId;
    for (const grant of this.state!.grants[order.id] || []) grant.revokedAt ??= this.now();
    delete this.repo.dispatchState.guestHashes[order.id];
  }
  // Fulfillment is also the durable owner of account checkouts. Publish ownership
  // and guest revocation in that same store, while the SQL link uniqueness lock is held.
  link(id: string, userId: string, verifier?: string) {
    this.repo.transaction(() => {
      const order = this.repo.getOrderById(id);
      if (!order) throw denied();
      if (order.customerAccountId === userId) return;
      if (!this.activeGrant(order, verifier)) throw denied();
      this.publishOwner(order, userId);
    });
  }
}
