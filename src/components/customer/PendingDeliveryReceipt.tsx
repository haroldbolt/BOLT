import React, { lazy, Suspense } from 'react';
import type {Order} from '../../types';
import {formatCOP} from '../../lib/formatters';

const DeliveryMap = lazy(() => import('./LiveDeliveryMap').then(({ LiveDeliveryMap }) => ({ default: LiveDeliveryMap })));

export function PendingDeliveryReceipt({order,onBack,onViewSummary,onRefresh,onCancel,cancelling,error,embedded=false}:{order:Order;onBack:()=>void;onViewSummary?:()=>void;onRefresh:()=>void;onCancel:()=>void;cancelling:boolean;error:string|null;embedded?:boolean}) {
  const cancelled=order.fulfillmentStatus==='CANCELADO';
  const simulated=order.deliveryReview?.status==='SIMULATED';
  const Container = embedded ? 'section' : 'main';
  const Heading = embedded ? 'h2' : 'h1';
  return <Container className={embedded ? undefined : 'min-h-screen bg-slate-50 p-4 sm:p-8'}><div className="max-w-xl mx-auto bg-white rounded-3xl border p-5 sm:p-8 space-y-5">
    {!embedded && <button onClick={onBack} className="min-h-11 text-red-700 font-bold">← Volver a BOLT</button>}
    <Heading className="text-2xl font-black text-slate-900">{simulated?'Entrega simulada completada':cancelled?'Solicitud cancelada':'Solicitud recibida'}</Heading>
    <p className="font-bold">{order.purchaseCode||order.orderNumber}</p>
    {onViewSummary && <button type="button" onClick={onViewSummary} className="min-h-11 font-semibold text-red-700 underline">Resumen</button>}
    <div role="status" className="rounded-2xl bg-amber-50 p-4 text-sm">
      {!cancelled && !simulated && <p className="mb-1 font-bold">Pendiente de confirmación</p>}
      <p>{simulated?'El pedido de prueba quedó entregado. No se ha realizado ningún cobro.':cancelled?'Tu solicitud fue cancelada. No se ha realizado ningún cobro.':'La sede confirmará contigo el costo y la disponibilidad de entrega. No se ha realizado ningún cobro ni reservado un horario.'}</p>
    </div>
    <p className="text-sm">Sede: {order.warehouse?.customerName || order.storeName}</p>
    {!cancelled && !simulated && <>
      <p className="break-words text-sm">Dirección de entrega: {order.deliveryAddress.address}</p>
      {order.deliveryAddress.coordinates && <Suspense fallback={<p role="status" className="text-sm">Cargando mapa de entrega…</p>}>
        <DeliveryMap destination={{name:'Tu dirección de entrega', coordinates:order.deliveryAddress.coordinates}} />
      </Suspense>}
    </>}
    <ul className="divide-y">{order.items.map(i=><li key={i.productId} className="py-3"><p className="font-bold">{i.name} · {i.presentation}</p><p className="text-sm">{i.quantity} × {formatCOP(i.price)}</p></li>)}</ul>
    <p className="flex justify-between font-bold"><span>Subtotal de productos</span><span>{formatCOP(order.totals.subtotal)}</span></p>
    {!cancelled&&!simulated&&<><p className="text-sm text-slate-600">Envío, total final y horario: pendientes de tu aceptación. Puedes consultar aquí la actualización o cancelar tu solicitud.</p><button onClick={onRefresh} className="min-h-11 px-5 rounded-xl bg-red-600 text-white font-bold">Actualizar seguimiento</button><button onClick={onCancel} disabled={cancelling} className="block min-h-11 underline text-slate-600">{cancelling?'Cancelando…':'Cancelar solicitud'}</button></>}
    {error&&<p role="alert" className="text-red-700">{error}</p>}
  </div></Container>;
}
