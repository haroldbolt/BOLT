import assert from 'node:assert/strict';
import {createHash, createPublicKey, randomBytes, verify, webcrypto} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const html=await readFile(new URL('./demo-custodian.html',import.meta.url),'utf8');
const js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
const document={getElementById:()=>({addEventListener(){}})};
const ctx=vm.createContext({document, crypto:webcrypto, TextEncoder, TextDecoder, atob,btoa,isSecureContext:true});
vm.runInContext(js,ctx);
const api=vm.runInContext('({makeKey,parseRequest,signRequest})',ctx);
const makeRequest=(delta={})=>Buffer.from(JSON.stringify({
  operation:'BOLT-R4-reset-v1',installation:'demo-verificacion-local',userId:'test-staff-1',
  email:'coordinacion@bolt-demo.invalid',revision:3,nonce:randomBytes(32).toString('base64url'),expires:Date.now()+86400000,...delta
})+'\n');

test('el HTML solo permite su script intacto y no solicita recursos de red',()=>{
  assert.ok(html.includes("'sha256-"+createHash('sha256').update(js).digest('base64')+"'"));
  assert.ok(html.includes("connect-src 'none'"));
  assert.doesNotMatch(js,/\b(?:fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|sendBeacon|indexedDB)\b/);
  assert.doesNotMatch(html,/<(?:iframe|script|link)[^>]*\s(?:src|href)\s*=/i);
});

test('dos custodios crean archivos cifrados, vuelven a cargarlos y firman todos los bytes',async()=>{
  const bytes=makeRequest(), ids=['juan-david-herrera','marisol-jaramillo'], proofs=[];
  for(const id of ids) {
    const pass=randomBytes(20).toString('hex'), {pem,envelope,fingerprint}=await api.makeKey(id,pass);
    assert.equal(envelope.person,id);
    assert.equal(createPublicKey(pem).asymmetricKeyType,'ed25519');
    assert.equal(fingerprint,createHash('sha256').update(createPublicKey(pem).export({type:'spki',format:'der'})).digest('hex'));
    const loaded=JSON.parse(JSON.stringify(envelope));
    const sig=await api.signRequest(bytes,'demo-verificacion-local',loaded,pass);
    assert.deepEqual(Object.keys(sig),[id]);
    assert.equal(verify(null,bytes,pem,Buffer.from(sig[id],'base64')),true);
    assert.equal(verify(null,bytes.subarray(0,-1),pem,Buffer.from(sig[id],'base64')),false);
    await assert.rejects(api.signRequest(bytes,'demo-verificacion-local',loaded,pass+'x'));
    const tampered={...loaded,person:id===ids[0]?ids[1]:ids[0]};
    await assert.rejects(api.signRequest(bytes,'demo-verificacion-local',tampered,pass));
    await assert.rejects(api.signRequest(bytes,'otra-instalacion',loaded,pass));
    proofs.push({id,pem,signature:sig[id]});
  }
  assert.notEqual(proofs[0].pem,proofs[1].pem);
  assert.equal(verify(null,bytes,proofs[0].pem,Buffer.from(proofs[1].signature,'base64')),false);
});

test('solicitudes vencidas, para otra cuenta, alteradas y con campos malformados no son aceptadas',()=>{
  for(const changes of [{expires:Date.now()-10},{email:'otra@example.invalid'},{revision:0},{nonce:'mal'}, {operation:'otra'}]) {
    assert.throws(()=>api.parseRequest(makeRequest(changes)));
  }
  assert.throws(()=>api.parseRequest(makeRequest().subarray(0,-1)));
});

{
  const {StaffMfa}=await import('../src/lib/adminMfa.ts');
  test('el emisor y aprobador originales de BOLT aceptan únicamente las dos firmas del HTML sobre su solicitud',async()=>{
    const idA='juan-david-herrera', idB='marisol-jaramillo';
    const passA=randomBytes(20).toString('hex'), passB=randomBytes(20).toString('hex');
    const a=await api.makeKey(idA,passA), b=await api.makeKey(idB,passB);
    const env={BOLT_ADMIN_MFA_KEY:randomBytes(32).toString('base64'),BOLT_ADMIN_MFA_REQUIRED:'1',BOLT_ADMIN_MFA_CUSTODIANS:JSON.stringify({[idA]:a.pem,[idB]:b.pem})};
    const owner={id:'coord-local',email:'coordinacion@bolt-demo.invalid',mfa:{revision:2,factor:{sealed:'fixture',lastStep:0,backups:[]}}};
    const staff=new StaffMfa(env,Date.now,()=>owner,(_email,state)=>{owner.mfa=state});
    const bytes=Buffer.from(staff.requestReset(owner));
    const s1=await api.signRequest(bytes,staff.keyId,a.envelope,passA), s2=await api.signRequest(bytes,staff.keyId,b.envelope,passB);
    assert.throws(()=>staff.approveReset(owner,s1));
    assert.deepEqual(staff.approveReset(owner,{...s1,...s2}).approverFingerprints.sort(),[a.fingerprint,b.fingerprint].sort());
  });
}
