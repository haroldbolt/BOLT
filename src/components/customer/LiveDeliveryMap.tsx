import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useGoogleMapsConfig } from './GoogleMapsConfig';
import {
  AdvancedMarker, APIProvider, APILoadingStatus, Map, Polyline, useApiLoadingStatus, useMap, useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { LocateFixed, MapPin, Navigation, Warehouse } from 'lucide-react';

export type MapPoint = { lat: number; lng: number };

interface Props {
  origin?: { name: string; coordinates?: MapPoint | null } | null;
  destination: { name?: string; coordinates?: MapPoint | null };
  courier?: { coordinates?: MapPoint | null; updatedAt: string | number; freshness: 'live' | 'stale' } | null;
  inTransit?: boolean;
  route?: { coordinates: MapPoint[]; source: 'RECORDED_GPS' } | null;
  schematic?: 'always' | 'fallback';
  fill?: boolean;
}

function validPoint(value: MapPoint | null | undefined): value is MapPoint {
  return !!value && Number.isFinite(value.lat) && Number.isFinite(value.lng)
    && Math.abs(value.lat) <= 90 && Math.abs(value.lng) <= 180
    && (value.lat !== 0 || value.lng !== 0);
}

const pointKey = (point: MapPoint) => `${point.lat},${point.lng}`;
const time = new Intl.DateTimeFormat('es-CO', {
  timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function usePoint(value: MapPoint | null | undefined) {
  const lat = value?.lat;
  const lng = value?.lng;
  return useMemo(() => {
    const point = typeof lat === 'number' && typeof lng === 'number' ? { lat, lng } : null;
    return validPoint(point) ? point : null;
  }, [lat, lng]);
}

function useRoute(route: Props['route']) {
  return useMemo(() => {
    if (route?.source !== 'RECORDED_GPS' || !Array.isArray(route.coordinates)
      || route.coordinates.length < 2 || !route.coordinates.every(validPoint)
      || new Set(route.coordinates.map(pointKey)).size < 2) return null;
    return route.coordinates;
  }, [route]);
}

function MapFrame({ origin, destination, courier, route, recenter }: {
  origin: MapPoint | null;
  destination: MapPoint | null;
  courier: MapPoint | null;
  route: MapPoint[] | null;
  recenter: number;
}) {
  const map = useMap();
  const core = useMapsLibrary('core');
  const lastFrame = useRef<{ map: NonNullable<ReturnType<typeof useMap>>; recenter: number; hasCourier: boolean;
    origin: MapPoint | null; destination: MapPoint | null } | undefined>(undefined);

  useEffect(() => {
    if (!map || !core) return;
    const previous = lastFrame.current;
    const explicitRecenter = previous?.recenter !== recenter;
    // Fit once for a new view or newly received GPS. Subsequent samples move only the marker.
    if (previous?.map === map && !explicitRecenter && previous.hasCourier === !!courier
        && previous.origin === origin && previous.destination === destination) return;
    lastFrame.current = { map, recenter, hasCourier: !!courier, origin, destination };

    const points = [origin, destination, courier, ...(route ?? [])].filter(validPoint);
    if (points.length === 0) return;
    if (new Set(points.map(pointKey)).size === 1) {
      map.setCenter(points[0]);
      map.setZoom(16);
      return;
    }
    const bounds = new core.LatLngBounds();
    for (const point of points) bounds.extend(point);
    map.fitBounds(bounds, 48);
  }, [map, core, origin, destination, courier, route, recenter]);

  return null;
}

const markerStyle = {
  origin: { icon: Warehouse, background: 'bg-slate-800', chip: 'bg-slate-800' },
  destination: { icon: MapPin, background: 'bg-rose-600', chip: 'bg-rose-600' },
  courier: { icon: Navigation, background: 'bg-emerald-700', chip: 'bg-emerald-700' },
} as const;

type MarkerKind = keyof typeof markerStyle;

function MarkerBadge({kind}: {kind: MarkerKind}) {
  const { icon: Icon, background } = markerStyle[kind];
  return <span className={`grid size-9 place-items-center rounded-full border-2 border-white text-white shadow-md ${background}`}>
    <Icon size={17} aria-hidden="true" />
  </span>;
}

function DeliveryMarker({ kind, point, title }: { kind: MarkerKind; point: MapPoint; title: string }) {
  return <AdvancedMarker position={point} title={title} zIndex={kind === 'courier' ? 3 : kind === 'destination' ? 2 : 1}>
    <MarkerBadge kind={kind} />
  </AdvancedMarker>;
}

function MapFallback({ children }: { children: ReactNode }) {
  return <div className="flex min-h-44 flex-col items-center justify-center gap-2 bg-slate-50 px-4 py-6 text-center text-sm text-slate-700">
    <MapPin className="text-slate-500" size={21} aria-hidden="true" />
    <p>{children}</p>
  </div>;
}

function DeliverySchematic({ origin, destination, courier }: {
  origin: MapPoint | null; destination: MapPoint | null; courier: MapPoint | null;
}) {
  const points = (['origin', 'destination', 'courier'] as const).flatMap(kind => {
    const point = { origin, destination, courier }[kind];
    return point ? [{ kind, ...point }] : [];
  });
  const north = Math.max(...points.map(p => p.lat)), south = Math.min(...points.map(p => p.lat));
  const east = Math.max(...points.map(p => p.lng)), west = Math.min(...points.map(p => p.lng));
  const longitudeScale = Math.cos((south + north) / 2 * Math.PI / 180);
  const scale = Math.min(76 / Math.max((east - west) * longitudeScale, 0.0001), 44 / Math.max(north - south, 0.0001));
  const labels = { origin: 'Sede', destination: 'Destino', courier: 'Repartidor' };
  return <figure className="bg-slate-50">
    <div role="img" aria-label={`Posiciones relativas de la entrega: ${points.map(p => labels[p.kind]).join(', ')}. El norte está arriba.`}
      className="relative aspect-[5/3] w-full overflow-hidden border-b border-slate-200 bg-slate-100"
      style={{ backgroundImage: 'linear-gradient(to right, #cbd5e1 1px, transparent 1px), linear-gradient(to bottom, #cbd5e1 1px, transparent 1px)', backgroundSize: '12.5% 20%' }}>
      <span aria-hidden="true" className="absolute left-2 top-2 rounded-md bg-white px-2 py-1 text-xs font-bold text-slate-700">↑ Norte</span>
      {points.map(point => {
        const { icon: Icon, background } = markerStyle[point.kind];
        const x = 50 + (point.lng - (east + west) / 2) * longitudeScale * scale;
        const y = 50 - (point.lat - (north + south) / 2) * scale * 5 / 3;
        return <span aria-hidden="true" title={labels[point.kind]} key={point.kind}
          style={{ left: `${x}%`, top: `${y}%` }}
          className={`absolute grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-white text-white shadow ${background}`}>
          <Icon size={16} />
        </span>;
      })}
    </div>
    <figcaption className="px-3 pt-2 text-xs text-slate-600">Esquema de ubicación · Posiciones relativas, sin calles ni ruta.</figcaption>
  </figure>;
}

type DeliveryPoints = {
  fill?: boolean;
  origin: MapPoint | null;
  destination: MapPoint | null;
  courier: MapPoint | null;
  originName: string;
  destinationName: string;
  route: MapPoint[] | null;
};

function GoogleDeliveryMap({ center, mapId, origin, destination, courier, originName, destinationName, route, failed, onFailure, fallback, fill }: DeliveryPoints & {
  center: MapPoint;
  mapId: string;
  failed: boolean;
  onFailure: () => void;
  fallback: ReactNode;
}) {
  const status = useApiLoadingStatus();
  const [recenter, setRecenter] = useState(0);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!fill || !frame.current || failed || status !== APILoadingStatus.LOADED) return;
    const observer = new ResizeObserver(() => setRecenter(value => value + 1));
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [fill, failed, status]);

  useEffect(() => {
    if (status !== APILoadingStatus.LOADED && status !== APILoadingStatus.FAILED && status !== APILoadingStatus.AUTH_FAILURE && !failed) {
      const timeout = window.setTimeout(onFailure, 12_000);
      return () => window.clearTimeout(timeout);
    }
  }, [status, failed, onFailure]);

  if (failed || status === APILoadingStatus.FAILED || status === APILoadingStatus.AUTH_FAILURE) {
    return <>{fallback}</>;
  }
  if (status !== APILoadingStatus.LOADED) return <MapFallback>Cargando mapa de entrega…</MapFallback>;

  return <div ref={frame} className={fill ? 'relative min-h-0 flex-1 bg-slate-50' : 'relative h-72 bg-slate-50 sm:h-80'}>
    <Map className="size-full" defaultCenter={center} defaultZoom={14} mapId={mapId}
      renderingType="RASTER" gestureHandling="cooperative" mapTypeControl={false} streetViewControl={false}
      fullscreenControl={false} keyboardShortcuts zoomControl clickableIcons={false} maxZoom={19}>
      <MapFrame origin={origin} destination={destination} courier={courier} route={route} recenter={recenter} />
      {origin && <DeliveryMarker kind="origin" point={origin} title={originName} />}
      {destination && <DeliveryMarker kind="destination" point={destination} title={destinationName} />}
      {courier && <DeliveryMarker kind="courier" point={courier} title="Ubicación actual del repartidor" />}
      {route && <Polyline path={route} strokeColor="#1D4ED8" strokeWeight={4} strokeOpacity={0.88} clickable={false} />}
    </Map>
    <button type="button" onClick={() => setRecenter(value => value + 1)}
      aria-label="Recentrar mapa" title="Recentrar mapa"
      className="absolute left-3 top-3 grid size-11 place-items-center rounded-xl border border-slate-200 bg-white text-slate-800 shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600">
      <LocateFixed size={19} aria-hidden="true" />
    </button>
  </div>;
}

const markerKinds = ['origin', 'destination', 'courier'] as const;
type StreetScene = {
  map: import('leaflet').Map;
  L: typeof import('leaflet');
  hosts: Record<MarkerKind, HTMLElement>;
};

function OpenStreetDeliveryMap({ origin, destination, courier, originName, destinationName, route, fallback, fill }: DeliveryPoints & { fallback: ReactNode }) {
  const container = useRef<HTMLDivElement>(null);
  const [scene, setScene] = useState<StreetScene>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [recenter, setRecenter] = useState(0);
  const lastFrame = useRef<{ scene:StreetScene; recenter:number; origin:MapPoint|null; destination:MapPoint|null; hasCourier:boolean }>(null);

  useEffect(() => {
    const target = container.current;
    if (failed || !target) return;
    let alive = true;
    let map: StreetScene['map'] | undefined;
    let timer: number;
    const fail = () => { if (alive) setFailed(true); };
    const watch = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(fail, 12_000);
    };
    setLoading(true);
    watch();
    void import('leaflet').then(L => {
      if (!alive) return;
      map = L.map(target, {
        zoomControl: false, attributionControl: false, zoomAnimation: false,
        fadeAnimation: false, scrollWheelZoom: false, maxZoom: 19,
        // Our observer refits the points, even when a sheet changes height
        // at the same moment as a viewport resize.
        trackResize: false,
      });
      L.control.zoom({ position:'topright', zoomInTitle:'Acercar', zoomOutTitle:'Alejar' }).addTo(map);
      L.control.attribution({prefix:false}).addTo(map);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, noWrap: true, updateWhenIdle: true, keepBuffer: 1, referrerPolicy: 'strict-origin',
        attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      }).on('loading', watch).on('load', () => {
        if (!alive) return;
        window.clearTimeout(timer);
        if (!target.querySelector('img.leaflet-tile-loaded')) return fail();
        setLoading(false);
      }).addTo(map);
      setScene({ map, L, hosts: {
        origin:document.createElement('div'), destination:document.createElement('div'), courier:document.createElement('div'),
      } });
    }).catch(fail);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      map?.remove();
      setScene(undefined);
    };
  }, [failed]);

  useEffect(() => {
    if (!scene || failed || !container.current) return;
    const { map, L, hosts } = scene;
    const points = { origin, destination, courier };
    const names = { origin:originName, destination:destinationName, courier:'Ubicación actual del repartidor' };
    const markers = markerKinds.flatMap(kind => {
      const point = points[kind];
      return point ? [{ kind, point, host:hosts[kind] }] : [];
    });
    const fit = () => {
      const bounds = L.latLngBounds([...markers.map(m => m.point), ...(route ?? [])]);
      map.fitBounds(bounds, { padding:[64, Math.min(58, Math.floor(map.getSize().y / 3))], maxZoom:17, animate:false });
    };
    const previous = lastFrame.current;
    if (previous?.scene !== scene || previous.recenter !== recenter || previous.origin !== origin ||
      previous.destination !== destination || previous.hasCourier !== !!courier) fit();
    lastFrame.current = { scene, recenter, origin, destination, hasCourier:!!courier };
    const layers = L.layerGroup().addTo(map);
    for (const { kind, point, host } of markers) {
      const label = names[kind];
      const marker = L.marker(point, {
        title: label, alt: label, interactive:false, keyboard:false,
        icon: L.divIcon({html:host, className:'bolt-delivery-' + kind, iconSize:[36,36]}),
      }).addTo(layers);
      marker.getElement()?.setAttribute('aria-label', label);
    }
    if (route) L.polyline(route, {color:'#1D4ED8', weight:4, opacity:0.88, interactive:false}).addTo(layers);

    // The courier can be at the store or at the door. Separate touching badges, never alter GPS data.
    const separate = () => {
      const pins = markers.map(m => ({ ...map.latLngToContainerPoint(m.point), host:m.host }));
      pins.forEach(p => { p.host.style.transform = ''; });
      const close = pins.filter(p => pins.some(q => p !== q && Math.hypot(p.x-q.x, p.y-q.y) < 38));
      const triple = close.length === 3;
      if (triple) close.sort((a,b) => a.y-b.y).shift()!.host.style.transform = 'translateY(-20px)';
      close.sort((a,b) => a.x-b.x).forEach((p,i) => {
        p.host.style.transform = `translate(${i ? 19 : -19}px,${triple ? 19 : 0}px)`;
      });
    };
    separate();
    map.on('zoomend', separate);
    const resize = new ResizeObserver(() => {
      if (map.getSize().x === container.current?.clientWidth && map.getSize().y === container.current?.clientHeight) return;
      map.invalidateSize({pan:false});
      fit();
    });
    resize.observe(container.current);
    return () => {
      resize.disconnect();
      map.off('zoomend', separate);
      layers.remove();
    };
  }, [scene, origin, destination, courier, route, originName, destinationName, recenter, failed]);

  if (failed) return <>
    {fallback}
    <button type="button" onClick={() => setFailed(false)} className="min-h-11 w-full text-sm font-bold text-red-800 underline">
      Reintentar mapa de calles
    </button>
  </>;
  return <div className={fill ? 'relative isolate min-h-0 flex-1 bg-slate-50' : 'relative isolate h-72 bg-slate-50 sm:h-80'}>
    <div ref={container} className="isolate size-full" />
    {scene && markerKinds.map(kind => createPortal(<MarkerBadge kind={kind} />, scene.hosts[kind], kind))}
    {loading && <span role="status" className="pointer-events-none absolute bottom-6 left-2 rounded-lg bg-white p-2 text-xs text-slate-700">Cargando calles…</span>}
    <button type="button" onClick={() => setRecenter(n => n+1)} aria-label="Recentrar mapa" title="Recentrar mapa"
      className="absolute left-2 top-2 grid size-11 place-items-center rounded-xl border border-slate-200 bg-white text-slate-800 shadow-md">
      <LocateFixed size={19} aria-hidden="true" />
    </button>
  </div>;
}

