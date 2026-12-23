import type { DispatchRun } from '../types/dispatch';
import type { CargoLocationView } from './cargoLocation';

export const deliveryPushTitles = {
  THREE_MINUTES: 'Estamos a unos 3 minutos',
  ONE_MINUTE: 'Estamos a 1 minuto aproximadamente',
  ARRIVED: 'Ya llegamos',
  DELIVERED: 'Pedido entregado',
} as const;

export type DeliveryPushStage = keyof typeof deliveryPushTitles;
export const deliveryPushRank: Record<DeliveryPushStage, number> = {
  THREE_MINUTES: 1, ONE_MINUTE: 2, ARRIVED: 3, DELIVERED: 4,
};

export function cargoApproach(location: CargoLocationView | undefined, now: number, maxAgeMs: number) {
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0 || location?.status !== 'LIVE' || location.measuredAt === null ||
      !Number.isFinite(location.measuredAt) || location.measuredAt > now ||
      now - location.measuredAt > Math.min(45_000, maxAgeMs)) return;
  const eta = location.etaMinutes;
  if (typeof eta !== 'number' || !Number.isFinite(eta) || eta <= 0 || eta > 3) return;
  return { stage: eta <= 1 ? 'ONE_MINUTE' as const : 'THREE_MINUTES' as const, at: location.measuredAt };
}

export function cargoNotificationTimes(run?: DispatchRun) {
  const booking = run?.external;
  if (!booking || booking.providerId !== 'rappi-cargo' || booking.simulation || booking.cancellationPending ||
      booking.status === 'CANCELLED' || booking.status === 'REJECTED') return;
  if (booking.providerStage === 'DELIVERED') return { deliveredAt: booking.cargoDeliveredAt ?? booking.updatedAt };
  if (booking.providerStage === 'PICKED_UP' && booking.cargoArrivalReportedAt !== undefined) {
    return { arrivedAt: booking.cargoArrivalReportedAt };
  }
}
