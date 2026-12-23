import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {WAREHOUSES} from '../data/warehouseConfig';
import {allocateCashCOP} from '../lib/orderAmounts';
import type {DeliveryQuote} from '../lib/deliveryService';
import type {Order, Product} from '../types';
import {createThreeStoreCashFixture, testStores} from './threeStoreCashFixture';
import {fixtureProduct} from './transportFixtures';

assert.deepEqual(allocateCashCOP(10_006,[1,1,1,1,1,1]),[1668,1667,1668,1668,1667,1668]);
const storeId='HUB_ALAMOS';
const destination=testStores.find(s=>s.id===storeId)!.destination;
const locations=Object.fromEntries(testStores.map(s=>[s.id,WAREHOUSES.find(w=>w.id===s.id)!.shopifyLocationGid!]));
const bodegaIds=Object.values(locations);
const productId='gid://shopify/Product/999991';
const variants=[19999,20001,20002,5000,9000,7000].map((price,i)=>{
  const weightGrams=[49400,49400,49400,50001,0,600][i];
  return {productId,variantId:'gid://shopify/ProductVariant/'+(9001+i),sku:'RELEASE-'+i,
    presentation:i===4?'Único':'Bolsa de prueba '+i,price,weightGrams,requiresPrescription:false,temperatureColdChain:i===5?undefined:false,
    transport:i<3?undefined:{weightGrams,packagingGrams:100,dimensionsCm:[25,18,8],bulky:false,lightMarginEligible:false}};
});
const catalog={shop:'1c76bc-08.myshopify.com',source:'Shopify Admin, Agrocentro Pets',currency:'COP',locations,
  checkedAt:'2024-01-01T00:00:00.000Z',weightSource:'inventoryItem.measurement.weight',items:variants};
const product:Product={...fixtureProduct(productId,100),name:'Alimento de prueba',catalogProductType:'Alimento seco',species:'Perro',tags:['Perros'],sku:variants[0].sku,bodegaIds,
  requiresPrescription:false,temperatureColdChain:false,storageCondition:'LUGAR_FRESCO_Y_SECO',
  price:0,transport:undefined,stockByStore:{},reservedStockByStore:{},
  presentaciones:variants.map(v=>({price:v.price,stockByStore:{},reservedStockByStore:{},varianteId:v.variantId,
    sku:v.sku,nombre:v.presentation,bodegaIds,foto:''}))};
