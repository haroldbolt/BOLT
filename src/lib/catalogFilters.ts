import type { Product, ProductFilterState } from '../types';
import { presentationOptions } from './presentationSelection';
import { variantReference } from './variantReference';

function inRange(value: number | undefined, min: number | null, max: number | null) {
  if (min === null && max === null) return true;
  return value !== undefined && Number.isFinite(value) && value > 0 &&
    (min === null || value >= min) && (max === null || value <= max);
}

export function filterCatalog(products: Product[], filters: ProductFilterState) {
  const { brands, minPrice, maxPrice, minWeightKg, maxWeightKg } = filters;
  const byPrice = minPrice !== null || maxPrice !== null;
  const byWeight = minWeightKg !== null || maxWeightKg !== null;
  if (!byPrice && !byWeight && !brands.length) return products;

  const selectedBrands = new Set(brands);
  return products.filter(product => {
    if (selectedBrands.size && !selectedBrands.has(product.brand)) return false;
    if (!byPrice && !byWeight) return true;
    const variants = product.presentaciones;
    if (!variants?.length) {
      return inRange(product.price, minPrice, maxPrice) && inRange(product.weightKg, minWeightKg, maxWeightKg);
    }

    // Keep the original card and variant order intact for selection and cart IDs.
    return presentationOptions(product).some(option => {
      const price = option.price ?? (option === variants[0] ? product.price : undefined);
      if (!inRange(price, minPrice, maxPrice)) return false;
      if (!byWeight) return true;

      // Catalog mass is for search only. Never infer a shipping weight or
      // substitute the parent weight for a different presentation.
      const ref = option.catalogReference ?? variantReference(product, option, undefined);
      const grams = ref.labelGrams ?? option.transport?.weightGrams ?? ref.shopifyGrams;
      const kg = grams !== undefined ? grams / 1000 :
        variants.length === 1 && !product.commercialCatalog ? product.weightKg : undefined;
      return inRange(kg, minWeightKg, maxWeightKg);
    });
  });
}
