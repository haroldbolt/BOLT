import fs from 'node:fs';
import path from 'node:path';
import { AdminAuthService } from '../src/lib/adminAuthService';
import { acquireCatalogWriterLock } from '../src/lib/catalogWriterLock';

/** Offline maintenance against a stopped managed installation, with the same writer locks as the server. */
function run() {
  const [action, runtimeArg, outputArg, ...rest] = process.argv.slice(2);
  const email = process.env.BOLT_ADMIN_MAINTENANCE_EMAIL;
  const volumeArg = process.env.BOLT_PILOT_VOLUME || process.env.BOLT_ADMIN_VOLUME_DIR;
  if (!['issue','request-reset','approve-reset'].includes(action) || !volumeArg || !email || rest.length ||
      !runtimeArg || !outputArg || !path.isAbsolute(runtimeArg) || !path.isAbsolute(outputArg)) throw Error();
  const runtime = fs.realpathSync(runtimeArg), volume = fs.realpathSync(volumeArg);
  if (fs.existsSync(path.join(runtime,'.bolt-private/pilot.json')) && path.dirname(runtime) !== volume) throw Error();
  const outputDir = fs.realpathSync(path.dirname(outputArg));
  const privateDirectory = fs.statSync(outputDir);
  if ((privateDirectory.mode & 0o077) !== 0 || privateDirectory.uid !== process.getuid?.() ||
      outputDir === volume || outputDir.startsWith(volume + path.sep) ||
      outputDir === runtime || outputDir.startsWith(runtime + path.sep)) throw Error();
  const file = path.join(runtime,'src/data/persisted-admin-auth.json');
  if (!fs.lstatSync(file).isFile()) throw Error();

  let approvals: Record<string,string> = {};
  if (action === 'approve-reset') {
    if (process.stdin.isTTY) throw Error();
    const data = fs.readFileSync(0,'utf8');
    if (data.length > 16_384) throw Error();
    approvals = JSON.parse(data);
    if (!approvals || Array.isArray(approvals) || typeof approvals !== 'object') throw Error();
  }
  const mountedPilot = fs.existsSync(path.join(runtime,'.bolt-private/pilot.json')) || !!process.env.BOLT_PILOT_VOLUME;
  const pilotLock = path.join(volume,'.bolt-pilot-writer');
  if (mountedPilot) fs.mkdirSync(pilotLock,{mode:0o700});
  try {
    const release = acquireCatalogWriterLock(runtime);
    try {
      const auth = new AdminAuthService(file);
      if (auth.setupState() !== 'closed' || !auth.isMfaRequired()) throw Error();
      const output = path.join(outputDir,path.basename(outputArg));
      const fd = fs.openSync(output, 'wx', 0o600);
      try {
        let payload: string;
        if (action === 'issue') payload = auth.issueMfaEnrollment(email) + '\n';
        else if (action === 'request-reset') payload = auth.requestMfaReset(email);
        else payload = auth.approveMfaReset(email, approvals) + '\n';
        fs.writeFileSync(fd, payload); fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
    } finally { release(); }
  } finally { if (mountedPilot) fs.rmdirSync(pilotLock); }
}
try { run(); console.log('Operación de segundo factor guardada en el archivo privado indicado.'); }
catch { console.error('Operación rechazada. Verifica la cuenta, el entorno, las autorizaciones y una ruta de salida privada nueva.'); process.exitCode = 1; }
