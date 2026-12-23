import assert from 'node:assert/strict';
import test from 'node:test';
import type {Product, ProductPresentation} from '../types';
import {variantReference} from '../lib/variantReference';
import {saleVariant} from '../lib/variantCommerce';
import {presentationChip} from '../lib/presentationDisplay';
import {pendingCommercialTransport} from '../lib/presentationSelection';

const p={id:'p',name:'Producto',category:'Alimentos',weightKg:44,commercialCatalog:true} as Product;
const ref=(nombre:string, grams=0, product=p)=>variantReference(product,{nombre,varianteId:'v'} as ProductPresentation,grams);

test('La unidad es de venta, no un peso y no hereda los kilos de la primera variante',()=>{
  for (const label of ['0','0 g','0 / 0','Único','Default Title','Peso por confirmar']) {
    const v={nombre:label,varianteId:'v',sku:'',catalogReference:ref(label)} as ProductPresentation;
    const card={...p,presentaciones:[v]};
    const item=saleVariant(card,'v');
    assert.equal(item.presentation,'1 unidad');
    assert.equal(presentationChip(card,'v').label,'1 unidad');
    assert.equal(item.weightKg,0);
    assert.equal(item.transport,undefined);
    assert.ok(pendingCommercialTransport(item));
  }
});
test('La masa declarada se conserva separada del peso positivo de Shopify',()=>{
  assert.deepEqual(ref('1,5 kg'),{saleUnits:1,labelGrams:1500});
  assert.equal(ref('4 x 14 g').labelGrams,56);
  assert.equal(ref('Pack de 12 cajas de 56 g').labelGrams,672);
  assert.equal(ref('2 + 0,5 kg').labelGrams,2500);
  assert.equal(ref('0 / 0 / 8 kg').labelGrams,8000);
  assert.equal(ref('3 oz',85).conflict,undefined);
  assert.equal(ref('3 kg',300).conflict,true);
  assert.equal(ref('2 kg',-1).shopifyGrams,undefined);
  assert.equal(ref('2 kg',300).shopifyGrams,300);
  assert.equal(ref('2 kg',300).labelGrams,2000);
  assert.equal(ref('2 kg',0,{...p,category:'Farmacia',catalogProductType:'Alimento seco'}).labelGrams,2000);
});
test('Tallas, volumen, dimensiones y peso del animal no son el peso del envío',()=>{
  for(const label of ['L','100 ml','10 kg hasta 20 kg','10-25 kg','30 mg','10 kg - 2 comprimidos','11,2 cm','M / 8 kg','1,5 × 120 cm'])
    assert.deepEqual(ref(label),{saleUnits:1});
  assert.equal(ref('8 kg',0,{...p,name:'Antiparasitario para Gato'}).labelGrams,undefined);
  assert.equal(ref('4 kg',0,{...p,category:'Farmacia'}).labelGrams,undefined);
  assert.deepEqual(ref('25 × 6,5 × 7,5 cm'),{saleUnits:1,productDimensionsCm:[25,6.5,7.5]});
  const variant={nombre:'M',varianteId:'v',catalogReference:ref('M')} as ProductPresentation;
  assert.equal(presentationChip({...p,presentaciones:[variant]},'v').label,'M');
});
