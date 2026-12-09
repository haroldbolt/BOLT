import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WAREHOUSES, validateWarehouseConfiguration } from '../data/warehouseConfig';
import { INITIAL_ORDERS } from '../data/seedData';
import { OrdersRepository } from '../lib/ordersRepository';
import { PushNotificationService } from '../lib/notifications';
import { assignmentMessage,describeWarehouse,makeWarehouseAssignment,resolveOrderWarehouse } from '../lib/warehouseAssignment';
import { resolveTerritorialAssignment } from '../lib/territoryConfig';
import { buildCustomerTracking } from '../lib/customerTracking';
import { evaluateDeliveryQuote } from '../lib/deliveryService';
import type { Order,Store } from '../types';

let count=0;
const test=(name:string,fn:()=>void)=>{fn();++count;console.log('PASS',name)};
const memory=()=>{const values=new Map<string,string>();return {getItem:(k:string)=>values.get(k) || null,setItem:(k:string,v:string)=>{values.set(k,v)}}};
const createFixture=(store:Store,id=store.id):Order=>({...structuredClone(INITIAL_ORDERS[0]),id:'TEST-'+id,storeId:store.id,storeName:store.name,warehouseAssignment:makeWarehouseAssignment('TEST-'+id,store)});
for (const id of ['HUB_KENNEDY', 'HUB_ALAMOS', 'HUB_SUBA']) test('Server warehouse assignment remains visible on the order ' + id, () => {
  const store = WAREHOUSES.find(item => item.id === id)!;
  const order = createFixture(store);
  assert.equal(assignmentMessage(order.warehouseAssignment!), `Tu pedido será preparado y despachado desde nuestra sede de ${store.customerName}.`);
  assert.equal(resolveOrderWarehouse(order)?.id, store.id);
});
test('Changed assignment remains available to order details', () => {
  const order = createFixture(WAREHOUSES[0]);
  const changed = makeWarehouseAssignment(order.id, WAREHOUSES[2], order.warehouseAssignment);
  assert.equal(assignmentMessage(changed), 'La sede asignada a tu pedido cambió a Suba.');
  assert.equal(makeWarehouseAssignment(order.id, WAREHOUSES[2], changed).id, changed.id);
});
test('Legacy order resolved by stable ID, never a browser or saved display name',()=>{
 const legacy={storeId:'HUB_SUBA',warehouseAssignment:undefined};
 assert.equal(resolveOrderWarehouse(legacy,WAREHOUSES)?.customerName,'Suba');
 assert.equal(resolveOrderWarehouse({storeId:'UNKNOWN'},WAREHOUSES),undefined);
});
test('A retired warehouse can still be resolved on a historical order',()=>{
 const historical=INITIAL_ORDERS.find(order=>order.storeId==='HUB_CENTRO');
 assert.ok(historical);
 const store=WAREHOUSES.find(warehouse=>warehouse.id===historical.storeId);
 assert.equal(store?.isActive,false);
 assert.equal(resolveOrderWarehouse(historical,WAREHOUSES)?.name,historical.storeName);
});
test('Commercial address visibility is respected',()=>assert.equal(describeWarehouse({...WAREHOUSES[0],showAddressToCustomer:false})?.address,undefined));
test('Fourth configured test warehouse works dynamically and does not enable unassigned coverage',()=>{
 const original=WAREHOUSES[2].scheduledLocalities;
 const fourth:Store={...WAREHOUSES[2],id:'TEST_FOURTH_WAREHOUSE',name:'Bolt Pets Sede Temporal',customerName:'Sede Temporal',scheduledLocalities:[],scheduledMunicipalities:[],enabledModes:['PROGRAMADO']};
 WAREHOUSES.push(fourth);
 try {
   assert.notEqual(resolveTerritorialAssignment({municipality:'Bogotá',locality:'Usaquén'}).assignedStoreId,fourth.id);
   WAREHOUSES[2].scheduledLocalities=['Suba'];fourth.scheduledLocalities=['Usaquén'];
   assert.equal(resolveTerritorialAssignment({municipality:'Bogotá',locality:'Usaquén'}).assignedStoreId,fourth.id);
   const q=evaluateDeliveryQuote({destination:{address:'Calle 150 #16-56',municipality:'Bogotá',locality:'Usaquén',coordinates:{lat:4.731531,lng:-74.041785}},requestedMode:'PROGRAMADO'},WAREHOUSES);
   assert.equal(q.assignedStoreId,fourth.id);assert.equal(q.scheduledEligible,true);
   const order=createFixture(fourth);assert.equal(assignmentMessage(order.warehouseAssignment!),'Tu pedido será preparado y despachado desde nuestra sede de Sede Temporal.');
   assert.equal(resolveOrderWarehouse(order)?.customerName,'Sede Temporal');
   const disabled=evaluateDeliveryQuote({destination:q.destination,requestedMode:'PROGRAMADO'},WAREHOUSES.map(s=>s.id===fourth.id?{...s,enabledModes:[]}:s));
   assert.equal(disabled.scheduledEligible,false);assert.equal(disabled.reasonCode,'MODE_UNAVAILABLE');
 } finally {WAREHOUSES.pop();WAREHOUSES[2].scheduledLocalities=original}
 assert.ok(!WAREHOUSES.some(s=>s.id===fourth.id));
});
test('Assignment and event ID survive repository restart; same operation has no extra event',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bolt-warehouse-'));
 try {
   const repo=new OrdersRepository({dataDir:dir}),store=WAREHOUSES[0];const order=createFixture(store,'PERSISTENCE');order.warehouseAssignment=undefined;
   order.creationRequestId='test-idempotency';order.creationRequestFingerprint='same';
   const saved=repo.createOrder(order,undefined,store).order!;assert.ok(saved.warehouseAssignment);
   const loaded=new OrdersRepository({dataDir:dir});assert.deepEqual(loaded.getOrderById(order.id)?.warehouseAssignment,saved.warehouseAssignment);
   assert.equal(loaded.createOrder({...order,id:'DIFFERENT-ID'},undefined,store).order?.id,order.id);
   assert.throws(()=>loaded.recordWarehouseAssignment(order.id,WAREHOUSES[2],{role:'CLIENTE',name:'Fixture'}),/autorizada/);
   const changed=loaded.recordWarehouseAssignment(order.id,WAREHOUSES[2],{role:'ADMINISTRADOR',name:'Fixture'});
   assert.equal(changed.warehouseAssignment?.kind,'CHANGED');const eventId=changed.warehouseAssignment?.id;
   assert.equal(loaded.recordWarehouseAssignment(order.id,WAREHOUSES[2],{role:'ADMINISTRADOR',name:'Fixture'}).warehouseAssignment?.id,eventId);
   assert.equal(new OrdersRepository({dataDir:dir}).getOrderById(order.id)?.warehouseAssignment?.id,eventId);
 } finally {fs.rmSync(dir,{recursive:true,force:true})}
});
test('Configuration rejects duplicate IDs and territorial overlap',()=>{
 assert.throws(()=>validateWarehouseConfiguration([WAREHOUSES[0],WAREHOUSES[0]]),/duplicado/);
 assert.throws(()=>validateWarehouseConfiguration([WAREHOUSES[0],{...WAREHOUSES[0],id:'TEST_DUPLICATE_TERRITORY'}]),/más de una/);
});
test('Delivery stages replace approvals and old simulated alerts', () => {
  const storage = memory();
  storage.setItem('bolt_pets_notifications_v1', JSON.stringify({ notifications: [
    { id: 'notif-legacy', orderId: 'SYS', type: 'ORDER_CONFIRMED', title: 'Solicitud recibida' },
    { id: 'notif-fixture', orderId: 'ORD-2026-8941', type: 'ORDER_ON_THE_WAY', title: 'Ensayo' },
  ] }));
  const service = new PushNotificationService(storage);
  assert.deepEqual(service.getNotifications(), []);
  const order = createFixture(WAREHOUSES[0]);
  const now = Date.now();
  order.fulfillmentStatus = 'CONFIRMADO';
  order.timestamps = { ...order.timestamps, prepStartedAt: undefined, prepCompletedAt: undefined, deliveredAt: undefined, pickedUpAt: undefined };
  const tracking = () => buildCustomerTracking({ order, maxAgeSeconds: 60, simulation: false, now });
  service.notifyTracking(tracking(), null);
  assert.deepEqual(service.getNotifications(), []);
  order.fulfillmentStatus = 'EN_ALISTAMIENTO';
  order.timestamps.prepStartedAt = new Date(now).toISOString();
  const preparing = tracking();
  service.notifyTracking(preparing, null);
  service.notifyTracking(preparing, null);
  assert.deepEqual(service.getNotifications().map(item => item.title), ['En preparación']);
  service.markAllAsRead();
  const resumed = new PushNotificationService(storage);
  resumed.notifyTracking(preparing, null);
  assert.equal(resumed.getNotifications().length, 1);
  assert.equal(resumed.getNotifications()[0].read, true);
  assert.equal(resumed.getActiveNotification(), null);
  order.fulfillmentStatus = 'LISTO_PARA_DESPACHO';
  order.timestamps.prepCompletedAt = new Date(now).toISOString();
  resumed.notifyTracking(tracking(), null);
  order.fulfillmentStatus = 'EN_CAMINO';
  order.timestamps.pickedUpAt = new Date(now).toISOString();
  const inTransit = tracking();
  resumed.notifyTracking(inTransit, null);
  assert.deepEqual(resumed.getNotifications().map(item => item.title),
    ['En camino', 'Entregado al conductor', 'Pedido preparado', 'En preparación']);
  order.fulfillmentStatus = 'ENTREGADO';
  order.timestamps.deliveredAt = new Date(now).toISOString();
  resumed.notifyTracking(tracking(), null);
  assert.equal(resumed.getNotifications()[0].title, 'Pedido entregado');
});

