import { useEffect, useRef, useState } from 'react';
import type { LatLng as LeafletPoint } from 'leaflet';
import type { Store } from '../../types';
import { validDestinationCoordinates } from '../../lib/addressGeography';
import type { LatLng } from '../../lib/deliveryService';

type Props = {
  point: LatLng | null;
  label: string;
  stores: Store[];
  onSelect: (point: LatLng) => void;
};

const overview = { lat: 4.68, lng: -74.09 };
const icon = '<svg aria-hidden="true" width="40" height="48" viewBox="0 0 40 48" xmlns="http://www.w3.org/2000/svg">' +
  '<path d="M20 46C16 41 3 28 3 19a17 17 0 1 1 34 0c0 9-13 22-17 27Z" fill="#df0018" stroke="white" stroke-width="3"/>' +
  '<circle cx="20" cy="19" r="6.5" fill="white"/></svg>';

// The initial camera is only a view. A pin is created by a search result, GPS or a user gesture.
export function OpenStreetAddressMap(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const redraw = useRef<(() => void) | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    const target = container.current;
    if (!target) return;
    let alive = true;
    let remove: (() => void) | undefined;
    let timer: number;
    const watch = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { if (alive) setState('failed'); }, 12000);
    };
    setState('loading');
    watch();
    void import('leaflet').then(L => {
      if (!alive) return;
      const map = L.map(target, {
        zoomControl: false, attributionControl: false, minZoom: 9, maxZoom: 19,
        zoomAnimation: false, fadeAnimation: false, doubleClickZoom: false,
        scrollWheelZoom: false, worldCopyJump: false,
      });
      const resize = new ResizeObserver(() => map.invalidateSize({pan: false}));
      remove = () => { resize.disconnect(); map.remove(); };
      resize.observe(target);
      L.control.zoom({position: 'topright', zoomInTitle: 'Acercar', zoomOutTitle: 'Alejar'}).addTo(map);
      L.control.attribution({prefix: false}).addTo(map);
      const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, noWrap: true, updateWhenIdle: true, keepBuffer: 1,
        attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      });
      // Do not accept a tap on a blank or failed tile, even when adjacent streets have loaded.
      const painted = (point: LeafletPoint) => {
        if (!alive || document.hidden || !map.getBounds().contains(point)) return false;
        const p = map.latLngToContainerPoint(point);
        const bounds = target.getBoundingClientRect();
        const x = p.x + bounds.left, y = p.y + bounds.top;
        return Array.from(target.querySelectorAll<HTMLImageElement>('img.leaflet-tile-loaded')).some(tile => {
          const rect = tile.getBoundingClientRect();
          return tile.naturalWidth > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
        });
      };
      tiles.on('loading', watch).on('load', () => {
        if (!alive) return;
        window.clearTimeout(timer);
        setState(painted(map.getCenter()) ? 'ready' : 'failed');
      });
      const initial = latest.current.point;
      map.setView(initial ?? overview, initial ? 17 : 11);
      tiles.addTo(map);
      for (const store of latest.current.stores) {
        if (!store.isActive || !store.turboEnabled || !validDestinationCoordinates(store.coordinates)) continue;
        const title = document.createElement('span');
        title.textContent = store.name;
        L.circleMarker(store.coordinates, {radius: 6, weight: 2, color: 'white', fillColor: '#142239',
          fillOpacity: 1, interactive: false}).bindTooltip(title, {permanent: true, direction: 'top', offset: [0,-5]}).addTo(map);
      }
      let marker: ReturnType<typeof L.marker> | undefined;
      let previous: LatLng | null = null;
      const select = (value: LeafletPoint) => {
        if (!validDestinationCoordinates(value) || !painted(value)) {
          if (previous) marker?.setLatLng(previous);
          return;
        }
        latest.current.onSelect({lat: Number(value.lat.toFixed(6)), lng: Number(value.lng.toFixed(6))});
      };
      map.on('click', event => select(event.latlng));
      redraw.current = () => {
        const {point, label} = latest.current;
        if (!point) {
          marker?.remove();
          marker = undefined;
        } else {
          if (!marker) {
            marker = L.marker(point, {draggable: true, autoPan: true, zIndexOffset: 500,
              title: 'Punto de entrega', icon: L.divIcon({html: icon, className: 'bolt-address-pin',
                iconSize: [40, 48], iconAnchor: [20, 47]})}).addTo(map);
            marker.on('dragend', () => { if (marker) select(marker.getLatLng()); });
          }
          marker.getElement()?.setAttribute('aria-label', label);
          if (previous?.lat !== point.lat || previous?.lng !== point.lng) {
            marker.setLatLng(point);
            map.setView(point, Math.max(17, map.getZoom()), {animate: false});
          }
        }
        previous = point;
      };
      redraw.current();
    }).catch(() => { if (alive) setState('failed'); });
    return () => {
      alive = false;
      window.clearTimeout(timer);
      redraw.current = undefined;
      remove?.();
    };
  }, [attempt]);

  useEffect(() => { redraw.current?.(); }, [props.point, props.label]);
  return <>
    <div ref={container} className="absolute inset-0 isolate z-0" role="region" aria-label="Mapa de entrega" />
    {state === 'loading' && <p role="status" className="pointer-events-none absolute bottom-6 left-3 rounded-xl bg-white px-3 py-2 text-xs text-slate-700 shadow">Cargando calles…</p>}
    {state === 'failed' && <div role="status" className="absolute bottom-6 left-3 right-3 rounded-xl bg-white p-3 text-xs text-slate-800 shadow">
      No se cargaron las calles. Puedes buscar la dirección o usar tu ubicación.
      <button type="button" className="block min-h-11 font-bold text-red-700 underline" onClick={() => setAttempt(n => n+1)}>Reintentar mapa</button>
    </div>}
  </>;
}
