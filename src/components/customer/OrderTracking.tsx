import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Bike, Check, CircleHelp, KeyRound, MapPin, MessageCircle, Phone, RefreshCw } from 'lucide-react';
import type { FulfillmentStatus, Order } from '../../types';
import type { CustomerTracking, TrackingStage } from '../../types/customerTracking';
import type { PublicDispatch } from '../../lib/dispatchClient';
import { BUSINESS } from '../../customer/legal';
import { useCustomer } from '../../customer/client';
import { api } from '../../lib/api';
import { OrderDeliveryTime } from './OrderDeliveryTime';
import { DeliveryPushButton } from './DeliveryPushButton';
import { formatCOP, formatTimeBogota } from '../../lib/formatters';
import { pushService } from '../../lib/notifications';
import { CargoTrackingView, DeliveryMap } from './CargoTrackingView';
import { OrderEntrancePhoto } from './OrderEntrancePhoto';
import { PendingDeliveryReceipt } from './PendingDeliveryReceipt';
import { WarehouseSummary } from './WarehouseSummary';
import { demoOrdersPreview } from '../../lib/demoOrdersPreview';

interface OrderTrackingProps {
  orderId: string;
  guestOnly?: boolean;
  adminView?: boolean;
  embedded?: boolean;
  demoOrder?: boolean;
  onBack: () => void;
  onViewSummary?: (order: Order) => void;
}

type Snapshot = { order: Order; tracking: CustomerTracking; receivedAt: number };
const headings: Record<FulfillmentStatus, string> = {
  PENDIENTE_CONFIRMACION: 'Recibimos tu solicitud',
  CONFIRMADO: 'Tu pedido está confirmado',
  EN_ALISTAMIENTO: 'Tu pedido está en preparación',
  LISTO_PARA_DESPACHO: 'Tu pedido está preparado para recoger',
  REPARTIDOR_ASIGNADO: 'Ya tienes repartidor',
  EN_CAMINO: 'Tu pedido está en camino',
  ENTREGADO: '¡Tu pedido fue entregado!',
  CANCELADO: 'Pedido cancelado',
  CON_INCIDENCIA: 'Estamos revisando tu entrega',
};

const stages: { label: string; time: TrackingStage }[] = [
  { label: 'Confirmado', time: 'confirmedAt' },
  { label: 'En preparación', time: 'prepStartedAt' },
  { label: 'Preparado para recoger', time: 'prepCompletedAt' },
  { label: 'Repartidor asignado', time: 'assignedAt' },
  { label: 'En camino', time: 'pickedUpAt' },
  { label: 'Entregado', time: 'deliveredAt' },
];
const stepByStatus: Partial<Record<FulfillmentStatus, number>> = {
  CONFIRMADO: 0, EN_ALISTAMIENTO: 1, LISTO_PARA_DESPACHO: 2, REPARTIDOR_ASIGNADO: 3, EN_CAMINO: 4, ENTREGADO: 5,
};
const handoff = {
  DEJAR_EN_PORTERIA: 'Dejar en portería',
  SUBIR_A_PUERTA: 'Entregar en la puerta',
  LLAMAR_AL_LLEGAR: 'Llamar al llegar',
} as const;
const formatDate = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short' });

function getClockTime(snapshot: Snapshot) {
  const fromServer = Date.parse(snapshot.tracking.timing?.serverTime ?? '');
  return Number.isFinite(fromServer) ? fromServer + Math.max(0, performance.now() - snapshot.receivedAt) : Date.now();
}

