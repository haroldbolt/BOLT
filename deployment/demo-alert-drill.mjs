import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

export const alertPagePath = '/demo/avisos';
export const alertWorkerPath = '/__demo/monitor-drill';
const cooldownMs = 10 * 60_000;
const expiryMs = 24 * 60 * 60_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hash = value => createHash('sha256').update(value).digest();
const bogota = new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Bogota' });

function readDrill(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  const item = JSON.parse(raw);
  if (item.version !== 1 || !uuid.test(item.id) || !['requested', 'sent'].includes(item.status) ||
      typeof item.requestedAt !== 'string' || !Number.isFinite(Date.parse(item.requestedAt)) ||
      new Date(item.requestedAt).toISOString() !== item.requestedAt) throw Error('Estado del ensayo inválido.');
  return { id: item.id, requestedAt: item.requestedAt, status: item.status };
}

// The demo volume has one writer. Read, compare and rename synchronously in that process.
function saveDrill(file, item) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    const handle = fs.openSync(temp, 'wx', 0o600);
    try {
      fs.writeFileSync(handle, JSON.stringify({ version: 1, ...item }), 'utf8');
      fs.fsyncSync(handle);
    } finally { fs.closeSync(handle); }
    fs.renameSync(temp, file);
    const directory = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
  } finally { fs.rmSync(temp, { force: true }); }
}

function expired(item, now) {
  return item?.status === 'requested' && now - Date.parse(item.requestedAt) >= expiryMs;
}
function mayStart(item, now) {
  return !item || expired(item, now) ||
    (item.status === 'sent' && now - Date.parse(item.requestedAt) >= cooldownMs);
}

function renderSilenceSection(watch) {
  if (!watch) return '';
  let state;
  try { state = watch.snapshot(); }
  catch { return '<section id="silencio"><h2>Silencio del monitor</h2><p>El estado del monitor está temporalmente fuera de servicio.</p></section>'; }
  const { lastSeenAt, drill, canStart } = state;
  const status = {
    waiting: 'Ensayo en curso. Puedes cerrar esta página y volver después.',
    pending: 'El comprobador detectó el silencio. El envío espera confirmación del servicio de correo.',
    sent: 'El servicio de correo aceptó el aviso de silencio. Comprueba en Gmail que la referencia coincida.',
    reconcile: 'Hay que verificar el envío con la ingeniera antes de repetir el ensayo.',
  };
  const form = canStart
    ? `<form method="post" action="${alertPagePath}"><input type="hidden" name="scope" value="silence"><input type="hidden" name="previous" value="${drill?.id ?? 'initial'}"><button>Probar silencio del monitor</button></form>`
    : '';
  return `<section id="silencio"><h2>Silencio del monitor</h2>
<p>Este ensayo simula 12 minutos sin señales del monitor. Un comprobador independiente revisa el plazo cada 30 segundos y solicita un aviso al Gmail de la demo. El monitor y los repartos continúan funcionando.</p>
${lastSeenAt === null ? '<p>Esperando la primera señal del monitor para habilitar la prueba.</p>' : `<p><small>Última señal del monitor el ${bogota.format(lastSeenAt)} (Bogotá).</small></p>`}
${drill ? `<p>${status[drill.status]}</p><p>Referencia del ensayo de silencio <strong>${drill.id.slice(0,8).toUpperCase()}</strong><br><small>Iniciado el ${bogota.format(drill.startedAt)} (Bogotá).</small></p>` : ''}
${!canStart && !drill && lastSeenAt !== null ? '<p>La prueba estará disponible cuando llegue una señal reciente del monitor.</p>' : ''}
${form}${!canStart ? `<a href="${alertPagePath}#silencio">Actualizar estado del monitor</a>` : ''}</section>`;
}

function renderPage(item, now, silenceWatch) {
  let status = 'Aún no has solicitado un ensayo.';
  if (item) {
    if (item.status === 'sent') status = 'El servicio de correo aceptó los dos avisos. Revisa tu Gmail y la carpeta de spam.';
    else if (expired(item, now)) status = 'Venció el plazo sin confirmación de ambos envíos. Revisa tu Gmail antes de iniciar otro ensayo.';
    else status = 'Solicitud registrada. El monitor enviará los dos avisos al procesar el ensayo.';
  }
  const form = mayStart(item, now)
    ? `<form method="post" action="${alertPagePath}"><input type="hidden" name="previous" value="${item?.id ?? 'initial'}"><button>Enviar los dos avisos de prueba</button></form>`
    : `<a href="${alertPagePath}">Actualizar estado</a>`;
  return `<!doctype html><html lang="es-CO"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Avisos por correo · BOLT Demo</title>
<style>*{box-sizing:border-box}body{margin:0;padding:1rem;background:#f6f7f9;color:#172640;font:1rem/1.55 system-ui,sans-serif}main{max-width:37rem;margin:2rem auto;padding:clamp(1rem,4vw,2rem);background:white;border:1px solid #d5dfe9;border-radius:1rem}h1{font-size:clamp(1.65rem,5vw,2.25rem);line-height:1.2}h2{font-size:1.125rem}a{color:#a90019;display:inline-block;padding:.65rem 0}button{background:#b6001c;color:white;border:0;border-radius:.75rem;padding:.85rem 1rem;font:inherit;font-weight:700;cursor:pointer}button:focus-visible,a:focus-visible{outline:3px solid #225599;outline-offset:3px}small{font-size:.875rem;color:#49576a}</style></head><body>
<main><small>BOLT Demo</small><h1>Prueba los avisos por correo</h1><p>El monitor simulará una caída y una recuperación. Recibirás un correo por cada evento en el Gmail configurado para la demo. La tienda seguirá funcionando.</p>
<h2>Estado del ensayo</h2><p>${status}</p>${item ? `<p>Referencia <strong>${item.id.slice(0,8).toUpperCase()}</strong><br><small>Solicitado el ${bogota.format(new Date(item.requestedAt))} (Bogotá).</small></p>` : ''}
${item?.status === 'sent' && !mayStart(item, now) ? '<p>Podrás iniciar otro ensayo diez minutos después de la solicitud anterior.</p>' : ''}${form}
${renderSilenceSection(silenceWatch)}
<p><a href="/demo/aceptacion">Ver la ficha de aceptación</a></p></main></body></html>`;
}

