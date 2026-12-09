import { Clock3 } from 'lucide-react';
import { formatDeliveryClock, readDeliveryClock } from '../../lib/customerTrackingTiming';
import { formatDateBogota } from '../../lib/formatters';
import type { DeliveryMode, FulfillmentStatus, ScheduledDeliveryWindow } from '../../types';
import type { CustomerTrackingTiming } from '../../types/customerTracking';

type Props = {
  mode?: DeliveryMode;
  status: FulfillmentStatus;
  timing?: CustomerTrackingTiming;
  scheduledWindow?: ScheduledDeliveryWindow;
  now: number;
};

export function OrderDeliveryTime({ mode, status, timing, scheduledWindow, now }: Props) {
  const done = status === 'ENTREGADO';
  const terminal = done || status === 'CANCELADO';
  const active = !terminal && status !== 'CON_INCIDENCIA';

  if (mode === 'PROGRAMADO') {
    if (terminal) return null;
    if (timing?.source === 'BOOKED_WINDOW' && scheduledWindow) {
      const scheduledDate = `${scheduledWindow.date}T12:00:00-05:00`;
      const dateLabel = Number.isFinite(Date.parse(scheduledDate)) ? formatDateBogota(scheduledDate) : scheduledWindow.dateLabel;
      return <div className="mt-4 rounded-2xl bg-blue-50 px-4 py-3 text-sm text-blue-950">
        <p className="font-bold">Entrega programada</p>
        <p>{dateLabel} · {scheduledWindow.displayWindowShort || scheduledWindow.displayWindow}</p>
      </div>;
    }
    return active ? <p className="mt-3 text-sm text-slate-700">Franja de entrega por confirmar.</p> : null;
  }

  const isTurbo = mode === 'TURBO' || mode === 'TURBO_DIVIDIDO';
  if (!isTurbo) return null;
  if (['CONFIRMADO', 'EN_ALISTAMIENTO', 'LISTO_PARA_DESPACHO', 'REPARTIDOR_ASIGNADO'].includes(status)) {
    return <p className="mt-3 text-sm text-slate-700">Hora estimada de llegada por confirmar.</p>;
  }
  const pickedUpAt = timing?.stages.pickedUpAt;
  const confirmedPickup = pickedUpAt && pickedUpAt === timing?.startedAt &&
    (timing.source === 'PHYSICAL_PICKUP' || timing.source === 'SIMULATION');
  const clock = readDeliveryClock(confirmedPickup ? timing : undefined, now,
    terminal ? (done ? timing?.stages.deliveredAt : timing?.stages.cancelledAt) ?? null : undefined);

  return <>
    {active && (clock.remainingSeconds !== null && !clock.overdue ? (
      <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl bg-red-700 px-4 py-3 text-white">
        <div><p className="font-black">{timing?.source === 'SIMULATION' ? 'Tiempo del recorrido simulado' : 'Tiempo Turbo'}</p><p className="text-xs">Tiempo restante</p></div>
        <time className="text-3xl font-black tabular-nums" aria-label="Tiempo estimado restante" dateTime={`PT${clock.remainingSeconds}S`}>{formatDeliveryClock(clock.remainingSeconds)}</time>
      </div>
    ) : (
      <p className="mt-3 text-sm text-slate-700">{clock.overdue ? 'El tiempo estimado ya pasó. Aquí puedes seguir el estado de la entrega.' : 'Hora de llegada por confirmar.'}</p>
    ))}
    {clock.elapsedSeconds !== null && <p className="mt-2 flex items-center gap-1.5 text-sm text-slate-600">
      <Clock3 className="size-4 shrink-0" aria-hidden="true" />
      <span>{terminal ? 'Duración del trayecto' : 'Tiempo transcurrido'} · <span className="font-bold tabular-nums text-slate-900">{formatDeliveryClock(clock.elapsedSeconds)}</span></span>
    </p>}
  </>;
}
