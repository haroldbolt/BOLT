import type {Product} from '../types';
import {isFleaTreatment} from './catalogCategories';
import {validDimensions} from './transportPlanner';
export const PACKAGING_FAMILIES=['COMIDA','ARENA','ANTIPULGAS'] as const;
export type PackagingFamily=typeof PACKAGING_FAMILIES[number];
export type PackagingProfile={id:string;name:string;family:PackagingFamily;maxProductGrams:number;packagingGrams:number;dimensionsCm:[number,number,number];evidence:string;createdAt:string};
export const PACKAGING_TEMPLATES=[
 {name:'Alimento seco en bolsa o bulto',family:'COMIDA'},
 {name:'Alimento húmedo en lata',family:'COMIDA'},
 {name:'Alimento húmedo en sobre',family:'COMIDA'},
 {name:'Arena en bolsa',family:'ARENA'},
 {name:'Antipulgas en caja o blíster',family:'ANTIPULGAS'},
] as const;
export function packagingFamily(p:Product):PackagingFamily|undefined {
 if(isFleaTreatment(p))return 'ANTIPULGAS';
 const type=(p.catalogProductType??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
 if(['arenas','arena sanitaria','arena para gatos'].includes(type))return 'ARENA';
 if(['alimento seco','alimento humedo','alimento medicado','alimento liquido','leche maternizada','alimento seco para perros'].includes(type) && p.tags?.some(t=>['perros','gatos'].includes(t.toLowerCase().trim())))return 'COMIDA';
}
export function validatePackagingProfile(p:any):boolean {
 return !!p && typeof p.name==='string' && p.name.trim().length>0 && p.name.length<=120 &&
 PACKAGING_FAMILIES.includes(p.family) && Number.isSafeInteger(p.maxProductGrams) && p.maxProductGrams>0 &&
 Number.isSafeInteger(p.packagingGrams) && p.packagingGrams>=0 && p.maxProductGrams+p.packagingGrams<=50000 &&
 validDimensions(p.dimensionsCm) && typeof p.evidence==='string' && p.evidence.trim().length>=8 && p.evidence.length<=2000;
}
