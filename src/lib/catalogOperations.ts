import {packagingFamily,validatePackagingProfile,PACKAGING_TEMPLATES,type PackagingProfile} from './packagingProfiles';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Product, Store, Order } from '../types';
import { validateTransportAttributes } from './transportPlanner';
import { ShopifyCommercial, type Measurement } from './shopifyCommercial';
import { ShopifyPilot } from './shopifyPilot';
import { saleVariant, salesCatalog, validOriginalPrice } from './variantCommerce';

type Actor = { email: string; name: string; id?: string };
type Numbers = Record<string, number>;
type Effect = { sold: number; reserved: number };
export type PriceSource = {
  shop: string; currency: string; complete: boolean; completedAt: string;
  variants: Array<{ id: string; sku?: string | null; title: string; price: string | null; compareAtPrice?: string | null; product: { id: string; title: string; handle: string } }>;
};
type Value = { productId: string; variantId: string; price: number; originalPrice?: number | null; stock: Numbers; reserved: Numbers; delta: Numbers; revision: number; demoInventory?: true };
type PricePlan = { status: string; reason?: string; before: number; rawConsulted?: string | null; consulted?: number; applied?: number; source?: string; sourceId?: string; method?: string; revision?: number; previousPromotion?: { originalPrice?: number | null } };
type StockPlan = { storeId: string; storeName: string; status: string; before?: number; after?: number; reserved?: number; reason?: string; reversed?: boolean };
type Row = { key: string; productId: string; product: string; variantId: string; variant: string; sku: string; price: PricePlan; stocks: StockPlan[]; done: boolean };
export type CatalogBatch = { id: string; kind?: 'INVENTORY_ONLY'; inventoryDelta?: number; createdAt: string; actor: Actor; reason: string; source: { shop: string; currency: string; consultedAt: string; sha256: string }; backupPath: string; rows: Row[]; status: string; audit: Array<{ at: string; actor: Actor; action: string; count: number }> };
type DemoInventory = {
  batchId: string;
  stockPerStore: number;
  storeIds: string[];
  products: number;
  variants: number;
  rows: number;
  changedRows: number;
  appliedAt: string;
};
type State = { packagingProfiles?: Record<string,PackagingProfile>; measurements?: Record<string,Measurement>; version: 1; values: Record<string, Value>; baselineEffects: Record<string, Effect>; batches: Record<string, CatalogBatch>; audit: any[]; demoInventory?: DemoInventory };
const copy = <T>(v:T):T => structuredClone(v);
const hash = (v: unknown) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const keyFor = (p: string, v: string) => JSON.stringify([p,v]);
const effectKey = (p:string,s:string) => JSON.stringify([p,s]);

// Orders are the durable source of reservation/delivery effects. No order is rewritten.
export function orderEffects(orders: Order[]): Record<string, Effect> {
  const effects: Record<string, Effect> = {};
  for(const order of orders) {
    const shipments = order.childShipments?.length ? order.childShipments : [order];
    for(const shipment of shipments) for(const item of shipment.items || []) {
      const key = effectKey(item.productId, order.storeId);
      const e = effects[key] ||= {sold:0,reserved:0};
      if(shipment.fulfillmentStatus === 'ENTREGADO') e.sold += item.quantity;
      else if(shipment.fulfillmentStatus !== 'CANCELADO' || shipment.physicalReturnPending) e.reserved += item.quantity;
    }
  }
  return effects;
}

