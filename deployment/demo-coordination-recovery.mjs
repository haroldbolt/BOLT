import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { renderRecoveryPage, recoveryPageScriptHash } from './demo-coordination-recovery-page.mjs';

export const recoveryPath = '/demo/recuperacion-coordinacion';
const execute = promisify(execFile);
const fixtureScript = fileURLToPath(new URL('../scripts/demo-coordination-recovery.ts', import.meta.url));
const commonEnd = ['old-session-revoked', 'new-authenticator-required', 'original-access-revoked', 'coordination-after-restart'];
const expected = {
  backup: ['password-alone-blocked', 'backup-single-use', ...commonEnd],
  custody: ['password-alone-blocked', 'single-custodian-denied', 'two-custodians-accepted', ...commonEnd],
};

export function isRecoveryDemo(env, origin) {
  return origin === 'https://bolt-demo-demo.up.railway.app' &&
    env.RAILWAY_PROJECT_ID === 'fa8cef43-906d-43f5-9cb1-1df83719c747' &&
    env.RAILWAY_ENVIRONMENT_ID === 'dce615d0-3cae-42b2-bb0d-7677cc6c01e9' &&
    env.RAILWAY_SERVICE_ID === '87ef7d92-002f-42d8-8c6c-09ec48dcce7a' &&
    env.RAILWAY_ENVIRONMENT_NAME === 'demo';
}

async function runFixture(mode) {
  const scratch = await mkdtemp(join(tmpdir(), 'bolt-recovery-drill-'));
  try {
    // The test process receives an empty working directory and no deployment credentials.
    const { stdout } = await execute(process.execPath,
      ['--import', import.meta.resolve('tsx'), fixtureScript, mode], {
        cwd: scratch, env: { NODE_ENV: 'test', TMPDIR: scratch, TMP: scratch, TEMP: scratch },
        timeout: 20000, killSignal: 'SIGKILL', maxBuffer: 65536,
      });
    return JSON.parse(stdout);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export function createRecoveryDrill(run = runFixture) {
  let running = false;
  let starts = [];
  return async function handleRecovery(req, res) {
    const json = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    if (req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Referrer-Policy': 'strict-origin',
        'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src ${recoveryPageScriptHash}; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      });
      return res.end(renderRecoveryPage());
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return json(405, {error: 'Método no disponible.'});
    }
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/x-www-form-urlencoded') {
      return json(415, {error: 'Envía el escenario desde la ficha.'});
    }
    let body = '';
    try {
      for await (const chunk of req) {
        body += chunk;
        if (Buffer.byteLength(body) > 32) return json(413, {error: 'Solicitud demasiado grande.'});
      }
    } catch { return res.destroy(); }
    const mode = body === 'mode=backup' ? 'backup' : body === 'mode=custody' ? 'custody' : null;
    if (!mode) return json(400, {error: 'Elige uno de los dos escenarios.'});
    starts = starts.filter(t => Date.now() - t < 60000);
    if (running || starts.length >= 8) {
      res.setHeader('Retry-After', running ? '2' : '60');
      return json(429, {error: 'Hay otro ensayo en curso o se alcanzó el límite. Espera un momento y vuelve a intentarlo.'});
    }
    starts.push(Date.now());
    running = true;
    try {
      const result = await run(mode);
      const ids = expected[mode];
      if (result?.mode !== mode || !Array.isArray(result.checks) || result.checks.length !== ids.length ||
          !ids.every((id, i) => result.checks[i]?.id === id && result.checks[i]?.ok === true)) {
        throw Error('Resultado incompleto.');
      }
      // Only public, known labels may leave the disposable fixture.
      return json(200, {mode, reference: randomBytes(4).toString('hex').toUpperCase(), checks: ids.map(id => ({id, ok:true}))});
    } catch {
      return json(503, {error: 'El ensayo no terminó. Repite la prueba antes de registrar el resultado.'});
    } finally { running = false; }
  };
}
