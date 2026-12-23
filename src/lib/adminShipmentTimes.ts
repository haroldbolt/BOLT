import type { ChildShipment, Order } from '../types';
import type { DispatchRun, ExternalRequest } from '../types/dispatch';

export interface AdminShipmentTimes {
  preparationMs?: number;
  courierSearchMs?: number;
  toStoreMs?: number;
  storeArrivalAt?: number;
  journeyMs?: number;
  totalMs?: number;
}

// A poll may include just one event or the whole history. Never replace a later
// event with an earlier repeat, or join an old arrival to a new assignment.
export function mergeCourierTimes(booking: ExternalRequest, evidence: NonNullable<ExternalRequest['courierTimes']>, until: number) {
  const times = { ...booking.courierTimes };
  const keys = ['searchStartedAt', 'assignedAt', 'arrivedAtStore'] as const;
  for (const key of keys) {
    const at = evidence[key];
    if (at !== undefined && Number.isSafeInteger(at) && at >= booking.startedAt && at <= until &&
        at > (booking.previousCourierLastAt ?? 0) &&
        at > (times[key] ?? 0)) times[key] = at;
  }
  if ((times.assignedAt ?? 0) < (times.searchStartedAt ?? 0)) delete times.assignedAt;
  if ((times.arrivedAtStore ?? 0) < (times.assignedAt ?? times.searchStartedAt ?? 0)) delete times.arrivedAtStore;
  if (keys.every(key => times[key] === booking.courierTimes?.[key])) return booking.courierTimes;
  return Object.keys(times).length ? times : undefined;
}

export function adminShipmentTimes(order: Order, child: ChildShipment | undefined, run: DispatchRun | undefined, now: number): AdminShipmentTimes | undefined {
  const shipment = child ?? order;
  if (!run || run.orderId !== order.id || run.id !== shipment.assignmentId || run.shipmentId !== child?.shipmentId ||
      (child ? child.parentOrderId !== order.id : order.isSplitOrder || order.childShipments?.length) ||
      order.cargoTrialState || order.demoCustomerCheckout || order.demoTrackingPreview || run.external?.simulation ||
      run.legacyReconciliation || run.transfer || order.deliveryReview?.status === 'PENDING') return;

  const purchase = Date.parse(order.createdAt);
  if (!Number.isFinite(purchase) || purchase <= 0 || purchase > now) return;
  const valid = (value?: number | string) => {
    const at = typeof value === 'string' ? Date.parse(value) : value;
    if (at !== undefined && Number.isSafeInteger(at) && at >= purchase && at <= now) return at;
  };
  const elapsed = (from?: number, to?: number) =>
    from !== undefined && to !== undefined && to >= from ? to - from : undefined;

  const external = run.external;
  const own = run.providerId === 'OWN' && !!run.driverId;
  const cargo = (!run.providerId || run.providerId === 'rappi-cargo') && !run.driverId && external?.providerId === 'rappi-cargo' &&
    external.key === run.id && external.reference === run.id && !!external.cargoOrderId &&
    !external.cancellationPending && ['ACCEPTED', 'ASSIGNED'].includes(external.status) ? external : undefined;
  const pickup = valid(run.pickedUpAt);
  const stamps = shipment.timestamps;
  const prepared = valid(stamps?.prepCompletedAt);
  const started = valid(stamps?.prepStartedAt);
  // When Cargo proves collection before the warehouse acted, BOLT also marks the
  // bag ready at pickup. That synthetic transition isn't a preparation measurement.
  const preparationMs = prepared && (!pickup || prepared < pickup || (own && prepared === pickup))
    ? elapsed(started, prepared) : undefined;

  const hasCourierConflict = cargo?.cargoCourierConflict || cargo?.cargoCourierReleasedAt !== undefined;
  const times = hasCourierConflict ? undefined : cargo?.courierTimes;
  const search = valid(cargo ? times?.searchStartedAt ?? (cargo.previousCourierLastAt ? undefined : cargo.startedAt)
    : own && !external ? run.searchStartedAt : undefined);
  // Late pickup reconciliation sets run.assignedAt to the pickup itself. Only
  // use BOLT's recorded assignment if there really was one before collection.
  const assignment = valid(times?.assignedAt ?? (own || (cargo?.driver && !hasCourierConflict && !cargo.previousCourierLastAt &&
    run.assignedAt !== pickup) ? run.assignedAt : undefined));
  const assigned = assignment && (!search || assignment >= search) ? assignment : undefined;
  const arrival = valid(cargo ? times?.arrivedAtStore : own ? run.arrivedAt : undefined);
  const storeArrivalAt = arrival && (!search || arrival >= search) && (!assigned || arrival >= assigned) &&
    (!pickup || arrival <= pickup) ? arrival : undefined;
  const courierSearchMs = (!pickup || !assigned || assigned <= pickup) && (!arrival || !assigned || assigned <= arrival)
    ? elapsed(search, assigned) : undefined;
  // Coordination can reconcile cash hours later. Only the provider's dated
  // delivery event ends the journey for Cargo.
  const delivered = valid(cargo?.providerStage === 'DELIVERED' ? cargo.cargoDeliveredAt :
    own && run.status === 'DELIVERED' ? run.deliveredAt : undefined);
  const end = delivered && (!pickup || delivered >= pickup) && shipment.fulfillmentStatus !== 'CANCELADO' ? delivered : undefined;
  const result = {
    preparationMs, courierSearchMs, storeArrivalAt, toStoreMs: elapsed(assigned, storeArrivalAt),
    journeyMs: elapsed(pickup, end), totalMs: elapsed(purchase, end),
  };
  return Object.values(result).some(value => value !== undefined) ? result : undefined;
}
