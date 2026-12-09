import { validateScheduledBooking, type DeliveryQuote } from './deliveryService';
import type { ScheduledDeliveryWindow } from '../types';

export function turboDeliveryMinutes(quote?: DeliveryQuote | null): number | null {
  if (!quote || (!quote.availableModes.turbo && !quote.availableModes.turboDividido)) return null;
  const minutes = quote.estimatedMinutes;
  return typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0 ? Math.ceil(minutes) : null;
}

export function nextScheduledSlot(quote?: DeliveryQuote | null) {
  if (!quote?.availableModes.scheduled) return undefined;
  // The server sends the windows in delivery order. Recheck the cutoff if the page stayed open.
  return quote.scheduledSlots.find(slot => slot.availableCapacity > 0 && !slot.cutoffPassed && validateScheduledBooking(slot).valid);
}

export function formatDeliveryWindow(window: ScheduledDeliveryWindow): string {
  const day = window.dateLabel?.split(',')[0].trim();
  const hours = window.displayWindowShort || window.displayWindow || `${window.startTime}–${window.endTime}`;
  return day ? `${day}, ${hours}` : hours;
}

export function describeAddressEstimate(quote: DeliveryQuote): string | null {
  const minutes = turboDeliveryMinutes(quote);
  if (quote.effectiveMode !== 'PROGRAMADO' && minutes !== null) return `Turbo · Aprox. ${minutes} min`;
  const slot = nextScheduledSlot(quote);
  return slot ? `Envío programado · ${formatDeliveryWindow(slot)}` : null;
}
