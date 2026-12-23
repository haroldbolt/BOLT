import type { ChildShipment, GPSTelemetry, Order, Store } from '../types';
import type { DispatchRun } from '../types/dispatch';
import type { CargoDeliveryStatus, CustomerTracking, CustomerTrackingCoordinates, CustomerTrackingTiming } from '../types/customerTracking';
import { bookedDeliveryWindow, TURBO_PICKUP_MINUTES } from './customerTrackingTiming';
import { orderWarehouse, visibleWindow } from './orderViews';
import { customerMayCancelDelivery, dispatchBlocksCancellation } from './orderCancellation';
import { cargoNotificationTimes } from './deliveryPushMilestones';
import { cargoTrackingLink } from './cargoTrackingLink';
import { allowsCargoPrepaidDelivery, cargoHandshakeCode, usesCargoDelivery } from './cargoPayment';
import { cargoCourierVehicleType, visibleDispatchStatus } from './dispatchProviders';

export const CUSTOMER_TRACKING_TRAIL_POINTS = 24;
const TRAIL_MAX_AGE_MS = 5 * 60_000;

interface TrackingEvidence {
  order: Order;
  child?: ChildShipment;
  store?: Store;
  run?: DispatchRun;
  telemetry?: GPSTelemetry | null;
  telemetryHistory?: GPSTelemetry[];
  getCargoLocation?: (orderId: string, shipmentId?: string) => CustomerTracking['cargoLocation'];
  maxAgeSeconds: number;
  simulation: boolean;
  /** Set only by the per-order access middleware for a guest or account owner. */
  authorizedBuyer?: boolean;
  cargoMapEnabled?: boolean;
  now?: number;
}

function dateMillis(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const result = Date.parse(value);
  return Number.isFinite(result) && result > 0 ? result : null;
}

function isoDate(value: unknown, now = Infinity): string | null {
  const millis = dateMillis(value);
  return millis !== null && millis <= now ? new Date(millis).toISOString() : null;
}

function coordinates(point?: CustomerTrackingCoordinates | null): CustomerTrackingCoordinates | null {
  if (!point || !Number.isFinite(point.lat) || Math.abs(point.lat) > 90 ||
    !Number.isFinite(point.lng) || Math.abs(point.lng) > 180 || (point.lat === 0 && point.lng === 0)) return null;
  return { lat: point.lat, lng: point.lng };
}

