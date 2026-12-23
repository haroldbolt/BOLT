import { useEffect, useId, useMemo, useState, type ComponentProps } from 'react';
import { ChevronDown, MapPin } from 'lucide-react';
import type { CargoLocationView } from '../../lib/cargoLocation';
import { formatTimeBogota } from '../../lib/formatters';
import type { FulfillmentStatus } from '../../types';
import type { CustomerTrackingCoordinates as Coordinates } from '../../types/customerTracking';

type MapModule = typeof import('./LiveDeliveryMap');
const alternateMapKey = 'bolt_delivery_map_alternate';

export function DeliveryMap(props: ComponentProps<MapModule['LiveDeliveryMap']>) {
  const [loaded, setLoaded] = useState<MapModule>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(false);
  useEffect(() => {
    let mounted = true;
    // WebKit can cache a failed module URL across reloads. Remember only which URL worked in this tab.
    let alternate = retry;
    try {
      if (sessionStorage.getItem(alternateMapKey) === '1') alternate = !retry;
    } catch { /* Storage is optional in private browsing. */ }
    const request = alternate
      ? import.meta.glob<MapModule>('./LiveDeliveryMap.tsx', { query: '?retry' })['./LiveDeliveryMap.tsx']()
      : import('./LiveDeliveryMap');
    request.then(module => {
      if (!mounted) return;
      if (retry) {
        try { sessionStorage.setItem(alternateMapKey, alternate ? '1' : '0'); } catch { /* Keep the map usable. */ }
      }
      setLoaded(module);
    }, () => { if (mounted) setFailed(true); });
    return () => { mounted = false; };
  }, [retry]);
  if (loaded) return <loaded.LiveDeliveryMap {...props} />;
  return <div className="grid min-h-64 content-center gap-1 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-center text-sm text-slate-700">
    <p role="status">{failed ? 'No se pudo cargar el mapa de entrega.' : 'Cargando mapa de entrega…'}</p>
    {failed && !retry && <button type="button" className="min-h-11 font-bold text-red-800 underline"
      onClick={() => { setFailed(false); setRetry(true); }}>Reintentar cargar el mapa</button>}
  </div>;
}

interface Props {
  status: FulfillmentStatus;
  cargoLocation?: CargoLocationView;
  locationMaxAgeSeconds: number;
  serverTime: string;
  origin?: { name: string; coordinates?: Coordinates | null } | null;
  destination: { name?: string; coordinates?: Coordinates | null };
  offline?: boolean;
  schematicOnly?: boolean;
  initiallyExpanded?: boolean;
}

export function useCargoReading({ status, cargoLocation, locationMaxAgeSeconds, serverTime, offline }:
  Pick<Props, 'status' | 'cargoLocation' | 'locationMaxAgeSeconds' | 'serverTime' | 'offline'>) {
  const clock = useMemo(() => {
    const baseline = Date.parse(serverTime), start = performance.now(), wallTime = Date.now();
    return () => baseline + Math.max(0, performance.now() - start, Date.now() - wallTime);
  }, [serverTime]);
  const measuredAt = cargoLocation?.measuredAt;
  const timestamp = typeof measuredAt === 'number' && Number.isFinite(new Date(measuredAt).getTime()) ? measuredAt : null;
  const expiresAt = timestamp !== null && Number.isFinite(locationMaxAgeSeconds) && locationMaxAgeSeconds > 0
    ? timestamp + locationMaxAgeSeconds * 1000 : 0;
  const now = clock();
  const [, refreshClock] = useState(0);
  useEffect(() => {
    if (cargoLocation?.status !== 'LIVE' || status !== 'EN_CAMINO') return;
    const remaining = expiresAt - clock();
    if (!Number.isFinite(remaining) || remaining < 0) return;
    const refresh = () => refreshClock(value => value + 1);
    const timer = window.setTimeout(refresh, Math.ceil(remaining) + 1);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pageshow', refresh);
    };
  }, [clock, expiresAt, status, cargoLocation?.status]);

  const inTransit = status === 'EN_CAMINO';
  const point = cargoLocation?.coordinates;
  const validPoint = point && Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 &&
    Number.isFinite(point.lng) && Math.abs(point.lng) <= 180 && (point.lat !== 0 || point.lng !== 0);
  const hasReading = inTransit && timestamp !== null && timestamp <= now && cargoLocation?.status !== 'UNAVAILABLE';
  const fresh = hasReading && cargoLocation?.status === 'LIVE' && validPoint && now <= expiresAt && !offline;
  const eta = fresh ? cargoLocation?.etaMinutes : undefined;
  const ageSeconds = hasReading ? Math.floor((now - timestamp) / 1000) : null;
  return { inTransit, point, timestamp, hasReading, ageSeconds, fresh, eta };
}

