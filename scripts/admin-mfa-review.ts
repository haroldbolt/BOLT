// Offline preparation for the private meeting demo. The app has no endpoint that creates these accounts.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { AdminAuthService, parseAdminAccounts } from '../src/lib/adminAuthService';
import { StaffMfa } from '../src/lib/adminMfa';
import { acquireCatalogWriterLock } from '../src/lib/catalogWriterLock';
import { reviewStaff, prepareDemoStaffMfa } from '../deployment/demo-staff-mfa.mjs';

function privateOutput(dir: string, runtime?: string) {
  if (!path.isAbsolute(dir)) throw Error();
  const physical = fs.realpathSync(dir), stat = fs.lstatSync(physical);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700) throw Error();
  const source = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)),'..'));
  for (const restricted of [source,runtime,process.env.BOLT_DEMO_VOLUME,process.env.BOLT_PILOT_VOLUME].filter(Boolean)) {
    const where = fs.realpathSync(restricted!);
    if (physical === where || physical.startsWith(where + path.sep)) throw Error();
  }
  for (let parent=physical; parent!==path.dirname(parent); parent=path.dirname(parent)) {
    if (fs.existsSync(path.join(parent,'.git')) || fs.existsSync(path.join(parent,'.bolt-private','hosted-demo.json')) ||
        fs.existsSync(path.join(parent,'.bolt-private','pilot.json'))) throw Error();
  }
  return physical;
}

function save(file: string, value: string) {
  const fd = fs.openSync(file,'wx',0o600);
  try { fs.writeFileSync(fd,value); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
function asJson(value: unknown) { return JSON.stringify(value,null,2) + '\n'; }

function generate(out: string) {
  const dir = privateOutput(out);
  if (fs.readdirSync(dir).length) throw Error();
  const scratch = path.join(dir,'.generating');
  fs.mkdirSync(scratch,{mode:0o700});
  try {
    const key = crypto.randomBytes(32).toString('base64');
    const env = {BOLT_ADMIN_MFA_REQUIRED:'1',BOLT_ADMIN_MFA_KEY:key};
    const provisional = path.join(scratch,'accounts.json');
    const auth = new AdminAuthService(provisional,{mode:'isolated',env});
    const passwords: Record<string,{email:string;password:string}> = {};
    for (const {id,email,name,storeId} of reviewStaff) {
      const password = crypto.randomBytes(24).toString('base64url');
      if (storeId) {
        if (!auth.createStoreOperator(email,name,password,storeId)) throw Error();
      } else if (!auth.setupMasterAdmin({email,name,password}).success) throw Error();
      passwords[id] = {email,password};
    }
    // Use the live factor issuer and password hashing routines, without persisting cleartext to the review seed.
    const data = JSON.parse(fs.readFileSync(provisional,'utf8')), accounts = parseAdminAccounts(data);
    const staff = new StaffMfa(env,Date.now,email => accounts.get(email),(email,mfa)=>{ accounts.get(email)!.mfa=mfa; });
    const tickets: Record<string,{email:string;ticket:string;expiresAt:string}> = {};
    for (const {id,email} of reviewStaff) {
      const row = accounts.get(email)!;
      delete row.lastLoginAt;
      const ticket = staff.issue(row);
      tickets[id] = {email,ticket,expiresAt:new Date(row.mfa!.enrollment!.expires).toISOString()};
    }
    save(path.join(dir,'review-seed.json'),asJson({...data,demoReview:'BOLT_R4_STAFF_REVIEW',admins:[...accounts.values()]}));
    save(path.join(dir,'passwords.json'),asJson(passwords));
    save(path.join(dir,'enrollment-tickets.json'),asJson(tickets));
    save(path.join(dir,'mfa-key.txt'),key+'\n');
    const fd = fs.openSync(dir,'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } finally { fs.rmSync(scratch,{recursive:true,force:true}); }
}

function reissue(runtimeArg: string, id: string, output: string) {
  if (!path.isAbsolute(runtimeArg) || !path.isAbsolute(output)) throw Error();
  const row = reviewStaff.find(account=>account.id===id);
  if (!row) throw Error();
  const runtime = fs.realpathSync(runtimeArg), dir = privateOutput(path.dirname(output),runtime);
  if (runtime === dir || !fs.lstatSync(path.join(runtime,'.bolt-private','r4-staff-required.json')).isFile()) throw Error();
  const release = acquireCatalogWriterLock(runtime);
  try {
    const file = prepareDemoStaffMfa(runtime,process.env);
    if (!file) throw Error();
    const auth = new AdminAuthService(file,{mode:'isolated',env:process.env});
    if (auth.setupState() !== 'closed' || !auth.isMfaRequired()) throw Error();
    const fd = fs.openSync(path.join(dir,path.basename(output)),'wx',0o600);
    try {
      const ticket = auth.issueMfaEnrollment(row.email);
      const stored = parseAdminAccounts(JSON.parse(fs.readFileSync(file,'utf8'))).get(row.email)!;
      fs.writeFileSync(fd,asJson({email:row.email,ticket,expiresAt:new Date(stored.mfa!.enrollment!.expires).toISOString()}));
      fs.fsyncSync(fd);
    } finally {fs.closeSync(fd);}
  } finally {release();}
}

try {
  const [action,...args] = process.argv.slice(2);
  if (action === 'generate' && args.length === 1) generate(args[0]);
  else if (action === 'reissue' && args.length === 3) reissue(args[0],args[1],args[2]);
  else throw Error();
} catch {
  console.error('Preparación de ensayo rechazada. Verifica el entorno de demo, el destino privado y el estado de la cuenta.');
  process.exitCode = 1;
}