export function buildTrackingTiming(order: Order, child: ChildShipment | undefined, now: number, run?: DispatchRun): CustomerTrackingTiming {
  const tracked = child ?? order;
  const selected = child ? child.parentOrderId === order.id : !(order.isSplitOrder || order.childShipments?.length || order.deliveryMode === 'TURBO_DIVIDIDO');
  const matchingRun = selected && run?.id === tracked.assignmentId && run?.orderId === order.id && run.shipmentId === child?.shipmentId ? run : undefined;
  // Historical reconciliations can store verified pickup evidence on the run alone.
  const runPickup = matchingRun?.pickedUpAt;
  const cargoDelivery = cargoDeliveryStatus(order, child, matchingRun) === 'ENTREGADO'
    ? matchingRun?.external?.cargoDeliveredAt : undefined;
  const stages: CustomerTrackingTiming['stages'] = {
    confirmedAt: isoDate(tracked.timestamps?.confirmedAt ?? order.timestamps?.confirmedAt, now),
    prepStartedAt: isoDate(tracked.timestamps?.prepStartedAt, now),
    prepCompletedAt: isoDate(tracked.timestamps?.prepCompletedAt, now),
    assignedAt: isoDate(tracked.timestamps?.assignedAt, now),
    pickedUpAt: isoDate(tracked.timestamps?.pickedUpAt, now) ??
      (typeof runPickup === 'number' && Number.isSafeInteger(runPickup) && runPickup > 0 && runPickup <= now ? new Date(runPickup).toISOString() : null),
    deliveredAt: isoDate(tracked.timestamps?.deliveredAt, now) ??
      (typeof cargoDelivery === 'number' && Number.isSafeInteger(cargoDelivery) && cargoDelivery > 0 &&
        cargoDelivery <= now ? new Date(cargoDelivery).toISOString() : null),
    cancelledAt: isoDate(tracked.timestamps?.cancelledAt, now),
  };
  // The order history retains its first assignment. The active timeline
  // follows the current courier, including a later acceptance during prep.
  const booking = matchingRun?.external;
  if (matchingRun && booking?.providerId === 'rappi-cargo' && booking.simulation === false &&
      !matchingRun.driverId && booking.key === matchingRun.id && booking.reference === matchingRun.id && booking.cargoOrderId) {
    const assigned = booking.courierTimes?.assignedAt;
    if (visibleDispatchStatus(matchingRun, now) === 'SEARCHING' || booking.cargoCourierConflict) {
      stages.assignedAt = null;
    } else if (booking.status === 'ASSIGNED' && booking.driver && assigned !== undefined &&
        Number.isSafeInteger(assigned) && assigned >= booking.startedAt && assigned <= now &&
        assigned > (booking.previousCourierLastAt ?? 0) && assigned <= (runPickup ?? now)) {
      stages.assignedAt = new Date(assigned).toISOString();
    } else if (booking.previousCourierLastAt) stages.assignedAt = null;
  }
  const timing: CustomerTrackingTiming = {
    serverTime: new Date(now).toISOString(), startedAt: null, dueAt: null, source: null, stages,
  };
  if (order.deliveryReview?.status === 'PENDING' || tracked.fulfillmentStatus === 'PENDIENTE_CONFIRMACION') return timing;
  if (order.deliveryMode === 'TURBO' || order.deliveryMode === 'TURBO_DIVIDIDO') {
    if (selected && stages.pickedUpAt && ['EN_CAMINO', 'CON_INCIDENCIA', 'ENTREGADO', 'CANCELADO'].includes(tracked.fulfillmentStatus)) {
      const quote = order.deliveryQuoteSnapshot;
      const quotedSeconds = quote?.afterPickupSeconds;
      const verifiedTrip = !!quote?.quoteId && quote.assignedStoreId === order.storeId && typeof quotedSeconds === 'number' &&
        Number.isFinite(quotedSeconds) && quotedSeconds > 0 && quotedSeconds <= TURBO_PICKUP_MINUTES * 60;
      // Preserve the original deadline only for legacy orders without a trip estimate.
      const legacy = quotedSeconds === undefined && !order.kennedyCheckoutInvite && matchingRun?.external?.providerId !== 'rappi-cargo';
      const tripSeconds = verifiedTrip ? quotedSeconds : legacy ? TURBO_PICKUP_MINUTES * 60 : null;
      timing.startedAt = stages.pickedUpAt;
      timing.dueAt = tripSeconds === null ? null : new Date(Date.parse(stages.pickedUpAt) + tripSeconds * 1000).toISOString();
      timing.source = 'PHYSICAL_PICKUP';
    }
  } else {
    timing.startedAt = isoDate(order.timestamps?.confirmedAt, now) ?? stages.confirmedAt;
    if (timing.startedAt && order.deliveryMode === 'PROGRAMADO') {
      const window = bookedDeliveryWindow(order, Date.parse(timing.startedAt));
      if (window) {
        timing.dueAt = new Date(window.closesAt).toISOString();
        timing.source = 'BOOKED_WINDOW';
      }
    }
  }
  return timing;
}

