import { useEffect, useRef } from 'react';
import { backendFetch } from '../lib/backendRequest';
import { firstPartySessions } from '../lib/browserSessionPolicy';

export function useStaffActivity(authenticated: boolean, onExpired: () => void, actorId?: string) {
  const expired = useRef(onExpired);
  expired.current = onExpired;
  useEffect(() => {
    if (!authenticated || !firstPartySessions()) return;
    let lastTouch = 0;
    const controller = new AbortController();
    const touch = (event: Event) => {
      if (!event.isTrusted || document.visibilityState !== 'visible' || Date.now() - lastTouch < 60000) return;
      lastTouch = Date.now();
      void backendFetch('/api/v1/auth/activity', { method: 'POST', signal: controller.signal }).then(response => {
        if (response.status === 401 && !controller.signal.aborted) expired.current();
      }).catch(() => {});
    };
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      void backendFetch('/api/v1/bolt-admin/session', { cache: 'no-store', signal: controller.signal })
        .then(async response => {
          if (!response.ok) return;
          const actor = (await response.json()).actor;
          if ((!actor || (actorId && actor.id !== actorId)) && !controller.signal.aborted) expired.current();
        }).catch(() => {});
    };
    window.addEventListener('keydown', touch);
    window.addEventListener('pointerdown', touch);
    window.addEventListener('focus', check);
    const timer = window.setInterval(check, 60000);
    return () => {
      controller.abort(); window.clearInterval(timer);
      window.removeEventListener('focus', check);
      window.removeEventListener('keydown', touch);
      window.removeEventListener('pointerdown', touch);
    };
  }, [authenticated, actorId]);
}
