// Notify only the workspace that made the request. Callers keep their edits and
// may submit them explicitly after verifying; the original write is never retried here.
const listeners = new Map<string, () => void>();

export function onAdminRecentVerification(token: string, showPrompt: () => void) {
  listeners.set(token, showPrompt);
  return () => { if (listeners.get(token) === showPrompt) listeners.delete(token); };
}

export async function checkAdminRecentVerification(response: Response, init?: RequestInit) {
  if (listeners.size === 0 || response.status !== 403) return;
  const bearer = new Headers(init?.headers).get('Authorization');
  if (!bearer?.startsWith('Bearer ')) return;
  const token = bearer.slice(7);
  if (!listeners.has(token)) return;
  const body = await response.clone().json().catch(() => null);
  if (body?.code === 'MFA_RECENT_REQUIRED') listeners.get(token)?.();
}
