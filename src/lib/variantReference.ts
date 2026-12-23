import type {Product, ProductPresentation, VariantReference} from '../types';
import {verifiedPresentationLabel} from './presentationDisplay';

// These values describe a sales unit. They never constitute a TransportAttributes
// record or make a presentation eligible for dispatch.
const grams: Record<string,number> = {kg:1000, g:1, gr:1, lb:453.59237, lbs:453.59237, oz:28.349523125};
const numeric = (s:string) => Number(s.replace(',','.'));
const mass = (n:string, u:string) => numeric(n)*grams[u.toLowerCase()];
const wholeGrams = (n:number) => Math.ceil(Number(n.toFixed(9)));

function labelMass(text:string):number|undefined {
  const label=text.replace(/^(?:0\s*\/\s*)+/, '').trim();
  // Whole labels only. No dosage, pet weight ranges, tablet strengths or conversions from volume.
  const one=label.match(/^(?:(?:bolsa|bulto|bombonera)\s+)?(\d+(?:[.,]\d+)?)\s*(kg|gr?|lbs?|oz)$/i);
  if(one) return mass(one[1],one[2]);
  const pack=label.match(/^(?:pack de )?([1-9]\d*)\s*(?:cajas? de|sobres? de|(?:u|tubos|packs|pouch)?\s*[x×])\s*(\d+(?:[.,]\d+)?)\s*(kg|gr?|lbs?|oz)$/i);
  if(pack) return Number(pack[1])*mass(pack[2],pack[3]);
  const each=label.match(/^\((\d+(?:[.,]\d+)?)\s*g\s*u\)\s*([1-9]\d*)\s*u$/i);
  if(each) return numeric(each[1])*Number(each[2]);
  const bonus=label.match(/^(\d+(?:[.,]\d+)?)\s*\+\s*(\d+(?:[.,]\d+)?)\s*(kg|g)$/i);
  if(bonus) return mass(bonus[1],bonus[3])+mass(bonus[2],bonus[3]);
  const combo=label.match(/^(\d+(?:[.,]\d+)?)\s*kg seco\s*\+\s*pouch recovery\s*(\d+)\s*g$/i);
  if(combo) return mass(combo[1],'kg')+numeric(combo[2]);
}

export function variantReference(p:Product, v:ProductPresentation, shopifyGrams:unknown):VariantReference {
  const original=verifiedPresentationLabel(p,v) ?? v.nombre.trim();
  const generic=/^(?:0(?:\s*\/\s*0)*|0\s*(?:kg|g)|default title|[úu]nic[oa]|peso por confirmar|cantidad por confirmar|unidad|1\s*(?:u|un|unidad))?$/i.test(original);
  const result:VariantReference={saleUnits:1};
  if (Number.isSafeInteger(shopifyGrams) && Number(shopifyGrams)>0) result.shopifyGrams=Number(shopifyGrams);
  // Some veterinary diets are grouped under Farmacia. The original type
  // distinguishes bags of food from a drug's weight band for the animal.
  const food=/^(alimento(?:s| |$)|suplementos?$|snacks?$|arenas?(?: |$))/i.test(p.catalogProductType ?? '');
  const clinical=(!food && (p.category==='Farmacia' || p.requiresPrescription)) || p.category==='Antipulgas' ||
    /antiparasit|desparasit|antipulga|comprimido|tableta|garrapata|pipeta/i.test(p.name);
  const declared=clinical ? undefined : labelMass(original);
  if (declared && declared>0 && Number.isSafeInteger(wholeGrams(declared))) {
    result.labelGrams=wholeGrams(declared);
    // Shopify sometimes stores whole grams rounded to the nearest gram for oz/lb.
    if (result.shopifyGrams && Math.abs(result.shopifyGrams-declared)>0.50000001) result.conflict=true;
  }
  const size=original.match(/^(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*cm$/i);
  if(size && size.slice(1).every(n=>Number.isFinite(numeric(n)) && numeric(n)>0))
    result.productDimensionsCm=[numeric(size[1]),numeric(size[2]),numeric(size[3])];
  if(generic) result.unitLabel=true;
  return result;
}

export function referenceSummary(ref:VariantReference) {
  const parts:string[]=[];
  if(ref.shopifyGrams) parts.push('Shopify '+ref.shopifyGrams.toLocaleString('es-CO')+' g');
  if(ref.labelGrams && (!ref.shopifyGrams || ref.conflict)) parts.push('Contenido declarado '+ref.labelGrams.toLocaleString('es-CO')+' g');
  if(!ref.shopifyGrams && !ref.labelGrams) parts.push('1 unidad de venta · peso sin registrar');
  if(ref.productDimensionsCm) parts.push('Producto '+ref.productDimensionsCm.join(' × ')+' cm');
  if(ref.conflict) parts.push('Verificar diferencia de peso');
  return parts.join(' · ');
}
