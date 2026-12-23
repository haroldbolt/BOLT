import type { Product, Store } from '../types';
import type { TransportAttributes } from '../types/transport';
import { saleVariant } from './variantCommerce';

type VerifiedVariant = {
  productId: string;
  presentation: string;
  sku: string;
  priceCOP: number;
  stockByStore: Record<string, number>;
  locations: string[];
  transport: TransportAttributes;
};
const pilotStores = new Set(['HUB_KENNEDY', 'HUB_SUBA', 'HUB_ALAMOS']);
const pilotPrice = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 19600;

// Offline snapshot of Shopify's available quantities. No write, reservation or API call to Shopify.
export class ShopifyPilot {
  private rows = new Map<string, VerifiedVariant>();

  constructor(raw: string, products: Product[], stores: Store[]) {
    let data;
    try { data = JSON.parse(raw); }
    catch { throw new Error('JSON de catálogo piloto inválido'); }
    if (data?.source !== 'Shopify Admin, Agrocentro Pets' || data.currency !== 'COP' ||
        data.weightSource !== 'inventoryItem.measurement.weight' ||
        data.inventorySource !== 'inventoryItem.inventoryLevels.quantities.available' ||
        typeof data.checkedAt !== 'string' || !Number.isFinite(Date.parse(data.checkedAt)) ||
        !data.locations || !Array.isArray(data.items)) {
      throw new Error('Fuente de catálogo piloto inválida');
    }
    const verifiedStores = stores.filter((s): s is Store & {shopifyLocationGid: string} => pilotStores.has(s.id) && s.isActive &&
      s.verificationStatus === 'VERIFIED' && !!s.shopifyLocationGid && /^gid:\/\/shopify\/Location\/[1-9]\d*$/.test(s.shopifyLocationGid) &&
      s.shopifyLocationGid === data.locations[s.id]);
    const ambiguous = new Set<string>();
    const seen = new Set<string>();
    for (const item of data.items) {
      if (seen.has(item?.variantId)) ambiguous.add(item?.variantId);
      seen.add(item?.variantId);
    }
    const owners = new Map<string, Product>();
    for (const p of products) for (const v of p.presentaciones ?? []) {
      if (owners.has(v.varianteId)) ambiguous.add(v.varianteId);
      owners.set(v.varianteId, p);
    }
    for (const item of data.items) {
      if (!item || ambiguous.has(item.variantId) ||
          !/^gid:\/\/shopify\/Product\/[1-9]\d*$/.test(item.productId) ||
          !/^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/.test(item.variantId) ||
          !pilotPrice(item.priceCOP) || !Number.isSafeInteger(item.weightGrams) ||
          item.weightGrams <= 0 || item.weightGrams >= 1000) continue;
      const p = owners.get(item.variantId);
      const v = p?.presentaciones?.find(v => v.varianteId === item.variantId);
      if (!p || !v || p.id !== item.productId) continue;
      const stockByStore: Record<string, number> = {};
      const locations: string[] = [];
      for (const store of verifiedStores) {
        const qty = item.stockByStore?.[store.id];
        if (!v.bodegaIds.includes(store.shopifyLocationGid) || !Number.isSafeInteger(qty) || qty <= 0) continue;
        stockByStore[store.id] = qty;
        locations.push(store.shopifyLocationGid);
      }
      if (!locations.length) continue;
      // Reserve the whole courier bag and 1 kg of capacity. Neither is a measured package size.
      const transport = {
        weightGrams: item.weightGrams, packagingGrams: 1000 - item.weightGrams,
        dimensionsCm: [43, 43, 43] as [number, number, number], spaceAllocation: 'EXCLUSIVE_COURIER_BAG' as const,
        bulky: false, lightMarginEligible: false,
      };
      this.rows.set(item.variantId, { productId: p.id, presentation: item.presentation, sku: item.sku,
        priceCOP: item.priceCOP, stockByStore, locations, transport });
    }
  }

  match(p: Product, id: string) {
    const row = this.rows.get(id);
    if (!row || row.productId !== p.id || p.status !== 'ACTIVE' ||
        p.requiresPrescription !== false || p.temperatureColdChain !== false ||
        p.storageCondition === 'CADENA_FRIO_2_8') return;
    const v = p.presentaciones?.find(v => v.varianteId === id);
    if (v && row.presentation === v.nombre && (row.sku || '') === (v.sku || '') &&
        row.locations.every(gid => v.bodegaIds.includes(gid))) return row;
  }

  publicProducts(products: Product[]): Product[] {
    return products.flatMap(p => {
      // Index zero has the historical product ID. Never shift other variants into that slot.
      const variants = (p.presentaciones ?? []).map(v => {
        const row = this.match(p, v.varianteId);
        if (!row || v.price === undefined || !pilotPrice(v.price)) return { ...v, price: 0, originalPrice: undefined,
          discountPercent: undefined, transport: undefined, stockByStore: {}, reservedStockByStore: {}, bodegaIds: [] };
        const ids = Object.keys(row.stockByStore);
        const stockByStore = Object.fromEntries(ids.map(id => [id, v.stockByStore?.[id] ?? 0]));
        const reservedStockByStore = Object.fromEntries(ids.map(id => [id, v.reservedStockByStore?.[id] ?? 0]));
        return { ...v, price: v.price, bodegaIds: row.locations, stockByStore, reservedStockByStore };
      });
      const active = variants.filter(v => v.price > 0);
      if (!active.length) return [];
      const choice = active.find(v => Object.keys(v.stockByStore).some(id =>
        v.stockByStore[id] > v.reservedStockByStore[id])) ?? active[0];
      const sale = saleVariant({ ...p, presentaciones: variants }, choice.varianteId);
      return [{ ...p, presentaciones: variants, bodegaIds: [...new Set(active.flatMap(v => v.bodegaIds))],
        price: sale.price, originalPrice: sale.originalPrice, discountPercent: sale.discountPercent,
        stockByStore: sale.stockByStore, reservedStockByStore: sale.reservedStockByStore,
        presentation: sale.presentation, transport: sale.transport, weightKg: sale.weightKg,
        image: sale.image, sku: sale.sku, unitPriceText: sale.unitPriceText, commerceRevision: sale.commerceRevision }];
    });
  }
}