export function cargoDeliveryStatus(order: Order, child?: ChildShipment, run?: DispatchRun): CargoDeliveryStatus | undefined {
  const shipment = child ?? order;
  const booking = run?.external;
  if (!run || !booking || booking.providerId !== 'rappi-cargo' || !usesCargoDelivery(run) ||
    run.orderId !== order.id || run.id !== shipment.assignmentId || run.shipmentId !== child?.shipmentId ||
    (child ? child.parentOrderId !== order.id : order.isSplitOrder || order.childShipments?.length) ||
    order.deliveryReview?.status === 'PENDING' || ['ENTREGADO', 'CANCELADO'].includes(shipment.fulfillmentStatus)) return;
  switch (booking.providerStage) {
    case 'PICKED_UP': return shipment.fulfillmentStatus === 'CON_INCIDENCIA' ? undefined : 'EN_CAMINO';
    case 'PENDING_REVIEW': return 'PENDIENTE_REVISION';
    case 'DELIVERED': return 'ENTREGADO';
    case 'FAILED':
    case 'RETURNED': return 'CON_INCIDENCIA';
    default: if (booking.status === 'CANCELLED') return 'CON_INCIDENCIA';
  }
}

function activeCargoCourier(run: DispatchRun, tracked: Order | ChildShipment, now: number) {
  const booking = run.external;
  const assigned = run.assignedAt;
  if (run.id !== tracked.assignmentId || run.shipmentId !== tracked.shipmentId ||
    run.orderId !== ('id' in tracked ? tracked.id : tracked.parentOrderId) ||
    run.providerId !== 'rappi-cargo' || run.driverId || run.transfer || run.releaseRequested ||
    !booking || booking.providerId !== run.providerId || booking.simulation !== false ||
    booking.status !== 'ASSIGNED' || booking.cancellationPending || booking.cargoCourierConflict ||
    booking.cargoCourierReleasedAt || !booking.cargoOrderId ||
    booking.key !== run.id || booking.reference !== booking.key || !booking.driver?.id ||
    !Number.isSafeInteger(booking.startedAt) || booking.startedAt <= 0 || !assigned ||
    !Number.isSafeInteger(assigned) || assigned < booking.startedAt || assigned > now) return;

  const beforePickup = run.status === 'ASSIGNED' && !run.pickedUpAt && !booking.providerStage &&
    ['EN_ALISTAMIENTO', 'LISTO_PARA_DESPACHO', 'REPARTIDOR_ASIGNADO'].includes(tracked.fulfillmentStatus);
  const inTransit = run.status === 'PICKED_UP' && booking.providerStage === 'PICKED_UP' &&
    tracked.fulfillmentStatus === 'EN_CAMINO' && run.pickedUpAt !== undefined &&
    Number.isSafeInteger(run.pickedUpAt) && run.pickedUpAt >= booking.startedAt && run.pickedUpAt <= now;
  if (beforePickup || inTransit) return booking.driver;
}

// Never derive a public name from driver.name. It can be a surname, a private
// fallback label or an opaque identifier when Cargo omits first_name.
function publicFirstName(value: unknown) {
  if (typeof value !== 'string' || value.length > 80) return;
  const normalized = value.normalize('NFC').trim();
  if (/^\p{L}{2,32}(?: +\p{L}{1,32}){0,3}$/u.test(normalized)) return normalized.split(' ')[0];
}

export function cargoCourierFirstName(run: DispatchRun, tracked: Order | ChildShipment, now: number = Date.now()) {
  return publicFirstName(activeCargoCourier(run, tracked, now)?.firstName);
}

