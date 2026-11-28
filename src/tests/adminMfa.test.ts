import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createOTP} from '@better-auth/utils/otp';
import {base32} from '@better-auth/utils/base32';
import {AdminAuthService} from '../lib/adminAuthService';
import {AdminMfaError} from '../lib/adminMfa';

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'bolt-r4-own-staff-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'accounts.json');
  const env: NodeJS.ProcessEnv = {BOLT_ADMIN_MFA_REQUIRED:'1', BOLT_ADMIN_MFA_KEY:crypto.randomBytes(32).toString('base64')};
  let instant = 1_800_000_000_000;
  const now = ()=>instant, advance = (ms: number)=>{instant+=ms;};
  const restart = ()=>new AdminAuthService(file,{mode:'isolated',env,now});
  const auth = restart();
  const account = {name:'Personal de ensayo', email:'fixture@example.invalid', password:crypto.randomUUID()};
  const setup = auth.setupMasterAdmin(account);
  assert.equal(setup.token,undefined); assert.equal(setup.mfa?.stage,'enroll');
  const login = (service=auth)=>service.login(account.email,account.password);
  const otp = (secret: string, shift=0)=>createOTP(base32.decode(secret)).hotp(Math.floor(instant/30_000)+shift);
  const enroll = async () => {
    const ticket = auth.issueMfaEnrollment(account.email);
    const challenge = login().mfa!.challenge;
    const {secret,otpauthUri} = auth.beginMfaEnrollment(challenge,ticket);
    assert.equal(new URL(otpauthUri).searchParams.get('secret'),secret);
    assert.equal(auth.beginMfaEnrollment(challenge,ticket).secret,secret);
    const completed = auth.completeMfa(challenge,await otp(secret));
    assert.ok(completed.token && completed.backupCodes?.length === 8);
    return {secret, ticket, challenge, token:completed.token, codes:completed.backupCodes, completed};
  };
  return { auth, file, account, env, now, advance, restart, login, otp, enroll };
}

