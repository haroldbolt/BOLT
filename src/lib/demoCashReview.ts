import type { DriverProfile, Order, Product, Store } from '../types';
import type { TransportVehicle } from '../types/transport';
import { boltAdminDemoProduct } from './boltAdminDemo';
import { generateScheduledSlots } from './deliveryService';
import type { TransportContext } from './transportPlanner';

export const CASH_REVIEW_SKU = 'RDI-EFECTIVO-1KG';
export const CARGO_REVIEW_SKUS = ['RDI-CARGO-BULTO-25KG', 'RDI-CARGO-SNACK-1KG'] as const;
const storeIds = ['HUB_ALAMOS', 'HUB_KENNEDY', 'HUB_SUBA'];
const stockPerStore = 8;
const cargoReviewSkus = new Set<string>(CARGO_REVIEW_SKUS);

export function cashReviewStores(stores: Store[]) {
  return storeIds.flatMap(id => {
    const store = stores.find(candidate => candidate.id === id && candidate.isActive);
    if (!store) return [];
    return [{id, name: store.name, destination: {
      address: store.address, coordinates: store.coordinates, municipality: 'Bogotá',
    }}];
  });
}

export function cashReviewProduct(): Product {
  const fixture = boltAdminDemoProduct();
  return {
    ...fixture,
    id: CASH_REVIEW_SKU, sku: CASH_REVIEW_SKU,
    name: 'Alimento de prueba RDI', description: 'Presentación ficticia para probar el checkout en efectivo sin cobro.',
    status: 'ACTIVE', price: 59_000, bodegaIds: [...storeIds],
    stockByStore: Object.fromEntries(storeIds.map(id => [id, stockPerStore])),
    reservedStockByStore: Object.fromEntries(storeIds.map(id => [id, 0])),
    presentaciones: [{
      ...fixture.presentaciones![0], varianteId: CASH_REVIEW_SKU, sku: CASH_REVIEW_SKU, bodegaIds: [...storeIds],
    }],
  };
}

export function cargoReviewProducts(): Product[] {
  return CARGO_REVIEW_SKUS.map((sku, index) => {
    const sample = cashReviewProduct();
    const bag = index === 0;
    const transport = { ...sample.transport!, weightGrams: bag ? 25_000 : 1_000 };
    const presentation = bag ? 'Bulto de 25 kg' : 'Bolsa de 1 kg';
    return {
      ...sample, id: sku, sku, name: bag ? 'Bulto de comida de prueba' : 'Snack de prueba',
      category: bag ? 'Alimentos' : 'Snacks', price: bag ? 59_000 : 9_000,
      presentation, weightKg: transport.weightGrams / 1000, transport,
      presentaciones: [{ ...sample.presentaciones![0], varianteId: sku, sku, nombre: presentation, transport }],
    };
  });
}

export function isCashReviewSku(sku: string) {
  return sku === CASH_REVIEW_SKU || cargoReviewSkus.has(sku);
}

export function isCargoReviewBasket(items: unknown) {
  return Array.isArray(items) && items.length > 0 && items.every(item => cargoReviewSkus.has(item?.productId));
}

export function cashReviewBasket(items: unknown): 'review' | 'mixed' | undefined {
  if (!Array.isArray(items) || !items.some(item => isCashReviewSku(item?.productId))) return undefined;
  return isCargoReviewBasket(items) || items.every(item => item?.productId === CASH_REVIEW_SKU) ? 'review' : 'mixed';
}

export function isCashReviewOrder(order?: Order) {
  return order?.demoCustomerCheckout === true && cashReviewBasket(order.items) === 'review';
}

export function cargoReviewContext(stores: Store[], base: TransportContext): TransportContext {
  // This scenario only quotes synthetic loads. The demo's dispatch hold applies to all cash review purchases.
  const cargoVehicles: TransportVehicle[] = cashReviewStores(stores).map(store => ({
    driverId: 'RDI-CARGO-CAPACITY-' + store.id, enabled: true, storeIds: [store.id],
    modes: ['TURBO', 'PROGRAMADO'], maxLoadGrams: 50_000, packagingGrams: 500,
    cargoDimensionsCm: [60, 40, 35], maxVolumeCm3: 84_000, scheduledSlots: [],
  }));
  return {
    ...base, cargoVehicles, drivers: [],
    config: { ...base.config, baseLimitGrams: 50_000, lightMarginGrams: 0, maxDispatches: 3, vehicles: [], externalProviders: [] },
  };
}

// Ephemeral vehicles are visible only to a simulation quote containing exclusively this test presentation.
// Stable driver IDs keep reservations and repeat quotes consistent; nothing here starts a dispatch or writes fleet state.
export function cashReviewContext(stores: Store[], base: TransportContext, now = new Date()): TransportContext {
  const scheduledSlots = generateScheduledSlots(now).map(slot => slot.date + '|' + slot.slotId);
  const vehicles: TransportVehicle[] = [];
  const drivers: DriverProfile[] = [];
  for (const store of cashReviewStores(stores)) {
    for (let index = 1; index <= stockPerStore; index++) {
      const id = 'RDI-SIM-' + store.id + '-' + index;
      vehicles.push({
        driverId: id, enabled: true, storeIds: [store.id], modes: ['TURBO', 'PROGRAMADO'],
        maxLoadGrams: 5_000, packagingGrams: 200, cargoDimensionsCm: [60, 40, 35], maxVolumeCm3: 84_000, scheduledSlots,
      });
      drivers.push({
        id, name: 'Vehículo de prueba ' + store.name + ' ' + index, phone: '0000000000', vehiclePlate: 'SIMULADO',
        vehicleType: 'CARRO', maxWeightKg: 5, rating: 0, photo: '', operationalEligible: true,
        isOnline: true, currentStatus: 'DISPONIBLE', currentLocation: {...store.destination.coordinates, updatedAt: now.toISOString()},
        cashBalance: 0,
      });
    }
  }
  return {...base, config: {...base.config, vehicles, externalProviders: []}, drivers};
}
