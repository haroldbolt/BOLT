import fs from 'fs';
import { catalogCacheTtlMs, catalogFileVersion } from './catalogCache';
import path from 'path';
import { Product, Store, MainCategory, Species, PharmacySubcategory, ProductPresentation } from '../types';
import { INITIAL_STORES, INITIAL_PRODUCTS } from '../data/seedData';
import { isFleaTreatment, matchesCatalogCategory } from './catalogCategories';

export interface LocalCatalogSummary {
  totalProductosAgrupados: number;
  totalVariantes: number;
  totalBodegas: number;
  productosActivos: number;
  bodegas: Array<{
    id: string;
    boltId: string;
    name: string;
    isActive: boolean;
  }>;
}

export interface RawLocalVariant {
  varianteId: string;
  nombre: string;
  sku: string;
  foto: string;
  bodegaIds: string[];
}

export interface RawLocalProduct {
  productoId: string;
  nombre: string;
  handle: string;
  status: string;
  vendor: string;
  productType: string;
  tags: string[];
  descripcion: string;
  foto: string;
  bodegaIds: string[];
  presentaciones: RawLocalVariant[];
}

export interface RawLocalBodega {
  id: string;
  boltId: string;
  name: string;
  isActive: boolean;
  fulfillsOnlineOrders: boolean;
  address: any;
}

// References verified against Gabrica Colombia. Prices are in COP.
const gabricaHillSizes: Readonly<Record<string, {
  placeholder: string;
  keepOriginal?: boolean;
  sizes: Array<{ sku: string; nombre: string; price: number; imageId?: number }>;
}>> = {
  '9524005634328': {
    placeholder: '49236159267096',
    sizes: [
      { sku: '11001011', nombre: '3,5 lb', price: 105997, imageId: 160245 },
      { sku: '11001012', nombre: '17,6 lb', price: 381120, imageId: 160252 },
    ],
  },
  '9524025524504': {
    placeholder: '49236322713880',
    sizes: [{ sku: '11001006', nombre: '8 lb', price: 0 }],
  },
  '9524022214936': {
    placeholder: '49236295450904',
    keepOriginal: true,
    sizes: [{ sku: '11001093', nombre: '8,5 lb', price: 307319, imageId: 160511 }],
  },
  '9524764868888': {
    placeholder: '49238550020376',
    sizes: [
      { sku: '11001098', nombre: '6,3 lb', price: 231840, imageId: 160538 },
      { sku: '11001099', nombre: '14,1 lb', price: 463439, imageId: 160544 },
    ],
  },
};

function addVerifiedHillSizes(product: RawLocalProduct, variants: ProductPresentation[]): ProductPresentation[] {
  const correction = gabricaHillSizes[product.productoId.replace('gid://shopify/Product/', '')];
  const original = variants[0];
  if (!correction || variants.length !== 1 ||
      original.varianteId !== `gid://shopify/ProductVariant/${correction.placeholder}` ||
      original.nombre !== '0' || original.sku) {
    return variants;
  }

  // A generic listing does not identify which package is actually on hand.
  const sizes = correction.sizes.map(({ sku, nombre, price, imageId }) => ({
    varianteId: `gabrica-${sku}`,
    sku,
    nombre,
    price,
    foto: imageId ? `https://gabrica.vtexassets.com/arquivos/ids/${imageId}-500-auto` : original.foto,
    bodegaIds: original.bodegaIds,
    stockByStore: {},
    reservedStockByStore: {},
  }));
  if (correction.keepOriginal) {
    // Preserve the existing 24 lb sale ID, inventory and administrative edits.
    return [{ ...original, nombre: '24 lb' }, ...sizes];
  }
  return sizes;
}

export class LocalCatalogService {
  private rawProducts: RawLocalProduct[] = [];
  private summary: LocalCatalogSummary | null = null;
  private productsCache: Product[] = [];
  private storesCache: Store[] = [];
  private sourceVersion?: string;
  private checkAfter = 0;

  constructor(
    private readonly basePath = path.join(process.cwd(), 'src', 'data', 'catalogo-local'),
    private readonly ttlMs = catalogCacheTtlMs(),
    private readonly now = Date.now,
    private readonly commercial = false,
  ) {
    this.loadCatalog();
  }

  private ensureFresh(): void {
    if (this.now() >= this.checkAfter) this.loadCatalog();
  }

