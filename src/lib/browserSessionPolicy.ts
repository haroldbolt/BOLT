const policyPath = '/api/v1/session-policy';
const policyError = 'No pudimos comprobar la sesión segura de BOLT. Revisa tu conexión y vuelve a intentarlo.';

export async function discoverSessions(pin: string | undefined, split: boolean, read: typeof fetch = fetch) {
  if (pin === '0' && split) return false;
  const response = await read(policyPath, {
    mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000),
  });
  if (response.status === 404 && !split && pin !== '1') return false;
  if (!response.ok) throw Error(policyError);
  const policy = await response.json();
  if (typeof policy?.firstPartySessions !== 'boolean' || (!policy.firstPartySessions && pin === '1')) throw Error(policyError);
  return policy.firstPartySessions as boolean;
}

let firstParty = false;
export const firstPartySessions = () => firstParty;

function removeLegacySessions() {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = window[name];
      for (const key of ['bolt_admin_next_token', 'bolt_admin_token', 'bolt_driver_session_v1']) storage.removeItem(key);
      if (name !== 'sessionStorage') continue;
      const attempt = JSON.parse(storage.getItem('bolt_checkout_request') || 'null');
      if (attempt?.proof) {
        delete attempt.proof;
        storage.setItem('bolt_checkout_request', JSON.stringify(attempt));
      }
    } catch { /* The browser can disable Web Storage independently of cookies. */ }
  }
}

export async function initializeSessions() {
  const configured = import.meta.env?.VITE_BOLT_API_ORIGIN;
  const split = !!configured && new URL(configured).origin !== window.location.origin;
  firstParty = await discoverSessions(import.meta.env?.VITE_BOLT_FIRST_PARTY_SESSIONS, split);
  if (firstParty) removeLegacySessions();
}

export function firstPartyOptions(path: string, options: RequestInit = {}): RequestInit {
  const headers = new Headers(options.headers);
  headers.delete('Authorization');
  headers.delete('X-Bolt-Checkout-Proof');
  if (!/^\/api\/v1\/guest\/orders\/[^/]+\/exchange$/.test(path)) headers.delete('X-Order-Token');
  if (!['GET', 'HEAD', 'OPTIONS'].includes((options.method ?? 'GET').toUpperCase())) headers.set('X-Bolt-CSRF', '1');
  return { ...options, mode: 'same-origin', credentials: 'same-origin', redirect: 'error', headers };
}
