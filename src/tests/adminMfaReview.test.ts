import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createOTP} from '@better-auth/utils/otp';
import {base32} from '@better-auth/utils/base32';
import {AdminAuthService} from '../lib/adminAuthService';
import {acquireCatalogWriterLock} from '../lib/catalogWriterLock';
import {prepareDemoStaffMfa,reviewStaff} from '../../deployment/demo-staff-mfa.mjs';

function fixture(t: TestContext) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bolt-demo-r4-vault-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const vault = path.join(base,'vault'), runtime=path.join(base,'demo'), internal=path.join(runtime,'.bolt-private');
  fs.mkdirSync(vault,{mode:0o700}); fs.mkdirSync(internal,{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(internal,'hosted-demo.json'),JSON.stringify({version:1,kind:'BOLT_MEETING_DEMO'}),{mode:0o600});
  const call = (args:string[], env:NodeJS.ProcessEnv={})=>spawnSync(process.execPath,['--import','tsx','scripts/admin-mfa-review.ts',...args],{env:{PATH:process.env.PATH,...env},encoding:'utf8'});
  return { base,vault,runtime,internal,call };
}
function generate(f: ReturnType<typeof fixture>) {
  const made=f.call(['generate',f.vault]);
  assert.equal(made.status,0);assert.equal(made.stdout,'');assert.equal(made.stderr,'');
  const read=(name:string)=>fs.readFileSync(path.join(f.vault,name),'utf8');
  const seed=read('review-seed.json'),key=read('mfa-key.txt').trim();
  return {seed,key,env:{BOLT_ADMIN_MFA_REQUIRED:'1',BOLT_ADMIN_MFA_REVIEW_SEED:seed,BOLT_ADMIN_MFA_KEY:key},
    passwords:JSON.parse(read('passwords.json')),tickets:JSON.parse(read('enrollment-tickets.json'))};
}

test('five synthetic staff receive independent passwords and enrollment authorizations, preserve their scopes and a probe can enroll',async t=>{
  const f=fixture(t);
  assert.equal(prepareDemoStaffMfa(f.runtime,{}),null);
  const g=generate(f);
  assert.ok(f.call(['generate',f.vault]).status);
  for (const name of fs.readdirSync(f.vault)) assert.equal(fs.statSync(path.join(f.vault,name)).mode & 0o777,0o600);
  const file=prepareDemoStaffMfa(f.runtime,g.env)!;
  assert.equal(file,path.join(f.internal,'r4-staff','persisted-admin-auth.json'));
  const auth=new AdminAuthService(file,{mode:'isolated',env:g.env});
  assert.equal(auth.setupState(),'closed');
  const initial=JSON.parse(fs.readFileSync(file,'utf8')).admins;
  assert.equal(initial.length,5);assert.equal(g.seed.includes(g.key),false);
  for (const {id,email,storeId} of reviewStaff) {
    assert.equal(g.seed.includes(g.passwords[id].password),false);
    assert.equal(g.seed.includes(g.tickets[id].ticket),false);
    const row=initial.find((a:any)=>a.email===email);assert.equal(row.storeId,storeId);
    const login=auth.login(email,g.passwords[id].password);
    assert.ok(login.mfa?.ticketRequired);assert.equal(login.token,undefined);
  }
  const testAccount=g.passwords.probe, ch=auth.login(testAccount.email,testAccount.password).mfa!.challenge;
  const secret=auth.beginMfaEnrollment(ch,g.tickets.probe.ticket).secret;
  const result=auth.completeMfa(ch,await createOTP(base32.decode(secret)).totp());
  assert.equal(auth.verifyStaffSession(result.token)?.storeId,'HUB_SUBA');assert.equal(auth.verifySession(result.token),null);
  const saved=fs.readFileSync(file,'utf8');
  assert.equal(saved.includes(secret),false);
  assert.equal(prepareDemoStaffMfa(f.runtime,{BOLT_ADMIN_MFA_KEY:g.key}),file);
  assert.equal(prepareDemoStaffMfa(f.runtime,{...g.env,BOLT_ADMIN_MFA_REVIEW_SEED:'unused'}),file);
  assert.equal(fs.readFileSync(file,'utf8')===saved,true);
  const restarted=new AdminAuthService(file,{mode:'isolated',env:{BOLT_ADMIN_MFA_KEY:g.key}});
  assert.equal(restarted.login(testAccount.email,testAccount.password).mfa?.stage,'verify');
  assert.equal(restarted.login(g.passwords.coordinacion.email,g.passwords.coordinacion.password).mfa?.stage,'enroll');
  assert.throws(()=>prepareDemoStaffMfa(f.runtime,{}));
  assert.throws(()=>prepareDemoStaffMfa(f.runtime,{BOLT_ADMIN_MFA_KEY:crypto.randomBytes(32).toString('base64')}));
  fs.unlinkSync(file);
  assert.throws(()=>prepareDemoStaffMfa(f.runtime,g.env));
  fs.rmdirSync(path.dirname(file));assert.throws(()=>prepareDemoStaffMfa(f.runtime,{}));
});