export function CargoTrackingView({ status, cargoLocation, locationMaxAgeSeconds, serverTime, origin, destination,
  offline = false, schematicOnly = false, initiallyExpanded = false }: Props) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const mapId = useId();
  const { inTransit, point, timestamp, hasReading, fresh, eta } = useCargoReading({
    status, cargoLocation, locationMaxAgeSeconds, serverTime, offline,
  });
  const mapVisible = inTransit && expanded;
  const statusMessage = offline ? 'Sin conexión' : fresh ? 'Repartidor en camino' : inTransit
    ? 'Esperando una nueva ubicación' : status === 'ENTREGADO' ? 'Entrega completada'
      : status === 'CANCELADO' ? 'Entrega cancelada' : status === 'CON_INCIDENCIA' ? 'Estamos revisando la entrega'
        : 'La ubicación estará disponible cuando el repartidor salga con tu pedido.';

  return <section aria-label="Seguimiento de Rappi Cargo" className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 text-slate-950 sm:p-5">
    <div className="flex items-center gap-2 text-sm font-semibold text-slate-600">
      <MapPin size={17} aria-hidden="true" /> Rappi Cargo
    </div>
    <h2 className="mt-1 text-xl font-bold"><span role="status">{statusMessage}</span></h2>
    {inTransit && !fresh && <p className="mt-2 text-sm text-slate-700">
      Último estado confirmado: en camino{Number.isFinite(Date.parse(serverTime)) && <>{' · '}
        <time dateTime={serverTime}>{formatTimeBogota(serverTime)}</time></>}
    </p>}
    {hasReading && timestamp !== null && <p className="mt-2 text-sm text-slate-700">
      {fresh ? 'Ubicación actualizada' : 'Última posición registrada'} a las{' '}
      <time dateTime={new Date(timestamp).toISOString()}>{formatTimeBogota(timestamp)}</time>
    </p>}
    {typeof eta === 'number' && Number.isFinite(eta) && eta >= 0 && <p className="mt-1 text-sm font-semibold text-slate-900">
      Llegada estimada en {eta < 1 ? 'menos de un minuto' : `${Math.ceil(eta)} ${Math.ceil(eta) === 1 ? 'minuto' : 'minutos'}`}.
    </p>}
    {inTransit && <button type="button" aria-expanded={mapVisible} aria-controls={mapId} onClick={() => setExpanded(open => !open)}
      className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 px-3 text-sm font-bold text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700">
      {mapVisible ? 'Ocultar mapa' : 'Ver mapa'} <ChevronDown className={`size-4 ${mapVisible ? 'rotate-180' : ''}`} aria-hidden="true" />
    </button>}
    <div id={mapId} hidden={!mapVisible}>{mapVisible && <div className="mt-3 min-h-64">
      <DeliveryMap origin={origin} destination={destination}
        schematic={schematicOnly || offline ? 'always' : 'fallback'}
        courier={fresh && timestamp !== null ? { coordinates: point, updatedAt: timestamp, freshness: 'live' } : null} />
    </div>}</div>
  </section>;
}