const app=await createThreeStoreCashFixture({cargoOnly:true,respondAsCargo:true,catalogProducts:[product],shopifyCatalog:catalog});
try {
  await app.start(true);
  let token=await app.login();
  await app.request('/admin/packaging',{status:401});
  const packaging=await app.request<{id:string}>('/admin/packaging',{token,body:{confirmed:true,profile:{
    name:'Paquete verificado ficticio',family:'COMIDA',maxProductGrams:49400,packagingGrams:100,
    dimensionsCm:[25,18,8],evidence:'Medición ficticia aislada'}}});
  const packagingRows=await app.request<{candidates:{variantId:string,revision:string}[]}>('/admin/packaging',{token});
  const batch={profileId:packaging.id,weightSource:'SHOPIFY',confirmed:true,evidence:'Pesos brutos de prueba aislada',
    items:packagingRows.candidates.filter(c=>variants.slice(0,3).some(v=>v.variantId===c.variantId)).map(c=>({variantId:c.variantId,revision:c.revision}))};
  const apply=()=>app.request<{applied:string[]}>('/admin/packaging/apply',{token,body:batch});
  assert.equal((await apply()).applied.length,3);
  assert.equal((await apply()).applied.length,0);
  const inventory=async()=> (await app.request<{items:{revision:string,variantId:string,stock:number,reserved:number}[]}>(
    '/bolt-admin/inventory?storeId='+storeId+'&query=RELEASE-',{token})).items;
  for (const {variantId,revision} of await inventory()) await app.request('/bolt-admin/inventory',{token,method:'PUT',body:{
    productId,variantId,storeId,stock:20,expectedRevision:revision,reason:'Existencias ficticias para prueba aislada'}});
  const line=(i:number,quantity=1)=>({productId:i===0?productId:variants[i].variantId,quantity,price:variants[i].price});
  const quote=(items:ReturnType<typeof line>[])=>app.request<DeliveryQuote>('/delivery/quote',{body:{destination,items,requestedMode:'TURBO'}});
  for(const i of [3,4,5]){
    const blocked=await quote([line(i)]);
    assert.equal(blocked.confirmationToken,undefined);
    assert.equal(blocked.reasonCode,'COMMERCIAL_ITEM_PENDING');
  }
  const pending=async()=> (await app.request<{items:{variantId:string,deliveryReviewRequired:boolean}[]}>(
    '/bolt-admin/inventory?storeId='+storeId+'&query=RELEASE-&deliveryReview=1',{token})).items;
  assert.deepEqual((await pending()).map(i=>i.variantId).sort(),variants.slice(3).map(v=>v.variantId));
  const adminSearch=await app.request<Product[]>('/admin/catalog?q=RELEASE-4',{token});
  assert.equal(adminSearch.length,1);
  assert.equal(adminSearch[0].presentaciones?.[4].catalogReference?.saleUnits,1);
  const storefront=(await app.request<Product[]>('/catalog')).find(p=>p.id===productId)!;
  assert.deepEqual(storefront.presentaciones?.[4].catalogReference,{saleUnits:1,unitLabel:true});
  assert.equal(storefront.presentaciones?.[4].transport,undefined);
  assert.equal(storefront.presentaciones?.[3].catalogReference?.shopifyGrams,50001);
  assert.equal(storefront.presentaciones?.[3].transport,undefined);
  if (process.argv.includes('--browser')) {
    const {reviewPreview}=await import('./releaseSplitPreview.mjs');
    await reviewPreview(app.origin,app.adminCredentials);
  }
  const update={productId,variantId:variants[4].variantId,measured:true,transport:{...variants[4].transport,weightGrams:400}};
  const save=(data:object,status=200)=>app.request('/admin/catalog/transport',{method:'PUT',token,body:data,status});
  // Unknown handling requirements cannot be bypassed by entering a weight.
  await save({...update,variantId:variants[5].variantId},409);
  const heavy={...update,variantId:variants[3].variantId,transport:variants[3].transport};
  const savedHeavy=await save(heavy) as {reviewRequired:boolean,product:Product};
  assert.equal(savedHeavy.reviewRequired,true);
  assert.equal(savedHeavy.product.presentaciones?.[3].transport?.weightGrams,50001);
  await save(heavy,409);
  assert.equal((await quote([line(3)])).confirmationToken,undefined);
  await save({...update,measured:false},400);
  await save(update);
  await save(update,409);
  assert.ok((await quote([line(4)])).confirmationToken);
  assert.deepEqual((await pending()).map(i=>i.variantId).sort(),[variants[3].variantId,variants[5].variantId]);
  if (process.argv.includes('--browser')) {
    const {splitPreview}=await import('./releaseSplitPreview.mjs');
    await splitPreview(app.origin,destination,variants.slice(0,2).map(({variantId},i)=>({productId,variantId,quantity:i===0?2:1})));
  }
  const single=await quote([line(0)]);
  assert.deepEqual(single.transportPlan?.shipments.map(s=>s.grossWeightGrams),[50000]);
  const free=await quote([line(0,2),line(2)]);
  assert.equal(free.charges?.total,60000);
  assert.equal(free.charges.shipping,0);
  const items=[line(0,2),line(1)];
  const q=await quote(items);
  assert.deepEqual(q.transportPlan?.shipments.map(s=>s.grossWeightGrams),[50000,50000,50000]);
  assert.equal(q.charges?.total,69999);
  assert.equal(q.charges.shipping,10000);
  const key=randomUUID();
  const body={items,customer:{name:'Cliente Ficticio',phone:'3000000000',email:'test@example.invalid',isGuest:true},
    deliveryAddress:destination,deliveryMode:'TURBO_DIVIDIDO',paymentMethod:'CASH_ON_DELIVERY',tip:0,confirmationToken:q.confirmationToken};
  const bookings=()=>app.cargoCalls().filter(c=>c.operation==='order-create');
  // 3 x 7,500 > 20,000 operating budget even though each leg by itself fits.
  const blocked=await app.request<{code:string}>('/orders',{body,key,status:409});
  assert.equal(blocked.code,'KENNEDY_CARGO_PRICE');
  assert.ok((await inventory()).every(i=>!i.reserved));
  assert.equal(bookings().length,0);
  app.setCargoQuote({active:true,estimated_price:6000});
  const post=()=>import('./checkoutBrowserFixture.mjs').then(({checkoutFetch})=>checkoutFetch(app.origin+'/api/v1/orders',{
    method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body)}));
  const responses=await Promise.all([post(),post()]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,201]);
  const [order,replay]:Order[]=await Promise.all(responses.map(r=>r.json()));
  assert.equal(app.cargoCalls().filter(c=>c.operation==='order-validate').length,6);

  assert.equal(order.id,replay.id);
  assert.equal((await app.request<Order>('/orders',{body,key})).id,order.id);
  assert.equal((await app.request<Order[]>('/orders',{token})).length,1);
  assert.equal(order.payment.status,'PENDIENTE');
  assert.equal(order.totals.total,q.charges.total);
  const legs=order.childShipments!;
  assert.deepEqual(legs.map(c=>c.cashToCollect),q.turboDividido!.shipments.map(c=>c.cashToCollect));
  assert.equal(legs.reduce((n,s)=>n+s.cashToCollect,0),69999);
  assert.equal(bookings().length,0);
  for (const child of legs){
    assert.ok(!child.driver);
    await app.request('/bolt-admin/orders/'+order.id+'/ready-for-dispatch',{token,body:{shipmentId:child.shipmentId}});
  }
  for(let n=0;n<100 && bookings().length<3;n++) await delay(100);
  assert.equal(bookings().length,3);
  assert.equal(new Set(bookings().map(c=>c.reference)).size,3);
  assert.deepEqual(bookings().map(c=>c.amounts!.total).sort(),legs.map(c=>c.cashToCollect).sort());
  await app.stop();await app.start(true);token=await app.login();
  for(const c of bookings()) await app.request('/admin/dispatch/'+c.reference+'/search',{token,body:{}});
  assert.equal(bookings().length,3);
  assert.ok((await quote([line(4)])).confirmationToken);
  assert.deepEqual((await pending()).map(i=>i.variantId).sort(),[variants[3].variantId,variants[5].variantId]);
  await save(heavy,409);
  assert.equal((await quote([line(3)])).confirmationToken,undefined);
  const stock=await inventory();
  assert.deepEqual(variants.map(v=>stock.find(i=>i.variantId===v.variantId)?.reserved),[2,1,0,0,0,0]);
  assert.ok(stock.every(i=>i.stock===20));
  app.verifyNoEgress();
  console.log('PASS Álamos · 3 × 50 kg · COP 59.999 + 10.000 = 69.999 · COP 60.000 + 0 · doble confirmación concurrente, reintento y reinicio · 1 pedido, 3 reservas unitarias, 3 referencias Cargo locales, efectivo pendiente.');
}finally{await app.dispose();}
