import { useId, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, MapPin, Maximize2, Minimize2, RefreshCw, Search, UserRound } from 'lucide-react';
import type { CustomerTracking } from '../../types/customerTracking';
import type { CargoCourierVehicleType } from '../../types/dispatch';
import { formatTimeBogota } from '../../lib/formatters';
import { customerNavigationUrl } from '../../lib/backendRequest';
import { DeliveryMap, useCargoReading } from './CargoTrackingView';
import { OfficialCargoTracking } from './OfficialCargoTracking';

const vehicles: Record<CargoCourierVehicleType, string> = {
  motorbike: 'Motocicleta', bicycle: 'Bicicleta', car: 'Automóvil', cargo_van: 'Furgoneta', truck: 'Camión',
};

interface JourneyProps {
  tracking: CustomerTracking;
  number: string;
  title: string;
  offline: boolean;
  stale: boolean;
  embedded: boolean;
  onBack: () => void;
  onRefresh: () => void;
  deliveryTime: ReactNode;
  code?: ReactNode;
  shipments?: ReactNode;
  children: ReactNode;
}

// One view owned by BOLT. Only the verified booking for this shipment can
// supply the external link, courier identity and post-pickup GPS.
export function StandardCargoJourney({ tracking, number, title, offline, stale, embedded, onBack,
  onRefresh, deliveryTime, code, shipments, children }: JourneyProps) {
  const [expanded, setExpanded] = useState(false);
  const [mapOnly, setMapOnly] = useState(false);
  const detailsId = useId();
  const sheet = useRef<HTMLElement>(null);
  const { cargoPhase, cargoCourierFirstName, cargoCourierVehicleType, timing } = tracking;
  const unavailable = offline || stale;
  const inTransit = cargoPhase === 'PICKED_UP' && tracking.status === 'EN_CAMINO';
  const assigned = cargoPhase === 'ASSIGNED' || inTransit;
  const { fresh, eta, point, timestamp } = useCargoReading({
    status: tracking.status, serverTime: timing.serverTime, cargoLocation: inTransit ? tracking.cargoLocation : undefined,
    locationMaxAgeSeconds: tracking.locationMaxAgeSeconds, offline: unavailable,
  });
  const name = assigned ? cargoCourierFirstName || 'Repartidor asignado'
    : cargoPhase === 'SEARCHING' ? 'Buscando repartidor' : 'Seguimiento de tu entrega';
  const vehicle = assigned && cargoCourierVehicleType ? vehicles[cargoCourierVehicleType] : undefined;
  const arrival = typeof eta === 'number' && Number.isFinite(eta) && eta >= 0
    ? eta < 1 ? 'Llega en menos de un minuto' : `Llegada estimada en ${Math.ceil(eta)} min`
    : null;
  const Heading = embedded ? 'h2' : 'h1';
  const Container = embedded ? 'section' : 'main';
  const toolbarButton = 'grid size-11 shrink-0 place-items-center rounded-full text-slate-800 hover:bg-slate-100 focus-visible:outline-red-700';

  return <Container aria-label="Seguimiento del pedido" className={embedded
    ? 'flex min-h-[36rem] h-[80dvh] flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white text-slate-950'
    : 'flex h-dvh min-h-[32rem] flex-col bg-white text-slate-950'}>
    <header className="pl-safe pr-safe pt-safe flex shrink-0 items-center gap-1 border-b border-slate-200 pb-2">
      {!embedded && <button type="button" className={toolbarButton} onClick={onBack} aria-label="Volver a la tienda">
        <ArrowLeft size={21} aria-hidden="true" /></button>}
      <img src="/icons/bolt-180.png" alt="BOLT Pets" className="size-9 rounded-xl" />
      <div className="ml-1.5 min-w-0 flex-1">
        <p className="text-[11px] font-bold uppercase tracking-wider text-red-700">Mi pedido</p>
        <p className="break-all text-sm font-extrabold">{number}</p>
      </div>
      <button type="button" onClick={onRefresh} className={toolbarButton} aria-label="Actualizar seguimiento">
        <RefreshCw size={19} aria-hidden="true" />
      </button>
      {embedded && !tracking.isSplitOrder
        ? <a href={customerNavigationUrl('/pedido/' + encodeURIComponent(tracking.orderId))} className={toolbarButton} aria-label="Abrir pedido en pantalla completa">
          <Maximize2 size={19} aria-hidden="true" /></a>
        : <button type="button" onClick={() => { setMapOnly(!mapOnly); setExpanded(false); }}
          className={toolbarButton} aria-label={mapOnly ? 'Restaurar vista del pedido' : 'Ampliar mapa'} aria-pressed={mapOnly}>
          {mapOnly ? <Minimize2 size={19} aria-hidden="true" /> : <Maximize2 size={19} aria-hidden="true" />}
        </button>}
    </header>
    {shipments && <div className="shrink-0 px-3 py-2">{shipments}</div>}
    <div className={`flex min-h-0 flex-1 flex-col ${embedded || mapOnly ? '' : 'lg:flex-row'}`}>
      <div className="min-h-0 min-w-0 flex-1 overflow-auto">
        <DeliveryMap fill origin={tracking.origin} destination={{ name: 'Tu destino', coordinates: tracking.destination.coordinates }}
          schematic={offline ? 'always' : 'fallback'}
          courier={fresh && timestamp !== null ? { coordinates: point, updatedAt: timestamp, freshness: 'live' } : null} />
      </div>
      <section ref={sheet} aria-label="Estado y tiempo de la entrega"
        className={`pl-safe pr-safe pb-safe shrink-0 overflow-y-auto bg-white ${expanded ? 'max-h-[72%]' : 'max-h-[55%]'} ${embedded || mapOnly ? '' : 'lg:max-h-full lg:w-[26rem] lg:border-l lg:border-slate-200'}`}>
        <div className="sticky top-0 z-10 flex items-center gap-2 bg-white py-2">
          <Heading aria-live="polite" className="min-w-0 flex-1 text-xl font-black leading-tight tracking-tight sm:text-2xl">{title}</Heading>
          <button type="button" aria-controls={detailsId} aria-expanded={expanded}
            onClick={() => {
              setExpanded(!expanded);
              setMapOnly(false);
              sheet.current?.scrollTo(0, 0);
            }}
            className="inline-flex min-h-11 shrink-0 items-center gap-1 text-sm font-bold text-red-700">
            {expanded ? 'Cerrar' : 'Detalles'} {expanded ? <ChevronUp size={17} aria-hidden="true" /> : <ChevronDown size={17} aria-hidden="true" />}
          </button>
        </div>
        {unavailable && <p role="status" className="mb-2 rounded-xl bg-amber-50 p-2 text-sm text-amber-950">
          {offline ? 'Sin conexión.' : 'No se pudo actualizar.'} Último estado confirmado a las {formatTimeBogota(timing.serverTime)}.
        </p>}
        {!mapOnly && <>
          {!unavailable && <div className="flex flex-wrap items-center gap-2.5 rounded-2xl bg-slate-50 p-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-red-100 text-red-800">
              {assigned ? <UserRound size={20} aria-hidden="true" /> : <Search size={20} aria-hidden="true" />}
            </span>
            <div className="min-w-[5.5rem] flex-1">
              <p className="break-words text-sm font-extrabold" role="status">{name}</p>
              <p className="text-xs text-slate-600">{assigned
                ? [cargoCourierFirstName && 'Tu repartidor', vehicle].filter(Boolean).join(' · ') || 'Entrega de tu pedido'
                : cargoPhase === 'SEARCHING' ? 'En espera de aceptación' : 'Esperando datos del repartidor'}</p>
            </div>
            <OfficialCargoTracking url={tracking.cargoTrackingUrl} />
          </div>}
          {inTransit && !unavailable && <p className="mt-2 flex flex-wrap items-baseline justify-between gap-x-2 text-sm font-medium text-slate-700">
            {fresh && timestamp !== null ? <>{arrival && <strong className="text-emerald-800">{arrival}</strong>}<span className="text-xs">GPS · {formatTimeBogota(timestamp)}</span></>
              : 'Esperando una ubicación reciente del repartidor.'}
          </p>}
          {deliveryTime}
          {code}
          <p className="mt-3 flex items-start gap-2 break-words text-sm font-medium text-slate-700">
            <MapPin className="size-[18px] shrink-0 text-rose-600" aria-hidden="true" />
            <span className="min-w-0">{tracking.destination.address}</span>
          </p>
        </>}
        <div id={detailsId} hidden={!expanded} className="mt-4 space-y-3">
          {assigned && tracking.cargoTrackingUrl && !unavailable && <p className="text-sm text-slate-600">
            En «Ver en Rappi» puedes consultar las opciones de contacto disponibles para este envío.
          </p>}
          {children}
        </div>
      </section>
    </div>
  </Container>;
}
