// Notify only the workspace that made the request. Callers keep their edits and
// may submit them explicitly after verifying; the original write is never retried here.
// This identifier is only used to deliver UI events in this tab. It is never a credential.
export const cookieStaffWorkspace = 'cookie-staff-workspace';
const listeners = new Map<string, () => void>();

export function onAdminRecentVerification(token: string, showPrompt: () => void) {
  listeners.set(token, showPrompt);
  return () => { if (listeners.get(token) === showPrompt) listeners.delete(token); };
}

export async function checkAdminRecentVerification(response: Response, init?: RequestInit, cookieStaff = false) {
  if (listeners.size === 0 || response.status !== 403) return;
  const bearer = new Headers(init?.headers).get('Authorization');
  const token = cookieStaff ? cookieStaffWorkspace : bearer?.startsWith('Bearer ') ? bearer.slice(7) : undefined;
  if (!token) return;
  if (!listeners.has(token)) return;
  const body = await response.clone().json().catch(() => null);
  if (body?.code === 'MFA_RECENT_REQUIRED') listeners.get(token)?.();
}