test('first enrollment is separately authorized; the account owns the factor and no secret is returned in a profile', async t=>{
  const f=fixture(t), initial=f.login();
  assert.ok(initial.mfa?.ticketRequired); assert.equal(initial.token,undefined);assert.equal(initial.user,undefined);
  assert.throws(()=>f.auth.beginMfaEnrollment(initial.mfa!.challenge,crypto.randomUUID()),AdminMfaError);
  assert.equal(f.auth.verifyStaffSession(initial.mfa.challenge),null);
  const {secret,ticket,challenge,token,codes,completed}=await f.enroll();
  assert.throws(()=>f.auth.completeMfa(challenge,'000000'),AdminMfaError);
  assert.throws(()=>f.auth.issueMfaEnrollment(f.account.email),AdminMfaError);
  assert.ok(f.auth.hasRecentMfa(token));
  const persisted=fs.readFileSync(f.file,'utf8');
  for (const value of [secret,ticket,...codes]) assert.equal(persisted.includes(value),false);
  for (const projection of [completed.user,f.auth.verifySession(token)]) {
    assert.ok(projection);assert.equal('mfa' in projection,false);
  }
  const operator='fixture-operator@example.invalid', password=crypto.randomUUID();
  f.auth.createStoreOperator(operator,'Operación de prueba',password,'HUB_SUBA');
  const ot=f.auth.issueMfaEnrollment(operator), c=f.auth.login(operator,password).mfa!.challenge;
  assert.throws(()=>f.auth.beginMfaEnrollment(c,ticket),AdminMfaError);
  const os=f.auth.beginMfaEnrollment(c,ot).secret;
  const session=f.auth.completeMfa(c,await f.otp(os));
  assert.equal(f.auth.verifySession(session.token),null);
  assert.equal(f.auth.verifyStaffSession(session.token)?.storeId,'HUB_SUBA');
});
test('TOTP freshness, challenge expiry, replay and credential restriction survive restart',async t=>{
  const f=fixture(t), first=await f.enroll();
  const challenge=f.login().mfa!.challenge, used=await f.otp(first.secret);
  assert.throws(()=>f.auth.completeMfa(challenge,used),AdminMfaError);
  f.advance(5*60_000);
  assert.equal(f.auth.hasRecentMfa(first.token),false);
  assert.throws(()=>f.auth.regenerateMfaBackupCodes(first.token),AdminMfaError);
  assert.throws(()=>f.auth.completeMfa(challenge,'000000'),AdminMfaError);
  const fresh=await f.otp(first.secret);
  f.auth.verifyMfaForSession(first.token,fresh);
  assert.ok(f.auth.hasRecentMfa(first.token));
  const r=f.restart();
  assert.equal(r.verifySession(first.token),null);
  const c=f.login(r);
  assert.equal(c.mfa?.stage,'verify');
  assert.throws(()=>r.completeMfa(c.mfa!.challenge,fresh),AdminMfaError);
  const old=await f.otp(first.secret,-3);
  assert.throws(()=>r.completeMfa(c.mfa!.challenge,old),AdminMfaError);
  f.advance(30_000);
  assert.ok(r.completeMfa(c.mfa!.challenge,await f.otp(first.secret)).token);
  delete f.env.BOLT_ADMIN_MFA_REQUIRED;
  assert.equal(f.restart().isMfaRequired(),true);
  const key=f.env.BOLT_ADMIN_MFA_KEY;delete f.env.BOLT_ADMIN_MFA_KEY;
  assert.throws(f.restart); f.env.BOLT_ADMIN_MFA_KEY=crypto.randomBytes(32).toString('base64');
  assert.throws(f.restart); f.env.BOLT_ADMIN_MFA_KEY=key;
  assert.equal(f.login(f.restart()).token,undefined);
});
test('regeneration invalidates backups, double redemption cannot grant two sessions, incomplete recovery can restart',async t=>{
  const f=fixture(t), first=await f.enroll();
  const codes=f.auth.regenerateMfaBackupCodes(first.token);
  const c=f.login().mfa!.challenge;
  assert.throws(()=>f.auth.completeMfa(c,first.codes[0]),AdminMfaError);
  const attempt=()=>Promise.resolve().then(()=>f.auth.completeMfa(c,codes[0]));
  const results=await Promise.allSettled([attempt(),attempt()]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(f.auth.verifyStaffSession(first.token),null);
  const r=f.restart(), nc=f.login(r).mfa!.challenge;
  assert.throws(()=>r.completeMfa(nc,codes[0]),AdminMfaError);
  const rotation=r.completeMfa(nc,codes[1]);
  assert.equal(rotation.token,undefined);assert.equal(rotation.mfa?.ticketRequired,false);
  const newSeed=r.beginMfaEnrollment(rotation.mfa!.challenge,'').secret;
  const second=r.completeMfa(rotation.mfa!.challenge,await f.otp(newSeed));
  assert.equal(second.backupCodes?.length,8);
  const nc2=f.login(r).mfa!.challenge;
  assert.throws(()=>r.completeMfa(nc2,codes[2]),AdminMfaError);
});
test('assisted reset verifies two independent signatures for this identity and this request',async t=>{
  const f=fixture(t), first=await f.enroll();
  const custodians=[crypto.generateKeyPairSync('ed25519'),crypto.generateKeyPairSync('ed25519')];
  const [one,two]=custodians.map(key=>key.publicKey.export({format:'pem',type:'spki'}).toString());
  f.env.BOLT_ADMIN_MFA_CUSTODIANS=JSON.stringify({primary:one,duplicate:one,backup:two});
  const msg=f.auth.requestMfaReset(f.account.email);
  const [a,b]=custodians.map(key=>crypto.sign(null,Buffer.from(msg),key.privateKey).toString('base64'));
  const incompleteSignatures: Record<string,string>[] = [{primary:a},{primary:a,duplicate:a},{primary:a,backup:a}];
  for (const incomplete of incompleteSignatures) {
    assert.throws(()=>f.auth.approveMfaReset(f.account.email,incomplete),AdminMfaError);
  }
  assert.ok(f.auth.verifySession(first.token));
  const ticket=f.auth.approveMfaReset(f.account.email,{primary:a,backup:b});
  assert.throws(()=>f.auth.approveMfaReset(f.account.email,{primary:a,backup:b}),AdminMfaError);
  assert.equal(f.auth.verifySession(first.token),null);
  const r=f.restart(), c=f.login(r).mfa!;
  assert.equal(c.stage,'enroll');assert.equal(c.ticketRequired,true);
  const {secret}=r.beginMfaEnrollment(c.challenge,ticket);
  assert.ok(r.completeMfa(c.challenge,await f.otp(secret)).token);
});
test('restarting and obtaining a new challenge do not reset the per-account verification limit',async t=>{
  const f=fixture(t);await f.enroll();
  let r=f.auth;
  for(let i=0;i<6;i++) {
    r=f.restart();
    const c=f.login(r).mfa!.challenge;
    assert.throws(()=>r.completeMfa(c,'not-an-otp'),(err:Error)=>err instanceof AdminMfaError && err.status===(i===5?429:401));
  }
  assert.throws(()=>f.login(f.restart()),(err:Error)=>err instanceof AdminMfaError && err.status===429);
  f.advance(15*60_000);
  assert.equal(f.login(f.restart()).mfa?.stage,'verify');
});

test('offline ticket issuance uses the managed store, excludes secrets from logs and cannot run with a live writer', async t=>{
  const { adminBootstrapFixture }=await import('./adminBootstrapFixture.mjs');
  const { acquireCatalogWriterLock }=await import('../lib/catalogWriterLock');
  const { spawnSync }=await import('node:child_process');
  const volume=fs.mkdtempSync(path.join(os.tmpdir(),'bolt-r4-managed-'));
  const vault=fs.mkdtempSync(path.join(os.tmpdir(),'bolt-r4-tickets-'));
  t.after(()=>{fs.rmSync(volume,{recursive:true,force:true});fs.rmSync(vault,{recursive:true,force:true});});
  const email='r4-offline@example.invalid', password=crypto.randomUUID();
  const configuration=adminBootstrapFixture(volume,email);
  t.after(configuration.dispose);
  const env={...configuration.env,BOLT_ADMIN_MFA_REQUIRED:'1',BOLT_ADMIN_MFA_KEY:crypto.randomBytes(32).toString('base64')};
  const file=path.join(volume,'src/data/persisted-admin-auth.json');
  const setup=new AdminAuthService(file,{mode:'managed',env}).setupMasterAdmin({email,password,name:'Prueba local'});
  assert.equal(setup.token,undefined);assert.equal(setup.mfa?.stage,'enroll');
  const output=path.join(vault,'enrolamiento');
  const run=()=>spawnSync(process.execPath,['--import','tsx','scripts/admin-mfa.ts','issue',volume,output],
    {encoding:'utf8',env:{...env,PATH:process.env.PATH,BOLT_ADMIN_MAINTENANCE_EMAIL:email}});
  const release=acquireCatalogWriterLock(volume);
  try { assert.notEqual(run().status,0); } finally { release(); }
  const issued=run();assert.equal(issued.status,0);
  const ticket=fs.readFileSync(output,'utf8').trim();
  assert.equal(ticket.length,43);assert.equal(fs.statSync(output).mode & 0o077,0);
  assert.ok(!issued.stdout.includes(ticket) && !issued.stderr.includes(ticket));
  assert.notEqual(run().status,0);
  const auth=new AdminAuthService(file,{mode:'managed',env});
  const login=auth.login(email,password); assert.ok(login.mfa?.ticketRequired);
  assert.ok(auth.beginMfaEnrollment(login.mfa.challenge,ticket).secret);
});

test('activating MFA on an existing store preserves staff identifiers and closes all existing password-only sessions', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bolt-r4-transition-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'staff.json'), password=crypto.randomUUID();
  const coord='coordination-transition@example.invalid', operator='store-transition@example.invalid';
  const previous=new AdminAuthService(file,{mode:'isolated',env:{}});
  const session=previous.setupMasterAdmin({name:'Coordinación de prueba',email:coord,password});
  const staff=previous.createStoreOperator(operator,'Operador de prueba',password,'HUB_ALAMOS');
  assert.ok(session.token && staff);
  const before=JSON.parse(fs.readFileSync(file,'utf8'));
  const env={BOLT_ADMIN_MFA_REQUIRED:'1',BOLT_ADMIN_MFA_KEY:crypto.randomBytes(32).toString('base64')};
  const transitioned=new AdminAuthService(file,{mode:'isolated',env});
  const after=JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(after.version,'3.0.0');assert.deepEqual(after.admins,before.admins);
  assert.equal(previous.verifyStaffSession(session.token),null);
  for (const email of [coord,operator]) {
    const start=transitioned.login(email,password);
    assert.equal(start.token,undefined);assert.equal(start.mfa?.stage,'enroll');
    assert.equal(start.mfa?.ticketRequired,true);
  }
  const bytes=fs.readFileSync(file,'utf8');
  new AdminAuthService(file,{mode:'isolated',env});
  assert.equal(fs.readFileSync(file,'utf8'),bytes);
  assert.throws(()=>new AdminAuthService(file,{mode:'isolated',env:{}}));
});
