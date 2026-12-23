/** Read-only Shopify export + preliminary ledger -> isolated commercial reference report.
 * Node 24, node --import tsx scripts/variant-references.mjs SHOP.ndjson PRELIM.sqlite OUTPUT_DIR
 * Each NDJSON row contains [variant suffix, product suffix, sku, title, status, value, weight unit].
 */
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {tmpdir} from 'node:os';
import {LocalCatalogService} from '../src/lib/localCatalogService.ts';
import {WAREHOUSES} from '../src/data/warehouseConfig.ts';
import {ShopifyCommercial} from '../src/lib/shopifyCommercial.ts';
import {CatalogOperations} from '../src/lib/catalogOperations.ts';
import {presentationChip,verifiedPresentationLabel} from '../src/lib/presentationDisplay.ts';
import {saleVariant} from '../src/lib/variantCommerce.ts';

const [source,ledger,out]=process.argv.slice(2);
assert.ok(source && ledger && path.isAbsolute(out),'Indica exportación, inventario y carpeta local de pruebas.');
const pool=new DatabaseSync(ledger,{readOnly:true});
const pending=pool.prepare("SELECT variante,producto,precio_cop,unidades FROM preliminar WHERE unidades=20 AND estado='PRELIMINAR' AND publicables=0 AND logistica='REVISAR' ORDER BY variante").all();
pool.close();
assert.ok(pending.length);
const rows=new Map();
for(const line of fs.readFileSync(source,'utf8').trim().split('\n')){
  const [variant,product,sku,title,status,value,unit]=JSON.parse(line);
  const id='gid://shopify/ProductVariant/'+variant;
  assert.ok(/^\d+$/.test(variant) && /^\d+$/.test(product) && !rows.has(id),'Identidad ambigua');
  const factor={KILOGRAMS:1000,GRAMS:1,OUNCES:28.349523125,POUNDS:453.59237}[unit];
  assert.ok(value==null || (factor && Number.isFinite(value) && value>=0),'Peso ilegible');
  const weightGrams=value ? Math.ceil(Number((value*factor).toFixed(9))) : null;
  assert.ok(weightGrams===null || Number.isSafeInteger(weightGrams));
  rows.set(id,{productId:'gid://shopify/Product/'+product,variantId:id,sku:sku??'',presentation:title,status,weightGrams});
}
const products=new LocalCatalogService(undefined,undefined,undefined,true).getAllGroupedProducts();
const items=pending.map(p=>{
  const item=rows.get(p.variante);
  assert.ok(item && item.status==='ACTIVE' && item.productId===p.producto,'Revisar producto '+p.variante);
  return item;
});
const data={shop:'1c76bc-08.myshopify.com',source:'Shopify Admin, Agrocentro Pets',currency:'COP',
  checkedAt:new Date(fs.statSync(source).mtimeMs).toISOString(),weightSource:'inventoryItem.measurement.weight',
  locations:Object.fromEntries(WAREHOUSES.map(s=>[s.id,s.shopifyLocationGid])),items,
  boltPublishedPrices:Object.fromEntries(pending.map(p=>[p.variante,p.precio_cop]))};
// Portable QA input. Never replace the complete operational catalog with this subset.
const snapshot=gzipSync(JSON.stringify(data),{level:9});
const temp=fs.mkdtempSync(path.join(tmpdir(),'bolt-referencias-'));
try {
  const options={file:path.join(temp,'operations.json'),products:()=>products,stores:()=>WAREHOUSES,orders:()=>[]};
  const load=()=>{
    const catalog=new CatalogOperations(options);
    catalog.initializeOrderTracking(undefined,new ShopifyCommercial(gunzipSync(snapshot).toString(),products,WAREHOUSES));
    return catalog;
  };
  const catalog=load();
  const productsById=new Map(catalog.getPublicProducts().map(p=>[p.id,p]));
  const adminItems=load().commercialAdminProducts(0);
  const admin=new Map(adminItems.map(p=>[p.variantId,p]));
  assert.equal(adminItems.length,pending.length);
  assert.equal(catalog.getSalesProducts().length,0);
  const report=pending.map(({producto,variante,precio_cop,unidades})=>{
    const card=productsById.get(producto);
    const v=card?.presentaciones?.find(o=>o.varianteId===variante);
    assert.ok(v?.commercialListing && v.catalogReference && !v.transport,variante);
    const sale=saleVariant(card,variante);
    const ref=v.catalogReference;
    assert.deepEqual(ref,admin.get(variante)?.catalogReference);
    assert.equal(sale.price,precio_cop);
    assert.equal(sale.variantId,variante);
    assert.equal(sale.weightKg,(ref.shopifyGrams??0)/1000);
    assert.equal(ref.saleUnits,1);
    assert.ok(Object.values(sale.stockByStore).every(n=>n===0));
    const chip=presentationChip(card,variante);
    if(ref.unitLabel) assert.equal(chip.label,'1 unidad');
    return {variantId:variante,productId:producto,sku:v.sku,name:card.name,original:v.nombre,
      verified:verifiedPresentationLabel(card,v),presentation:sale.presentation,
      ...ref,preliminary:unidades,dispatch:false};
  });
  const count=f=>report.filter(f).length;
  const summary={references:report.length,positiveShopify:count(v=>v.shopifyGrams),
    labelOnly:count(v=>!v.shopifyGrams && v.labelGrams),withoutWeight:count(v=>!v.shopifyGrams && !v.labelGrams),
    sizeCm:count(v=>v.productDimensionsCm),verifiedBoltLabels:count(v=>v.verified),differences:count(v=>v.conflict),
    unitLabels:count(v=>v.unitLabel), automaticDispatch:count(v=>v.dispatch)};
  assert.equal(summary.references,summary.positiveShopify+summary.labelOnly+summary.withoutWeight);
  fs.mkdirSync(out,{recursive:true,mode:0o700});
  const save=(name,content)=>fs.writeFileSync(path.join(out,name),content,{mode:0o600});
  save('catalogo-parcial-qa.json.gz',snapshot);
  save('referencias.json.gz',gzipSync(JSON.stringify(report),{level:9}));
  save('cifras.json',JSON.stringify(summary,null,2)+'\n');
  const csv=[['ID variante','SKU','Producto','Original','Presentación BOLT','Unidades por referencia de venta','Peso Shopify (g)','Contenido declarado (g)','Medidas producto (cm)','Revisión','Inventario preliminar','Publicable','Despacho automático']];
  for(const v of report) csv.push([v.variantId,v.sku,v.name,v.original,v.presentation,v.saleUnits,v.shopifyGrams,v.labelGrams,
    v.productDimensionsCm?.join(' × '),v.conflict?'Verificar diferencia de peso':v.shopifyGrams?'Verificar paquete':v.labelGrams?'Validar contenido y paquete':'Pesar y medir',v.preliminary,0,'No']);
  const field=x=>{const s=String(x??'');return '"'+(/^\s*[=+\-@]/.test(s)?"'":'')+s.replaceAll('"','""')+'"';};
  save('logistica.csv','\ufeff'+csv.map(a=>a.map(field).join(';')).join('\r\n')+'\r\n');
  console.log(summary);
} finally {fs.rmSync(temp,{recursive:true,force:true});}