  // Revalidar por archivo evita reconstruir miles de presentaciones si la fuente no cambió.
  public loadCatalog(): void {
    const productosPath = path.join(this.basePath, 'productos.json');
    const bodegasPath = path.join(this.basePath, 'bodegas.json');
    const resumenPath = path.join(this.basePath, 'resumen.json');
    this.checkAfter = this.now() + this.ttlMs;

    try {
      const version = [productosPath, bodegasPath, resumenPath].map(catalogFileVersion).join('|');
      if (version === this.sourceVersion) return;

      const rawProducts: RawLocalProduct[] = JSON.parse(fs.readFileSync(productosPath, 'utf8'));
      const rawBodegas: RawLocalBodega[] = JSON.parse(fs.readFileSync(bodegasPath, 'utf8'));
      if (!Array.isArray(rawProducts) || !Array.isArray(rawBodegas)) throw new Error('Formato de catálogo inválido');
      const summary = fs.existsSync(resumenPath) ? JSON.parse(fs.readFileSync(resumenPath, 'utf8')) : null;
      const stores = this.buildStoresCache(rawBodegas);
      const products = this.buildProductsCache(rawProducts);

      // Publicar catálogo, sedes y resumen juntos tras completar toda la lectura.
      this.rawProducts = rawProducts;
      this.summary = summary;
      this.storesCache = stores;
      this.productsCache = products;
      this.sourceVersion = version;
    } catch (error) {
      console.error('[Catálogo Local] Error al cargar catálogo local:', (error as Error).message);
    }
  }

  private buildStoresCache(rawBodegas: RawLocalBodega[]): Store[] {
    // Mantener las coordenadas, direcciones y reglas existentes al asociar las bodegas por ID
    return INITIAL_STORES.map(baseStore => {
      const match = rawBodegas.find(
        b => b.boltId === baseStore.id || b.id === baseStore.shopifyLocationGid
      );

      return {
        ...baseStore,
        // Conservar deshabilitada la ubicación inactiva
        isActive: baseStore.isActive && (match ? match.isActive : true),
        shopifyLocationGid: match ? match.id : baseStore.shopifyLocationGid,
        name: match ? (baseStore.id === 'HUB_FONTIBON' ? 'Carrera 73a #2-27 (Inactiva)' : baseStore.name) : baseStore.name,
      };
    });
  }

