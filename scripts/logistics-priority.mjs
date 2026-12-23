/** Local review only. Reads the existing reference export and catalog snapshot.
 * node scripts/logistics-priority.mjs REFERENCES.json.gz OUTPUT_DIR < productos.json
 * This does not edit the operational catalog or approve delivery capacity.
 */
import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {isFleaTreatment} from '../src/lib/catalogCategories.ts';

const [source,out]=process.argv.slice(2);
assert.ok(source && out && path.isAbsolute(out));
const references=JSON.parse(gunzipSync(fs.readFileSync(source)));
const products=new Map(JSON.parse(fs.readFileSync(0,'utf8')).map(p=>[p.productoId,p]));
const normalized=s=>(s??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim();
const foodTypes=new Set(['alimento seco','alimento humedo','alimento medicado','alimento liquido','leche maternizada','alimento seco para perros']);
const litterTypes=new Set(['arenas','arena sanitaria','arena para gatos']);
const summary={total:references.length,prioritized:0,deferred:0,groups:{}};
const rows=[];
const ids=new Set();
for(const ref of references){
  assert.ok(!ids.has(ref.variantId),'Variante duplicada');ids.add(ref.variantId);
  const p=products.get(ref.productId);
  const v=p?.presentaciones.find(v=>v.varianteId===ref.variantId);
  assert.ok(v && v.nombre===ref.original && (v.sku??'')===(ref.sku??''),'Identidad de variante inconsistente');
  const type=normalized(p.productType);
  const tags=p.tags.map(normalized);
  let group;
  if(isFleaTreatment({productoId:p.productoId,name:p.nombre,category:p.productType,tags:p.tags})) group='Antipulgas';
  else if(litterTypes.has(type)) group='Arenas';
  else if(foodTypes.has(type) && tags.some(t=>t==='perros'||t==='gatos')) group='Comida para perro y gato';
  if(!group){summary.deferred++;continue;}
  summary.prioritized++;
  const totals=summary.groups[group]??={references:0,shopifyWeight:0,declaredOnly:0,noWeight:0};
  totals.references++;
  // An antiparasitic's target animal weight or dose is not a parcel mass.
  const declared=group==='Antipulgas'?undefined:ref.labelGrams;
  totals[ref.shopifyGrams?'shopifyWeight':declared?'declaredOnly':'noWeight']++;
  rows.push([group,ref.variantId,ref.sku,p.nombre,ref.presentation,ref.saleUnits,ref.shopifyGrams,declared,
    group==='Antipulgas'?'Verificar peso físico del envase. Los kg del animal y los mg de dosis no son peso de envío.':
    ref.shopifyGrams||declared?'Asignar empaque verificado y comprobar peso bruto.':'Obtener peso del fabricante o verificar perfil físico.',
    'Pendiente de perfil verificado','No']);
}
assert.equal(summary.total,summary.prioritized+summary.deferred);
assert.equal(summary.prioritized,Object.values(summary.groups).reduce((n,g)=>n+g.references,0));
fs.mkdirSync(out,{recursive:true});
const cell=value=>{const s=String(value??'');return '"'+(/^[\s]*[=+\-@]/.test(s)?"'":'')+s.replaceAll('"','""')+'"';};
const header=['Grupo','ID variante','SKU','Producto','Presentación','Unidades de venta','Peso Shopify (g)','Contenido declarado (g)','Siguiente verificación','Estado logístico','Despacho automático habilitado'];
fs.writeFileSync(path.join(out,'referencias-prioritarias.csv'),'\ufeff'+[header,...rows].map(row=>row.map(cell).join(';')).join('\r\n')+'\r\n');
fs.writeFileSync(path.join(out,'resumen.json'),JSON.stringify(summary,null,2)+'\n');
console.log(summary);
