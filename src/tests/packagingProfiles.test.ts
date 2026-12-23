import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CatalogOperations} from '../lib/catalogOperations';
import {ShopifyCommercial} from '../lib/shopifyCommercial';
import {PACKAGING_TEMPLATES,validatePackagingProfile,packagingFamily} from '../lib/packagingProfiles';
import {fixtureProduct,fixtureConfig,fixtureDrivers} from './transportFixtures';
import {planTransport} from '../lib/transportPlanner';
import type {Product,Store} from '../types';
const actor={name:'Prueba local',email:'test@example.invalid'};
const gid='gid://shopify/Location/77', site='HUB_SUBA';
const stores=[{id:site,isActive:true,verificationStatus:'VERIFIED',shopifyLocationGid:gid}] as Store[];
const profile={name:'Bolsa ficticia',family:'COMIDA',maxProductGrams:49900,packagingGrams:100,dimensionsCm:[10,10,10],evidence:'Medición ficticia, solo prueba'};
function fixture(t:any){
 const dir=mkdtempSync(join(tmpdir(),'bolt-pack-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const product:Product={...fixtureProduct('gid://shopify/Product/91',0),name:'Alimento ficticio',catalogProductType:'Alimento seco',species:'Perro',tags:['Perros'],
  requiresPrescription:false,temperatureColdChain:false,storageCondition:'LUGAR_FRESCO_Y_SECO',transport:undefined,
  presentaciones:[24900,49900,49901,0,300,400].map((g,i)=>({varianteId:'gid://shopify/ProductVariant/'+(910+i),nombre:i===3?'1 unidad':g+' g',sku:'P'+i,bodegaIds:[gid],foto:'',price:10000}))};
 const items=product.presentaciones!.map((v,i)=>({productId:product.id,variantId:v.varianteId,presentation:v.nombre,sku:v.sku,
  weightGrams:[24900,49900,49901,0,300,400][i],requiresPrescription:false,temperatureColdChain:i===4?undefined:false}));
 const data={source:'Shopify Admin, Agrocentro Pets',shop:'1c76bc-08.myshopify.com',currency:'COP',checkedAt:'2024-01-01',weightSource:'inventoryItem.measurement.weight',locations:{[site]:gid},items};
 const options={file:join(dir,'ops.json'),products:()=>[product],stores:()=>stores,orders:()=>[]};
 const make=()=>{const c=new CatalogOperations(options);c.initializeOrderTracking(undefined,new ShopifyCommercial(JSON.stringify(data),[product],stores));return c;};
 return {ops:make(),make,options,product,items};
}
test('Perfiles confirmados, límites, aplicación parcial, persistencia y reintento sin efectos duplicados',t=>{
 const f=fixture(t);let ops=f.ops;
 assert.equal(PACKAGING_TEMPLATES.length,5);
 assert.ok(PACKAGING_TEMPLATES.every(p=>!('packagingGrams' in p)));
 assert.throws(()=>ops.savePackagingProfile(profile,false,actor));
 for(const change of [{packagingGrams:-1},{maxProductGrams:50000},{dimensionsCm:[0,1,1]},{evidence:''}])assert.equal(validatePackagingProfile({...profile,...change}),false);
 const saved=ops.savePackagingProfile(profile,true,actor);
 assert.equal(ops.savePackagingProfile(profile,true,actor).id,saved.id);
 const before=ops.getProducts().map(p=>[p.price,p.stockByStore,p.reservedStockByStore]);
 const request={profileId:saved.id,weightSource:'SHOPIFY',evidence:'Pesos brutos verificados del proveedor ficticio',confirmed:true,
  items:ops.packagingReview().candidates.map(c=>({variantId:c.variantId,revision:c.revision}))};
 const result=ops.applyPackagingProfile(request,actor);
 assert.equal(result.applied.length,3);
 assert.deepEqual(result.pending.map(p=>p.reason).sort(),['Supera la capacidad del perfil','Peso sin confirmar','Condiciones de manejo pendientes'].sort());
 assert.equal(ops.getSalesProducts().length,3);
 const persisted=readFileSync(f.options.file,'utf8');
 assert.equal(ops.applyPackagingProfile(request,actor).applied.length,0);
 assert.equal(readFileSync(f.options.file,'utf8'),persisted);
 ops=f.make();assert.equal(ops.getSalesProducts().length,3);
 assert.deepEqual(ops.getProducts().map(p=>[p.price,p.stockByStore,p.reservedStockByStore]),before);
 const config=fixtureConfig();config.vehicles=config.vehicles.map(v=>({...v,packagingGrams:0,maxLoadGrams:50000}));
 const context={config,drivers:fixtureDrivers,orders:[]};
 const sales=ops.getSalesProducts();const id=sales.find(p=>p.transport?.weightGrams===24900)!.id;
 const plan=(quantity:number)=>planTransport([{productId:id,quantity}],sales,site,'TURBO',context);
 assert.deepEqual(plan(2).shipments.map(s=>s.grossWeightGrams),[50000]);
 const divided=plan(3);assert.equal(divided.feasible,true);assert.equal(divided.shipments.length,2);
 assert.ok(divided.shipments.every(s=>s.grossWeightGrams<=50000));
 assert.equal(divided.shipments.flatMap(s=>s.items).reduce((n,i)=>n+i.quantity,0),3);
 config.vehicles=config.vehicles.map(v=>({...v,packagingGrams:1}));
 assert.equal(plan(2).shipments.length,2);
 f.items[0].weightGrams=25000;
 assert.ok(!f.make().getSalesProducts().some(p=>p.id===id),'Cambio de fuente invalida perfil');
});
test('Selección obsoleta es atómica y no reemplaza mediciones existentes',t=>{
 const {ops,options,product}=fixture(t);const saved=ops.savePackagingProfile(profile,true,actor);
 const candidates=ops.packagingReview().candidates;
 const request={profileId:saved.id,weightSource:'SHOPIFY',evidence:'Documento de prueba',confirmed:true,items:candidates.map(c=>({variantId:c.variantId,revision:c.revision}))};
 const before=readFileSync(options.file,'utf8');
 assert.throws(()=>ops.applyPackagingProfile({...request,items:[request.items[0],{...request.items[1],revision:'viejo'}]},actor),/Recarga/);
 assert.equal(readFileSync(options.file,'utf8'),before);
 assert.throws(()=>ops.applyPackagingProfile({...request,items:[request.items[0],request.items[0]]},actor),/duplicada/);
 assert.equal(readFileSync(options.file,'utf8'),before);
 ops.recordMeasurement(product.id,candidates[0].variantId,{weightGrams:24900,packagingGrams:200,dimensionsCm:[15,15,15],bulky:false,lightMarginEligible:false},undefined,actor);
 const c=ops.packagingReview().candidates[0];
 assert.equal(ops.applyPackagingProfile({...request,items:[{variantId:c.variantId,revision:c.revision}]},actor).pending[0].reason,'Conserva su ficha existente');
});
test('Antipulgas sin peso físico y referencias de otra familia quedan pendientes',t=>{
 const f=fixture(t);f.product.catalogProductType='Antipulgas y garrapatas';f.product.category='Farmacia';f.product.pharmacySubcategory='Antipulgas y garrapatas';
 f.product.presentaciones![0].nombre='25 kg';f.items[0].presentation='25 kg';f.items[0].weightGrams=0;
 const ops=f.make();const p=ops.savePackagingProfile({...profile,family:'ANTIPULGAS'},true,actor);
 const c=ops.packagingReview().candidates[0];assert.equal(c.declaredGrams,undefined);
 const req={profileId:p.id,weightSource:'DECLARED',confirmed:true,evidence:'Ficha veterinaria ficticia',items:[{variantId:c.variantId,revision:c.revision}]};
 assert.equal(ops.applyPackagingProfile(req,actor).pending[0].reason,'Peso sin confirmar');
 const food=ops.savePackagingProfile(profile,true,actor);
 assert.equal(ops.applyPackagingProfile({...req,profileId:food.id},actor).pending[0].reason,'Familia incompatible');
});

test('El alcance excluye areneras, otras especies y snacks',()=>{
 const base={...fixtureProduct('test',1),catalogProductType:'Alimento seco',tags:['Aves'],species:'Ambos'} as Product;
 assert.equal(packagingFamily(base),undefined);
 assert.equal(packagingFamily({...base,tags:['Gatos']}),'COMIDA');
 assert.equal(packagingFamily({...base,catalogProductType:'Areneras',category:'Arenas'}),undefined);
 assert.equal(packagingFamily({...base,catalogProductType:'Arenas'}),'ARENA');
 assert.equal(packagingFamily({...base,catalogProductType:'Snacks',tags:['Perros']}),undefined);
});
