import { backendFetch } from './backendRequest';
import { firstPartySessions } from './browserSessionPolicy';
import type { Order } from '../types';

const legacyKey = 'bolt_guest_order_access_v1';
let memory: Record<string, string> = {};

export function legacyGuestTokens(): Record<string, string> {
  try {
    const stored = JSON.parse(localStorage.getItem(legacyKey) || '{}');
    return Object.fromEntries(Object.entries({ ...memory, ...stored }).filter(([id, token]) =>
      /^[a-zA-Z0-9_-]+$/.test(id) && typeof token === 'string' && token.length > 0)) as Record<string, string>;
  } catch { return { ...memory }; }
}

export function saveLegacyOrderAccess(id: string, token?: string) {
  if (firstPartySessions() || !token) return;
  const tokens = { ...legacyGuestTokens(), [id]: token };
  memory[id] = token;
  try {
    localStorage.setItem(legacyKey, JSON.stringify(tokens));
    if (JSON.parse(localStorage.getItem(legacyKey) || '{}')[id] === token) delete memory[id];
  } catch { /* Keep this order available in this tab when storage cannot persist it. */ }
}

async function establishSession() {
  const result = await backendFetch('/api/v1/checkout/attempt', { method: 'POST', cache: 'no-store' });
  if (!result.ok) throw Error('No pudimos preparar tu sesión de compra. Vuelve a intentarlo.');
  const check = await backendFetch('/api/v1/guest/session', { cache: 'no-store' });
  if (!check.ok || (await check.json()).ready !== true) {
    throw Error('Activa las cookies de BOLT y vuelve a intentarlo. Tu carrito sigue disponible.');
  }
}

let preparing: Promise<void> | undefined;
export function ensureGuestSession() {
  if (!preparing) {
    const operation = typeof navigator !== 'undefined' && navigator.locks
      ? navigator.locks.request('bolt-guest-session', establishSession) : establishSession();
    preparing = operation.finally(() => { preparing = undefined; });
  }
  return preparing;
}

async function history(): Promise<Order[]> {
  const result = await backendFetch('/api/v1/guest/orders', { cache: 'no-store' });
  if (!result.ok) throw Error('No se pudieron consultar las compras de este dispositivo.');
  const orders = await result.json();
  if (!Array.isArray(orders)) throw Error('No pudimos comprobar el historial de compras.');
  return orders;
}

const retryAfter = new Map<string, number>();
const exchanges = new Map<string, Promise<void>>();
export function exchangeLegacyOrder(id: string) {
  if ((retryAfter.get(id) ?? 0) > Date.now()) return Promise.resolve();
  const pending = exchanges.get(id);
  if (pending) return pending;
  const token = legacyGuestTokens()[id];
  if (!token) return Promise.resolve();
  const run = async () => {
    await ensureGuestSession();
    const result = await backendFetch('/api/v1/guest/orders/' + encodeURIComponent(id) + '/exchange', {
      method: 'POST', headers: { 'X-Order-Token': token }, cache: 'no-store',
    });
    if (!result.ok && [401, 403, 404, 410, 429].includes(result.status)) retryAfter.set(id, Date.now() + 60000);
    if (!result.ok || (await result.json()).orderId !== id || !(await history()).some(order => order.id === id)) {
      throw Error('Para consultar esta compra, solicita la recuperación del seguimiento privado.');
    }
    // Re-read after the network request so another order's entry is preserved.
    const tokens = legacyGuestTokens();
    if (tokens[id] !== token) return;
    delete tokens[id];
    delete memory[id];
    try {
      if (Object.keys(tokens).length) localStorage.setItem(legacyKey, JSON.stringify(tokens));
      else localStorage.removeItem(legacyKey);
    } catch {}
  };
  const job = run().finally(() => exchanges.delete(id));
  exchanges.set(id, job);
  return job;
}

export async function firstPartyGuestOrders() {
  for (const id of Object.keys(legacyGuestTokens())) {
    // A purchase requiring assistance must not hide the other authorized purchases.
    await exchangeLegacyOrder(id).catch(() => {});
  }
  return history();
}