function clientPhone(value?: string) {
  if (!value || !/^[+\d\s().-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, '');
  return /^3\d{9}$/.test(digits) ? '57' + digits : /^573\d{9}$/.test(digits) ? digits : null;
}

function demoTrackingKey(orderId: string) {
  return 'bolt-demo-tracking-start:' + orderId;
}

function readDemoTrackingStart(orderId: string) {
  try {
    const startedAt = Number(sessionStorage.getItem(demoTrackingKey(orderId)));
    return Number.isSafeInteger(startedAt) && startedAt > 0 ? startedAt : undefined;
  } catch {
    return undefined;
  }
}

export function OrderTracking(props: OrderTrackingProps) {
  const { user } = useCustomer();
  // Drop private in-memory snapshots immediately when the order or viewing identity changes.
  return <TrackingSession key={JSON.stringify([props.orderId, !!props.adminView, !!props.guestOnly, !!props.demoOrder, user?.id])}
    {...props} customerScope={user?.id ?? null} />;
}

function TrackingSession({ orderId, onBack, guestOnly = false, adminView = false, embedded = false, demoOrder = false, onViewSummary, customerScope }: OrderTrackingProps & { customerScope: string | null }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loadError, setLoadError] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [now, setNow] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [startingDemo, setStartingDemo] = useState(false);
  const demoStart = useRef<{ orderId: string; startedAt: number } | null>(null);
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);
  const requestVersion = useRef(0);
  const currentRequest = useRef<number | undefined>(undefined);
  const retryDelay = useRef(0);
  const retryAt = useRef(0);

  const order = snapshot?.order.id === orderId ? snapshot.order : null;
  const shipments = order?.isSplitOrder ? order.childShipments ?? [] : [];
  const child = shipments[activeIndex];
  const tracking = order && snapshot && snapshot.tracking.shipmentId === child?.shipmentId ? snapshot.tracking : null;
  const terminalSelection = tracking?.status === 'ENTREGADO' || tracking?.status === 'CANCELADO';

  const load = useCallback(async (replace = false) => {
    if (!replace && currentRequest.current !== undefined) return;
    const version = ++requestVersion.current;
    currentRequest.current = version;
    try {
      let order: Order;
      let tracking: CustomerTracking;
      if (demoOrder) {
        const time = Date.now();
        demoStart.current ??= { orderId, startedAt: time };
        ({ order, tracking } = demoOrdersPreview(time, Math.min(demoStart.current.startedAt, time)));
      } else {
        order = await api.getOrder(orderId, !adminView);
        if (version !== requestVersion.current) return;
        const shipmentId = order.isSplitOrder ? order.childShipments?.[activeIndex]?.shipmentId : undefined;
        const demoStartedAt = order.demoTrackingPreview
          ? (demoStart.current?.orderId === orderId ? demoStart.current.startedAt : readDemoTrackingStart(orderId))
          : undefined;
        tracking = await api.getTracking(orderId, shipmentId, !adminView, demoStartedAt);
      }
      if (version !== requestVersion.current) return;
      const received = { order, tracking, receivedAt: performance.now() };
      setSnapshot(received);
      setNow(getClockTime(received));
      setLoadError('');
      retryDelay.current = 0;
      retryAt.current = 0;
      if (!adminView && !order.demoTrackingPreview) pushService.notifyTracking(tracking, customerScope);
    } catch (error) {
      if (version !== requestVersion.current) return;
      const status = (error as { status?: number })?.status;
      if (status === 401 || status === 403 || status === 404) setSnapshot(null);
      setLoadError(error instanceof Error ? error.message : 'No se pudo consultar el seguimiento.');
      retryDelay.current = Math.min(30_000, Math.max(5000, retryDelay.current * 2));
      retryAt.current = performance.now() + retryDelay.current;
    } finally {
      if (currentRequest.current === version) currentRequest.current = undefined;
    }
  }, [orderId, activeIndex, adminView, demoOrder, customerScope]);

  useEffect(() => {
    if (terminalSelection) return;
    void load(true);
    const poll = () => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false && performance.now() >= retryAt.current) void load();
    };
    const unsubscribe = guestOnly && !adminView && !demoOrder
      ? api.subscribeOrderChanges(orderId, poll)
      : undefined;
    const refresh = window.setInterval(poll, 5000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      ++requestVersion.current;
      currentRequest.current = undefined;
      unsubscribe?.();
      window.clearInterval(refresh);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [load, guestOnly, adminView, demoOrder, orderId, terminalSelection]);

  useEffect(() => {
    const connection = () => {
      setOffline(navigator.onLine === false);
      if (navigator.onLine && !terminalSelection && document.visibilityState === 'visible') void load();
    };
    window.addEventListener('online', connection);
    window.addEventListener('offline', connection);
    return () => {
      window.removeEventListener('online', connection);
      window.removeEventListener('offline', connection);
    };
  }, [load, terminalSelection]);

  useEffect(() => {
    if (!snapshot || ['ENTREGADO', 'CANCELADO'].includes(snapshot.tracking.status) ||
      (!snapshot.tracking.timing.startedAt && snapshot.tracking.status !== 'EN_CAMINO')) return;
    const tick = () => setNow(getClockTime(snapshot));
    const timer = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [snapshot]);

  const approvedDemo = order?.demoTrackingPreview === true;
  const demoRunning = approvedDemo && tracking?.timing.source === 'SIMULATION';

  const startDemoTracking = async () => {
    if (!approvedDemo || startingDemo) return;
    const startedAt = demoOrder ? Date.now() : Date.parse(tracking?.timing.serverTime ?? '');
    if (!Number.isSafeInteger(startedAt) || startedAt <= 0) return;
    setStartingDemo(true);
    demoStart.current = { orderId, startedAt };
    if (!demoOrder) {
      try { sessionStorage.setItem(demoTrackingKey(orderId), String(startedAt)); } catch { /* The view keeps the timestamp in memory. */ }
    }
    try { await load(true); } finally { setStartingDemo(false); }
  };

  const cancel = async () => {
    if (!order || approvedDemo) return;
    setCancelling(true);
    setCancelError(null);
    try {
      await api.cancelOrder(order.id, 'Cancelado por el cliente desde la vista de seguimiento', 'CLIENTE', child?.shipmentId, guestOnly);
      await load(true);
    } catch (error) {
      setCancelError(error instanceof Error ? error.message : 'No se pudo cancelar el pedido.');
    } finally { setCancelling(false); }
  };

  const Container = adminView || embedded ? 'section' : 'main';
  const Heading = embedded ? 'h2' : 'h1';
  if (!order) return <Container className={embedded ? undefined : 'min-h-screen bg-slate-50 p-6 text-slate-900'}>
    <div className="mx-auto max-w-xl rounded-2xl border border-slate-200 bg-white p-5">
      <Heading className="text-lg font-bold">{adminView ? 'Seguimiento del pedido' : 'Seguimiento de tu pedido'}</Heading>
      <p className="mt-2 text-sm text-slate-600" role={loadError ? 'alert' : 'status'}>{offline
        ? 'Sin conexión. Vuelve a conectarte para consultar tu entrega.' : loadError || 'Cargando los detalles de tu entrega…'}</p>
      {(loadError || offline) && <div className="mt-3 flex flex-wrap gap-3 text-sm font-semibold text-red-700">
        <button type="button" onClick={() => void load(true)} className="min-h-11 underline">Reintentar</button>
        {!adminView && <a href="/recuperar-seguimiento" className="inline-flex min-h-11 items-center underline">Recuperar seguimiento privado</a>}
      </div>}
      {!embedded && <button type="button" onClick={onBack} className="min-h-11 text-sm underline">Volver</button>}
    </div>
  </Container>;

  if (!adminView && approvedDemo && !demoRunning) return <Container className={embedded ? undefined : 'min-h-dvh bg-slate-50 p-4 text-slate-950 sm:p-8'}>
    <section className="mx-auto max-w-xl space-y-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8">
      {!embedded && <div className="flex flex-wrap justify-between gap-2">
        <button type="button" onClick={onBack} className="inline-flex min-h-11 items-center gap-2 text-sm font-bold text-red-800">
          <ArrowLeft className="size-4" aria-hidden="true" /> Volver a BOLT</button>
        {onViewSummary && <button type="button" onClick={() => onViewSummary(order)} className="min-h-11 rounded-full border border-slate-200 px-3 text-sm font-bold">Resumen</button>}
      </div>}
      <p className="text-sm font-semibold text-slate-600">Pedido {order.purchaseCode || order.orderNumber}</p>
      <Heading className="text-2xl font-black">Recorrido de prueba aprobado</Heading>
      <p className="text-sm text-slate-700">Sigue una recogida y un trayecto simulados de cuatro minutos. Cobro de la prueba: {formatCOP(0)}.</p>
      <button type="button" onClick={() => void startDemoTracking()} disabled={startingDemo || !tracking?.timing.serverTime}
        className="min-h-11 rounded-xl bg-red-700 px-4 text-sm font-bold text-white disabled:opacity-50">
        {startingDemo ? 'Iniciando…' : 'Iniciar recorrido de prueba'}</button>
      {loadError && <p role="alert" className="text-sm text-red-800">{loadError}</p>}
    </section>
  </Container>;

  if (!adminView && !approvedDemo && (order.deliveryReview?.status === 'PENDING' || order.deliveryReview?.status === 'SIMULATED')) return <PendingDeliveryReceipt order={order} onBack={onBack}
    embedded={embedded}
    onViewSummary={onViewSummary && (() => onViewSummary(order))}
    onRefresh={() => void load(true)} onCancel={() => void cancel()} cancelling={cancelling} error={cancelError} />;

  const status = tracking?.cargoStatus ?? tracking?.status ?? child?.fulfillmentStatus ?? order.fulfillmentStatus;
  const done = status === 'ENTREGADO';
  const cancelled = status === 'CANCELADO';
  const incident = status === 'CON_INCIDENCIA';
  const terminal = done || cancelled;
  const timing = tracking?.timing;
  const scheduledWaiting = status === 'CONFIRMADO' && timing?.source === 'BOOKED_WINDOW';
  const canCancel = tracking && (tracking.canCancel ?? (status === 'PENDIENTE_CONFIRMACION' || status === 'CONFIRMADO'));
  const mode = tracking?.deliveryMode ?? order.deliveryMode;
  const dispatches: PublicDispatch[] = tracking?.dispatches ?? (order as Order & { dispatches?: PublicDispatch[] }).dispatches ?? [];
  const dispatch = approvedDemo ? undefined : dispatches.find(entry => entry.shipmentId === child?.shipmentId);
  const driver = tracking?.driver;
  const contact = !approvedDemo && (status === 'REPARTIDOR_ASIGNADO' || status === 'EN_CAMINO') ? clientPhone(driver?.phone) : null;
  const locationAt = tracking?.lastLocationAt;
  const telemetry = tracking?.telemetry;
  const fresh = !offline && status === 'EN_CAMINO' && tracking?.locationStatus === 'LIVE' && telemetry &&
    telemetry.timestamp <= now && now - telemetry.timestamp <= tracking.locationMaxAgeSeconds * 1000;
  const stale = status === 'EN_CAMINO' && !!locationAt && !fresh;
  const provider = dispatch?.driverConfirmed ? dispatch.provider : null;
  const items = child?.items ?? order.items;
  const cashToCollect = dispatch?.cashToCollect ?? child?.cashToCollect ?? order.payment.cashToCollect ?? 0;
  const pin = approvedDemo ? undefined : tracking?.secretDeliveryCode;
  const focusedStep = stepByStatus[status] ?? -1;
  const recordedStep = stages.reduce((last, stage, index) => timing?.stages[stage.time] ? index : last, -1);
  const progress = Math.max(focusedStep, recordedStep);
  const handoffLabel = handoff[order.deliveryAddress.porteriaPolicy];
  const supportEmail = import.meta.env?.VITE_BOLT_SUPPORT_EMAIL || BUSINESS.email;
  const supportHref = /^\S+@\S+\.\S+$/.test(supportEmail) ? `mailto:${supportEmail}` : null;

  const actions = <div className="flex flex-wrap items-center gap-1.5 text-sm font-bold">
    {onViewSummary && <button type="button" onClick={() => onViewSummary(order)} className="min-h-11 rounded-full border border-slate-200 bg-white px-3">Resumen</button>}
    {!adminView && supportHref && <a className="inline-flex min-h-11 items-center gap-2 rounded-full border border-slate-200 bg-white px-3" href={supportHref}>
      <CircleHelp className="size-4" aria-hidden="true" /> Ayuda</a>}
  </div>;

  const timeline = <section aria-label="Avance del pedido" className="rounded-2xl border border-slate-200 bg-white p-4">
    <div aria-hidden="true" className="mb-3 grid grid-cols-6 gap-1">
      {stages.map((stage, index) => <span key={stage.time} className={`h-1.5 rounded-full ${index <= progress ? 'bg-red-700' : 'bg-slate-200'}`} />)}
    </div>
    <ol className={`grid grid-cols-3 gap-x-2 gap-y-3 sm:grid-cols-6 ${embedded ? '' : 'lg:grid-cols-3 xl:grid-cols-6'}`}>
      {stages.map((stage, index) => {
        const at = timing?.stages[stage.time];
        const completed = Boolean(at) || (focusedStep >= index && !cancelled);
        return <li key={stage.time} aria-current={focusedStep === index ? 'step' : undefined} className="min-w-0 text-xs">
          <span className={`mb-1 grid size-6 place-items-center rounded-full ${completed ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-700'}`}>
            {completed ? <Check className="size-3.5" aria-hidden="true" /> : index + 1}
          </span>
          <span className={focusedStep === index ? 'font-bold text-red-800' : 'font-semibold text-slate-700'}>{stage.label}</span>
          {at && <time className="block text-slate-600" dateTime={at}>{formatDate.format(new Date(at))} · {formatTimeBogota(at)}</time>}
        </li>;
      })}
    </ol>
    {incident && order.dispatchStatusMessage && <p className="mt-3 text-sm text-slate-700">{order.dispatchStatusMessage}</p>}
  </section>;

  return <Container className={embedded ? undefined : 'min-h-dvh bg-slate-50 px-4 pb-10 pt-3 text-slate-950 sm:px-6'}>
    <div className={`mx-auto ${embedded ? 'max-w-3xl' : 'max-w-6xl'}`}>
      {!embedded && <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-sm font-semibold hover:bg-slate-100"
          onClick={onBack}><ArrowLeft className="size-4" aria-hidden="true" /> {adminView ? 'Volver a BOLT Admin' : 'Volver a la tienda'}</button>
        {actions}
      </header>}

      <div className={`grid items-start gap-4 ${embedded ? '' : 'lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]'}`}>
        <div className="space-y-4">
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5" aria-label="Estado y tiempo de la entrega">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="break-all text-sm font-semibold text-slate-600">Pedido {order.purchaseCode || order.orderNumber}</p>
              {(tracking?.simulation || order.demoCustomerCheckout) && <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-950">
                {order.demoCustomerCheckout ? 'Prueba sin cobro' : 'Simulación'}
              </span>}
            </div>
            <Heading aria-live="polite" className="text-2xl font-black leading-tight tracking-tight sm:text-3xl">{approvedDemo
              ? done ? 'Recorrido de prueba completado' : 'Tu pedido de prueba está en camino'
              : scheduledWaiting ? 'Tu entrega está programada' : headings[status]}</Heading>
            {approvedDemo && <p className="mt-2 text-sm font-semibold text-slate-700">Cobro de la prueba: {formatCOP(0)}</p>}
            {dispatch?.code && shipments.length > 1 && <p className="mt-1 text-sm text-slate-600">Despacho {dispatch.code}</p>}
            <OrderDeliveryTime mode={mode} status={status} timing={timing} scheduledWindow={tracking?.scheduledWindow} now={now} />
            {!adminView && !approvedDemo && !order.demoCustomerCheckout && !tracking?.simulation && !terminal &&
              <DeliveryPushButton orderId={order.id} />}
            {approvedDemo && done && <button type="button" onClick={() => void startDemoTracking()} disabled={startingDemo}
              className="mt-3 min-h-11 rounded-xl bg-red-700 px-4 text-sm font-bold text-white disabled:opacity-50">
              {startingDemo ? 'Iniciando…' : 'Repetir recorrido de prueba'}</button>}
            {(loadError || offline) && <p role="status" className="mt-2 text-sm text-amber-900">
              {offline ? 'Sin conexión.' : 'No se pudo actualizar.'} Mostramos el último estado disponible.
            </p>}
          </section>

          {shipments.length > 1 && <nav className="flex flex-wrap gap-2" aria-label="Entregas de este pedido">
            {shipments.map((shipment, index) => <button key={shipment.shipmentId} type="button" aria-pressed={index === activeIndex}
              className={`min-h-11 rounded-xl border px-3 text-sm font-bold ${index === activeIndex ? 'border-red-700 bg-red-700 text-white' : 'border-slate-200 bg-white'}`}
              onClick={() => { setCancelError(null); setActiveIndex(index); }}>
              Entrega {index + 1} {shipment.fulfillmentStatus === 'ENTREGADO' && '✓'}
            </button>)}
          </nav>}

          {!embedded && timeline}
        </div>

        <div className="min-w-0 space-y-4">
          {!tracking ? <p role="status" className="rounded-2xl bg-white p-4 text-sm">Consultando esta entrega…</p>
          : tracking.cargoLocation ? <CargoTrackingView key={child?.shipmentId ?? order.id} status={status} cargoLocation={tracking.cargoLocation}
            initiallyExpanded={embedded}
            locationMaxAgeSeconds={tracking.locationMaxAgeSeconds} serverTime={tracking.timing.serverTime} offline={offline}
            origin={tracking.origin} destination={{ name: adminView ? 'Dirección de entrega' : 'Tu dirección de entrega', coordinates: tracking.destination.coordinates }} />
          : <DeliveryMap key={child?.shipmentId ?? order.id}
            origin={tracking.origin}
            destination={{ name: adminView ? 'Dirección de entrega' : 'Tu dirección de entrega', coordinates: tracking.destination.coordinates }}
            schematic={demoOrder || (embedded && offline) ? 'always' : embedded ? 'fallback' : undefined}
            route={fresh ? tracking?.trail : undefined}
            inTransit={status === 'EN_CAMINO'}
            courier={fresh ? { coordinates: { lat: telemetry.latitude, lng: telemetry.longitude }, updatedAt: telemetry.timestamp, freshness: 'live' }
              : stale ? { updatedAt: locationAt, freshness: 'stale' } : null} />}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-start gap-1.5 text-sm text-slate-600"><MapPin className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{order.deliveryAddress.address}</p>
            <button type="button" onClick={() => void load()} className="inline-flex min-h-11 items-center gap-2 px-1 text-sm font-bold text-red-800">
              <RefreshCw className="size-4" aria-hidden="true" /> Actualizar</button>
          </div>

          {!terminal && (driver || provider || dispatch) && <section aria-label="Repartidor" className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4">
            {driver?.photo ? <img src={driver.photo} alt="" className="size-11 rounded-full object-cover" />
              : <span className="grid size-11 shrink-0 place-items-center rounded-full bg-red-50 text-red-800"><Bike className="size-5" aria-hidden="true" /></span>}
            <div className="min-w-0 flex-1">
              <p className="break-words font-bold">{driver?.name || (provider ? 'Repartidor asignado' : 'Buscando repartidor')}</p>
              {provider && <p className="text-sm text-slate-600">{provider}</p>}
              {driver?.vehicleType && <p className="text-xs text-slate-600">{driver.vehicleType}{driver.vehiclePlate && ` · Placa ${driver.vehiclePlate}`}</p>}
            </div>
            {!adminView && contact && <div className="flex flex-wrap gap-2">
              <a href={`tel:+${contact}`} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-sm font-bold">
                <Phone className="size-4" aria-hidden="true" /> Llamar</a>
              {import.meta.env?.VITE_BOLT_TRACKING_WHATSAPP === '1' && <a href={`https://wa.me/${contact}`}
                target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-sm font-bold">
                <MessageCircle className="size-4" aria-hidden="true" /> WhatsApp</a>}
            </div>}
          </section>}
          {!adminView && pin && <div className="flex items-center justify-between gap-2 rounded-2xl border border-red-200 bg-red-50 p-4 text-red-950">
            <span className="flex items-center gap-2 text-sm font-bold"><KeyRound className="size-4 shrink-0" aria-hidden="true" /> Código de entrega</span>
            <strong className="text-lg tracking-widest">{pin}</strong>
          </div>}
        </div>
        {embedded && timeline}
      </div>

      <section aria-label="Detalles del pedido" className="mt-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <WarehouseSummary order={order} />
        {!approvedDemo && <OrderEntrancePhoto orderId={order.id} audience={adminView ? 'admin' : 'customer'} />}
        <h2 className="mt-3 font-bold">{child ? 'Productos de esta entrega' : 'Productos del pedido'}</h2>
        <ul className="mt-1 divide-y divide-slate-100 text-sm">
          {items.map(item => <li key={item.productId} className="flex flex-wrap items-start justify-between gap-2 py-2">
            <span>{item.quantity} × {item.name}{item.presentation && !item.name.endsWith(item.presentation) ? ` · ${item.presentation}` : ''}</span>
            <strong>{formatCOP(item.quantity * item.price)}</strong>
          </li>)}
        </ul>
        {tracking?.cargo && <p className="mt-1 text-sm text-slate-600">Peso con embalaje: {new Intl.NumberFormat('es-CO').format(tracking.cargo.grossWeightGrams / 1000)} kg</p>}
        {handoffLabel && <p className="mt-2 text-sm text-slate-700">{handoffLabel}</p>}
        {order.deliveryAddress.details && <p className="mt-2 break-words text-sm text-slate-700">Instrucciones: {order.deliveryAddress.details}</p>}
        {!approvedDemo && order.totals.tip > 0 && <p className="mt-2 text-sm text-slate-700">Propina del pedido: {formatCOP(order.totals.tip)}</p>}
        {!approvedDemo && (order.demoCustomerCheckout || !terminal && cashToCollect > 0) && <p className="mt-2 text-sm font-semibold">
          {order.demoCustomerCheckout ? 'Total a cobrar' : 'Pago contra entrega'}: {formatCOP(cashToCollect)}</p>}
        {!approvedDemo && <div className="mt-3 flex justify-between border-t border-slate-100 pt-3 font-bold"><span>{order.demoCustomerCheckout ? 'Total de prueba' : 'Total del pedido'}</span><span>{formatCOP(order.totals.total)}</span></div>}
        {!adminView && !approvedDemo && canCancel && <button type="button" disabled={cancelling}
          onClick={() => void cancel()} className="mt-3 min-h-11 rounded-xl border border-red-200 px-3 text-sm font-bold text-red-800">
          {cancelling ? 'Cancelando…' : child ? 'Cancelar esta entrega' : 'Cancelar pedido'}</button>}
        {cancelError && <p role="alert" className="mt-2 text-sm text-red-800">{cancelError}</p>}
      </section>
      {embedded && <footer className="mt-4">{actions}</footer>}
    </div>
  </Container>;
}