export function parseCOP(raw: unknown, currency: string): number | null {
  // Shopify Money uses a decimal point, never locale thousands separators.
  if(currency !== 'COP' || typeof raw !== 'string' || !/^\d+(\.\d{1,2})?$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 && n <= Number.MAX_SAFE_INTEGER / 100 ? n : null;
}

export class CatalogOperations {
  private state?: State;
  private pilot?: ShopifyPilot | ShopifyCommercial;
  private publicView?: { base: Product[]; state?: State; orderRevision: number; products: Product[] };

  /** Read-only projection for the public listing. Checkout continues to build its own live projection. */
  public publicCatalog(orderRevision: number): readonly Product[] {
    const base = this.options.products();
    const view = this.publicView;
    if (view && view.base === base && view.state === this.state && view.orderRevision === orderRevision) return view.products;
    const products = this.getPublicProducts();
    this.publicView = {base, state:this.state, orderRevision, products};
    return products;
  }

  constructor(private options: { file: string; products: () => Product[]; stores: () => Store[]; orders: () => Order[]; demo?: boolean }) {
    if(fs.existsSync(options.file)) this.state = JSON.parse(fs.readFileSync(options.file,'utf8'));
  }
  private persist(next: State) {
    fs.mkdirSync(path.dirname(this.options.file),{recursive:true, mode:0o700});
    const temporary = this.options.file + '.tmp';
    const fd=fs.openSync(temporary,'w',0o600);
    try { fs.writeFileSync(fd,JSON.stringify(next)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary,this.options.file);
    this.state=next; // Commit effects and completion markers together, only after durable write.
  }
  private fresh(): State { return {version:1,values:{},baselineEffects:orderEffects(this.options.orders()),batches:{},audit:[]}; }
  private ensureValue(state: State, p:Product, variantId:string): Value {
    const k=keyFor(p.id,variantId);
    if(!state.values[k]) {
      const v=saleVariant(p,variantId);
      state.values[k]={productId:p.id,variantId,price:v.price,stock:copy(v.stockByStore||{}),reserved:copy(v.reservedStockByStore||{}),delta:{},revision:0};
    }
    return state.values[k];
  }
  private current(p:Product, variantId:string, state:State|undefined, effects:Record<string,Effect>) {
    const sale=saleVariant(p,variantId), value=state?.values[keyFor(p.id,variantId)];
    const commercial = this.pilot instanceof ShopifyCommercial;
    // Only the legacy private pilot overlays its test amounts on the ledger.
    const row = this.pilot instanceof ShopifyPilot ? this.pilot.match(p, variantId) : undefined;
    const localPrice = value?.price ?? sale.price;
    const price = row && value?.revision === 0 ? row.priceCOP
      : this.pilot instanceof ShopifyCommercial && value?.revision === 0 && localPrice === 0
        ? this.pilot.match(p, variantId)?.publishedPrice ?? 0 : localPrice;
    const originalPrice = validOriginalPrice(price, value?.originalPrice === undefined ? sale.originalPrice : value.originalPrice);
    const discountPercent = originalPrice ? Math.round((1 - price / originalPrice) * 100) : undefined;
    if(!value || !state) return {...sale,originalPrice,discountPercent,commerceRevision:hash({price,originalPrice,stock:sale.stockByStore,reserved:sale.reservedStockByStore})};
    const stock:Numbers={}, reserved:Numbers={};
    const storeIds=new Set([...Object.keys(value.stock),...Object.keys(value.delta),...Object.keys(value.reserved),...this.options.stores().map(s=>s.id)]);
    for(const id of storeIds) {
      const e=effects[effectKey(sale.id,id)] || {sold:0,reserved:0};
      const b=state.baselineEffects[effectKey(sale.id,id)] || {sold:0,reserved:0};
      // An explicit edit (even zero) takes priority over the snapshot. Live orders
      // remain authoritative, including holds that predate the first pilot startup.
      const projected = row && !Object.hasOwn(value.delta, id) ? row.stockByStore[id] : undefined;
      stock[id]=(projected ?? value.stock[id] ?? 0)+(value.delta[id]||0)-(e.sold-b.sold);
      reserved[id]=Math.max(row || commercial ? e.reserved : 0,(value.reserved[id]||0)+e.reserved-b.reserved);
    }
    return {...sale,price,originalPrice,discountPercent,stockByStore:stock,reservedStockByStore:reserved,commerceRevision:hash({revision:value.revision,stock,reserved,price,originalPrice})};
  }
  public initializeOrderTracking(shopifyPilot?: string, commercial?: ShopifyCommercial) {
    if (commercial && (shopifyPilot !== undefined || this.options.demo || this.state?.demoInventory ||
        Object.values(this.state?.values ?? {}).some(v=>v.demoInventory))) {
      throw Error('El catálogo comercial requiere una instalación sin inventario de demostración.');
    }
    this.pilot = commercial ?? (shopifyPilot === undefined || this.options.demo ? undefined :
      new ShopifyPilot(shopifyPilot, this.options.products(), this.options.stores()));
    commercial?.useMeasurements(id=>this.state?.measurements?.[id]);
    this.publicView = undefined;
    if(this.state) return;
    const state=this.fresh();
    for(const p of this.options.products()) {
      for(const id of p.presentaciones?.length ? p.presentaciones.map(v=>v.varianteId) : [p.id]) this.ensureValue(state,p,id);
    }
    this.persist(state); // Establish a durable baseline, no stock adjustment or price import.
  }
  public hasDemoInventory() {
    return !!this.options.demo && !!this.state?.demoInventory;
  }
  public getProducts(): Product[] {
    const effects=orderEffects(this.options.orders());
    const baseProducts=this.options.products();
    // Register products added later before they can receive orders. Their initial state
    // must not remain a transient catalog object after the first batch migration.
    if(this.state) {
      const additions=baseProducts.flatMap(p=>(p.presentaciones?.length?p.presentaciones:[{varianteId:p.id}]).filter(v=>!this.state!.values[keyFor(p.id,v.varianteId)]).map(v=>({p,v})));
      if(additions.length) {
        const next=copy(this.state);
        for(const {p,v} of additions) {
          this.ensureValue(next,p,v.varianteId);
          const id=saleVariant(p,v.varianteId).id;
          for(const store of this.options.stores()) {
            const k=effectKey(id,store.id);next.baselineEffects[k]=effects[k]||{sold:0,reserved:0};
          }
        }
        this.persist(next);
      }
    }
    return baseProducts.map(p=>{
      const variants=p.presentaciones?.length ? p.presentaciones : [{varianteId:p.id,nombre:p.presentation,sku:p.sku,foto:p.image,bodegaIds:p.bodegaIds||Object.keys(p.stockByStore),transport:p.transport}];
      const projections = variants.map(v => ({ variant: v, current: this.current(p, v.varianteId, this.state, effects) }));
      const demoStores = this.options.demo && this.state?.demoInventory?.storeIds;
      const assignedDemoStores = new Set<string>();
      const presentaciones = projections.map(({variant, current}) => {
        const applied = demoStores && this.state?.values[keyFor(p.id, variant.varianteId)]?.demoInventory;
        if (applied) demoStores.forEach(id => assignedDemoStores.add(id));
        const row = this.pilot instanceof ShopifyCommercial
          ? this.pilot.match(p, variant.varianteId, true) : this.pilot?.match(p, variant.varianteId);
        return {
          ...variant, ...(this.pilot instanceof ShopifyCommercial ? {
            transport:row?.transport, catalogReference:row && 'reference' in row && !row.transport && current.price>0 ? row.reference : undefined
          } : row && {transport: row.transport}), price:current.price, originalPrice:current.originalPrice, discountPercent:current.discountPercent,
          stockByStore:current.stockByStore, reservedStockByStore:current.reservedStockByStore, commerceRevision:current.commerceRevision,
          ...(applied && { bodegaIds: [...new Set([...(variant.bodegaIds ?? []), ...demoStores])] }),
        };
      });
      const first = projections[0].current;
      return {...p,price:first.price,originalPrice:first.originalPrice,discountPercent:first.discountPercent,stockByStore:first.stockByStore,reservedStockByStore:first.reservedStockByStore,commerceRevision:first.commerceRevision,presentaciones,
        ...(assignedDemoStores.size > 0 && { bodegaIds: [...new Set([...(p.bodegaIds ?? []), ...assignedDemoStores])] })};
    });
  }
  public recordMeasurement(productId:string, variantId:string, transport:unknown, previous:unknown, actor:Actor) {
    if (!(this.pilot instanceof ShopifyCommercial) || !this.state || !validateTransportAttributes(transport) ||
        transport.spaceAllocation) throw Error('Registra las medidas reales de la presentación.');
    const product=this.options.products().find(p=>p.id===productId);
    const row=product && this.pilot.match(product,variantId,true);
    if(!row || row.restricted || !row.measurementAllowed) throw Error('Presentación sin verificar o con condiciones especiales de transporte.');
    if(JSON.stringify(previous ?? null)!==JSON.stringify(row.transport ?? null))
      throw Error('Las medidas cambiaron. Actualiza la presentación.');
    const measured={weightGrams:transport.weightGrams, packagingGrams:transport.packagingGrams,
      dimensionsCm:transport.dimensionsCm, bulky:transport.bulky, lightMarginEligible:false, kind:transport.kind};
    const next=copy(this.state);
    (next.measurements??={})[variantId]={productId,presentation:row.presentation,sku:row.sku,transport:measured};
    next.audit.push({at:new Date().toISOString(),actor:{id:actor.id,name:actor.name,email:actor.email},
      action:'MEASURE_VARIANT',productId,variantId,before:row.transport,after:measured});
    this.persist(next);
    return this.getProducts().find(p=>p.id===productId)!;
  }
  public packagingReview() {
    const profiles=Object.values(this.state?.packagingProfiles??{});
    const candidates=this.options.products().flatMap(p=>{
      const family=packagingFamily(p);
      if(!family || !(this.pilot instanceof ShopifyCommercial))return [];
      return (p.presentaciones??[]).flatMap(v=>{
        const row=(this.pilot as ShopifyCommercial).match(p,v.varianteId,true);
        if(!row)return [];
        const ref=row.reference;
        return [{productId:p.id,variantId:v.varianteId,name:p.name,presentation:v.nombre,family,
          shopifyGrams:ref.shopifyGrams,declaredGrams:family==='ANTIPULGAS'?undefined:ref.labelGrams,
          revision:hash({row,measurement:this.state?.measurements?.[v.varianteId]}),
          pending:!row.transport, restricted:row.restricted || !row.measurementAllowed,
          conflict:ref.conflict===true}];
      });
    });
    return {profiles,templates:PACKAGING_TEMPLATES,candidates};
  }
  public savePackagingProfile(value:any, confirmed:unknown, actor:Actor) {
    if(!(this.pilot instanceof ShopifyCommercial) || !this.state || confirmed!==true || !validatePackagingProfile(value))
      throw Error('Confirma un empaque verificado, su fuente y el límite de 50 kg con embalaje.');
    const data={name:value.name.trim(),family:value.family,maxProductGrams:value.maxProductGrams,
      packagingGrams:value.packagingGrams,dimensionsCm:value.dimensionsCm,evidence:value.evidence.trim()};
    const id=hash(data);
    if(this.state.packagingProfiles?.[id])return this.state.packagingProfiles[id];
    const profile:PackagingProfile={...data,id,createdAt:new Date().toISOString()};
    const next=copy(this.state);
    (next.packagingProfiles??={})[id]=profile;
    next.audit.push({at:profile.createdAt,actor,action:'CREATE_PACKAGING_PROFILE',profile});
    this.persist(next);
    return profile;
  }
  public applyPackagingProfile(input:any,actor:Actor) {
    if(!(this.pilot instanceof ShopifyCommercial) || !this.state || input?.confirmed!==true ||
      !Array.isArray(input.items) || !input.items.length || input.items.length>5000 ||
      !['SHOPIFY','DECLARED'].includes(input.weightSource) || typeof input.evidence!=='string' ||
      input.evidence.trim().length<8 || input.evidence.length>2000)
      throw Error('Confirma la fuente de los pesos y la compatibilidad física de las presentaciones seleccionadas.');
    const profile=this.state.packagingProfiles?.[input.profileId];
    if(!profile)throw Error('Selecciona un perfil verificado.');
    const candidates=new Map(this.packagingReview().candidates.map(c=>[c.variantId,c]));
    const seen=new Set<string>();const next=copy(this.state);
    const applied:string[]=[];const pending:{variantId:string;reason:string}[]=[];
    for(const item of input.items){
      if(!item || typeof item.variantId!=='string' || seen.has(item.variantId))throw Error('Selección duplicada o inválida.');
      seen.add(item.variantId);
      const c=candidates.get(item.variantId);
      const old=next.measurements?.[item.variantId];
      const grams=c && (input.weightSource==='SHOPIFY'?c.shopifyGrams:c.declaredGrams);
      // Replaying the same confirmed batch does not overwrite individual measurements or audit twice.
      if(old?.packagingProfileId===profile.id && old.transport.weightGrams===grams &&
        old.packagingFamily===c?.family && old.weightSource===input.weightSource && old.weightEvidence===input.evidence.trim() && c && !c.restricted && !c.conflict)continue;
      if(!c || c.revision!==item.revision)throw Error('Las referencias cambiaron. Recarga antes de aplicar el perfil.');
      let reason='';
      if(c.family!==profile.family)reason='Familia incompatible';
      else if(c.restricted)reason='Condiciones de manejo pendientes';
      else if(!c.pending)reason='Conserva su ficha existente';
      else if(c.conflict)reason='Pesos contradictorios';
      else if(!grams)reason='Peso sin confirmar';
      else if(grams>profile.maxProductGrams || grams+profile.packagingGrams>50000)reason='Supera la capacidad del perfil';
      if(reason){pending.push({variantId:item.variantId,reason});continue;}
      const p=this.options.products().find(p=>p.id===c.productId)!;
      const row=this.pilot.match(p,c.variantId,true)!;
      (next.measurements??={})[c.variantId]={productId:p.id,presentation:row.presentation,sku:row.sku,
        packagingProfileId:profile.id,packagingFamily:profile.family,weightSource:input.weightSource,weightEvidence:input.evidence.trim(),
        transport:{weightGrams:grams!,packagingGrams:profile.packagingGrams,dimensionsCm:profile.dimensionsCm,bulky:false,lightMarginEligible:false}};
      applied.push(c.variantId);
    }
    if(applied.length){next.audit.push({at:new Date().toISOString(),actor,action:'APPLY_PACKAGING_PROFILE',profileId:profile.id,
      weightSource:input.weightSource,evidence:input.evidence.trim(),variantIds:applied});this.persist(next);}
    return {applied,pending};
  }
  public getPublicProducts(): Product[] {
    const products = this.getProducts();
    return this.pilot ? this.pilot.publicProducts(products) : products;
  }
  public commercialAdminProducts(orderRevision:number): Product[] {
    // Keep unpriced, unstocked and unmeasured presentations editable, including
    // in multi-size products whose first slot carries the historical product ID.
    return this.publicCatalog(orderRevision).flatMap(p=>(p.presentaciones ?? [])
      .filter(v=>v.commercialListing).map(v=>saleVariant(p,v.varianteId)));
  }
  public getSalesProducts(): Product[] {
    // Only hydrate shippable presentations on each quote. Always re-read reservations.
    const commercial = this.pilot;
    if (commercial instanceof ShopifyCommercial) {
      const effects = orderEffects(this.options.orders());
      const sales: Product[] = [];
      for (const product of this.options.products()) {
        for (const v of product.presentaciones ?? []) {
          const row = commercial.match(product, v.varianteId);
          if (!row?.transport) continue;
          const sale = this.current(product, v.varianteId, this.state, effects);
          if (!Number.isSafeInteger(sale.price) || sale.price <= 0) continue;
          const stockByStore = Object.fromEntries(row.storeIds.map(id=>[id,Math.max(0,sale.stockByStore[id] ?? 0)]));
          sales.push({...sale, stockByStore, commercialCatalog:true, bodegaIds:row.locations,
            transport:row.transport, weightKg:row.transport.weightGrams / 1000});
        }
      }
      return sales;
    }
    const sales = salesCatalog(this.getPublicProducts());
    return this.pilot ? sales.filter(s => s.price > 0) : sales;
  }
  public shopifyPilotCount() { return this.pilot ? this.getSalesProducts().length : 0; }

  // Record an adjustment against the durable base, not the temporary pilot projection.
  private previousDelta(value: Value, p: Product, id: string): number {
    if (Object.hasOwn(value.delta, id)) return value.delta[id];
    const projected = this.pilot instanceof ShopifyPilot ? this.pilot.match(p, value.variantId)?.stockByStore[id] : undefined;
    return projected === undefined ? 0 : projected - (value.stock[id] || 0);
  }
  public getBatch(id:string) { const b=this.state?.batches[id]; if(!b) throw new Error('Lote no encontrado'); return copy(b); }
  public listBatches() {return Object.values(this.state?.batches||{}).map(b=>({id:b.id,status:b.status,createdAt:b.createdAt,total:b.rows.length,completed:b.rows.filter(r=>r.done).length}));}
  public getAuditLog() {return [...(this.state?.audit||[]),...Object.values(this.state?.batches||{}).flatMap(b=>b.audit.map((a,i)=>({...a,id:`${b.id}:${i}`,timestamp:a.at,productName:`Lote ${b.id}`,details:{batchId:b.id,count:a.count,reason:b.reason}})))];}
  private rejectExternalBatch(batch?: CatalogBatch) {
    if (this.pilot instanceof ShopifyCommercial && batch?.kind !== 'INVENTORY_ONLY')
      throw Error('En el catálogo comercial, usa BOLT Admin para editar precios y cantidades.');
  }
  public prepareInventory(id:string, delta:number, actor:Actor, reason:string):CatalogBatch {
    actor={email:actor.email,name:actor.name};
    if(!/^[a-zA-Z0-9_-]{6,100}$/.test(id))throw new Error('ID de lote inválido');
    if(!Number.isSafeInteger(delta)||delta<1||delta>1000000)throw new Error('El ajuste debe ser un entero positivo de hasta 1000000 unidades vendibles');
    if(typeof reason!=='string'||reason.trim().length<10||reason.length>500)throw new Error('Indica el motivo autorizado del ajuste (10 a 500 caracteres)');
    reason=reason.trim();
    const digest=hash({kind:'INVENTORY_ONLY',delta,reason});
    if(this.state?.batches[id]) {
      const existing=this.state.batches[id];
      if(existing.kind!=='INVENTORY_ONLY'||existing.source.sha256!==digest)throw new Error('El ID ya pertenece a otra operación; reanuda el lote original');
      return this.getBatch(id);
    }
    const products=this.getProducts(),stores=this.options.stores(),next=copy(this.state||this.fresh());
    const rows:Row[]=products.flatMap(p=>(p.presentaciones||[]).map(v=>{
      const value=this.ensureValue(next,p,v.varianteId),associations=new Set(v.bodegaIds||[]);
      return {key:keyFor(p.id,v.varianteId),productId:p.id,product:p.name,variantId:v.varianteId,variant:v.nombre,sku:v.sku,
        price:{status:'NOT_REQUESTED',before:v.price ?? value.price,reason:'Solo inventario; precio conservado'},
        stocks:stores.filter(s=>s.isActive&&(associations.has(s.id)||!!s.shopifyLocationGid&&associations.has(s.shopifyLocationGid))).map(s=>({storeId:s.id,storeName:s.name,status:'PENDING'})),done:false};
    }));
    const backupPath=path.join(path.dirname(this.options.file),'backups',id);
    fs.mkdirSync(backupPath,{recursive:true,mode:0o700});
    // Refuse to overwrite a conflicting interrupted preparation; no adjustment yet.
    for(const [name,data] of Object.entries({'catalog-before.json':{products,stores,orderEffects:orderEffects(this.options.orders()),ordersSha256:hash(this.options.orders())},'operations-before.json':this.state||null})) {
      const target=path.join(backupPath,name),serialized=JSON.stringify(data);
      if(fs.existsSync(target)){if(fs.readFileSync(target,'utf8')!==serialized)throw new Error('Respaldo existente no coincide: revisa la preparación interrumpida');}
      else {const fd=fs.openSync(target,'wx',0o600);try{fs.writeFileSync(fd,serialized);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
    }
    const createdAt=new Date().toISOString();
    const batch:CatalogBatch={id,kind:'INVENTORY_ONLY',inventoryDelta:delta,createdAt,actor,reason:`Ajuste manual autorizado de +${delta} unidades vendibles por variante y bodega asociada. ${reason}. No es conteo físico ni consulta de stock Shopify.`,
      source:{shop:'BOLT_ADMIN',currency:'COP',consultedAt:createdAt,sha256:digest},backupPath,rows,status:'PREPARED',audit:[{at:createdAt,actor,action:'PREPARE_MANUAL_INVENTORY',count:rows.length}]};
    next.batches[id]=batch;this.persist(next);return copy(batch);
  }
  public prepare(id:string, source:PriceSource, actor:Actor, inventoryDelta:0|6=6): CatalogBatch {
    actor={email:actor.email,name:actor.name};
    this.rejectExternalBatch();
    if(inventoryDelta!==0&&inventoryDelta!==6)throw new Error('El lote permite +6 o solo precios (0)');
    if(!/^[a-zA-Z0-9_-]{6,100}$/.test(id)) throw new Error('ID de lote inválido');
    if(!source.complete || !Array.isArray(source.variants) || !source.shop || !Number.isFinite(Date.parse(source.completedAt))) throw new Error('Se necesita una consulta Shopify completa y fechada');
    const digest=hash(source);
    if(this.state?.batches[id]) {
      if(this.state.batches[id].source.sha256!==digest || (this.state.batches[id].inventoryDelta??6)!==inventoryDelta) throw new Error('El ID ya pertenece a otra fuente u operación; reanuda el lote original');
      return this.getBatch(id);
    }
    const products=this.getProducts(), stores=this.options.stores(), next=copy(this.state||this.fresh());
    const byId=new Map<string,PriceSource['variants']>(); const bySku=new Map<string,PriceSource['variants']>();
    for(const v of source.variants) {byId.set(v.id,[...(byId.get(v.id)||[]),v]);if(v.sku) bySku.set(v.sku,[...(bySku.get(v.sku)||[]),v]);}
    const boltSkuCounts=new Map<string,number>();
    for(const p of products) for(const v of p.presentaciones||[]) if(v.sku) boltSkuCounts.set(v.sku,(boltSkuCounts.get(v.sku)||0)+1);
    const rows:Row[]=[];
    for(const p of products) for(const v of p.presentaciones||[]) {
      const value=this.ensureValue(next,p,v.varianteId);
      const price:PricePlan={status:'PENDING',before:v.price ?? value.price,revision:value.revision};
      let matches=byId.get(v.varianteId)||[];
      let method='SHOPIFY_VARIANT_ID';
      if(!matches.length) {
        method='UNIQUE_EXACT_SKU'; matches=v.sku && boltSkuCounts.get(v.sku)===1 ? bySku.get(v.sku)||[] : [];
      }
      const match=matches.length===1 ? matches[0] : undefined;
      if(match && p.id.startsWith('gid://shopify/Product/') && match.product.id!==p.id) {
        price.status='SKIPPED';price.reason='Identificador de variante pertenece a otro producto';
      } else if(!match) {
        price.status='SKIPPED';price.reason=matches.length>1 || (v.sku && ((bySku.get(v.sku)?.length||0)>1 || (boltSkuCounts.get(v.sku)||0)>1)) ? 'SKU o ID duplicado/ambiguo' : 'Sin correspondencia inequívoca';
      } else {
        const n=parseCOP(match.price,source.currency);
        price.rawConsulted=match.price;
        price.source=`https://${source.shop}/admin/products/${match.product.id.split('/').pop()}/variants/${match.id.split('/').pop()}`;
        price.sourceId=match.id;price.method=method;
        if(n===null) {price.status='SKIPPED';price.reason=source.currency!=='COP'?'Moneda distinta de COP':'Precio de venta ausente, inválido o no positivo';}
        else price.consulted=n;
      }
      const associations=new Set(v.bodegaIds || []);
      const stocks=inventoryDelta===0?[]:stores.filter(s=>s.isActive && (associations.has(s.id)||!!s.shopifyLocationGid&&associations.has(s.shopifyLocationGid))).map(s=>({storeId:s.id,storeName:s.name,status:'PENDING'}));
      rows.push({key:keyFor(p.id,v.varianteId),productId:p.id,product:p.name,variantId:v.varianteId,variant:v.nombre,sku:v.sku,price,stocks,done:false});
    }
    const backupPath=path.join(path.dirname(this.options.file),'backups',id);
    fs.mkdirSync(backupPath,{recursive:true,mode:0o700});
    // Recovery data before any write. Orders are not copied or modified.
    const writeBackup=(file:string,contents:unknown)=>{const target=path.join(backupPath,file);const data=JSON.stringify(contents);if(fs.existsSync(target)){if(fs.readFileSync(target,'utf8')!==data)throw new Error('Respaldo existente no coincide: revisa la preparación interrumpida');}else fs.writeFileSync(target,data,{flag:'wx',mode:0o600});};
    writeBackup('catalog-before.json',{products,stores,orderEffects:orderEffects(this.options.orders()),ordersSha256:hash(this.options.orders())});
    writeBackup('operations-before.json',this.state||null);
    const batch:CatalogBatch={id,createdAt:new Date().toISOString(),actor,reason:'Ajuste manual autorizado de +6 unidades vendibles por variante y bodega asociada; no es conteo físico ni stock Shopify',source:{shop:source.shop,currency:source.currency,consultedAt:source.completedAt,sha256:digest},backupPath,rows,status:'PREPARED',audit:[]};
    batch.inventoryDelta=inventoryDelta;
    if(inventoryDelta===0)batch.reason='Actualización de precios desde Shopify, sin ajuste de inventario';
    next.batches[id]=batch;this.persist(next);return copy(batch);
  }
  public apply(id:string, actor:Actor, limit=100): CatalogBatch {
    actor={email:actor.email,name:actor.name};
    const next=copy(this.state!);const batch=next?.batches[id];if(!batch) throw new Error('Lote no encontrado');
    this.rejectExternalBatch(batch);
    if(batch.status.startsWith('REVERS')) throw new Error('Lote en reversión: no se puede volver a aplicar');
    const delta=batch.inventoryDelta??6; // Backward compatible with existing +6 batches.
    const base=new Map(this.options.products().map(p=>[p.id,p]));const effects=orderEffects(this.options.orders());const stores=this.options.stores();
    const pending=batch.rows.filter(r=>!r.done).slice(0,Math.max(1,Math.min(500,limit)));
    for(const row of pending) {
      const p=base.get(row.productId), v=p?.presentaciones?.length?p.presentaciones.find(v=>v.varianteId===row.variantId):p&&row.variantId===p.id?{bodegaIds:p.bodegaIds||Object.keys(p.stockByStore||{})}:undefined;
      if(!p||!v) {row.stocks.forEach(s=>{s.status='SKIPPED';s.reason='Variante eliminada desde la preparación'});row.price.status='SKIPPED';row.price.reason='Variante eliminada';row.done=true;continue;}
      const value=next.values[row.key];const current=this.current(p,row.variantId,next,effects);
      for(const stock of row.stocks) {
        const store=stores.find(s=>s.id===stock.storeId);
        const associated=store && ((v.bodegaIds||[]).includes(store.id)||!!store.shopifyLocationGid&&(v.bodegaIds||[]).includes(store.shopifyLocationGid));
        if(!store?.isActive || !associated) {stock.status='SKIPPED';stock.reason='Bodega inactiva o asociación retirada';continue;}
        stock.before=current.stockByStore[store.id]||0;stock.reserved=current.reservedStockByStore[store.id]||0;
        const nextDelta = this.previousDelta(value,p,store.id) + delta;
        if(!Number.isSafeInteger(stock.before)||stock.before<0||!Number.isSafeInteger(stock.reserved)||stock.reserved<0||!Number.isSafeInteger(stock.before+delta)||!Number.isSafeInteger(nextDelta)) {stock.status='SKIPPED';stock.reason='Existencia/reserva inválida o ajuste fuera del rango seguro';continue;}
        value.delta[store.id]=nextDelta;stock.after=stock.before+delta;stock.status='APPLIED';
      }
      if(row.price.status==='PENDING') {
        if(value.revision!==row.price.revision || current.price!==row.price.before) {row.price.status='SKIPPED';row.price.reason='Precio modificado desde la preparación';}
        else {
          const changed = row.price.consulted !== current.price;
          if (changed) {
            row.price.previousPromotion = { originalPrice: value.originalPrice };
            value.originalPrice = null;
          }
          value.price = row.price.consulted!;
          value.revision++;
          row.price.applied = value.price;
          row.price.revision = value.revision;
          row.price.status = changed ? 'APPLIED' : 'UNCHANGED';
        }
      }
      row.done=true;
    }
    if(pending.length) batch.audit.push({at:new Date().toISOString(),actor,action:batch.kind==='INVENTORY_ONLY'?`APPLY_MANUAL_PLUS_${delta}_INVENTORY_ONLY`:'APPLY_MANUAL_PLUS_6_AND_SHOPIFY_PRICES',count:pending.length});
    batch.status=batch.rows.every(r=>r.done)?'COMPLETED':'RUNNING';
    this.persist(next);return copy(batch);
  }
  public edit(productId:string, params:{variantId?:string;priceCOP?:number;originalPriceCOP?:number|null;stockByStore?:Numbers;expectedRevision?:string;reason?:string},actor:Actor):Product {
    actor={email:actor.email,name:actor.name,...(actor.id?{id:actor.id}:{})};
    const p=this.getProducts().find(p=>p.id===productId);if(!p) throw new Error('Producto no encontrado');
    const variantId=params.variantId||p.presentaciones?.[0]?.varianteId||p.id;
    const v=p.presentaciones?.find(v=>v.varianteId===variantId);if(!v)throw new Error('Variante no encontrada');
    if(!params.expectedRevision || params.expectedRevision!==v.commerceRevision) throw new Error('El precio o inventario cambió; recarga antes de guardar');
    if(params.priceCOP!==undefined && (!Number.isFinite(params.priceCOP)||params.priceCOP<=0))throw new Error('Precio COP inválido');
    const next=copy(this.state||this.fresh());const value=this.ensureValue(next,p,variantId);
    const current=saleVariant(p,variantId);
    const price = params.priceCOP ?? current.price;
    const originalPrice = params.originalPriceCOP !== undefined ? params.originalPriceCOP : price === current.price ? value.originalPrice : null;
    if (params.originalPriceCOP != null && validOriginalPrice(price, params.originalPriceCOP) === undefined) {
      throw new Error('El precio regular debe ser mayor que el precio promocional.');
    }
    const stockChanges: Array<{storeId:string;before:number;after:number;reserved:number}> = [];
    for(const [storeId,qty] of Object.entries(params.stockByStore||{})) {
      const s=this.options.stores().find(s=>s.id===storeId);
      if(!s?.isActive || !(v.bodegaIds.includes(storeId)||!!s.shopifyLocationGid&&v.bodegaIds.includes(s.shopifyLocationGid)))throw new Error('Bodega no asociada o inactiva');
      const before=current.stockByStore[storeId]||0;
      const reserved=current.reservedStockByStore[storeId]||0;
      if(!Number.isSafeInteger(qty)||qty<reserved)throw new Error('Existencia inválida o menor que reservas');
      value.delta[storeId]=this.previousDelta(value,p,storeId)+qty-before;
      stockChanges.push({storeId,before,after:qty,reserved});
    }
    const priceChange = price !== current.price || originalPrice !== value.originalPrice ? {
      before: current.price, after: price, originalBefore: current.originalPrice ?? null,
      originalAfter: validOriginalPrice(price, originalPrice === undefined ? current.originalPrice : originalPrice) ?? null,
    } : undefined;
    if (priceChange) {
      value.price = price;
      value.originalPrice = originalPrice;
      value.revision++;
    }
    next.audit.push({at:new Date().toISOString(),actor,action:'MANUAL_VARIANT_EDIT',productId,variantId,params,...(stockChanges.length?{stockChanges}:{}),...(priceChange?{priceChange}:{})});
    this.persist(next);return this.getProducts().find(p=>p.id===productId)!;
  }
  public reverse(id:string,actor:Actor):CatalogBatch {
    actor={email:actor.email,name:actor.name};
    const next=copy(this.state!);const batch=next?.batches[id];if(!batch)throw new Error('Lote no encontrado');
    this.rejectExternalBatch(batch);
    const delta=batch.inventoryDelta??6;
    const products=new Map(this.getProducts().map(p=>[p.id,p]));let count=0;
    for(const row of batch.rows.filter(r=>r.done)) {
      const p=products.get(row.productId),value=next.values[row.key];if(!p||!value)continue;
      const current=saleVariant(p,row.variantId);
      for(const s of row.stocks.filter(s=>s.status==='APPLIED'&&!s.reversed)) {
        if((current.stockByStore[s.storeId]||0)-(current.reservedStockByStore[s.storeId]||0)<delta) {s.reason=`Reversión pendiente: menos de ${delta} unidades disponibles`;continue;}
        value.delta[s.storeId]=(value.delta[s.storeId]||0)-delta;s.reversed=true;s.reason=undefined;count++;
      }
      if(['APPLIED','UNCHANGED'].includes(row.price.status)) {
        if(value.revision===row.price.revision && value.price===row.price.applied){
          value.price=row.price.before;
          if (row.price.previousPromotion) value.originalPrice = row.price.previousPromotion.originalPrice;
          value.revision++;
          row.price.status='REVERSED';
        }
        else row.price.reason='Reversión pendiente: precio modificado posteriormente';
      }
    }
    batch.status=batch.rows.every(r=>r.done&&r.stocks.every(s=>s.status!=='APPLIED'||s.reversed)&&!['APPLIED','UNCHANGED'].includes(r.price.status))?'REVERSED':'REVERSAL_PENDING';
    batch.audit.push({at:new Date().toISOString(),actor,action:'COMPENSATING_REVERSAL',count});this.persist(next);return copy(batch);
  }
}
