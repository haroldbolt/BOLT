import type { Order } from '../types';
import type { DispatchRun } from '../types/dispatch';
import { KENNEDY_TRIAL_PRICE_COP } from './checkoutReadiness';

type Payment = Pick<Order['payment'], 'method' | 'status'>;

// Only a bank transfer verified by BOLT qualifies. A zero balance alone proves nothing.
export function approvedTransfer(payment: Payment) {
  return payment.status === 'APROBADO' &&
    (payment.method === 'WOMPI_PSE' || payment.method === 'WOMPI_BANCOLOMBIA');
}

// Only the server stamps this exception on the private checkout. It waives collection
// for this shipment without recording a bank approval, including after a restart.
export function isKennedyTrialTransfer(order: Order) {
  const { payment, kennedyShippingTrial: trial, items, totals } = order;
  return trial?.assumedTransfer === true && trial.fastPreparation === true &&
    payment.method === 'KENNEDY_TRIAL_TRANSFER' && payment.status === 'PENDIENTE' &&
    payment.cashToCollect === 0 && payment.cashSettled === false && !payment.transactionId &&
    !!order.kennedyCheckoutInvite && order.kennedyAutoCargo === true && order.cargoPackageCheck === true &&
    !order.cargoTrialState && !order.deliveryReview && !order.demoCustomerCheckout &&
    order.storeId === (trial.engativa ? 'HUB_ALAMOS' : 'HUB_KENNEDY') && order.deliveryMode === 'TURBO' && !order.scheduledWindow &&
    !order.parentOrderId && !order.shipmentId && !order.isSplitOrder && !order.childShipments?.length &&
    items.length === 1 && items[0].quantity === 1 && !items[0].requiresPrescription &&
    items[0].productId === trial.productId && items[0].price === KENNEDY_TRIAL_PRICE_COP &&
    Number.isSafeInteger(trial.unitPriceCOP) && trial.unitPriceCOP > 0 &&
    totals.subtotal === KENNEDY_TRIAL_PRICE_COP && totals.total === KENNEDY_TRIAL_PRICE_COP &&
    totals.discount === 0 && totals.shipping === 0 && totals.serviceFee === 0 && totals.tip === 0;
}

export function allowsCargoPrepaidDelivery(order: Order) {
  return approvedTransfer(order.payment) || isKennedyTrialTransfer(order);
}

export function cargoHandshakeCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{3,6}$/.test(value) ? value : undefined;
}

export function usesCargoDelivery(run?: DispatchRun) {
  const booking = run?.external;
  // A cancelled or rejected external attempt can remain on a reassigned fleet run.
  if (run?.providerId === 'OWN' && run.driverId &&
    (booking?.status === 'CANCELLED' || booking?.status === 'REJECTED')) return false;
  return !booking?.simulation && (booking?.providerId === 'rappi-cargo' || run?.providerId === 'rappi-cargo');
}
