import type { FulfillmentStatus, Order } from '../../types';

export const fulfillmentLabels: Record<FulfillmentStatus, string> = {
  PENDIENTE_CONFIRMACION: 'Pendiente de confirmar', CONFIRMADO: 'Confirmado', EN_ALISTAMIENTO: 'En preparación',
  LISTO_PARA_DESPACHO: 'Preparado para recoger', REPARTIDOR_ASIGNADO: 'Repartidor asignado', EN_CAMINO: 'En camino',
  ENTREGADO: 'Entregado', CON_INCIDENCIA: 'Con incidencia', CANCELADO: 'Cancelado',
};

// Cargo can still be reviewing the delivery after the physical trip has ended.
export const deliveryLabels = { ...fulfillmentLabels, PENDIENTE_REVISION: 'Pendiente de revisión' };
export const cargoReviewMessage = 'Estamos verificando el cierre de la entrega con Rappi Cargo.';

export function visibleDeliveryStatus(order: Pick<Order, 'fulfillmentStatus' | 'cargoStatus'>) {
  return order.cargoStatus ?? order.fulfillmentStatus;
}

export function isDeliveryClosed(order: Pick<Order, 'fulfillmentStatus' | 'cargoStatus'>) {
  const status = visibleDeliveryStatus(order);
  return status === 'ENTREGADO' || status === 'CANCELADO';
}
