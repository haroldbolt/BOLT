import type {DeliveryQuote} from './deliveryService';

// Only the private, single-item Kennedy trial uses this price. Cargo's fee is separate.
export const KENNEDY_TRIAL_PRICE_COP = 1_000;

export function hasKennedyFreeShipping(charges: DeliveryQuote['charges']) {
  return charges?.mode === 'TURBO' && charges.subtotal === KENNEDY_TRIAL_PRICE_COP && charges.discount === 0 &&
    charges.freeShippingFrom === 0 && charges.ownShipping === 0 && charges.externalShipping === 0 &&
    charges.shipping === 0 && charges.serviceFee === 0 && charges.total === KENNEDY_TRIAL_PRICE_COP;
}

export function hasConfirmedDeliveryQuote(quote?:DeliveryQuote|null) {
  return !!quote?.confirmationToken && !!quote.basketValidated && !!quote.transportPlan?.feasible && !!quote.charges;
}
/** A server-priced tariff can be shown before capacity confirmation; it never authorizes dispatch. */
export function visibleDeliveryCharges(quote:DeliveryQuote|null|undefined, subtotal:number) {
  const charges=quote?.charges;
  if(!quote || !charges || charges.subtotal!==subtotal ||
    ![charges.subtotal,charges.shipping,charges.serviceFee,charges.total].every(value=>Number.isFinite(value)&&value>=0)) return undefined;
  if (quote.shippingOnlyTrial === true) {
    if (!hasConfirmedDeliveryQuote(quote) || quote.cargoOwnerTest || (quote.assumedTransfer && !quote.cargoDuringPreparation) ||
        (quote.assignedStoreId !== 'HUB_KENNEDY' && !(quote.assumedTransfer && quote.assignedStoreId === 'HUB_ALAMOS')) || quote.recommendedMode !== 'TURBO' ||
        !quote.availableModes?.turbo || quote.transportPlan?.shipments?.length !== 1 ||
        !hasKennedyFreeShipping(charges)) return undefined;
    return charges;
  }
  if ((charges.discount !== undefined && charges.discount !== 0) ||
      Math.abs(charges.total-(charges.subtotal+charges.shipping+charges.serviceFee))>0.001) return undefined;
  if(hasConfirmedDeliveryQuote(quote) || (quote.reasonCode==='TRANSPORT_DATA_PENDING' && quote.inventoryValidated && charges.mode)) return charges;
  return undefined;
}
export const DELIVERY_DATA_UNAVAILABLE = 'Por ahora no podemos confirmar la entrega con estas presentaciones. Puedes cambiar el carrito o volver a consultar la disponibilidad.';
export const REVIEW_MESSAGE='Puedes enviar tu pedido para que la sede confirme la entrega. No se realizará ningún cobro ni se reservará un horario. Cualquier cambio en la modalidad o el costo requerirá tu aceptación.';
export function deliveryStatusMessage(quote:DeliveryQuote) {
  return quote.reasonCode==='TRANSPORT_DATA_PENDING' ? DELIVERY_DATA_UNAVAILABLE : quote.message;
}