export function buildCustomerTracking({
  order, child, store, run, telemetry, telemetryHistory = [], getCargoLocation, maxAgeSeconds, simulation, authorizedBuyer, cargoMapEnabled = true, now = Date.now(),
}: TrackingEvidence): CustomerTracking {
  const isSplitOrder = !!order.isSplitOrder || !!order.childShipments?.length || order.deliveryMode === 'TURBO_DIVIDIDO';
  const tracked = child || order;
  const { warehouse, warehouseAssignment } = orderWarehouse(order, store);
  const hideWarehouseAddress = store?.showAddressToCustomer === false;
  const origin = warehouse ? {
    name: warehouse.customerName,
    address: warehouse.address,
    coordinates: store?.id === warehouse.id && !hideWarehouseAddress && store.verificationStatus === 'VERIFIED'
      ? coordinates(store.verifiedEntrance) : null,
  } : null;
  const destination = { address: order.deliveryAddress.address, coordinates: coordinates(order.deliveryAddress.coordinates) };

  const timing = buildTrackingTiming(order, child, now, run);
  const cargoStatus = cargoDeliveryStatus(order, child, run);
  const pending = order.deliveryReview?.status === 'PENDING' || tracked.fulfillmentStatus === 'PENDIENTE_CONFIRMACION';
  const isSelectedShipment = !isSplitOrder || !!child;
  const isTurbo = order.deliveryMode === 'TURBO' || order.deliveryMode === 'TURBO_DIVIDIDO';
  const isCargoDelivery = isTurbo || (!isSplitOrder && order.deliveryMode === 'PROGRAMADO' && timing.source === 'BOOKED_WINDOW');
  const shipmentId = child?.shipmentId;
  const isInTransit = isSelectedShipment && !pending && tracked.fulfillmentStatus === 'EN_CAMINO' &&
    (!cargoStatus || cargoStatus === 'EN_CAMINO');
  const isMatchingAssignment = !!run && isSelectedShipment && run.id === tracked.assignmentId &&
    run.orderId === order.id && run.shipmentId === shipmentId;
  const booking = run?.external;
  const activeBuyerBooking = authorizedBuyer && isCargoDelivery && !simulation && !pending && !order.cargoTrialState && !order.demoTrackingPreview &&
    !order.demoCustomerCheckout && isMatchingAssignment && (!child || child.parentOrderId === order.id) &&
    !['ENTREGADO', 'CANCELADO'].includes(order.fulfillmentStatus) &&
    ['EN_ALISTAMIENTO', 'LISTO_PARA_DESPACHO', 'REPARTIDOR_ASIGNADO', 'EN_CAMINO'].includes(tracked.fulfillmentStatus) &&
    !run.driverId && !run.transfer && !run.releaseRequested && (!run.providerId || run.providerId === 'rappi-cargo') &&
    ['SEARCHING', 'ASSIGNED', 'PICKED_UP'].includes(run.status) &&
    booking?.providerId === 'rappi-cargo' && booking.simulation === false && !booking.cancellationPending &&
    booking.key === run.id && booking.reference === run.id && !!booking.cargoOrderId &&
    (booking.status === 'ACCEPTED' || booking.status === 'ASSIGNED') &&
    (!booking.providerStage || booking.providerStage === 'PICKED_UP');
  const link = cargoMapEnabled && activeBuyerBooking ? cargoTrackingLink(booking.cargoTrackingUrl) : undefined;
  const realCargo = usesCargoDelivery(run);
  const cargoCode = activeBuyerBooking && allowsCargoPrepaidDelivery(order) && run.cashDue === 0 &&
    run.status === 'PICKED_UP' && !!run.pickedUpAt && booking.providerStage === 'PICKED_UP' && booking.status === 'ASSIGNED'
    ? cargoHandshakeCode(booking.cargoHandshakeCode) : undefined;
  const isMatchingRun = isMatchingAssignment && !!run.driverId && run.driverId === tracked.driver?.id;
  const courier = !simulation && !pending && isCargoDelivery && isMatchingAssignment &&
    (!child || child.parentOrderId === order.id) &&
    !['PENDIENTE_CONFIRMACION', 'CON_INCIDENCIA', 'CANCELADO', 'ENTREGADO'].includes(order.fulfillmentStatus)
    ? activeCargoCourier(run, tracked, now) : undefined;
  const courierName = publicFirstName(courier?.firstName);
  const vehicleType = activeBuyerBooking ? cargoCourierVehicleType(courier?.vehicleType) : undefined;
  let cargoPhase: CustomerTracking['cargoPhase'];
  if (activeBuyerBooking && order.fulfillmentStatus !== 'CON_INCIDENCIA' && !booking.cargoCourierConflict) {
    if (courier && (run.status === 'ASSIGNED' || run.status === 'PICKED_UP')) cargoPhase = run.status;
    const initialSearch = run.status === 'SEARCHING' && booking.status === 'ACCEPTED' && !run.assignedAt &&
      (tracked.fulfillmentStatus === 'EN_ALISTAMIENTO' || tracked.fulfillmentStatus === 'LISTO_PARA_DESPACHO');
    const newSearch = run.status === 'ASSIGNED' && visibleDispatchStatus(run, now) === 'SEARCHING' &&
      tracked.fulfillmentStatus !== 'EN_CAMINO';
    if ((initialSearch || newSearch) && !booking.driver && !booking.providerStage && !run.pickedUpAt &&
        !booking.pickupEvidence && !tracked.timestamps?.pickedUpAt) cargoPhase = 'SEARCHING';
  }
  const status = cargoPhase === 'SEARCHING' && tracked.fulfillmentStatus === 'REPARTIDOR_ASIGNADO'
    ? (timing.stages.prepCompletedAt ? 'LISTO_PARA_DESPACHO' : 'EN_ALISTAMIENTO')
    : tracked.fulfillmentStatus;
  const custodyStartedAt = Math.max(run?.pickedUpAt ?? 0, run?.transfer?.acceptedAt ?? 0);
  const custodyReleased = !!run?.transfer?.releasedAt && !run.transfer.acceptedAt;
  const currentCustody = isInTransit && isMatchingRun && run?.status === 'PICKED_UP' && !custodyReleased && custodyStartedAt > 0;
  // Cargo has its own custody and freshness checks. Reading its snapshot never polls the provider.
  const cargoLocation = isCargoDelivery && isInTransit && isMatchingAssignment && run.external && !run.driverId &&
    run.status === 'PICKED_UP' && (!child || child.parentOrderId === order.id)
    ? getCargoLocation?.(order.id, shipmentId) : undefined;
  const driverIsVisible = !pending && isMatchingRun && !custodyReleased &&
    (currentCustody || (tracked.fulfillmentStatus === 'REPARTIDOR_ASIGNADO' && run?.status === 'ASSIGNED'));
  const isCustodyPoint = (point?: GPSTelemetry | null): point is GPSTelemetry => !!point && !!run && currentCustody &&
    point.orderId === order.id && point.shipmentId === shipmentId && point.driverId === run.driverId &&
    point.assignmentId === run.id && !!tracked.tripId && point.tripId === tracked.tripId &&
    Number.isFinite(point.timestamp) && point.timestamp >= custodyStartedAt && point.timestamp <= now &&
    Number.isSafeInteger(point.sequenceNumber) && point.sequenceNumber >= 0 &&
    Number.isFinite(point.accuracy) && point.accuracy >= 0 && point.accuracy <= 200 &&
    !!coordinates({ lat: point.latitude, lng: point.longitude });
  const lastPoint = isCustodyPoint(telemetry) ? telemetry : null;
  const freshnessLimit = Number.isFinite(maxAgeSeconds) && maxAgeSeconds > 0 ? maxAgeSeconds : 0;
  const freshPoint = lastPoint && freshnessLimit && now - lastPoint.timestamp <= freshnessLimit * 1000 ? lastPoint : null;
  const recordedPoints = freshPoint ? telemetryHistory.slice(-CUSTOMER_TRACKING_TRAIL_POINTS)
    .filter(point => isCustodyPoint(point) && now - point.timestamp <= TRAIL_MAX_AGE_MS)
    .map(point => ({ lat: point.latitude, lng: point.longitude })) : [];

  const load = !pending && isSelectedShipment ? tracked.transportLoad : undefined;
  const units = tracked.items.reduce((total, item) => total + item.quantity, 0);
  const cargo = load && load.storeId === order.storeId && Number.isSafeInteger(units) && units > 0 &&
    Number.isSafeInteger(load.productWeightGrams) && load.productWeightGrams > 0 &&
    Number.isSafeInteger(load.grossWeightGrams) && load.grossWeightGrams >= load.productWeightGrams ? {
      units, productWeightGrams: load.productWeightGrams, grossWeightGrams: load.grossWeightGrams,
    } : null;

  return {
    orderId: order.id, orderNumber: order.orderNumber, shipmentId, status,
    cargoStatus, cargoMilestones: cargoStatus ? cargoNotificationTimes(run) : undefined,
    ...(link && { cargoTrackingUrl: link }),
    ...(courierName && { cargoCourierFirstName: courierName }),
    ...(vehicleType && { cargoCourierVehicleType: vehicleType }),
    ...(cargoPhase && { cargoPhase }),
    canCancel: isSelectedShipment && customerMayCancelDelivery(tracked) &&
      (!run || (isMatchingAssignment && !dispatchBlocksCancellation(run))),
    deliveryMode: order.deliveryMode, scheduledWindow: timing.source === 'BOOKED_WINDOW' ? visibleWindow(order.scheduledWindow) : undefined,
    timing,
    locationStatus: !isInTransit ? 'NOT_IN_TRANSIT' : freshPoint ? 'LIVE' : lastPoint ? 'STALE' : 'UNAVAILABLE',
    locationStale: !!lastPoint && !freshPoint,
    lastLocationAt: lastPoint ? new Date(lastPoint.timestamp).toISOString() : null,
    locationMaxAgeSeconds: freshnessLimit,
    simulation,
    cargoLocation,
    telemetry: freshPoint ? {
      pointId: freshPoint.pointId, orderId: freshPoint.orderId, shipmentId: freshPoint.shipmentId,
      latitude: freshPoint.latitude, longitude: freshPoint.longitude, accuracy: freshPoint.accuracy,
      heading: Number.isFinite(freshPoint.heading) ? freshPoint.heading : undefined,
      speed: Number.isFinite(freshPoint.speed) && freshPoint.speed! >= 0 ? freshPoint.speed : undefined,
      timestamp: freshPoint.timestamp, sequenceNumber: freshPoint.sequenceNumber,
      secondsAgo: Math.floor((now - freshPoint.timestamp) / 1000),
    } : null,
    trail: recordedPoints.length >= 2 ? { coordinates: recordedPoints, source: 'RECORDED_GPS' } : undefined,
    origin, destination, cargo, warehouse, warehouseAssignment,
    hubCoordinates: origin?.coordinates ?? null, customerCoordinates: destination.coordinates,
    driver: driverIsVisible && tracked.driver ? {
      name: tracked.driver.name, phone: tracked.driver.phone, vehiclePlate: tracked.driver.vehiclePlate,
      vehicleType: tracked.driver.vehicleType, photo: tracked.driver.photo, rating: tracked.driver.rating,
    } : null,
    // A fleet PIN must never be substituted for a missing Cargo handshake.
    secretDeliveryCode: isInTransit ? (realCargo ? cargoCode : tracked.secretDeliveryCode || undefined) : undefined,
    isSplitOrder, shipmentCount: order.childShipments?.length || order.shipmentCount || 1,
    childShipments: order.childShipments?.map(({ shipmentId, shipmentIndex, fulfillmentStatus }) =>
      ({ shipmentId, shipmentIndex, fulfillmentStatus })),
    estimatedMinutes: timing.source === 'PHYSICAL_PICKUP' && timing.dueAt && timing.startedAt
      ? Math.ceil((Date.parse(timing.dueAt) - Date.parse(timing.startedAt)) / 60_000) : undefined,
  };
}
