import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fixtureProduct} from './transportFixtures';
import {ShopifyCommercial} from '../lib/shopifyCommercial';
import {ShopifyPilot} from '../lib/shopifyPilot';
import {CatalogOperations} from '../lib/catalogOperations';
import {presentationOptions} from '../lib/presentationSelection';
import {saleVariant} from '../lib/variantCommerce';
import type {Order, Product, Store} from '../types';

const site='HUB_SUBA', gid='gid://shopify/Location/77';
const stores=[{id:site,isActive:true,verificationStatus:'VERIFIED',shopifyLocationGid:gid}] as Store[];
const productId='gid://shopify/Product/12', variantId='gid://shopify/ProductVariant/15';
const product:Product={...fixtureProduct(productId,200), name:'Referencia ficticia', presentation:'Unidad', status:'ACTIVE', requiresPrescription:false,
  temperatureColdChain:false, price:1000, stockByStore:{HUB_SUBA:100}, reservedStockByStore:{},
  presentaciones:[{varianteId:'gid://shopify/ProductVariant/14',nombre:'Otra',foto:'',sku:'',bodegaIds:[gid]},
    {varianteId:variantId,nombre:'200 g',foto:'',sku:'XY',bodegaIds:[gid]}]};
const item={productId,variantId,presentation:'200 g',sku:'XY',weightGrams:200,priceCOP:25000,stockByStore:{[site]:2,HUB_CENTRO:900},
  requiresPrescription:false,temperatureColdChain:false,
  transport:{weightGrams:200,packagingGrams:15,dimensionsCm:[12,8,4],bulky:false,lightMarginEligible:false}};
const data={source:'Shopify Admin, Agrocentro Pets',shop:'1c76bc-08.myshopify.com',currency:'COP',
  checkedAt:new Date().toISOString(),weightSource:'inventoryItem.measurement.weight',
  inventorySource:'inventoryItem.inventoryLevels.quantities.available',locations:{[site]:gid},items:[item]};
const make=(changes:object={},pilot?:ShopifyPilot)=>new ShopifyCommercial(JSON.stringify({...data,...changes}),[product],stores,pilot);

