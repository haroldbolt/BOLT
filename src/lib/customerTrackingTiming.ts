import type { CustomerTrackingTiming } from '../types/customerTracking';
import type { Order } from '../types';

export const TURBO_PICKUP_MINUTES = 35;

function readDate(value: string | null | undefined) {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
}

type BookedDelivery = Pick<Order, 'scheduledWindow' | 'transportConfirmation' | 'originalPromiseWindow'>;

export function bookedDeliveryWindow(order: BookedDelivery, bookedAt: number) {
  const slot = order.scheduledWindow;
  if (!slot?.slotId || !/^\d{4}-\d{2}-\d{2}$/.test(slot.date) ||
    !/^\d{2}:\d{2}$/.test(slot.startTime) || !/^\d{2}:\d{2}$/.test(slot.endTime)) return null;
  const opensAt = readDate(`${slot.date}T${slot.startTime}:00-05:00`);
  const closesAt = readDate(`${slot.date}T${slot.endTime}:00-05:00`);
  if (opensAt === null || closesAt === null || closesAt <= opensAt || closesAt <= bookedAt) return null;
  // Reject impossible Bogotá dates that Date.parse would roll into the next month.
  if (new Date(opensAt - 5 * 60 * 60_000).toISOString().slice(0, 10) !== slot.date) return null;
  if (!order.transportConfirmation && readDate(order.originalPromiseWindow?.end) !== closesAt) return null;
  return { opensAt, closesAt };
}

export function scheduledPreparationAt(order: BookedDelivery & Pick<Order, 'deliveryMode' | 'timestamps' | 'createdAt' | 'estimatedDeliveryMinutes'>) {
  if (order.deliveryMode !== 'PROGRAMADO') return null;
  const bookedAt = readDate(order.timestamps?.confirmedAt) ?? readDate(order.createdAt);
  if (bookedAt === null) return null;
  const window = bookedDeliveryWindow(order, bookedAt);
  if (!window) return null;
  // Use the same estimated lead time as the scheduled dispatch search.
  const minutes = order.estimatedDeliveryMinutes;
  const lead = Number.isFinite(minutes) ? Math.max(0, minutes) * 60_000 : 0;
  return Math.max(bookedAt, window.opensAt - lead);
}

export function readDeliveryClock(
  timing: Pick<CustomerTrackingTiming, 'startedAt' | 'dueAt' | 'source'> | undefined,
  now: number,
  terminalAt?: string | null,
) {
  const start = readDate(timing?.startedAt);
  const end = terminalAt === undefined ? now : readDate(terminalAt);
  const elapsedSeconds = start === null || end === null || !Number.isFinite(end) || end < start
    ? null : Math.floor((end - start) / 1000);
  const due = timing?.source === 'PHYSICAL_PICKUP' || timing?.source === 'BOOKED_WINDOW' || timing?.source === 'SIMULATION'
    ? readDate(timing.dueAt) : null;
  const remainingSeconds = terminalAt !== undefined || start === null || due === null || !Number.isFinite(now) || now < start || due < start
    ? null : Math.max(0, Math.ceil((due - now) / 1000));
  return { elapsedSeconds, remainingSeconds, overdue: remainingSeconds === 0 && due !== null && now >= due };
}

export function formatDeliveryClock(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainder = seconds % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}