test('demo fixture seed refuses wrong roles, foreign environments and unsafe CLI destination',t=>{
  const f=fixture(t),g=generate(f);
  const tampered=JSON.parse(g.seed);tampered.admins.find((a:any)=>a.storeId).role='ADMINISTRADOR';
  assert.throws(()=>prepareDemoStaffMfa(f.runtime,{...g.env,BOLT_ADMIN_MFA_REVIEW_SEED:JSON.stringify(tampered)}));
  assert.throws(()=>prepareDemoStaffMfa(f.runtime,{...g.env,BOLT_PILOT_VOLUME:f.base}));
  assert.throws(()=>prepareDemoStaffMfa(f.runtime,{...g.env,RAILWAY_ENVIRONMENT_NAME:'production'}));
  const rejected=path.join(f.base,'shared');fs.mkdirSync(rejected,{mode:0o755});fs.chmodSync(rejected,0o755);
  assert.ok(f.call(['generate',rejected]).status);assert.deepEqual(fs.readdirSync(rejected),[]);
  fs.unlinkSync(path.join(f.internal,'hosted-demo.json'));assert.throws(()=>prepareDemoStaffMfa(f.runtime,g.env));
  assert.equal(fs.existsSync(path.join(f.internal,'r4-staff')),false);
});

test('offline renewal only updates the requested pending account and respects the server writer lock',t=>{
  const f=fixture(t),g=generate(f),file=prepareDemoStaffMfa(f.runtime,g.env)!;
  const before=JSON.parse(fs.readFileSync(file,'utf8')).admins;
  const env={BOLT_ADMIN_MFA_KEY:g.key};
  const output=path.join(f.vault,'replacement.json');
  const args=['reissue',f.runtime,'alamos',output];
  const release=acquireCatalogWriterLock(f.runtime);
  assert.ok(f.call(args,env).status);release();
  assert.equal(fs.existsSync(output),false);
  const reissued=f.call(args,env);assert.equal(reissued.status,0);
  const after=JSON.parse(fs.readFileSync(file,'utf8')).admins;
  for (const row of after) {
    const old=before.find((a:any)=>a.id===row.id);
    if(row.email !== g.passwords.alamos.email) assert.deepEqual(row,old);
    else assert.equal(row.mfa.revision,old.mfa.revision+1);
  }
  const newTicket=JSON.parse(fs.readFileSync(output,'utf8'));
  assert.ok(!reissued.stdout.includes(newTicket.ticket) && !reissued.stderr.includes(newTicket.ticket));
  const auth=new AdminAuthService(file,{mode:'isolated',env});
  const challenge=auth.login(newTicket.email,g.passwords.alamos.password).mfa!.challenge;
  assert.throws(()=>auth.beginMfaEnrollment(challenge,g.tickets.alamos.ticket));
  assert.ok(auth.beginMfaEnrollment(challenge,newTicket.ticket).secret);
});
