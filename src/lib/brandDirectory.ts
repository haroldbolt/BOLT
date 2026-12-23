import source from '../data/brandDirectory.json';
import type {MainCategory, Product, Store} from '../types';
import {withoutRedundantCatalogCards} from './catalogDuplicates';

// Navigation only: Marcas is not a product category or a change to inventory.
export type CatalogSection = MainCategory | 'Marcas';
export const CATALOG_SECTIONS: CatalogSection[] = ['Todo','Marcas','Perros','Gatos','Arenas','Snacks','Farmacia','Antipulgas','Higiene','Accesorios'];
export type BrandEntry = {id:string;name:string;group:string;image:string|null;source?:string;match:{vendor?:string;tags?:string[]};count:number};
export const normalizeBrand = (value:string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es').replace(/[^a-z0-9]/g,'');

function brandRule({ match }: Pick<BrandEntry,'match'>) {
  if (match.vendor) {
    const key = normalizeBrand(match.vendor);
    return (vendor: string) => vendor === key;
  }
  const required = (match.tags ?? []).map(normalizeBrand);
  return (_vendor: string, tags: Set<string>) => required.length > 0 && required.every(tag => tags.has(tag));
}
const rules = source.entries.map(brandRule);
export function matchesBrand(product:Product, entry:Pick<BrandEntry,'match'>) {
  if (entry.match.vendor) return normalizeBrand(product.brand) === normalizeBrand(entry.match.vendor);
  return brandRule(entry)(normalizeBrand(product.brand), new Set((product.tags ?? []).map(normalizeBrand)));
}
export function activeCatalog(products:Product[], store?:Store|null) {
  return products.filter(p=>(!p.status||p.status==='ACTIVE') && (!store || !p.bodegaIds || p.bodegaIds.includes(store.id) || !!store.shopifyLocationGid && p.bodegaIds.includes(store.shopifyLocationGid)));
}
export function orderablePresentation(p:Product, storeId?:string) {
  return p.presentaciones?.some(v=>v.transport && (v.price ?? 0)>0 &&
    (storeId ? [storeId] : Object.keys(v.stockByStore ?? {})).some(id=>
      (v.stockByStore?.[id] ?? 0) > (v.reservedStockByStore?.[id] ?? 0)));
}
export function customerCatalog(products:Product[], store?:Store|null) {
  const cards = withoutRedundantCatalogCards(activeCatalog(products,store),store?.id);
  if (!cards.some(p=>p.commercialCatalog)) return cards;
  const ready: Product[] = [], pending: Product[] = [];
  for (const p of cards) (orderablePresentation(p,store?.id) ? ready : pending).push(p);
  return [...ready,...pending];
}
export function catalogBrands(products:Product[], store?:Store|null):BrandEntry[] {
  const visible=customerCatalog(products,store);
  const counts = rules.map(() => 0);
  const vendorCounts = new Map<string, number>();
  const remaining = new Map<string, string>();
  // Normalize each product once. A product can belong to several tag-based collections.
  for (const product of visible) {
    const vendor = normalizeBrand(product.brand);
    const tags = new Set((product.tags ?? []).map(normalizeBrand));
    vendorCounts.set(vendor, (vendorCounts.get(vendor) ?? 0) + 1);
    let covered = false;
    for (const [index, matches] of rules.entries()) {
      if (!matches(vendor, tags)) continue;
      counts[index]++;
      covered = true;
    }
    if (!covered && vendor && !remaining.has(vendor)) remaining.set(vendor, product.brand);
  }
  const entries:BrandEntry[] = source.entries.map((entry, index) => ({ ...entry, count: counts[index] }))
    .filter(entry => entry.count > 0);
  for (const [key, name] of remaining) {
    const reference=source.entries.find(entry=>normalizeBrand(entry.name)===key);
    entries.push({id:`catalog-${key}`,name,group:'Otras marcas',image:reference?.image||null,source:reference?.source,match:{vendor:name},count:vendorCounts.get(key)!});
  }
  return entries;
}
