import {packagingFamily,type PackagingFamily} from './packagingProfiles';
import type {Product, Store, VariantReference} from '../types';
import {variantReference} from './variantReference';
import type {TransportAttributes} from '../types/transport';
import {validateTransportAttributes} from './transportPlanner';
import {saleVariant} from './variantCommerce';
import type {ShopifyPilot} from './shopifyPilot';

const permittedStores = new Set(['HUB_KENNEDY', 'HUB_SUBA', 'HUB_ALAMOS']);
const productId = /^gid:\/\/shopify\/Product\/[1-9]\d*$/;
const variantId = /^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/;

export type Measurement = {
  packagingProfileId?:string;packagingFamily?:PackagingFamily;weightSource?:'SHOPIFY'|'DECLARED';weightEvidence?:string;
  productId:string; presentation:string; sku:string; transport:TransportAttributes;
};

type Row = {
  reference:VariantReference;
  restricted:boolean;
  measurementAllowed:boolean;
  productId: string;
  presentation: string;
  sku: string;
  locations: string[];
  storeIds: string[];
  publishedPrice?: number;
  transport?: TransportAttributes;
};

// Physical measurements and handling approval belong to the exact presentation.
// Neither the title ("3 kg") nor the pilot's conservative bag is a measurement.
function approvedTransport(item: any, product: Product, pilot?: ShopifyPilot): TransportAttributes | undefined {
  if (!Number.isSafeInteger(item.weightGrams) || item.weightGrams <= 0 ||
      product.requiresPrescription !== false || product.temperatureColdChain !== false ||
      product.storageCondition === 'CADENA_FRIO_2_8' || item.requiresPrescription === true ||
      item.temperatureColdChain === true) return;
  if (item.transport === undefined) {
    const bag = pilot?.match(product, item.variantId)?.transport;
    if (bag?.weightGrams === item.weightGrams) return bag;
    return;
  }
  const t = item.transport;
  if (item.requiresPrescription !== false || item.temperatureColdChain !== false ||
      !validateTransportAttributes(t) || t.weightGrams !== item.weightGrams || t.spaceAllocation ||
      t.weightGrams + t.packagingGrams > 50_000) return;
  return {weightGrams: t.weightGrams, packagingGrams: t.packagingGrams, dimensionsCm: t.dimensionsCm,
    bulky: t.bulky, lightMarginEligible: false};
}

export class ShopifyCommercial {
  private rows = new Map<string, Row>();
  readonly checkedAt: number;

  constructor(raw: string, products: Product[], stores: Store[], pilot?: ShopifyPilot) {
    let data;
    try { data = JSON.parse(raw); } catch { throw Error('Archivo comercial de Shopify inválido.'); }
    this.checkedAt = Date.parse(data?.checkedAt);
    if (data?.shop !== '1c76bc-08.myshopify.com' || data.source !== 'Shopify Admin, Agrocentro Pets' ||
        data.currency !== 'COP' || data.weightSource !== 'inventoryItem.measurement.weight' ||
        typeof data.checkedAt !== 'string' || !Number.isFinite(this.checkedAt) || this.checkedAt > Date.now() ||
        !Array.isArray(data.items) || !data.items.length || !data.locations) throw Error('Origen comercial de Shopify inválido.');
    const sites = stores.filter((s): s is Store & {shopifyLocationGid:string} =>
      permittedStores.has(s.id) && s.isActive && s.verificationStatus === 'VERIFIED' &&
      !!s.shopifyLocationGid && /^gid:\/\/shopify\/Location\/[1-9]\d*$/.test(s.shopifyLocationGid));
    if (!sites.length || new Set(sites.map(s=>s.shopifyLocationGid)).size !== sites.length ||
        sites.some(s=>data.locations[s.id] !== s.shopifyLocationGid)) throw Error('Sedes comerciales de Shopify sin verificar.');
    const owners = new Map<string, Product>();
    for (const p of products) for (const v of p.presentaciones ?? []) {
      if (!variantId.test(v.varianteId)) continue;
      if (owners.has(v.varianteId)) throw Error('Identificador de presentación local ambiguo.');
      owners.set(v.varianteId, p);
    }
    const seen = new Set<string>();
    for (const item of data.items) {
      if (!item || !productId.test(item.productId) || !variantId.test(item.variantId) ||
          seen.has(item.variantId)) throw Error('Presentación comercial inválida o repetida.');
      seen.add(item.variantId);
      const p = owners.get(item.variantId);
      const v = p?.presentaciones?.find(v=>v.varianteId===item.variantId);
      if (!p || !v || p.status !== 'ACTIVE' || p.id !== item.productId || v.nombre !== item.presentation ||
          (v.sku ?? '') !== item.sku) continue;
      // The reference file identifies the presentation only. Stock, reservations,
      // pricing and promotions belong to BOLT Admin, including explicit zeros.
      const assigned = sites.filter(site=>v.bodegaIds.includes(site.shopifyLocationGid));
      // Separate, frozen price list from the existing BOLT storefront. Ignore
      // any price or quantity supplied on the Shopify presentation.
      const published = data.boltPublishedPrices?.[v.varianteId];
      this.rows.set(v.varianteId, {
        reference:variantReference(p,v,item.weightGrams),
        restricted:item.requiresPrescription===true || item.temperatureColdChain===true,
        measurementAllowed:item.requiresPrescription===false && item.temperatureColdChain===false,
        productId: p.id, presentation: v.nombre, sku: item.sku,
        publishedPrice:Number.isSafeInteger(published) && published>0 ? published : undefined,
        locations:assigned.map(site=>site.shopifyLocationGid), storeIds:assigned.map(site=>site.id),
        transport:approvedTransport(item, p, pilot)});
    }
    if (!this.rows.size) throw Error('El archivo comercial no coincide con el catálogo de BOLT.');
  }