  private buildProductsCache(rawProducts: RawLocalProduct[]): Product[] {
    // 1. Productos operacionales semilla con inventario real, precios verificados en COP y fichas técnicas
    const storeGids = [
      'HUB_KENNEDY',
      'HUB_ALAMOS',
      'HUB_SUBA',
      'HUB_CENTRO',
      'gid://shopify/Location/115617857816',
      'gid://shopify/Location/115617890584',
      'gid://shopify/Location/115617923352',
      'gid://shopify/Location/115676021016',
    ];

    const operationalProducts: Product[] = INITIAL_PRODUCTS.map(op => ({
      ...op,
      status: op.status || 'ACTIVE',
      bodegaIds: op.bodegaIds && op.bodegaIds.length > 0 ? op.bodegaIds : storeGids,
      presentaciones: op.presentaciones && op.presentaciones.length > 0 ? op.presentaciones : [
        {
          varianteId: `var-${op.id}`,
          nombre: op.presentation || 'Unidad estándar',
          sku: op.sku,
          foto: op.image,
          bodegaIds: storeGids,
        },
      ],
    }));

    // 2. Mapeo de los productos del catálogo local estructurado (3.830 agrupados)
    const rawCatalogProducts: Product[] = rawProducts.map(p => {
      const tags = p.tags || [];
      const tagsLower = tags.map(t => t.toLowerCase());
      const typeLower = (p.productType || '').toLowerCase();

      // Categoría
      let category: MainCategory = 'Alimentos';
      let pharmacySubcategory: PharmacySubcategory | undefined = undefined;

      const isPharmacy =
        typeLower.includes('farmacia') ||
        isFleaTreatment({ category: p.productType }) ||
        tagsLower.some(t => t.includes('farmacia') || t.includes('medicamento') || t.includes('antipulgas') || t.includes('salud'));

      if (isPharmacy) {
        category = 'Farmacia';
        if (isFleaTreatment({ productoId: p.productoId, name: p.nombre, category: p.productType, tags })) {
          pharmacySubcategory = 'Antipulgas y garrapatas';
        } else if (tagsLower.some(t => t.includes('desparasit'))) {
          pharmacySubcategory = 'Desparasitación';
        } else if (tagsLower.some(t => t.includes('dermato') || t.includes('piel'))) {
          pharmacySubcategory = 'Dermatología';
        } else if (tagsLower.some(t => t.includes('digestiv') || t.includes('estomago'))) {
          pharmacySubcategory = 'Cuidado digestivo';
        } else if (tagsLower.some(t => t.includes('vitamina') || t.includes('suplemento'))) {
          pharmacySubcategory = 'Vitaminas y suplementos';
        } else {
          pharmacySubcategory = 'Medicamentos veterinarios';
        }
      } else if (tagsLower.some(t => t.includes('arena') || t.includes('arenero'))) {
        category = 'Arenas';
      } else if (tagsLower.some(t => t.includes('snack') || t.includes('premio') || t.includes('galleta'))) {
        category = 'Snacks';
      } else if (tagsLower.some(t => t.includes('higiene') || t.includes('shampoo') || t.includes('toall'))) {
        category = 'Higiene';
      } else if (tagsLower.some(t => t.includes('accesorio') || t.includes('arnes') || t.includes('collar') || t.includes('juguete'))) {
        category = 'Accesorios';
      } else if (tagsLower.some(t => t.includes('perro') || t.includes('canino'))) {
        category = 'Perros';
      } else if (tagsLower.some(t => t.includes('gato') || t.includes('felino'))) {
        category = 'Gatos';
      }

      // Especie
      let species: Species = 'Ambos';
      const hasDog = tagsLower.some(t => t.includes('perro') || t.includes('canino') || t.includes('cachorro'));
      const hasCat = tagsLower.some(t => t.includes('gato') || t.includes('felino') || t.includes('gatito'));
      if (hasDog && !hasCat) species = 'Perro';
      else if (hasCat && !hasDog) species = 'Gato';

      const requiresPrescription = tagsLower.some(
        t => t.includes('receta') || t.includes('formula') || t.includes('prescrip')
      );

      // Presentaciones (variantes)
      const originalVariants: ProductPresentation[] = (p.presentaciones || []).map(v => ({
        varianteId: v.varianteId,
        nombre: v.nombre,
        sku: v.sku,
        foto: v.foto,
        bodegaIds: v.bodegaIds || [],
      }));

      // Foto principal: producto o primera variante
      // A display correction must not replace a Shopify variant ID or remap its stock.
      const presentaciones = this.commercial ? originalVariants : addVerifiedHillSizes(p, originalVariants);
      const primaryPhoto = presentaciones[0]?.varianteId.startsWith('gabrica-')
        ? presentaciones[0].foto || p.foto || ''
        : p.foto || presentaciones[0]?.foto || '';

      // Stock por bodega: productos de catálogo sin inventario asignado se marcan en 0
      const stockByStore: Record<string, number> = {
        HUB_KENNEDY: 0,
        HUB_ALAMOS: 0,
        HUB_SUBA: 0,
        HUB_CENTRO: 0,
        HUB_FONTIBON: 0,
      };
      const reservedStockByStore: Record<string, number> = {
        HUB_KENNEDY: 0,
        HUB_ALAMOS: 0,
        HUB_SUBA: 0,
        HUB_CENTRO: 0,
        HUB_FONTIBON: 0,
      };

      const primaryPresentationName = presentaciones[0]?.nombre || 'Unidad';

      return {
        id: p.productoId,
        productoId: p.productoId,
        ...(this.commercial && {catalogProductType:p.productType}),
        sku: presentaciones[0]?.sku || `SKU-${p.productoId.slice(-8)}`,
        name: p.nombre, // Conserva nombres originales
        brand: p.vendor || 'Bolt Pets',
        species,
        category,
        pharmacySubcategory,
        requiresPrescription,
        storageCondition: 'LUGAR_FRESCO_Y_SECO',
        temperatureColdChain: false,
        price: 0, // No inventa precios para catálogo referencial
        presentation: primaryPresentationName,
        weightKg: 0,
        image: primaryPhoto,
        gallery: [...new Set(presentaciones.map(pr => pr.foto).filter(Boolean))],
        description: p.descripcion || '',
        stockByStore,
        reservedStockByStore,
        rating: this.commercial ? 0 : 4.8,
        reviewsCount: this.commercial ? 0 : 14,
        tags,
        status: p.status, // ACTIVE / ARCHIVED / DRAFT
        bodegaIds: p.bodegaIds || [], // Ubicaciones donde existe
        presentaciones, // Variantes agrupadas
      };
    });

    // Combinar: productos operacionales primero para posibilitar compras reales en sedes habilitadas
    return this.commercial ? rawCatalogProducts : [...operationalProducts, ...rawCatalogProducts];
  }

