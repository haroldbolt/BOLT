import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { sql } from 'kysely';
import { fixtureDatabase } from './customer/fixture';
import { acquireOrderLink, readHistoricalOrderLinks, withCustomerScope } from '../customer/database';
import { applyCustomerMigration } from '../customer/migration';
import { INITIAL_ORDERS, INITIAL_STORES } from '../data/seedData';
import { DEFAULT_TRANSPORT_CONFIG } from '../types/transport';
import { newDispatchState } from '../types/dispatch';
import { checkStorageRelease, FulfillmentStorage } from '../lib/fulfillmentStorage';
import type { Order } from '../types';

test('permisos por compra, canje y recuperación durables, vencimientos y vinculación', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bolt-r5-guest-'));
  const directory = path.join(root, 'orders');
  process.env.BOLT_DATA_DIR = directory;
  t.after(() => { delete process.env.BOLT_DATA_DIR; fs.rmSync(root, {recursive:true,force:true}); });
  let now = Date.now();
  const day = 86_400_000;
  const deadline = new Date(now + 14 * day).toISOString();
  const json = new FulfillmentStorage(directory);
  const snapshot = newDispatchState();
  const clone = (id: string): Order => ({
    ...structuredClone(INITIAL_ORDERS[0]), customer:{name:"Prueba R5",email:"r5@example.invalid",phone:"0000000000",isGuest:true}, id, orderNumber:id, creationRequestId:randomUUID(),
    createdAt:new Date(now).toISOString(), fulfillmentStatus:'CONFIRMADO',
    deliveryMode:'PROGRAMADO', scheduledWindow: {date:new Date(now + 12 * day).toISOString().slice(0,10)} as Order['scheduledWindow'],
    driver:undefined, childShipments:undefined, isSplitOrder:false, statusHistory:[],
    timestamps:{confirmedAt:new Date(now).toISOString()}, assignmentId:'ASG-'+id, customerAccountId:undefined,
  });
  const legacy = clone('LEGACY-READY'), later = clone('LEGACY-LATE'), closed = clone('LEGACY-CLOSED');
  closed.fulfillmentStatus = 'ENTREGADO';
  closed.timestamps.deliveredAt = new Date(now - 10 * day).toISOString();
  const oldToken = randomBytes(32).toString('base64url');
  const digest = (s:string)=>createHash('sha256').update(s).digest('hex');
  snapshot.guestHashes[legacy.id] = digest(oldToken);
  snapshot.guestHashes[later.id] = digest(oldToken);
  const alreadyLinked = clone('LEGACY-LINKED');
  snapshot.guestHashes[alreadyLinked.id] = digest(oldToken);
  const secret = randomBytes(32).toString('hex'), oldCase = randomUUID(), pendingCase = randomUUID();
  snapshot.recoveries = {
    [oldCase]: {id:oldCase,orderId:closed.id,reference:closed.id,secretHash:digest(secret),createdAt:now-1000,expiresAt:now+day,status:'APPROVED',
      review:{method:'IN_PERSON_DOCUMENT_REVIEW',reference:'CASE-REVIEW01',actorId:'STAFF-FIXTURE',at:now}},
    [pendingCase]: {id:pendingCase,orderId:later.id,reference:later.id,secretHash:digest(secret),createdAt:now-1000,expiresAt:now+day,status:'PENDING'},
  };
  json.commit({orders:[legacy,later,closed,alreadyLinked],drivers:[],telemetry:{},audit:[],dispatch:snapshot});
  assert.equal(json.read().version,2);
  const { OrdersRepository } = await import('../lib/ordersRepository');
  const { DispatchService } = await import('../lib/dispatchService');
  const { TrackingRecovery } = await import('../lib/trackingRecovery');
  const boot = () => {
    const repo = new OrdersRepository({dataDir:directory});
    const service = new DispatchService({repo,stores:()=>INITIAL_STORES,products:()=>[],transport:()=>DEFAULT_TRANSPORT_CONFIG,now:()=>now});
    return {repo, service, access:service.guestAccess, recovery:new TrackingRecovery(repo,service,()=>now)};
  };
  let {repo,service,access,recovery} = boot();
  access.activate(true,deadline);
  assert.equal(json.read().version,3);
  assert.deepEqual(repo.getAllOrders(),JSON.parse(JSON.stringify([legacy,later,closed,alreadyLinked])));
  const oldReader = path.join(root,'old-reader');
  fs.mkdirSync(oldReader);
  fs.writeFileSync(path.join(oldReader,'storage-contract.json'),JSON.stringify({format:'bolt-fulfillment',readVersions:[0,1,2],writeVersion:2}));
  assert.throws(()=>checkStorageRelease(directory,oldReader),/incompatible/);
  assert.throws(()=>access.activate(false),/v3/);
  const rawA = access.prepare().token, rawB = access.prepare().token;
  const a = access.sessionId(rawA)!, b = access.sessionId(rawB)!;
  assert.ok(a && b && a!==b);
  const db = fixtureDatabase();
  t.after(()=>db.destroy());
  await sql.raw('CREATE ROLE bolt_r5_owner NOSUPERUSER NOBYPASSRLS; GRANT CREATE ON SCHEMA public TO bolt_r5_owner; SET ROLE bolt_r5_owner').execute(db);
  await applyCustomerMigration(db);
  for(const id of ['ACCOUNT-ONE','ACCOUNT-TWO']) await db.insertInto('customer_user').values({
    id,name:id,email:id+'@example.invalid',emailVerified:true,createdAt:new Date(),updatedAt:new Date(),legalReceipt:'{}',deletionPending:false,
  }).execute();
  await acquireOrderLink(db,'ACCOUNT-TWO',alreadyLinked.id,()=>{});
  access.importHistoricalLinks(await readHistoricalOrderLinks(db));
  assert.equal(access.needsHistoricalLinks,false);
  assert.equal(repo.getOrderById(alreadyLinked.id)?.customerAccountId,'ACCOUNT-TWO');
  assert.throws(()=>access.exchange(alreadyLinked.id,oldToken,a,deadline),/privado/);
  assert.equal(access.sessionId(randomBytes(32).toString('base64url')),undefined);
  assert.equal(service.authorizeGuest(legacy.id,oldToken),false);
  const exchange = (owner:string)=>Promise.resolve().then(()=>access.exchange(legacy.id,oldToken,owner,deadline));
  const raced = await Promise.allSettled([exchange(a),exchange(b)]);
  assert.deepEqual(raced.map(r=>r.status),['fulfilled','rejected']);
  assert.equal(access.allows(legacy.id,b),false);
  assert.equal(access.allows(later.id,a),false);
  const newOrder = clone('NEW-SESSION-ORDER');
  const catalog = newOrder.items.map(i=>({id:i.productId,stockByStore:{[newOrder.storeId]:6},reservedStockByStore:{}})) as any[];
  newOrder.checkoutAttemptVerifier = digest('fixture-unique');
  newOrder.creationRequestFingerprint = digest('fixture-cart');
  assert.equal(service.createOrder(newOrder,catalog,undefined,a).success,true);
  assert.equal(service.createOrder(structuredClone(newOrder),catalog,undefined,a).success,true);
  assert.throws(()=>service.createOrder(structuredClone(newOrder),catalog,undefined,b),/privado/);
  assert.equal(catalog[0].reservedStockByStore[newOrder.storeId],newOrder.items[0].quantity);
  assert.deepEqual(access.list(a).map(o=>o.id).sort(),[newOrder.id,legacy.id].sort());
  assert.equal(json.read().dispatch.guestHashes[newOrder.id],undefined);
  ({repo,service,access,recovery}=boot());
  access.activate(true,deadline);
  assert.deepEqual(access.exchange(legacy.id,oldToken,a,deadline),{orderId:legacy.id});
  assert.equal(recovery.status({id:pendingCase,secret},b).status,'PENDING');
  assert.deepEqual(recovery.status({id:oldCase,secret},b),{id:oldCase,status:'APPROVED',orderId:closed.id});
  assert.throws(()=>recovery.status({id:oldCase,secret},a),/Solicitud no disponible/);
  assert.deepEqual(recovery.status({id:oldCase,secret},b),{id:oldCase,status:'APPROVED',orderId:closed.id});
  assert.equal(access.allows(closed.id,b,true),false);
  assert.equal(repo.getOrderById(closed.id)?.fulfillmentStatus,'ENTREGADO');
  const id = randomUUID(), input = {id,reference:newOrder.id};
  recovery.begin(input,b);
  assert.throws(()=>recovery.status({id},a),/Solicitud no disponible/);
  recovery.approve(id,{verifiedOwner:true,method:'IN_PERSON_DOCUMENT_REVIEW',evidenceReference:'CASE-REVIEW02'},'STAFF-FIXTURE');
  recovery.status({id},b);
  assert.equal(access.allows(newOrder.id,a),false);
  assert.equal(access.allows(newOrder.id,b),true);
  const link=()=>access.link(newOrder.id,'ACCOUNT-ONE',b);
  await assert.rejects(acquireOrderLink(db,'ACCOUNT-ONE',newOrder.id,()=>{ throw Error('Before publication'); }),/Before publication/);
  assert.equal(access.allows(newOrder.id,b),true);
  await assert.rejects(acquireOrderLink(db,'ACCOUNT-ONE',newOrder.id,()=>{
    link(); throw Error('After publication');
  }),/After publication/);
  const rows=()=>withCustomerScope(db,'ACCOUNT-ONE',tx=>tx.selectFrom('customer_order_links').select('order_id').execute());
  assert.equal((await rows()).length,0);
  ({repo,service,access,recovery}=boot());
  assert.equal(repo.getOrderById(newOrder.id)?.customerAccountId,'ACCOUNT-ONE');
  assert.equal(access.allows(newOrder.id,b),false);
  await assert.rejects(acquireOrderLink(db,'ACCOUNT-TWO',newOrder.id,()=>access.link(newOrder.id,'ACCOUNT-TWO',a)),/privado/);
  assert.equal(await acquireOrderLink(db,'ACCOUNT-ONE',newOrder.id,link),true);
  assert.deepEqual(await rows(),[{order_id:newOrder.id}]);
  assert.equal(access.allows(newOrder.id,b),false);
  assert.throws(()=>access.link(newOrder.id,'ACCOUNT-TWO',a),/privado/);
  ({repo,service,access,recovery}=boot());
  assert.equal(repo.getOrderById(newOrder.id)?.customerAccountId,'ACCOUNT-ONE');
  assert.equal(access.list(b).some(o=>o.id===newOrder.id),false);
  assert.throws(()=>recovery.status({id},b),/Solicitud no disponible/);
  for(let i=0;i<3;i++){
    now += day * 0.75;
    assert.equal(access.sessionId(rawB,true),b);
  }
  assert.equal(access.allows(closed.id,b),false,'48 horas tras verificación');
  assert.equal(access.sessionId(rawA),undefined,'24 horas sin uso');
  for(let i=0;i<6;i++){ now+=day*0.75; assert.equal(access.sessionId(rawB,true),b); }
  now+=day*0.25;
  assert.equal(access.sessionId(rawB,true),undefined,'siete días desde emisión');
  assert.equal(repo.getOrderById(newOrder.id)?.scheduledWindow?.date,newOrder.scheduledWindow?.date);
  now=Date.parse(deadline);
  const fresh = access.sessionId(access.prepare().token)!;
  const laterDate = new Date(now+14*day).toISOString();
  access.activate(true,laterDate);
  assert.throws(()=>access.exchange(later.id,oldToken,fresh,laterDate),/privado/);
  assert.equal(service.authorizeGuest(later.id,oldToken),false);
  assert.equal(json.read().orders.length,5);
});
