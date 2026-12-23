// A history entry can remember the same non-secret id used by /pedido/:id.
// Only the current session's active orders can authorize a selection here.
export function selectedTrackingOrder(state: unknown): string | undefined {
  const id = (state as { trackingOrderId?: unknown } | null)?.trackingOrderId;
  return typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id) ? id : undefined;
}

export function resolveTrackingOrder(active: readonly { id: string }[], selectedId?: string) {
  if (selectedId) return active.find(order => order.id === selectedId)?.id;
  return active.length === 1 ? active[0].id : undefined;
}

export function rememberTrackingOrder(history: Pick<History, 'state' | 'replaceState'>, id: string) {
  if (selectedTrackingOrder(history.state) === id) return;
  try {
    history.replaceState({ ...history.state, trackingOrderId: id }, '');
  } catch { /* In private browsing the selection still lives in this tab's React state. */ }
}

// WebKit may restore a frozen tab with pageshow instead of focus. Coalesce
// those events so an iPhone wake-up only fetches one authorized list.
export function onOrdersResume(reload: () => void, page = window) {
  let timer: number | undefined;
  const resume = () => {
    page.clearTimeout(timer);
    if (page.document.visibilityState === 'hidden' || page.navigator.onLine === false) return;
    timer = page.setTimeout(reload, 100);
  };
  const restored = (event: PageTransitionEvent) => { if (event.persisted) resume(); };
  page.addEventListener('focus', resume);
  page.addEventListener('pageshow', restored);
  page.addEventListener('online', resume);
  page.document.addEventListener('visibilitychange', resume);
  return () => {
    page.clearTimeout(timer);
    page.removeEventListener('focus', resume);
    page.removeEventListener('pageshow', restored);
    page.removeEventListener('online', resume);
    page.document.removeEventListener('visibilitychange', resume);
  };
}
