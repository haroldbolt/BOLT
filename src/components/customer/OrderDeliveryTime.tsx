import { Clock3 } from 'lucide-react';
import { formatDeliveryClock, readDeliveryClock } from '../../lib/customerTrackingTiming';
import { formatDateBogota } from '../../lib/formatters';
import type { DeliveryMode, FulfillmentStatus, ScheduledDeliveryWindow } from '../../types';
import type { CargoDeliveryStatus, CustomerTrackingTiming } from '../../types/customerTracking';

type Props = {
  mode?: DeliveryMode;
  status: FulfillmentStatus | CargoDeliveryStatus;
  timing?: CustomerTrackingTiming;
  scheduledWindow?: ScheduledDeliveryWindow;
  now: number;
  compact?: boolean;
  standard?: boolean;
};

export function OrderDeliveryTime({ mode, status, timing, scheduledWindow, now, compact, standard }: Props) {
  if (status === 'PENDIENTE_REVISION') return null;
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

  // The journey already has a live ETA. A quotation countdown alongside it
  // would show two different arrival estimates for the same delivery.
  if (compact && standard && active && clock.elapsedSeconds !== null) {
    return <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-900">
      <span className="inline-flex items-center gap-1.5 font-bold"><Clock3 className="size-4" aria-hidden="true" /> Turbo</span>
      <span>Desde la recogida <time className="font-extrabold tabular-nums" dateTime={`PT${clock.elapsedSeconds}S`}>{formatDeliveryClock(clock.elapsedSeconds)}</time></span>
      {clock.remainingSeconds !== null && !clock.overdue && <span>Quedan <time className="font-bold tabular-nums" dateTime={`PT${clock.remainingSeconds}S`}>{formatDeliveryClock(clock.remainingSeconds)}</time></span>}
      {clock.overdue && <span>Pasó el tiempo estimado.</span>}
    </div>;
  }
  if (compact && !standard && active) {
    if (clock.elapsedSeconds === null) return null;
    return <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-700">
      <span className="inline-flex items-center gap-1.5 font-bold">
        <Clock3 className="size-4" aria-hidden="true" /> Turbo
      </span>
      <span>Desde la recogida <time className="font-extrabold tabular-nums" dateTime={`PT${clock.elapsedSeconds}S`}>{formatDeliveryClock(clock.elapsedSeconds)}</time></span>
    </div>;
  }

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