test('Solo BOLT Admin controla precio, cantidad y reservas aunque cambie el archivo Shopify', t=>{
  const dir=mkdtempSync(join(tmpdir(),'bolt-commercial-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const orders:Order[]=[];
  const options={file:join(dir,'catalog.json'),orders:()=>orders,products:()=>[product],stores:()=>stores};
  const ops=new CatalogOperations(options);
  ops.initializeOrderTracking(undefined,make());
  const actor={name:'Admin',email:'admin@test.invalid'};
  const [empty]=ops.commercialAdminProducts(0);
  assert.equal(empty.stockByStore[site],0);
  assert.equal(empty.price,0);
  assert.equal(ops.getSalesProducts().length,0);
  ops.edit(productId,{variantId,priceCOP:23000,originalPriceCOP:28000,stockByStore:{[site]:2},expectedRevision:empty.commerceRevision},actor);
  const [card]=ops.getPublicProducts();
  assert.equal(card.price,23000);
  assert.equal(card.originalPrice,28000);
  assert.deepEqual(card.stockByStore,{[site]:2});
  assert.equal(card.presentaciones![0].price,0);
  assert.equal(presentationOptions(card).length,1);
  assert.deepEqual(ops.getSalesProducts().map(p=>p.id),[variantId]);
  orders.push({storeId:site,fulfillmentStatus:'EN_ALISTAMIENTO',items:[{productId:variantId,quantity:1}]} as Order);
  assert.equal(ops.getSalesProducts()[0].reservedStockByStore[site],1);
  orders[0].fulfillmentStatus='ENTREGADO';
  const restarted=new CatalogOperations(options);
  restarted.initializeOrderTracking(undefined,make({items:[{...item,stockByStore:{[site]:999},priceCOP:1000}]}));
  assert.equal(restarted.getSalesProducts()[0].price,23000);
  assert.equal(restarted.getSalesProducts()[0].stockByStore[site],1);
  const [after]=restarted.commercialAdminProducts(1);
  restarted.edit(productId,{variantId,stockByStore:{[site]:0},expectedRevision:after.commerceRevision},actor);
  assert.equal(restarted.getSalesProducts()[0].stockByStore[site],0);
  assert.throws(()=>restarted.prepare('EXTERNO',{} as any,actor),/BOLT Admin/);
  assert.throws(()=>new CatalogOperations({...options,demo:true}).initializeOrderTracking(undefined,make()),/demostración/);
});

test('Solo admite tienda, moneda, sede y presentación verificadas. Las referencias no caducan a las 24 horas',()=>{
  for(const changes of [{currency:'USD'},{shop:'otro'},{locations:{}},{items:[item,item]},
    {items:[{...item,sku:'incorrecto'}]},{checkedAt:'2099-01-01T00:00:00Z'}]) assert.throws(()=>make(changes));
  const c=make({checkedAt:'2024-01-01T00:00:00Z',inventorySource:undefined,
    items:[{...item,stockByStore:undefined,priceCOP:undefined}]});
  assert.equal(c.match(product,variantId)?.sku,'XY');
});

test('El catálogo muestra la ficha sin aceptar venta con datos de transporte incompletos',()=>{
  for(const changes of [{weightGrams:0},{weightGrams:201},{transport:undefined},{requiresPrescription:true},
    {temperatureColdChain:true},{transport:{...item.transport,packagingGrams:49999}},
    {transport:{...item.transport,dimensionsCm:[0,1,1]}}]){
    const c=make({items:[{...item,...changes}]});
    assert.equal(c.publicProducts([product]).length,1);
    assert.equal(c.match(product,variantId)?.transport,undefined);
  }
});

test('De la lista verificada del piloto solo se reutiliza el embalaje del peso exacto',()=>{
  const pilot=new ShopifyPilot(JSON.stringify({...data,items:[{...item,priceCOP:1000,stockByStore:{[site]:6}}]}),[product],stores);
  const commercial=make({items:[{...item,transport:undefined}]},pilot);
  const row=commercial.match(product,variantId)!;
  assert.equal(row.transport?.spaceAllocation,'EXCLUSIVE_COURIER_BAG');
  assert.equal('priceCOP' in row,false);
  assert.equal('stockByStore' in row,false);
  assert.equal(make({items:[{...item,transport:undefined,weightGrams:180}]},pilot).match(product,variantId)?.transport,undefined);
});

test('Se conserva el precio de BOLT Cliente hasta que Admin lo edite. Una venta previa no distorsiona el conteo', t=>{
  const dir=mkdtempSync(join(tmpdir(),'bolt-admin-references-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const actor={name:'Admin',email:'admin@test.invalid'};
  const orders:Order[]=[];
  const options={file:join(dir,'ledger.json'),orders:()=>orders,products:()=>[product],stores:()=>stores};
  const ops=new CatalogOperations(options);
  ops.initializeOrderTracking(undefined,make({boltPublishedPrices:{[variantId]:21000}}));
  orders.push({storeId:site,fulfillmentStatus:'ENTREGADO',items:[{productId:variantId,quantity:1}]} as Order);
  const [initial]=ops.commercialAdminProducts(1);
  assert.equal(initial.stockByStore[site],0);
  assert.equal(initial.price,21000);
  ops.edit(productId,{variantId,priceCOP:20000,stockByStore:{[site]:5},expectedRevision:initial.commerceRevision},actor);
  const restarted=new CatalogOperations(options);
  restarted.initializeOrderTracking(undefined,make({boltPublishedPrices:{[variantId]:21000}}));
  assert.equal(restarted.getSalesProducts()[0].stockByStore[site],5);
  assert.equal(restarted.getSalesProducts()[0].price,20000);
  const batch=restarted.prepareInventory('CONTEO-005',1,actor,'Conteo de prueba ficticio');
  restarted.apply(batch.id,actor);
  assert.equal(restarted.getSalesProducts()[0].stockByStore[site],6);
  restarted.reverse(batch.id,actor);
  assert.equal(restarted.getSalesProducts()[0].stockByStore[site],5);
});

test('Una oferta en la segunda presentación disponible no se copia a la primera en Suba', () => {
  const [first, second] = product.presentaciones!;
  const file = make({items: [
    {...item, variantId:first.varianteId, presentation:first.nombre, sku:first.sku}, item,
  ]});
  const [card] = file.publicProducts([{...product, presentaciones: [
    {...first, price:10000, stockByStore:{[site]:0}},
    {...second, price:20000, originalPrice:30000, stockByStore:{[site]:3}},
  ]}]);
  assert.equal(card.originalPrice, 30000);
  assert.equal(saleVariant(card, second.varianteId).originalPrice, 30000);
  const other = saleVariant(card, first.varianteId);
  assert.equal(other.price, 10000);
  assert.equal(other.originalPrice, undefined);
  assert.equal(other.discountPercent, undefined);
});
