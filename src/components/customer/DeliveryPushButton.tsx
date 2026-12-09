import { useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { api } from '../../lib/api';

function applicationServerKey(value: string) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return Uint8Array.from(window.atob(base64), char => char.charCodeAt(0));
}

export function DeliveryPushButton({ orderId }: { orderId: string }) {
  const receipt = 'bolt_delivery_push_v1:' + orderId;
  const [publicKey, setPublicKey] = useState<string>();
  const [registration, setRegistration] = useState<ServiceWorkerRegistration>();
  const [deviceSubscription, setDeviceSubscription] = useState<PushSubscription | null>(null);
  const [active, setActive] = useState(false);
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState('');
  const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent) || ('standalone' in navigator && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const supported = window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const needsInstallation = appleMobile && !standalone;

  useEffect(() => {
    const controller = new AbortController();
    void api.getDeliveryPushKey(orderId, controller.signal).then(async key => {
      if (!key || controller.signal.aborted) return;
      setPublicKey(key);
      if (!supported || needsInstallation) return;
      await navigator.serviceWorker.register('/delivery-push-worker.js');
      const ready = await navigator.serviceWorker.ready;
      let current = await ready.pushManager.getSubscription();
      const previousKey = current?.options.applicationServerKey;
      if (current && previousKey && new Uint8Array(previousKey).toString() !== applicationServerKey(key).toString()) {
        await current.unsubscribe();
        current = null;
      }
      if (controller.signal.aborted) return;
      setRegistration(ready);
      setDeviceSubscription(current);
      try { setActive(!!current && Notification.permission === 'granted' && localStorage.getItem(receipt) === '1'); }
      catch { /* A missing local receipt can be recreated. */ }
    }).catch(() => {
      if (!controller.signal.aborted) setNote('No se pudieron preparar los avisos en este dispositivo.');
    });
    return () => controller.abort();
  }, [orderId, supported, needsInstallation, receipt]);

  async function toggle() {
    if (!registration || !publicKey || working) return;
    setWorking(true);
    setNote('');
    try {
      if (!active && Notification.permission === 'denied') {
        setNote('Permite los avisos de Bolt Cliente en los ajustes de este dispositivo.');
        return;
      }
      let subscription = deviceSubscription;
      if (!active && !subscription) {
        // Safari requires the subscription request to start from the user's click.
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationServerKey(publicKey) });
        setDeviceSubscription(subscription);
      }
      if (subscription) {
        await api.updateDeliveryPush(orderId, active ? 'DELETE' : 'POST',
          active ? { endpoint: subscription.endpoint } : subscription.toJSON());
      }
      setActive(!active);
      try { active ? localStorage.removeItem(receipt) : localStorage.setItem(receipt, '1'); }
      catch { /* The server still has the subscription. */ }
      setNote(active ? 'Avisos desactivados para este pedido.' : 'Avisos activados para este pedido.');
    } catch {
      setNote(active ? 'No se pudieron desactivar los avisos. Intenta nuevamente.' : 'No se pudieron activar los avisos. Intenta nuevamente.');
    } finally { setWorking(false); }
  }

  if (!publicKey) return null;
  if (needsInstallation) return <p className="mt-3 text-sm text-slate-700">
    Para recibir avisos en tu iPhone, agrega Bolt Cliente a la pantalla de inicio y ábrelo desde su ícono.
  </p>;
  if (!supported) return null;
  return <div className="mt-3">
    <button type="button" disabled={working || !registration} onClick={() => void toggle()}
      className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-3 text-sm font-bold text-red-800 disabled:opacity-60">
      <Bell size={16} aria-hidden="true" />{active ? 'Desactivar avisos' : 'Activar avisos del pedido'}
    </button>
    {note && <p role="status" className="mt-1 text-sm text-slate-700">{note}</p>}
  </div>;
}
