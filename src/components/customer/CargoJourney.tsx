import { useId, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronDown, Headset, MapPin, Maximize2, Minimize2, PackageCheck, RefreshCw, UserRound, X } from 'lucide-react';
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
  paymentLabel?: string;
  supportHref?: string | null;
  history?: ReactNode;
  children: ReactNode;
}

function arrivalEstimate(eta: number | undefined, timestamp: number | null) {
  if (timestamp === null || typeof eta !== 'number' || !Number.isFinite(eta) || eta < 0) return;
  // The arrival clock belongs to this GPS sample. Polls can repeat the same sample.
  const at = new Date(timestamp + eta * 60_000);
  if (!Number.isFinite(at.getTime())) return;
  return {
    title: eta < 1 ? 'Llega en menos de un minuto' : `Llegada estimada en ${Math.ceil(eta)} min`,
    time: formatTimeBogota(Math.round(at.getTime() / 60_000) * 60_000),
  };
}

const toolbarButton = 'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full text-sm font-bold text-slate-800 hover:bg-slate-100 focus-visible:outline-red-700';
const switchButton = 'min-h-11 rounded-xl text-sm font-bold text-slate-600 aria-pressed:bg-white aria-pressed:text-slate-950 aria-pressed:shadow-sm';

// This view is scoped to the selected active shipment. Preparation and courier
// assignment can happen in either order. Only a confirmed pickup changes the layout.
export function CargoJourney({ tracking, number, title, offline, stale, embedded, onBack,
  onRefresh, deliveryTime, code, shipments, paymentLabel, supportHref, history, children }: JourneyProps) {
  const [products, setProducts] = useState(false);
  const [mapOnly, setMapOnly] = useState(false);
  const help = useRef<HTMLDialogElement>(null);
  const id = useId();
  const { cargoPhase, timing, origin, destination } = tracking;
  const unavailable = offline || stale;
  const inTransit = (tracking.cargoStatus ?? tracking.status) === 'EN_CAMINO';
  // A shipment can remain in transit while the courier identity is under review.
  const verifiedPickup = inTransit && cargoPhase === 'PICKED_UP' && tracking.status === 'EN_CAMINO';
  const assigned = inTransit ? verifiedPickup : cargoPhase === 'ASSIGNED';
  const searching = !inTransit && cargoPhase === 'SEARCHING';
  const ready = !!timing.stages.prepCompletedAt || tracking.status === 'LISTO_PARA_DESPACHO';
  const { fresh, eta, point, timestamp, ageSeconds } = useCargoReading({
    status: tracking.status, serverTime: timing.serverTime, cargoLocation: verifiedPickup ? tracking.cargoLocation : undefined,
    locationMaxAgeSeconds: tracking.locationMaxAgeSeconds, offline: unavailable,
  });
  const name = assigned && !unavailable ? tracking.cargoCourierFirstName : undefined;
  const vehicle = assigned && !unavailable && tracking.cargoCourierVehicleType ? vehicles[tracking.cargoCourierVehicleType] : undefined;
  const arrival = tracking.cargoMilestones?.arrivedAt;
  const arrived = verifiedPickup && !unavailable && typeof arrival === 'number' &&
    arrival >= Date.parse(timing.stages.pickedUpAt ?? '') && arrival <= Date.parse(timing.serverTime);
  const estimate = !arrived && fresh ? arrivalEstimate(eta, timestamp) : undefined;
  const Heading = embedded ? 'h2' : 'h1';
  const Container = embedded ? 'section' : 'main';
  const stage = inTransit ? 'En camino' : assigned ? 'Repartidor asignado'
    : tracking.status === 'CONFIRMADO' ? 'En la tienda' : tracking.isSplitOrder ? 'Envío confirmado' : 'Pedido confirmado';
  const headline = unavailable ? 'Último estado confirmado' : arrived ? 'Tu repartidor ya llegó'
    : inTransit ? estimate?.title ?? (tracking.isSplitOrder ? 'Este envío está en camino' : 'Tu pedido está en camino')
    : assigned ? name ? `${name} aceptó tu entrega` : 'Ya tienes repartidor'
    : searching ? 'Buscando repartidor' : title;
  const preparation = ready ? 'Tu paquete está listo para recoger.' : tracking.status === 'CONFIRMADO'
    ? 'La tienda recibió tu pedido.' : 'La tienda está preparando tu pedido.';
  const note = unavailable ? `${offline ? 'Sin conexión.' : 'No se pudo actualizar.'} Última consulta a las ${formatTimeBogota(timing.serverTime)}.`
    : arrived ? 'Tu repartidor está en el punto de entrega.'
    : inTransit ? !fresh ? 'Esperando una ubicación reciente del repartidor.'
      : estimate ? `Alrededor de las ${estimate.time}` : 'Tu repartidor ya recogió el paquete.'
    : assigned ? preparation + ' Podrás seguir el trayecto cuando el repartidor lo recoja y haya señal.'
    : searching ? 'La búsqueda continúa aunque cierres esta pantalla. Puedes volver desde Pedidos.'
    : 'Aquí verás los avances de tu entrega.';
  const steps = inTransit ? 3 : assigned ? 2 : 1;
  const courierNote = !inTransit ? 'Asignación confirmada'
    : fresh && ageSeconds !== null ? `GPS · hace ${ageSeconds} s`
    : ageSeconds !== null && timestamp !== null ? 'Última ubicación a las ' + formatTimeBogota(timestamp)
    : 'Sin ubicación reciente';

  return <Container aria-label="Seguimiento del pedido"
    className={embedded ? 'overflow-hidden rounded-3xl border border-slate-200 bg-white text-slate-950' : 'min-h-dvh bg-white text-slate-950'}>
    <div className="mx-auto max-w-6xl">
      <header className="pl-safe pr-safe pt-safe flex items-center gap-1 border-b border-slate-100 pb-2">
        {!embedded && <button type="button" className={toolbarButton} onClick={onBack} aria-label="Volver a la tienda">
          <ArrowLeft size={21} aria-hidden="true" /></button>}
        <img src="/icons/bolt-180.png" alt="BOLT Pets" className="size-8 rounded-xl" />
        <div className="ml-1.5 min-w-0 flex-1">
          <p className="text-[11px] font-extrabold uppercase tracking-wider text-red-700">Mi pedido</p>
          <p className="break-all text-sm font-extrabold">{number}</p>
        </div>
        <button type="button" onClick={onRefresh} className={toolbarButton} aria-label="Actualizar seguimiento">
          <RefreshCw size={18} aria-hidden="true" />
        </button>
        <button type="button" className={toolbarButton + ' px-2'} aria-haspopup="dialog" onClick={() => help.current?.showModal()}>
          <Headset size={17} aria-hidden="true" /> Ayuda
        </button>
        {embedded && !tracking.isSplitOrder && <a href={customerNavigationUrl('/pedido/' + encodeURIComponent(tracking.orderId))}
          className={toolbarButton} aria-label="Abrir pedido en pantalla completa"><Maximize2 size={18} aria-hidden="true" /></a>}
      </header>
      {shipments && <div className="px-4 pt-2">{shipments}</div>}

      <div className={'flex flex-col ' + (mapOnly ? '' : 'lg:grid lg:grid-cols-[minmax(0,1fr)_25rem] lg:grid-rows-[auto_1fr] lg:items-start lg:gap-x-4 lg:py-5')}>
        <section aria-label="Estado y tiempo de la entrega" hidden={mapOnly}
          className={'px-5 pt-5 lg:col-start-2 lg:row-start-1 ' + (inTransit ? 'order-2 pb-1' : 'order-0 pb-5')}>
          <div aria-live="polite" aria-atomic="true">
            {!inTransit && !unavailable && <img className="float-right ml-1 w-12 min-[360px]:w-16 sm:w-20" alt="" src="/icons/bolt-delivery.svg" />}
            <span className={'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ' +
              (unavailable ? 'bg-amber-50 text-amber-900' : inTransit ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800')}>
              <span className="size-1.5 rounded-full bg-current" />{stage}
            </span>
            <Heading className="mt-2 break-words text-[clamp(1.35rem,6.6vw,1.75rem)] font-extrabold leading-tight tracking-tight">
              {headline}
            </Heading>
            <p className="mt-1.5 text-sm leading-snug text-slate-600">{note}</p>
          </div>
          {!inTransit && <div className="mt-4 flex gap-1" role="progressbar" aria-label="Avance de la entrega"
            aria-valuemin={0} aria-valuemax={4} aria-valuenow={steps} aria-valuetext={stage}>
            {[1, 2, 3, 4].map(step => <span key={step} className={'h-1.5 flex-1 rounded-full ' + (step <= steps ? 'bg-red-600' : 'bg-slate-200')} />)}
          </div>}
        </section>

        <div className={'relative isolate order-1 min-w-0 overflow-hidden bg-slate-50 ' +
          (mapOnly ? 'h-[calc(100dvh-5rem-var(--safe-top))] min-h-80' :
            'lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:mx-4 lg:h-[clamp(26rem,72dvh,44rem)] lg:rounded-3xl ' +
            (inTransit ? 'h-[clamp(13rem,43dvh,27rem)]' : 'mx-4 h-[clamp(12rem,32dvh,19rem)] rounded-3xl border border-slate-100'))}>
          <DeliveryMap fill origin={origin} destination={{ name: 'Tu destino', coordinates: destination.coordinates }}
            schematic={offline ? 'always' : 'fallback'}
            courier={fresh && timestamp !== null ? { coordinates: point, updatedAt: timestamp, freshness: 'live' } : null} />
          <button type="button" onClick={() => setMapOnly(!mapOnly)} aria-pressed={mapOnly}
            className={toolbarButton + ' absolute top-14 left-2 z-10 rounded-xl border border-slate-200 bg-white shadow-sm'}
            aria-label={mapOnly ? 'Restaurar vista del pedido' : 'Ampliar mapa'}>
            {mapOnly ? <Minimize2 size={18} aria-hidden="true" /> : <Maximize2 size={18} aria-hidden="true" />}
          </button>
        </div>

        <section aria-label="Ficha de la entrega" hidden={mapOnly} className="pb-safe order-3 min-w-0 px-5 pt-3 lg:col-start-2 lg:row-start-2">
          <div role="group" aria-label="Información del pedido" className="grid grid-cols-2 rounded-2xl bg-slate-100 p-1">
            <button type="button" className={switchButton} aria-pressed={!products} aria-controls={id + '-delivery'} onClick={() => setProducts(false)}>Tu entrega</button>
            <button type="button" className={switchButton} aria-pressed={products} aria-controls={id + '-products'} onClick={() => setProducts(true)}>Productos</button>
          </div>
          <div id={id + '-delivery'} hidden={products}>
            {!unavailable && (!inTransit || assigned) && <div className="flex items-center gap-3 py-4">
              <span aria-hidden="true" className={'grid size-11 shrink-0 place-items-center rounded-full text-lg font-extrabold ' +
                (inTransit ? 'bg-emerald-100 text-emerald-800' : 'bg-red-50 text-red-700')}>
                {name ? name[0].toLocaleUpperCase('es') : assigned ? <UserRound size={22} /> : <PackageCheck size={22} />}
              </span>
              <div className="min-w-0">
                <p className="break-words font-extrabold">{assigned ? name || 'Tu repartidor' : origin?.name || 'Tienda BOLT'}</p>
                <p className="text-sm text-slate-600">{assigned ? [vehicle, courierNote].filter(Boolean).join(' · ') : preparation}</p>
              </div>
            </div>}
            {deliveryTime}
            {!unavailable && code}
            <div className="mt-2 flex items-start gap-2.5 border-t border-slate-100 py-3">
              <MapPin className="mt-0.5 size-5 shrink-0 text-red-700" aria-hidden="true" />
              <div className="min-w-0 break-words text-sm">
                <p className="font-semibold">{destination.address}</p>
                {paymentLabel && <p className="mt-1 text-slate-600">{paymentLabel}</p>}
              </div>
            </div>
            {history && <details className="group border-t border-slate-100">
              <summary className="flex min-h-12 cursor-pointer items-center justify-between text-sm font-bold text-red-700">
                Detalles del seguimiento <ChevronDown className="group-open:rotate-180" size={17} aria-hidden="true" />
              </summary>
              {history}
            </details>}
          </div>
          <div id={id + '-products'} hidden={!products}>{children}</div>
        </section>
      </div>
      <dialog ref={help} aria-labelledby={id + '-help'}
        className="m-auto w-[min(25rem,92vw)] rounded-3xl bg-white p-5 text-slate-950 shadow-xl backdrop:bg-slate-950/40">
        <div className="flex items-center justify-between">
          <h2 id={id + '-help'} className="text-lg font-extrabold">Ayuda con tu entrega</h2>
          <button type="button" className={toolbarButton} aria-label="Cerrar ayuda" onClick={() => help.current?.close()}><X size={20} /></button>
        </div>
        <p className="mb-4 break-all text-sm text-slate-600">Pedido {number}</p>
        {!unavailable && <OfficialCargoTracking url={tracking.cargoTrackingUrl} />}
        {supportHref && <a className="ml-1 inline-flex min-h-11 items-center px-2 text-sm font-bold text-red-700" href={supportHref}>Contactar a BOLT</a>}
      </dialog>
    </div>
  </Container>;
}