test('Approach alerts use current custody, fresh readings and separate shipments', () => {
  const service = new PushNotificationService(memory());
  const order = createFixture(WAREHOUSES[0]);
  const now = Date.now();
  order.fulfillmentStatus = 'EN_CAMINO';
  order.timestamps.pickedUpAt = new Date(now - 10 * 60_000).toISOString();
  order.deliveryAddress.coordinates = { lat: 4.7, lng: -74.1 };
  const snapshot = buildCustomerTracking({ order, maxAgeSeconds: 60, simulation: false, now });
  const destination = snapshot.destination.coordinates!;
  const sample = (etaMinutes: number, measuredAt = now, coordinates = { lat: destination.lat + 0.005, lng: destination.lng }) =>
    ({ ...snapshot, cargoLocation: { status: 'LIVE' as const, measuredAt, coordinates, etaMinutes } });
  service.notifyTracking(sample(3, now - 90_000), null);
  service.notifyTracking(sample(0), null);
  assert.deepEqual(service.getNotifications(), []);
  service.notifyTracking(sample(3), null);
  service.notifyTracking(sample(0.9), null);
  service.notifyTracking(sample(0, now, destination), null);
  service.notifyTracking(sample(1), null);
  assert.deepEqual(service.getNotifications().map(item => item.type), ['ARRIVED', 'ONE_MINUTE', 'THREE_MINUTES']);

  const split = { ...snapshot, isSplitOrder: true, childShipments: [
    { shipmentId: 'a', shipmentIndex: 1, fulfillmentStatus: 'EN_CAMINO' as const },
    { shipmentId: 'b', shipmentIndex: 2, fulfillmentStatus: 'EN_CAMINO' as const },
  ] };
  const gps = (offset: number) => ({ orderId: order.id, latitude: destination.lat + offset, longitude: destination.lng,
    accuracy: 5, timestamp: now, sequenceNumber: 1, secondsAgo: 0 });
  service.notifyTracking({ ...split, locationStatus: 'LIVE', telemetry: gps(0.003) }, null);
  service.notifyTracking({ ...split, shipmentId: 'a', locationStatus: 'LIVE', telemetry: gps(0.003) }, null);
  service.notifyTracking({ ...split, shipmentId: 'a', locationStatus: 'LIVE', telemetry: gps(0.001) }, null);
  service.notifyTracking({ ...split, shipmentId: 'a', locationStatus: 'LIVE', telemetry: gps(0) }, null);
  service.notifyTracking({ ...split, shipmentId: 'b', locationStatus: 'LIVE', telemetry: gps(0.001) }, null);
  assert.deepEqual(service.getNotifications().slice(0, 4).map(item => [item.type, item.message.split(' · ')[0]]), [
    ['ONE_MINUTE', 'Entrega 2'], ['ARRIVED', 'Entrega 1'], ['ONE_MINUTE', 'Entrega 1'], ['THREE_MINUTES', 'Entrega 1'],
  ]);
});
console.log(`${count} warehouse notification cases passed`);