class BadInput extends Error {
  constructor(status) { super('Solicitud inválida.'); this.status = status; }
}

async function input(req, mime) {
  if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== mime) throw new BadInput(415);
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 512) throw new BadInput(413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createDemoAlertDrill({ file, token, now = Date.now, silenceWatch }) {
  if (typeof token !== 'string' || token.length < 32 || /\s/.test(token) || !path.isAbsolute(file)) {
    throw Error('Configura el acceso exclusivo del monitor de demo y una ruta privada absoluta.');
  }
  const expected = hash('Bearer ' + token);
  return async function serve(req, res, worker) {
    const reply = (status, data) => {
      res.writeHead(status, { 'Content-Type': worker ? 'application/json' : 'text/html; charset=utf-8' });
      res.end(req.method === 'HEAD' ? '' : worker ? JSON.stringify(data) : data);
    };
    try {
      if (worker) {
        if (req.headers.origin !== undefined || req.headers.cookie !== undefined) return reply(403, { error: 'Canal de monitor requerido.' });
        if (!timingSafeEqual(hash(req.headers.authorization || ''), expected)) return reply(401, { error: 'Acceso del monitor requerido.' });
        if (req.method === 'GET') {
          const item = readDrill(file);
          try { silenceWatch?.heartbeat(); }
          catch { console.warn('No se pudo registrar la señal del monitor de demo.'); }
          return reply(200, { drill: expired(item, now()) ? null : item });
        }
        if (req.method === 'POST') {
          const raw = await input(req, 'application/json');
          let ack;
          try { ack = JSON.parse(raw); } catch { throw new BadInput(400); }
          if (!ack || typeof ack !== 'object' || Object.keys(ack).length !== 2 ||
              typeof ack.id !== 'string' || !uuid.test(ack.id) || ack.status !== 'sent') throw new BadInput(400);
          const current = readDrill(file);
          if (current?.id !== ack.id || expired(current, now())) return reply(409, { error: 'El ensayo ya no está pendiente.' });
          if (current.status !== 'sent') {
            current.status = 'sent';
            saveDrill(file, current);
          }
          return reply(200, { drill: current });
        }
        res.setHeader('Allow', 'GET, POST');
      } else {
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
        res.setHeader('Referrer-Policy', 'strict-origin'); // Safari preserves Origin on its native form.
        if (req.method === 'GET' || req.method === 'HEAD') return reply(200, renderPage(readDrill(file), now(), silenceWatch));
        if (req.method === 'POST') {
          const fields = new URLSearchParams(await input(req, 'application/x-www-form-urlencoded'));
          const previous = fields.get('previous');
          if (previous !== 'initial' && !uuid.test(previous ?? '')) throw new BadInput(400);
          if (fields.size === 2 && fields.get('scope') === 'silence') {
            if (!silenceWatch) throw new BadInput(404);
            silenceWatch.start(previous);
            res.writeHead(303, { Location: alertPagePath + '#silencio' }); return res.end();
          }
          if (fields.size !== 1) throw new BadInput(400);
          const current = readDrill(file);
          const instant = now();
          if (previous === (current?.id ?? 'initial') && mayStart(current, instant)) {
            saveDrill(file, { id: randomUUID(), requestedAt: new Date(instant).toISOString(), status: 'requested' });
          }
          res.writeHead(303, { Location: alertPagePath }); return res.end();
        }
        res.setHeader('Allow', 'GET, HEAD, POST');
      }
      return reply(405, worker ? { error: 'Método no permitido.' } : 'Método no permitido.');
    } catch (err) {
      const status = err instanceof BadInput ? err.status : 503;
      const message = status === 503 ? 'Estado del ensayo no disponible.' : 'Solicitud inválida.';
      return reply(status, worker ? { error: message } : message);
    }
  };
}
