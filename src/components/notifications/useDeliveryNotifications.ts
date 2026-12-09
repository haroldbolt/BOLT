import { useEffect } from 'react';
import { api } from '../../lib/api';
import { pushService } from '../../lib/notifications';
import type { Order } from '../../types';

export function useDeliveryNotifications(orders: Order[], customerScope: string | null, trackingOrderId: string | null, active: boolean) {
  const orderIds = JSON.stringify(active ? orders.filter(order =>
    order.fulfillmentStatus !== 'ENTREGADO' && order.fulfillmentStatus !== 'CANCELADO' &&
    (order.id !== trackingOrderId || order.isSplitOrder),
  ).map(order => order.id) : []);

  useEffect(() => {
    const pending = new Set<string>(JSON.parse(orderIds));
    if (!pending.size) return;
    const finishedShipments = new Set<string>();
    let request: AbortController | undefined;

    async function refreshOrder(orderId: string, signal: AbortSignal) {
      const tracking = await api.getTracking(orderId, undefined, true, undefined, signal);
      if (signal.aborted) return;
      pushService.notifyTracking(tracking, customerScope);
      const children = await Promise.allSettled((tracking.childShipments ?? []).map(async ({ shipmentId }) => {
        const key = JSON.stringify([orderId, shipmentId]);
        if (finishedShipments.has(key)) return;
        const shipment = await api.getTracking(orderId, shipmentId, true, undefined, signal);
        if (signal.aborted) return;
        pushService.notifyTracking(shipment, customerScope);
        if (shipment.status === 'ENTREGADO' || shipment.status === 'CANCELADO') finishedShipments.add(key);
      }));
      if (!signal.aborted && (tracking.status === 'ENTREGADO' || tracking.status === 'CANCELADO') &&
        children.every(child => child.status === 'fulfilled')) {
        pending.delete(orderId);
      }
    }

    async function poll() {
      if (request || !pending.size || document.visibilityState === 'hidden' || navigator.onLine === false) return;
      const controller = new AbortController();
      request = controller;
      const deadline = window.setTimeout(() => controller.abort(), 8000);
      try {
        await Promise.allSettled([...pending].map(orderId => refreshOrder(orderId, controller.signal)));
      } finally {
        window.clearTimeout(deadline);
        request = undefined;
      }
    }

    void poll();
    const timer = window.setInterval(poll, 10_000);
    window.addEventListener('online', poll);
    document.addEventListener('visibilitychange', poll);
    return () => {
      request?.abort();
      window.clearInterval(timer);
      window.removeEventListener('online', poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [customerScope, orderIds]);
}
