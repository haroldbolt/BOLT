import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const reviewStaff = [
  { id: 'coordinacion', name: 'Coordinación de ensayo' },
  { id: 'alamos', name: 'Operación de ensayo Álamos', storeId: 'HUB_ALAMOS' },
  { id: 'kennedy', name: 'Operación de ensayo Kennedy', storeId: 'HUB_KENNEDY' },
  { id: 'suba', name: 'Operación de ensayo Suba', storeId: 'HUB_SUBA' },
  { id: 'probe', name: 'Verificación técnica de ensayo', storeId: 'HUB_SUBA' },
].map(staff => ({...staff, email: staff.id + '@bolt-demo.invalid'}));

const demoKind = 'BOLT_R4_STAFF_REVIEW';
function reject() { throw Error('No se pudo verificar el almacenamiento personal de la demo R4. Revisa la configuración y el volumen privado.'); }
function stat(p) { return fs.lstatSync(p, {throwIfNoEntry:false}); }
function syncDir(p) {
  const fd = fs.openSync(p,'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function readJson(p, maxBytes, privateData = true) {
  const s = stat(p);
  if (!s?.isFile() || s.nlink !== 1 || s.size < 1 || s.size > maxBytes || (privateData && (s.mode & 0o077))) reject();
  try { return JSON.parse(fs.readFileSync(p,'utf8')); } catch { return reject(); }
}
function writeNewJson(p, value) {
  const fd = fs.openSync(p,'wx',0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  syncDir(path.dirname(p));
}
function exactKeys(obj, allowed) {
  return obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).every(key => allowed.includes(key));
}
function initialSeed(raw, keyId) {
  if (!raw || Buffer.byteLength(raw) > 32_768) reject();
  let seed;
  try { seed = JSON.parse(raw); } catch { return reject(); }
  if (!exactKeys(seed,['version','mfaRequired','mfaKeyId','demoReview','admins']) || seed.version !== '3.0.0' ||
      seed.mfaRequired !== true || seed.mfaKeyId !== keyId || seed.demoReview !== demoKind ||
      !Array.isArray(seed.admins) || seed.admins.length !== reviewStaff.length) reject();
  const ids = new Set();
  for (const row of reviewStaff) {
    const account = seed.admins.find(a => a?.email === row.email);
    if (!exactKeys(account,['name','id','email','salt','passwordHash','role','storeId','createdAt','mfa']) ||
        typeof account.id !== 'string' || !account.id.length || ids.has(account.id) ||
        account.name !== row.name || account.role !== (row.storeId ? 'OPERADOR_SEDE' : 'ADMINISTRADOR') ||
        account.storeId !== row.storeId || !Number.isFinite(Date.parse(account.createdAt)) ||
        !/^[a-f0-9]{128}$/.test(account.passwordHash) || !/^[a-f0-9]{32}$/.test(account.salt) ||
        !exactKeys(account.mfa,['revision','enrollment']) || account.mfa.revision !== 2 ||
        !exactKeys(account.mfa.enrollment,['hash','expires']) ||
        !/^[a-f0-9]{64}$/.test(account.mfa.enrollment.hash) || !Number.isSafeInteger(account.mfa.enrollment.expires) ||
        account.mfa.enrollment.expires <= Date.now()) reject();
    ids.add(account.id);
  }
  return seed;
}

/** Called only by the meeting demo launcher. Once either marker exists, the historical demo logins cannot be selected. */
export function prepareDemoStaffMfa(runtimeDir, env) {
  const runtime = fs.realpathSync(runtimeDir);
  const privateDir = path.join(runtime,'.bolt-private');
  if (!stat(privateDir)?.isDirectory() || stat(path.join(privateDir,'pilot.json')) ||
      env.BOLT_PILOT_VOLUME || env.BOLT_PILOT_STORE_IDS || env.BOLT_PILOT_STORE_ID ||
      env.RAILWAY_ENVIRONMENT_NAME?.toLowerCase() === 'production') reject();
  const hosted = readJson(path.join(privateDir,'hosted-demo.json'),65536,false);
  if (hosted?.version !== 1 || hosted.kind !== 'BOLT_MEETING_DEMO') reject();
  const folder = path.join(privateDir,'r4-staff');
  const marker = path.join(privateDir,'r4-staff-required.json');
  const file = path.join(folder,'persisted-admin-auth.json');
  const folderStat = stat(folder), hasMarker = !!stat(marker);
  if (env.BOLT_ADMIN_MFA_REQUIRED !== undefined && !['','0','1'].includes(env.BOLT_ADMIN_MFA_REQUIRED)) reject();
  const requested = env.BOLT_ADMIN_MFA_REQUIRED === '1';
  if (!folderStat && !hasMarker && !requested && !env.BOLT_ADMIN_MFA_REVIEW_SEED && !env.BOLT_ADMIN_MFA_KEY) return null;
  const key = Buffer.from(env.BOLT_ADMIN_MFA_KEY || '', 'base64');
  if (key.length !== 32 || key.toString('base64') !== env.BOLT_ADMIN_MFA_KEY) reject();
  const keyId = createHash('sha256').update(key).digest('hex');
  key.fill(0);
  if (folderStat || hasMarker) {
    if (!folderStat?.isDirectory() || (folderStat.mode & 0o077) || !hasMarker) reject();
    const pin = readJson(marker,1024), stored = readJson(file,4*1024*1024);
    if (pin?.kind !== demoKind || pin.version !== 1 || pin.keyId !== keyId ||
        !['3.0.0','3.1.0'].includes(stored?.version) || stored.mfaRequired !== true || stored.mfaKeyId !== keyId || stored.bootstrap ||
        !Array.isArray(stored.admins) || !stored.admins.length) reject();
    return file;
  }
  if (!requested) reject();
  const seed = initialSeed(env.BOLT_ADMIN_MFA_REVIEW_SEED,keyId);
  // Reserve with no-clobber writes. An interruption leaves a detectable marker and requires inspection.
  fs.mkdirSync(folder,{mode:0o700});
  syncDir(privateDir);
  writeNewJson(marker,{kind:demoKind,version:1,keyId});
  writeNewJson(file,seed);
  return file;
}