  public getProductById(id: string): Product | undefined {
    this.ensureFresh();
    if (!id) return undefined;
    return this.productsCache.find(p =>
      p.id === id ||
      p.productoId === id ||
      p.sku === id ||
      (p.presentaciones && p.presentaciones.some(v => v.varianteId === id || v.sku === id))
    );
  }

  public getSummary(): LocalCatalogSummary {
    this.ensureFresh();
    if (this.summary) return this.summary;
    return {
      totalProductosAgrupados: this.rawProducts.length,
      totalVariantes: this.getTotalVariantsCount(),
      totalBodegas: this.storesCache.length,
      productosActivos: this.rawProducts.filter(p => p.status === 'ACTIVE').length,
      bodegas: this.storesCache.map(s => ({
        id: s.shopifyLocationGid || s.id,
        boltId: s.id,
        name: s.name,
        isActive: s.isActive,
      })),
    };
  }

  public getTotalVariantsCount(): number {
    this.ensureFresh();
    return this.rawProducts.reduce((acc, p) => acc + (p.presentaciones?.length || 0), 0);
  }

  public getStores(): Store[] {
    this.ensureFresh();
    return this.storesCache;
  }

  /**
   * Obtiene el catálogo filtrado según reglas de negocio:
   * - Para clientes: solo productos ACTIVE.
   * - Por sede: Organiza los productos según bodegaIds. Una lista vacía NO significa disponibilidad en todas las bodegas.
   * - Búsqueda y categoría.
   */
  public getCatalog(options?: {
    storeId?: string;
    category?: string;
    species?: string;
    q?: string;
    onlyActiveForCustomer?: boolean;
    page?: number;
    limit?: number;
  }): { products: Product[]; totalCount: number; activeCount: number } {
    this.ensureFresh();
    const {
      storeId,
      category,
      species,
      q,
      onlyActiveForCustomer = true,
      page = 1,
      limit = 100,
    } = options || {};

    let list = [...this.productsCache];

    // 4. Para clientes muestra productos ACTIVE
    if (onlyActiveForCustomer) {
      list = list.filter(p => p.status === 'ACTIVE');
    }

    // 3. Organiza los productos según bodegaIds. Una lista vacía no significa disponibilidad en todas las bodegas.
    if (storeId) {
      const targetGid = this.storesCache.find(store=>store.id===storeId)?.shopifyLocationGid || storeId;
      list = list.filter(p => {
        const bIds = p.bodegaIds || [];
        if (bIds.length === 0) return false; // Lista vacía NO significa disponibilidad en todas las bodegas
        return bIds.includes(targetGid) || bIds.includes(storeId);
      });
    }

    // Filtros de categoría y especie
    if (category && category !== 'Todo') {
      list = list.filter(p => matchesCatalogCategory(p, category));
    }
    if (species && species !== 'Todos') {
      list = list.filter(p => p.species === species || p.species === 'Ambos');
    }

    // Búsqueda por texto
    if (q) {
      const queryStr = String(q).toLowerCase();
      list = list.filter(p =>
        p.name.toLowerCase().includes(queryStr) ||
        p.brand.toLowerCase().includes(queryStr) ||
        p.sku.toLowerCase().includes(queryStr) ||
        p.tags.some(t => t.toLowerCase().includes(queryStr))
      );
    }

    const totalCount = list.length;
    const activeCount = list.filter(p => p.status === 'ACTIVE').length;

    // Paginación si se especifica
    if (limit && limit > 0) {
      const startIndex = (page - 1) * limit;
      list = list.slice(startIndex, startIndex + limit);
    }

    return { products: list, totalCount, activeCount };
  }

  public getAllGroupedProducts(): Product[] {
    this.ensureFresh();
    return this.productsCache;
  }
}

export const localCatalogService = new LocalCatalogService(undefined, undefined, undefined,
  !!process.env.BOLT_SHOPIFY_CATALOG_FILE);
