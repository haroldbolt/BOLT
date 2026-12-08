import type { FulfillmentStatus } from '../../types';

export const fulfillmentLabels: Record<FulfillmentStatus, string> = {
  PENDIENTE_CONFIRMACION: 'Pendiente de confirmar', CONFIRMADO: 'Confirmado', EN_ALISTAMIENTO: 'En preparación',
  LISTO_PARA_DESPACHO: 'Preparado para recoger', REPARTIDOR_ASIGNADO: 'Repartidor asignado', EN_CAMINO: 'En camino',
  ENTREGADO: 'Entregado', CON_INCIDENCIA: 'Con incidencia', CANCELADO: 'Cancelado',
};