function MapLegendItem({ kind, children }: { kind: keyof typeof markerStyle; children: ReactNode }) {
  const { icon: Icon, chip } = markerStyle[kind];
  return <li className="flex min-w-0 items-center gap-2"><span className={`grid size-6 shrink-0 place-items-center rounded-full text-white ${chip}`}><Icon size={13} aria-hidden="true" /></span><span className="min-w-0 break-words">{children}</span></li>;
}

export function LiveDeliveryMap({ origin, destination, courier, inTransit = false, route, schematic, fill }: Props) {
  const maps = useGoogleMapsConfig();
  const [failed, setFailed] = useState(false);
  const onFailure = useCallback(() => setFailed(true), []);
  const originPoint = usePoint(origin?.coordinates);
  const destinationPoint = usePoint(destination.coordinates);
  const courierPoint = usePoint(courier?.freshness === 'live' ? courier.coordinates : null);
  const routePoints = useRoute(courierPoint ? route : null);
  const center = destinationPoint ?? originPoint ?? courierPoint;
  const originName = origin?.name || 'Sede de salida';
  const destinationName = destination.name || 'Punto de entrega';
  const timestamp = courier?.updatedAt === undefined ? NaN : new Date(courier.updatedAt).getTime();
  const reading = Number.isFinite(timestamp) ? time.format(timestamp) : null;
  const fallback = schematic && center
    ? <DeliverySchematic origin={originPoint} destination={destinationPoint} courier={courierPoint} />
    : <MapFallback>El mapa no está disponible en este momento.</MapFallback>;
  const points = { origin:originPoint, destination:destinationPoint, courier:courierPoint, originName, destinationName, route:routePoints, fill };
  const streetMap = <OpenStreetDeliveryMap {...points} fallback={fallback} />;

  useEffect(() => {
    window.addEventListener('gmp-quota-exceeded', onFailure);
    return () => window.removeEventListener('gmp-quota-exceeded', onFailure);
  }, [onFailure]);

  return <section aria-label="Mapa de entrega" className={fill ? 'flex h-full flex-col overflow-auto bg-slate-50' : 'overflow-hidden rounded-2xl border border-slate-200 bg-white'}>
    {!center ? <MapFallback>Todavía no hay puntos de entrega disponibles para mostrar en el mapa.</MapFallback>
      : schematic === 'always' ? fallback
      : maps === undefined ? <MapFallback>Cargando mapa de entrega…</MapFallback>
      : !maps || failed ? streetMap
        : <APIProvider apiKey={maps.apiKey} onError={onFailure}>
          <GoogleDeliveryMap {...points} center={center} mapId={maps.trackingMapId || 'DEMO_MAP_ID'} failed={failed} onFailure={onFailure} fallback={streetMap} />
        </APIProvider>}
    <div className={fill ? 'border-b border-slate-100 bg-white px-4 py-2 text-xs font-medium text-slate-700' : 'grid gap-2 p-3 text-sm text-slate-700 sm:p-4'}>
      <ul aria-label="Puntos de la entrega" className={fill ? 'flex flex-wrap gap-x-2 gap-y-1 sm:gap-x-4' : 'flex flex-wrap gap-x-4 gap-y-2'}>
        {origin && <MapLegendItem kind="origin">{originName}</MapLegendItem>}
        <MapLegendItem kind="destination">{destinationName}</MapLegendItem>
        {courierPoint && <MapLegendItem kind="courier">{fill ? 'Repartidor' : 'Repartidor en vivo'}</MapLegendItem>}
      </ul>
      {routePoints && <p className="text-xs font-semibold text-blue-800">Recorrido registrado por GPS</p>}
      {!schematic && courierPoint && reading && <p className="text-xs text-slate-600">Última actualización GPS: {reading}</p>}
      {courier?.freshness === 'stale' && <p role="status" className="rounded-lg bg-amber-50 px-2.5 py-2 text-xs text-amber-950">
        Se perdió la señal GPS del repartidor. El pedido sigue en camino{reading ? ` · última lectura ${reading}` : ''}.
      </p>}
      {!courierPoint && courier?.freshness !== 'stale' && inTransit && <p role="status" className="text-xs text-slate-600">Esperando la ubicación GPS del repartidor.</p>}
    </div>
  </section>;
}
