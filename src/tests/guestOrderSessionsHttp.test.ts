import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type AddressInfo } from 'node:net';
import test from 'node:test';
import { FulfillmentStorage } from '../lib/fulfillmentStorage';
import { newDispatchState } from '../types/dispatch';
import { INITIAL_ORDERS } from '../data/seedData';
import { createHash } from 'node:crypto';

test('HTTP R5 de invitado: compras simultáneas, historial, foto, eventos y transferencia a cuenta', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'bolt-r5-guest-http-'));
  const volume = path.join(root,'bolt-dispatch-simulation-r5-guest');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  execFileSync(process.execPath,['--import','tsx','src/tests/createIntegrationReview.ts',volume],{stdio:'pipe'});
  const directory = path.join(volume,'.bolt-private/orders');
  const store = new FulfillmentStorage(directory);
  const historical = {...structuredClone(INITIAL_ORDERS[0]),id:'HIST-R5-READY',orderNumber:'HIST-R5-READY',customerAccountId:undefined,fulfillmentStatus:'CONFIRMADO'};
  const oldProof = createHash('sha256').update(randomUUID()).digest('base64url');
  const dispatch = newDispatchState();
  dispatch.guestHashes[historical.id] = createHash('sha256').update(oldProof).digest('hex');
  store.commit({orders:[historical],drivers:[],telemetry:{},audit:[],dispatch});
  const probe = createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(done=>probe.close(()=>done()));
  const origin = 'http://127.0.0.1:'+port;
  const child = spawn(process.execPath,['--import','tsx','scripts/customer/browser-review.ts',volume],{
    env:{PATH:process.env.PATH,BOLT_CUSTOMER_REVIEW_PORT:String(port),BOLT_FIRST_PARTY_SESSIONS:'1',BOLT_GUEST_LEGACY_EXCHANGE_UNTIL:new Date(Date.now()+86400000).toISOString()},
    stdio:['ignore','pipe','pipe'],
  });
  // Synthetic account mail stays in the isolated fixture. Keep process logs out of test output.
  child.stdout.resume(); child.stderr.resume();
  t.after(async()=>{ if(child.exitCode===null && child.signalCode===null){const done=once(child,'exit');child.kill();await done;} });
  let ready=false;
  for(let i=0;i<200 && !ready;i++){
    if(child.exitCode!==null) throw Error('El servidor de prueba no inició.');
    try{ready=(await fetch(origin+'/api/customer/config')).ok;}catch{}
    if(!ready)await new Promise(done=>setTimeout(done,100));
  }
  assert.ok(ready);
  const browser = () => {
    const jar = new Map<string,string>();
    return {jar, request: async (route:string,body?:object,extra:Record<string,string>={},method=body===undefined?'GET':'POST')=>{
      const response=await fetch(origin+route,{method,redirect:'manual',headers:{
        Origin:origin,'X-Bolt-CSRF':'1',Cookie:[...jar].map(([key,value])=>key+'='+value).join('; '),
        ...(body!==undefined && {'Content-Type':'application/json'}),...extra,
      },...(body!==undefined && {body:JSON.stringify(body)})});
      for(const cookie of response.headers.getSetCookie()){
        const pair=cookie.split(';')[0],split=pair.indexOf('=');
        jar.set(pair.slice(0,split),pair.slice(split+1));
      }
      const data=await response.json().catch(()=>undefined);
      return {status:response.status,data,headers:response.headers};
    }};
  };
  const a=browser(), b=browser();
  const pathFor=(id:string)=>'/api/v1/orders/'+id;
  assert.equal((await a.request('/api/v1/guest/session')).status,428);
  const checkout='/api/v1/simulation/customer-checkout', key={'Idempotency-Key':randomUUID()};
  assert.equal((await a.request(checkout,{},key)).status,428);
  for(const client of [a,b]){
    const session=await client.request('/api/v1/checkout/attempt',{});
    assert.equal(session.status,204);
    assert.match(session.headers.getSetCookie()[0],/^__Host-bolt_guest_demo=.*HttpOnly; Secure; SameSite=Lax/);
    assert.equal((await client.request('/api/v1/guest/session')).data.ready,true);
  }
  const [one,retry]=await Promise.all([a.request(checkout,{},key),a.request(checkout,{},key)]);
  assert.equal(one.status,200,one.data?.code);
  assert.equal(retry.data.order.id,one.data.order.id);
  assert.equal(one.data.guestAccessToken,undefined);
  assert.equal((await b.request(checkout,{},key)).status,409);
  const id=one.data.order.id;
  const other=(await a.request(checkout,{}, {'Idempotency-Key':randomUUID()})).data.order.id;
  assert.notEqual(id,other);
  for(const route of [pathFor(id),pathFor(id)+'/tracking',pathFor(id)+'/entrance-photo',pathFor(id)+'/events']){
    assert.equal((await b.request(route)).status,403,route);
  }
  assert.equal((await a.request(pathFor(id))).status,200);
  assert.equal((await a.request(pathFor(id)+'/tracking')).status,200);
  assert.equal((await a.request(pathFor(id)+'/entrance-photo')).status,404);
  assert.equal((await a.request(pathFor(historical.id),undefined,{'X-Order-Token':oldProof})).status,403);
  const exchange='/api/v1/guest/orders/'+historical.id+'/exchange';
  assert.equal((await a.request(exchange,{}, {'X-Order-Token':oldProof})).status,200);
  assert.equal((await b.request(exchange,{}, {'X-Order-Token':oldProof})).status,403);
  assert.equal((await a.request(exchange,{}, {'X-Order-Token':oldProof})).status,200);
  assert.deepEqual((await a.request('/api/v1/guest/orders')).data.map((row:any)=>row.id).sort(),[id,other,historical.id].sort());
  assert.deepEqual((await b.request('/api/v1/guest/orders')).data,[]);
  // Keep only the guest cookie in this already-open stream when the account later signs in.
  const guestCookie=[...a.jar].map(([k,v])=>k+'='+v).join('; ');
  const stream=await fetch(origin+pathFor(id)+'/events',{headers:{Cookie:guestCookie},signal:AbortSignal.timeout(30000)});
  assert.equal(stream.status,200);
  const reader=stream.body!.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value),/connected/);
  try{
    const email='r5-guest@example.invalid',password='Fixture-'+randomUUID();
    const {legalVersion}= (await a.request('/api/customer/config')).data;
    const signup=await a.request('/api/customer-auth/sign-up/email',{email,password,name:'Prueba R5',legalConsent:{version:legalVersion,terms:true,privacy:true,marketing:false},callbackURL:'/cuenta'});
    assert.equal(signup.status,200,signup.data?.code);
    const mail=JSON.parse(fs.readFileSync(path.join(volume,'.bolt-private/customer-mail.json'),'utf8')).find((m:any)=>m.to===email);
    const verify=new URL(mail.url);
    assert.equal((await a.request(verify.pathname+verify.search)).status,302);
    assert.equal((await a.request('/api/customer-auth/sign-in/email',{email,password})).status,200);
    const owner=(await a.request('/api/customer/me')).data.user.id;
    const link='/api/customer/orders/'+id+'/link';
    assert.equal((await a.request(link,{}, {'X-Customer-Id':owner})).status,200);
    assert.equal((await a.request(link,{}, {'X-Customer-Id':owner})).status,200);
    assert.ok((await a.request('/api/customer/orders')).data.some((o:any)=>o.id===id));
    assert.equal((await a.request('/api/v1/guest/orders')).data.some((o:any)=>o.id===id),false);
    assert.equal((await b.request(pathFor(id),undefined,{Cookie:guestCookie})).status,403);
    while(!(await reader.read()).done){/* a heartbeat may already be in flight */}
    const stored=store.read();
    assert.equal(stored.orders.filter((o:any)=>o.id===id).length,1);
    assert.equal(stored.orders.find((o:any)=>o.id===id).customerAccountId,owner);
    assert.ok(stored.dispatch.guestAccess.grants[id].every((g:any)=>g.revokedAt));
  }finally{await reader.cancel().catch(()=>{});}
});