  // Only the audited Admin ledger can supply an override. Do not trust a card's
  // weight, a parsed title, or an arbitrary transport field on a product.
  private readMeasurement?: (id:string)=>Measurement|undefined;
  useMeasurements(read:(id:string)=>Measurement|undefined) {
    this.readMeasurement=read;
  }

  match(p: Product, id: string, includeOverweightForEditor = false) {
    const row = this.rows.get(id);
    if (!row || p.status !== 'ACTIVE' || p.id !== row.productId) return;
    const v = p.presentaciones?.find(v=>v.varianteId===id);
    if (!v || v.nombre !== row.presentation || (v.sku ?? '') !== row.sku ||
        !row.locations.every(gid=>v.bodegaIds.includes(gid))) return;
    if (row.restricted || p.requiresPrescription !== false || p.temperatureColdChain !== false ||
        p.storageCondition === 'CADENA_FRIO_2_8') return {...row, restricted:true, transport:undefined};
    const measurement = this.readMeasurement?.(id);
    if (measurement) {
      const t=measurement.transport;
      const referenceWeight=measurement.weightSource==='SHOPIFY'?row.reference.shopifyGrams:row.reference.labelGrams;
      const profileCurrent=!measurement.packagingProfileId || (!row.reference.conflict && referenceWeight===t.weightGrams && packagingFamily(p)===measurement.packagingFamily);
      const verified=profileCurrent && row.measurementAllowed && measurement.productId===p.id && measurement.presentation===row.presentation &&
        measurement.sku===row.sku && validateTransportAttributes(t) && !t.spaceAllocation &&
        (includeOverweightForEditor || t.weightGrams+t.packagingGrams<=50_000);
      return {...row,transport:verified ? t : undefined};
    }
    return row;
  }

  publicProducts(products: Product[]): Product[] {
    return products.flatMap(p=>{
      // Keep even an empty index zero: historical carts use the parent ID for this slot.
      let matched = false;
      const variants = (p.presentaciones ?? []).map(v=>{
        const row = this.match(p, v.varianteId);
        if (row) matched = true;
        const ids = row?.storeIds ?? [];
        return {...v, commercialListing: row ? true as const : undefined, price: row ? v.price ?? 0 : 0,
          originalPrice: row ? v.originalPrice : undefined, discountPercent: row ? v.discountPercent : undefined,
          catalogReference: !row?.transport && v.price && v.price>0 ? row?.reference : undefined,
          transport: row?.transport, bodegaIds: row?.locations ?? [],
          stockByStore: Object.fromEntries(ids.map(id=>[id, Math.max(0, v.stockByStore?.[id] ?? 0)])),
          reservedStockByStore: Object.fromEntries(ids.map(id=>[id, v.reservedStockByStore?.[id] ?? 0]))};
      });
      if (!matched) return [];
      const available = variants.filter(v=>v.price && Object.keys(v.stockByStore).some(id=>v.stockByStore[id]>v.reservedStockByStore[id]));
      const choice = available.find(v=>v.transport) ?? available[0] ?? variants.find(v=>v.price) ?? variants[0];
      const base = {...p, commercialCatalog: true as const, presentaciones: variants, originalPrice: undefined, discountPercent: undefined};
      const sale = saleVariant(base, choice.varianteId);
      return [{...base, bodegaIds:[...new Set(variants.flatMap(v=>v.bodegaIds))], price:sale.price,
        originalPrice:sale.originalPrice, discountPercent:sale.discountPercent,
        stockByStore:sale.stockByStore, reservedStockByStore:sale.reservedStockByStore, presentation:sale.presentation,
        catalogReference:sale.catalogReference, transport:sale.transport, weightKg:sale.weightKg, image:sale.image, sku:sale.sku,
        unitPriceText:sale.unitPriceText, commerceRevision:sale.commerceRevision}];
    });
  }
}
