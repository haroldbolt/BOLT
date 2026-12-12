// The gateway and the HTTPS host guard share the same route boundaries.
// Business authorization (identity, store and ownership) still belongs to the handler.
const under = (path, base) => path === base || path.startsWith(base + '/');
const v1 = '/api/v1/';
export const rappiCargoWebhookPath = v1 + 'webhooks/rappi-cargo';
export const customerApi = path => under(path, '/api/customer') || under(path, '/api/customer-auth');
export const orderApi = path => under(path, v1 + 'orders');

export function privateActorRoute(path, actor) {
  if (actor === 'driver') return under(path, v1 + 'driver');
  if (actor === 'staff') {
    return ['auth', 'admin', 'operations', 'bolt-admin', 'shopify', 'inventory', 'integrations'].some(route => under(path, v1 + route))
      || /^\/api\/v1\/stores\/[^/]+\/verify-entrance\/?$/.test(path);
  }
  return false;
}

export function guestCookieRoute(path) {
  return orderApi(path) || path === v1 + 'checkout/attempt' || under(path, v1 + 'guest') ||
    under(path, v1 + 'tracking-recovery') || path === v1 + 'simulation/customer-checkout' ||
    /^\/api\/customer\/orders\/[^/]+\/link\/?$/.test(path);
}

export function panelAllowsApi(panel, path, staffOrder = false) {
  if ([v1+'health',v1+'session-policy',v1+'stores'].includes(path)) return true;
  if (panel === 'staff') return privateActorRoute(path, panel) || (staffOrder && orderApi(path)) || under(path, v1+'catalog');
  if (panel === 'driver') return privateActorRoute(path, panel);
  return path === v1 + 'kennedy-checkout' || path === rappiCargoWebhookPath || customerApi(path) || (!staffOrder && guestCookieRoute(path)) ||
    ['catalog', 'delivery', 'geocode', 'simulation'].some(group => under(path, v1 + group));
}

export function scopedSessionCookieName(actor, env) {
  const scope = env.BOLT_SESSION_ENV ?? (env.BOLT_DISPATCH_SIMULATION === '1' ? 'demo' :
    env.NODE_ENV === 'production' ? 'production' : 'local');
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(scope)) throw Error('BOLT_SESSION_ENV requiere un nombre de entorno válido.');
  return '__Host-bolt_' + actor + '_' + scope;
}
