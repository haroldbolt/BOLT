import type { ChildShipment, GPSTelemetry, Order, Store } from '../types';
import type { DispatchRun } from '../types/dispatch';
import type { CargoDeliveryStatus, CustomerTracking, CustomerTrackingCoordinates, CustomerTrackingTiming } from '../types/customerTracking';
import { bookedDeliveryWindow, TURBO_PICKUP_MINUTES } from './customerTrackingTiming';
import { orderWarehouse, visibleWindow } from './orderViews';
import { customerMayCancelDelivery, dispatchBlocksCancellation } from './orderCancellation';
import { cargoNotificationTimes } from './deliveryPushMilestones';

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
  const stages: CustomerTrackingTiming['stages'] = {
    confirmedAt: isoDate(tracked.timestamps?.confirmedAt ?? order.timestamps?.confirmedAt, now),
    prepStartedAt: isoDate(tracked.timestamps?.prepStartedAt, now),
    prepCompletedAt: isoDate(tracked.timestamps?.prepCompletedAt, now),
    assignedAt: isoDate(tracked.timestamps?.assignedAt, now),
    pickedUpAt: isoDate(tracked.timestamps?.pickedUpAt, now) ??
      (typeof runPickup === 'number' && Number.isSafeInteger(runPickup) && runPickup > 0 && runPickup <= now ? new Date(runPickup).toISOString() : null),
    deliveredAt: isoDate(tracked.timestamps?.deliveredAt, now),
    cancelledAt: isoDate(tracked.timestamps?.cancelledAt, now),
  };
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
  if (!run || !booking || booking.providerId !== 'rappi-cargo' || booking.simulation ||
    run.orderId !== order.id || run.id !== shipment.assignmentId || run.shipmentId !== child?.shipmentId ||
    (child ? child.parentOrderId !== order.id : order.isSplitOrder || order.childShipments?.length) ||
    order.deliveryReview?.status === 'PENDING' || ['ENTREGADO', 'CANCELADO'].includes(shipment.fulfillmentStatus)) return;
  switch (booking.providerStage) {
    case 'PICKED_UP': return shipment.fulfillmentStatus === 'CON_INCIDENCIA' ? undefined : 'EN_CAMINO';
    case 'DELIVERED': return 'ENTREGADO';
    case 'FAILED':
    case 'RETURNED': return 'CON_INCIDENCIA';
    default: if (booking.status === 'CANCELLED') return 'CON_INCIDENCIA';
  }
}

export function buildCustomerTracking({
  order, child, store, run, telemetry, telemetryHistory = [], getCargoLocation, maxAgeSeconds, simulation, now = Date.now(),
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
  const isInTransit = isSelectedShipment && !pending && tracked.fulfillmentStatus === 'EN_CAMINO';
  const isMatchingAssignment = !!run && isSelectedShipment && run.id === tracked.assignmentId &&
    run.orderId === order.id && run.shipmentId === shipmentId;
  const isMatchingRun = isMatchingAssignment && !!run.driverId && run.driverId === tracked.driver?.id;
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
    orderId: order.id, orderNumber: order.orderNumber, shipmentId, status: tracked.fulfillmentStatus,
    cargoStatus, cargoMilestones: cargoStatus ? cargoNotificationTimes(run) : undefined,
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
    secretDeliveryCode: isInTransit ? tracked.secretDeliveryCode : undefined,
    isSplitOrder, shipmentCount: order.childShipments?.length || order.shipmentCount || 1,
    childShipments: order.childShipments?.map(({ shipmentId, shipmentIndex, fulfillmentStatus }) =>
      ({ shipmentId, shipmentIndex, fulfillmentStatus })),
    estimatedMinutes: timing.source === 'PHYSICAL_PICKUP' && timing.dueAt && timing.startedAt
      ? Math.ceil((Date.parse(timing.dueAt) - Date.parse(timing.startedAt)) / 60_000) : undefined,
  };
}
