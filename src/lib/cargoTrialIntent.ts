// A local guard against accidentally submitting a sale after a reload or an
// expired invitation. Only the server's quote and HttpOnly cookie authorize a trial.
const marker = 'bolt-cargo-trial-intent';

type TrialIntent = 'kennedy' | 'solo-envio';

export function readCargoTrialIntent(): TrialIntent | undefined {
  const requested = new URLSearchParams(window.location.search).get('prueba');
  if (requested === 'kennedy' || requested === 'solo-envio') return requested;
  try {
    const saved = sessionStorage.getItem(marker);
    if (saved === '1' || saved === 'kennedy') return 'kennedy';
    if (saved === 'solo-envio') return saved;
  } catch { return; }
}

export function rememberCargoTrialIntent(intent: TrialIntent) {
  try { sessionStorage.setItem(marker, intent); }
  catch { return; } // Keep the redirect hint and current React state if storage is disabled.
  const url = new URL(window.location.href);
  if (url.searchParams.get('prueba') !== intent) return;
  url.searchParams.delete('prueba');
  window.history.replaceState(window.history.state, '', url);
}

export function clearCargoTrialIntent() {
  try { sessionStorage.removeItem(marker); }
  catch { /* The checkout can still release its in-memory guard. */ }
}

export async function exitCargoTrial() {
  const result = await fetch('/prueba-kennedy/salir', {
    method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store',
    headers: { 'X-Bolt-CSRF': '1' }, signal: AbortSignal.timeout(10_000),
  });
  if (!result.ok || !result.redirected || new URL(result.url).pathname !== '/') {
    throw Error('No se pudo cerrar la prueba.');
  }
  clearCargoTrialIntent();
  window.location.replace('/');
}
