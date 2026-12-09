/** Single-writer, durable demo launcher; no changes to production endpoints or data. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { createDemoGateway } from './demo-gateway.mjs';
import { createRecoveryDrill, isRecoveryDemo } from './demo-coordination-recovery.mjs';
import { prepareDemoStaffMfa } from './demo-staff-mfa.mjs';
import { createDemoAlertDrill } from './demo-alert-drill.mjs';
import { configureDemoSilenceWatch } from './demo-monitor-silence-mail.mjs';
import { demoCustomerEnvironment } from './customer-environment.mjs';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(process.env.BOLT_DEMO_VOLUME || '/data');
const runtime = path.join(root, 'bolt-dispatch-simulation-meeting');
const data = path.join(runtime, '.bolt-private/orders');
const localTest = process.argv.includes('--local-test') && process.env.NODE_ENV !== 'production';
const origin = process.env.BOLT_DEMO_PUBLIC_ORIGIN || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '');
const password = process.env.BOLT_DEMO_PASSWORD;
const port = Number(process.env.PORT || 8080);
const upstreamPort = Number(process.env.BOLT_DEMO_INTERNAL_PORT || 3030);
if (!origin || !password || password.length < 16 || !Number.isInteger(port) || port === upstreamPort)
  throw Error('Configure BOLT_DEMO_PUBLIC_ORIGIN, a private BOLT_DEMO_PASSWORD (16+ characters), and distinct ports.');
if (root === source || root.startsWith(source + path.sep)) throw Error('Use an independent persistent demo volume.');
fs.mkdirSync(root, { recursive: true });
// The exclusive runtime writer lock is acquired by the unchanged BOLT server.
if (!fs.existsSync(runtime)) {
  const staging = path.join(root, 'bolt-dispatch-simulation-initializing');
  if (fs.existsSync(staging)) throw Error('Interrupted initialization detected. Inspect the isolated staging directory before retrying; no files were deleted.');
  execFileSync(process.execPath, ['--import', 'tsx', 'src/tests/createIntegrationReview.ts', staging], { cwd: source, stdio: 'pipe' });
  fs.writeFileSync(path.join(staging, '.bolt-private/hosted-demo.json'), JSON.stringify({ version: 1, kind: 'BOLT_MEETING_DEMO', base: 'f02f688205745021c473f7237b04c499488ef63b', createdAt: new Date().toISOString() }), { mode: 0o600 });
  fs.renameSync(staging, runtime);
}
const marker = JSON.parse(fs.readFileSync(path.join(runtime, '.bolt-private/hosted-demo.json'), 'utf8'));
if (marker.version !== 1 || marker.kind !== 'BOLT_MEETING_DEMO') throw Error('This is not a supported demo volume.');
// Reject incompatible storage readers before refreshing code, preserving all current business files.
const storageCommand = ['--import', 'tsx', 'scripts/fulfillment-storage.ts'];
const checked = JSON.parse(execFileSync(process.execPath, [...storageCommand, 'check', data, source], { cwd: source, encoding: 'utf8' }));
if (process.env.BOLT_FIRST_PARTY_SESSIONS === '1' && checked.sourceVersion === 2) {
  // Capture the last complete v2 snapshot under the existing exclusive writer lock.
  execFileSync(process.execPath, [...storageCommand, 'backup', data, source], { cwd: source, stdio: 'pipe' });
}
if (checked.sourceVersion === 3 && process.env.BOLT_FIRST_PARTY_SESSIONS !== '1')
  throw Error('Este volumen requiere sesiones de primera parte para conservar los permisos privados.');
for (const name of ['server.js', 'storage-contract.json', 'dist', 'src', 'scripts', 'package.json']) {
  fs.cpSync(path.join(source, name), path.join(runtime, name), {
    recursive: true,
    filter: p => !path.basename(p).startsWith('persisted-') && !['.bolt-private', '.bolt-storage'].includes(path.basename(p)),
  });
}
const signingFile = path.join(runtime, '.bolt-private/demo-session-key');
if (!fs.existsSync(signingFile)) fs.writeFileSync(signingFile, crypto.randomBytes(48).toString('base64url'), { mode: 0o600, flag: 'wx' });
const customer = demoCustomerEnvironment(process.env, origin);
const databaseAction = process.env.BOLT_DEMO_CUSTOMER_DB_ACTION;
if (databaseAction) {
  if (!['upgrade', 'rollback', 'status'].includes(databaseAction) || !customer.enabled) {
    throw Error('La acción de base de datos requiere las cuentas habilitadas de esta demo y una operación reconocida.');
  }
  const privateBackupDir = path.join(runtime, '.bolt-private', 'backups');
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/customer/demo-release-db.ts', databaseAction], {
    cwd: source,
    env: {
      PATH: process.env.PATH, NODE_ENV: 'production', BOLT_DEMO_CUSTOMER_ACCOUNTS: '1',
      BOLT_CUSTOMER_DATABASE_URL: customer.env.BOLT_CUSTOMER_DATABASE_URL,
      BOLT_CUSTOMER_ORIGIN: origin, BOLT_DEMO_PUBLIC_ORIGIN: origin, BOLT_DEMO_VOLUME: root,
      BOLT_DEMO_DB_BACKUP_DIR: privateBackupDir, BOLT_DEMO_CUSTOMER_DB_ACTION: databaseAction,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (databaseAction === 'rollback') {
    console.log('[Demo DB] Reversión terminada. Selecciona la versión compatible con el esquema v1.');
    process.exit(0);
  }
}
const firstPartySessions = process.env.BOLT_FIRST_PARTY_SESSIONS === '1';
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(BOLT_|SHOPIFY_|RAILWAY_)/.test(name)));
// Forward only the photo search settings to the private server process.
const photoSearchNames = [
  'BOLT_PHOTO_SEARCH_ENABLED', 'BOLT_PHOTO_SEARCH_OPENAI_API_KEY', 'BOLT_PHOTO_SEARCH_MODEL',
  'BOLT_PHOTO_SEARCH_REQUESTS_PER_MINUTE', 'BOLT_PHOTO_SEARCH_DAILY_LIMIT',
];
for (const name of photoSearchNames) {
  if (process.env[name] !== undefined) childEnv[name] = process.env[name];
}
// Keep the combined forward/reverse limit across restarts on the private demo volume.
const geocodeLimit = Number(process.env.BOLT_GEOCODE_DAILY_LIMIT);
childEnv.BOLT_GEOCODE_DAILY_LIMIT = String(
  Number.isSafeInteger(geocodeLimit) && geocodeLimit > 0 ? Math.min(geocodeLimit, 100) : 100
);
childEnv.BOLT_PILOT_VOLUME = root;
if (process.env.BOLT_DEMO_BOGOTA_CADASTRE === '1') childEnv.BOLT_DEMO_BOGOTA_CADASTRE = '1';
for (const name of ['BOLT_DEMO_DISPATCH_WEBHOOK_PORT', 'BOLT_DEMO_DISPATCH_WEBHOOK_SECRET']) {
  if (process.env[name]) childEnv[name] = process.env[name];
}
const approvalOrderId = process.env.BOLT_DEMO_TRACKING_APPROVAL_ORDER_ID;
if (approvalOrderId) childEnv.BOLT_DEMO_TRACKING_APPROVAL_ORDER_ID = approvalOrderId;
if (firstPartySessions) {
  childEnv.BOLT_FIRST_PARTY_SESSIONS = '1';
  childEnv.BOLT_SESSION_ENV = 'demo';
  if (process.env.BOLT_GUEST_LEGACY_EXCHANGE_UNTIL)
    childEnv.BOLT_GUEST_LEGACY_EXCHANGE_UNTIL = process.env.BOLT_GUEST_LEGACY_EXCHANGE_UNTIL;
}
const reviewStaffFile = prepareDemoStaffMfa(runtime, process.env);
if (reviewStaffFile) {
  childEnv.BOLT_DEMO_R4_STAFF = '1';
  childEnv.BOLT_ADMIN_MFA_REQUIRED = '1';
  childEnv.BOLT_ADMIN_MFA_KEY = process.env.BOLT_ADMIN_MFA_KEY;
  if (process.env.BOLT_DEMO_COORD_EMAIL_LOGIN === '1') {
    if (!firstPartySessions) throw Error('El ingreso de Coordinación por correo requiere sesiones privadas de la demo.');
    childEnv.BOLT_DEMO_COORD_EMAIL_LOGIN = '1';
    for (const name of ['BOLT_DEMO_COORDINATION_EMAIL_TO', 'BOLT_RESEND_API_KEY', 'BOLT_CUSTOMER_MAIL_FROM']) {
      if (!process.env[name]) throw Error('Completa el destinatario y el remitente de Coordinación en la demo.');
      childEnv[name] = process.env[name];
    }
  }
  if (firstPartySessions && process.env.BOLT_DEMO_R6_DRILL === '1') childEnv.BOLT_DEMO_R6_DRILL = '1';
  if (firstPartySessions && process.env.BOLT_DEMO_R5_DRIVER_KEY) childEnv.BOLT_DEMO_R5_DRIVER_KEY = process.env.BOLT_DEMO_R5_DRIVER_KEY;
}
if (process.env.BOLT_DEMO_EDIT_CATALOG === '1') childEnv.BOLT_DEMO_EDIT_CATALOG = '1';
// Run the isolated rehearsal once. Reading its snapshot never starts a drill or creates a staff session.
let r6Report;
let acceptancePage;
if (childEnv.BOLT_DEMO_R6_DRILL === '1') {
  try {
    const { runAvailabilityDrill } = await import('./availability-drill.mjs');
    r6Report = await runAvailabilityDrill();
  } catch {
    r6Report = null;
    console.warn('No se pudo preparar el resultado del ensayo R6.');
  }
  try {
    acceptancePage = fs.readFileSync(new URL('../docs/aceptacion-seguridad-piloto.html', import.meta.url), 'utf8');
  } catch {
    console.warn('La ficha de aceptación del piloto no está disponible en esta demo.');
  }
}
let alertDrill;
let silenceWatch;
let silenceTimer;
if (process.env.BOLT_DEMO_EMAIL_ALERTS === '1') {
  try {
    const privateDir = path.join(runtime, '.bolt-private');
    try {
      silenceWatch = configureDemoSilenceWatch(process.env, {origin, privateDir});
    } catch {
      console.warn('No se pudo configurar la vigilancia del monitor en la demo.');
    }
    alertDrill = createDemoAlertDrill({file:path.join(privateDir, 'demo-email-alert-drill.json'),
      token:process.env.BOLT_DEMO_MONITOR_TOKEN, silenceWatch});
  } catch {
    console.warn('El ensayo por correo requiere una credencial de monitor de demo válida.');
  }
}
const recoveryDrill = isRecoveryDemo(process.env, origin) ? createRecoveryDrill() : undefined;
if (firstPartySessions) childEnv.BOLT_DEMO_REVIEW_NAVIGATION = recoveryDrill ? 'recovery' : 'menu';
const cargoTrackingPreview = process.env.BOLT_DEMO_CARGO_TRACKING_PREVIEW !== '0';
if (cargoTrackingPreview) childEnv.BOLT_DEMO_CARGO_TRACKING_PREVIEW = '1';
const gateway = createDemoGateway({ cargoTrackingPreview, recoveryDrill, alertDrill, firstPartySessions, customerAuth: customer, origin, password, sessionKey: fs.readFileSync(signingFile, 'utf8'), upstreamPort, allowLocalHttp: localTest, r6Report, acceptancePage });
Object.assign(childEnv, customer.env, { NODE_ENV: 'production', PORT: String(upstreamPort), BOLT_DISPATCH_SIMULATION: '1', BOLT_DEMO_PUBLIC_ORIGIN: origin, BOLT_DATA_DIR: data });
// The compatible storage check above is the same check used by the normal launcher.
// Own the actual server PID so graceful container restarts can release only its locks.
const child = spawn(process.execPath, [path.join(runtime, 'server.js')], { cwd: runtime, env: childEnv, stdio: ['ignore', 'inherit', 'inherit'] });
let stopping = false;
function stop() { if (stopping) return; stopping = true; clearInterval(silenceTimer); gateway.close(); child.kill('SIGTERM'); }
process.on('SIGINT', stop); process.on('SIGTERM', stop);
child.on('error', () => { console.error('Demo process could not start.'); stop(); process.exitCode = 1; });
child.on('exit', code => {
  for (const directory of [runtime, data]) {
    const lock = path.join(directory, '.bolt-private/catalog-writer.lock');
    if (fs.existsSync(lock) && fs.readFileSync(lock, 'utf8') === String(child.pid)) fs.unlinkSync(lock);
  }
  clearInterval(silenceTimer); gateway.close(); process.exitCode = stopping ? 0 : code || 1;
});
gateway.listen(port, localTest ? '127.0.0.1' : '0.0.0.0', () => {
  console.log('Private BOLT demo gateway started. Waiting for backend health.');
  if (alertDrill && silenceWatch) {
    const check = () => silenceWatch.tick().catch(() => console.warn('La vigilancia del monitor de demo requiere revisión.'));
    silenceTimer = setInterval(check, 30_000);
    silenceTimer.unref();
    check();
  }
});
