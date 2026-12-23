// Offline reference check. The commercial inventory and prices are private to BOLT Admin.
import {readFileSync} from 'node:fs';
import {LocalCatalogService} from '../src/lib/localCatalogService';
import {ShopifyCommercial} from '../src/lib/shopifyCommercial';
import {ShopifyPilot} from '../src/lib/shopifyPilot';

const [, , file, packages] = process.argv;
if (!file) throw Error('Indica el archivo de referencias y, opcionalmente, el de empaques.');
const local = new LocalCatalogService(undefined, undefined, undefined, true);
const products = local.getAllGroupedProducts();
const stores = local.getStores();
const pilot = packages ? new ShopifyPilot(readFileSync(packages,'utf8'),products,stores) : undefined;
const raw = readFileSync(file,'utf8');
const source = new ShopifyCommercial(raw,products,stores,pilot);
const rows = products.flatMap(p=>(p.presentaciones ?? []).flatMap(v=>{
  const row = source.match(p,v.varianteId);
  return row ? [row] : [];
}));
const unmatchedVariants = JSON.parse(raw).items.length - rows.length;
console.log(JSON.stringify({
  referencesImportedAt:new Date(source.checkedAt).toISOString(),inventorySource:'BOLT_ADMIN',
  products:new Set(rows.map(row=>row.productId)).size,matchedVariants:rows.length,unmatchedVariants,
  approvedPackages:rows.filter(row=>row.transport).length,
}, null, 2));
if (unmatchedVariants) process.exitCode = 1;
