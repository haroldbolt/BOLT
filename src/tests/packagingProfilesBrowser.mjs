import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import {createThreeStoreCashFixture,testStores} from './threeStoreCashFixture.ts';
import {fixtureProduct} from './transportFixtures.ts';
import {WAREHOUSES} from '../data/warehouseConfig.ts';
const {chromium,devices}=createRequire(import.meta.url)(process.env.BOLT_BROWSER_MODULE||'playwright-core');
const browser=await chromium.launch({executablePath:process.env.BOLT_TEST_CHROME});
try{for(const screen of ['movil','escritorio']){
 const productId='gid://shopify/Product/9911';
 const locations=Object.fromEntries(testStores.map(s=>[s.id,WAREHOUSES.find(w=>w.id===s.id).shopifyLocationGid]));
 const variants=[{varianteId:'gid://shopify/ProductVariant/9912',nombre:'400 g',sku:'BOLSA-FICTICIA',price:1000},{varianteId:'gid://shopify/ProductVariant/9913',nombre:'Único',sku:'PENDIENTE',price:1000}].map(v=>({...v,bodegaIds:Object.values(locations),foto:''}));
 const product={...fixtureProduct(productId,0),name:'Comida ficticia de prueba',catalogProductType:'Alimento seco',tags:['Perros'],species:'Perro',
   requiresPrescription:false,temperatureColdChain:false,storageCondition:'LUGAR_FRESCO_Y_SECO',transport:undefined,presentaciones:variants};
 const catalog={shop:'1c76bc-08.myshopify.com',source:'Shopify Admin, Agrocentro Pets',currency:'COP',locations,checkedAt:'2024-01-01',weightSource:'inventoryItem.measurement.weight',
  items:variants.map((v,i)=>({productId,variantId:v.varianteId,presentation:v.nombre,sku:v.sku,weightGrams:i===0?400:0,requiresPrescription:false,temperatureColdChain:false}))};
 const app=await createThreeStoreCashFixture({cargoOnly:true,respondAsCargo:true,catalogProducts:[product],shopifyCatalog:catalog});
 let context;
 try{
  await app.start(true);
  context=await browser.newContext({...screen==='movil'?devices['Pixel 7']:{},viewport:screen==='movil'?{width:390,height:844}:{width:1440,height:900},serviceWorkers:'block'});
  await context.route('**/*',route=>new URL(route.request().url()).origin===app.origin?route.continue():route.abort());
  const page=await context.newPage();page.setDefaultTimeout(15000);
  await page.goto(app.origin+'/admin/nuevo/?view=tools&tool=FLOTA');
  await page.locator('input[type=email]').fill(app.adminCredentials.email);
  await page.locator('input[type=password]').fill(app.adminCredentials.password);
  await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await page.getByText('Perfiles de empaque por lote',{exact:true}).waitFor();
  await page.getByText('Registrar un perfil verificado',{exact:true}).click();
  for(const [label,value] of [['Nombre del perfil','Bolsa de prueba '+screen],['Peso máximo del producto con envase (g)','450'],['Embalaje adicional por unidad (g)','20'],['Largo del paquete (cm)','15'],['Ancho del paquete (cm)','10'],['Alto del paquete (cm)','5'],['Fuente de las medidas','Medición ficticia para prueba aislada']])await page.getByLabel(label,{exact:true}).fill(value);
  await page.getByRole('checkbox',{name:'Confirmo que estos límites y medidas están verificados para el paquete cerrado.'}).check();
  assert.equal(await page.getByRole('button',{name:'Guardar perfil',exact:true}).evaluate(b=>b.form.checkValidity()),true);
  await page.getByRole('button',{name:'Guardar perfil',exact:true}).click();
  await page.getByText('Perfil verificado guardado. Selecciona las presentaciones compatibles.',{exact:true}).waitFor();
  await page.getByText('Registrar un perfil verificado',{exact:true}).click();
  await page.getByRole('button',{name:'Seleccionar todas las compatibles del filtro'}).click();
  await page.getByText('1 seleccionadas · 2 referencias del filtro · se muestran las primeras 100',{exact:true}).waitFor();
  await page.getByLabel('Respaldo de los pesos y la selección',{exact:true}).fill('Documento de proveedor ficticio, peso con envase confirmado');
  await page.getByRole('checkbox',{name:'Confirmo que los pesos incluyen el envase y que estas presentaciones caben en el perfil seleccionado.'}).check();
  await page.getByRole('button',{name:'Aplicar a las referencias seleccionadas'}).click();
  await page.getByText('Referencias actualizadas 1. Seleccionadas que siguen pendientes 0. Las fichas anteriores se conservan.',{exact:true}).waitFor();
  const token=await app.login();const review=await app.request('/admin/packaging',{token});
  assert.equal(review.candidates.find(c=>c.variantId===variants[0].varianteId).pending,false);
  assert.equal(review.candidates.find(c=>c.variantId===variants[1].varianteId).pending,true);
  assert.equal(review.profiles.length,1);
  assert.equal(app.cargoCalls().length,0);
  await page.getByText('Perfiles de empaque por lote',{exact:true}).evaluate(el=>el.scrollIntoView({block:'start'}));
  if(process.env.BOLT_TEST_SCREENSHOTS){await mkdir(process.env.BOLT_TEST_SCREENSHOTS,{recursive:true});await page.screenshot({path:path.join(process.env.BOLT_TEST_SCREENSHOTS,'perfiles-'+screen+'.png')});}
  console.log('PASS perfil y asignación en Admin',screen,'una referencia habilitada, desconocida pendiente, cero llamadas Cargo');
 }finally{await context?.close();await app.dispose();}
}}finally{await browser.close();}
