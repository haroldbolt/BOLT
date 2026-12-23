import type { Product } from '../types';
import type { DeliveryQuote, QuoteRequest } from './deliveryService';
import { saleVariant } from './variantCommerce';

export const hasSalePrice = (p: Product) => Number.isFinite(p.price) && p.price > 0;
export const pendingCommercialTransport = (p: Product) => p.commercialCatalog === true && !p.transport;

// A private invitation can restrict the entire cart. An exclusive bag in the
// commercial catalog only reserves a single courier's capacity.
export const singleUnitOnly = (item?:Product | null) => !item?.commercialCatalog && exclusiveCourierBag(item);
export const exclusiveCourierBag = (item?: Pick<Product, 'transport'> | null) =>
  item?.transport?.spaceAllocation === 'EXCLUSIVE_COURIER_BAG';

// A projected Shopify catalog preserves empty slots to keep historical sale
// IDs stable. Hide those slots in the picker, never in saleVariant's input.
export function presentationOptions(product: Product) {
  const variants = product.presentaciones || [];
  if (product.commercialCatalog) return variants.filter(v => v.commercialListing || typeof v.price === 'number' && Number.isFinite(v.price) && v.price > 0);
  return variants.some(exclusiveCourierBag)
    ? variants.filter(v => v.price !== 0 || Object.values(v.stockByStore ?? {}).some(stock => stock > 0))
    : variants;
}

export function selectedPresentation(product: Product, id?: string, storeId?: string): Product | null {
  if (!product.presentaciones?.length) return product;
  const variants = presentationOptions(product);
  if (id) return variants.some(v => v.varianteId === id) ? saleVariant(product, id) : null;
  if (variants.length === 1) return saleVariant(product, variants[0].varianteId);
  if (!variants.every(exclusiveCourierBag)) return null;
  const available = variants.filter(v => (storeId ? [storeId] : Object.keys(v.stockByStore ?? {}))
    .some(store => (v.stockByStore?.[store] ?? 0) > (v.reservedStockByStore?.[store] ?? 0)));
  return available.length === 1 ? saleVariant(product, available[0].varianteId) : null;
}

export {presentationLabel} from './variantCommerce';

export function prospectiveItems(items: NonNullable<QuoteRequest['items']>, selected: Product, quantity?: number) {
  const existing = items.find(i => i.productId === selected.id);
  const line = {productId: selected.id, quantity: quantity ?? ((existing?.quantity ?? 0) + 1)};
  return existing ? items.map(i => i === existing ? line : i) : [...items, line];
}

export function presentationAvailability(selected: Product | null, quote: DeliveryQuote | null, pending: boolean, hasDestination: boolean) {
  if (!selected) return {canAdd:false, message:'Selecciona una presentación'};
  if (!hasSalePrice(selected)) return {canAdd:false, message:'Precio pendiente de confirmar'};
  if (pendingCommercialTransport(selected)) return {canAdd:false, message:'Estamos verificando el peso y las medidas para la entrega.'};
  if (!hasDestination) return {canAdd:false, message:'Disponibilidad pendiente: confirma tu dirección'};
  if (pending) return {canAdd:false, message:'Verificando disponibilidad y entrega…'};
  if (!quote) return {canAdd:false, message:'No se pudo verificar la entrega. Reintenta.'};
  if (quote.reasonCode === 'LOCALITY_UNRESOLVED' || quote.eligibilityStatus === 'ADDRESS_NEEDS_CONFIRMATION') return {canAdd:false,message:quote.message};
  const store = quote.assignedStoreId;
  if (!store) return {canAdd:false,message:quote.message || 'Sede pendiente de confirmar'};
  // A missing association is distinct from an explicit zero. Never use the phone location or a default store.
  if (!Object.hasOwn(selected.stockByStore, store)) return {canAdd:false,message:'Presentación no disponible en la sede asignada'};
  const available = Math.max(0, selected.stockByStore[store] - (selected.reservedStockByStore[store] || 0));
  if (!available) return {canAdd:false,message:'Agotado en esta sede', available};
  if(quote.inventoryValidated && !quote.transportPlan?.feasible && ['TRANSPORT_DATA_PENDING','FLEET_CONFIGURATION_PENDING','NO_AVAILABLE_VEHICLES','PROVIDER_RESPONSE_PENDING','PROVIDER_UNAVAILABLE','INSUFFICIENT_VEHICLES','UNIT_EXCEEDS_CAPACITY'].includes(quote.reasonCode)) return {canAdd:true,message:quote.message,available};
  const modes = quote.availableModes;
  const mode = quote.recommendedMode;
  const canAdd = quote.basketValidated && (mode==='PROGRAMADO' ? modes.scheduled : mode==='TURBO' ? modes.turbo : mode==='TURBO_DIVIDIDO' ? modes.turboDividido : false);
  const message = canAdd ? mode==='TURBO' ? 'Disponible para Turbo' : mode==='TURBO_DIVIDIDO' ? 'Disponible para Turbo dividido' : 'Disponible para Programado' : quote.message;
  return {canAdd, message, available};
}
