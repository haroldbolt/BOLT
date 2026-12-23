import React from 'react';
import type { AdminShipmentTimes } from '../../lib/adminShipmentTimes';
import { formatTimeBogota } from '../../lib/formatters';

function duration(ms: number) {
  if (ms > 0 && ms < 1000) return 'Menos de 1 s';
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours ? hours + ' h' : '', minutes || hours ? minutes + ' min' : '', seconds % 60 + ' s']
    .filter(Boolean).join(' ');
}

export function ShipmentTimes({ times }: { times?: AdminShipmentTimes }) {
  if (!times) return null;
  return <section className="ba-shipment-times" aria-label="Tiempos de entrega">
    <h3>Tiempos de entrega</h3>
    <dl>
      {times.preparationMs !== undefined && <div><dt>Preparación</dt><dd>{duration(times.preparationMs)}</dd></div>}
      {times.courierSearchMs !== undefined && <div><dt>Búsqueda de repartidor</dt><dd>{duration(times.courierSearchMs)}</dd></div>}
      {times.storeArrivalAt !== undefined && <div><dt>Llegada a la sede</dt><dd>
        <time dateTime={new Date(times.storeArrivalAt).toISOString()}>{formatTimeBogota(times.storeArrivalAt)}</time>
      </dd></div>}
      {times.toStoreMs !== undefined && <div><dt>De asignación a sede</dt><dd>{duration(times.toStoreMs)}</dd></div>}
      {times.journeyMs !== undefined && <div><dt>Trayecto al destino</dt><dd>{duration(times.journeyMs)}</dd></div>}
      {times.totalMs !== undefined && <div className="ba-shipment-total"><dt>De compra a entrega</dt><dd>{duration(times.totalMs)}</dd></div>}
    </dl>
  </section>;
}
