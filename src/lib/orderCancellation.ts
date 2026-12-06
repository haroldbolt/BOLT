import type { Order } from '../types';
import type { DispatchRun } from '../types/dispatch';

type Delivery = Pick<Order, 'fulfillmentStatus' | 'automaticPreparation' | 'timestamps' | 'driver'>;

export function customerMayCancelDelivery(delivery: Delivery) {
  if (delivery.fulfillmentStatus === 'PENDIENTE_CONFIRMACION' || delivery.fulfillmentStatus === 'CONFIRMADO') return true;
  return delivery.fulfillmentStatus === 'EN_ALISTAMIENTO' && delivery.automaticPreparation === true &&
    !delivery.timestamps.prepCompletedAt && !delivery.timestamps.assignedAt && !delivery.timestamps.pickedUpAt && !delivery.driver;
}

export function dispatchBlocksCancellation(run: DispatchRun) {
  return ['ASSIGNED', 'PICKED_UP', 'INCIDENT', 'OFFER_PENDING'].includes(run.status) ||
    !!(run.external && !['CANCELLED', 'REJECTED'].includes(run.external.status)) ||
    (!!run.pickedUpAt && run.status !== 'CANCELLED' && run.status !== 'DELIVERED');
}
