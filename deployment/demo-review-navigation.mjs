import { adminEntryPath } from './admin-entry.mjs';

export const coordinationToolsPath = '/__demo/herramientas';

function renderPage(title, content) {
  return `<!doctype html><html lang="es-CO"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · BOLT Demo</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f7f8fa;color:#142139;font:1rem/1.45 system-ui,-apple-system,sans-serif}
main{max-width:32rem;margin:auto;padding:clamp(1rem,5vw,2rem);padding-top:clamp(1.75rem,6vw,3rem)}
header{display:flex;gap:.875rem;align-items:center;margin-bottom:1.5rem}header img{border-radius:.75rem}h1{font-size:clamp(1.45rem,6vw,1.85rem);line-height:1.15;margin:0}p{margin:.35rem 0 0;color:#49586c}
nav{display:grid;gap:.7rem}.entry{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:.8rem;align-items:center;min-height:4.5rem;padding:.9rem 1rem;border:1px solid #dbe1e8;border-radius:1rem;background:#fff;color:#142139;text-decoration:none}
.entry strong{display:block;font-size:1.1rem}.entry small{display:block;margin-top:.16rem;color:#49586c;font-size:.875rem}.arrow{color:#be001b;font-weight:700}
.entry:hover{border-color:#be001b}.entry:focus-visible,.secondary:focus-visible{outline:3px solid #be001b;outline-offset:3px}
.secondary{display:inline-flex;min-height:44px;align-items:center;margin-top:.9rem;padding:.15rem .1rem;border:0;background:none;color:#49586c;font:inherit;font-size:.875rem;text-decoration:underline;cursor:pointer}
</style></head><body><main>
<header><img src="/icons/bolt-192.png" width="52" height="52" alt=""><div><h1>${title}</h1><p>Pruebas con datos ficticios</p></div></header>
${content}</main></body></html>`;
}

function entry(path, name, description) {
  return `<a class="entry" href="${path}"><span><strong>${name}</strong>${description ? `<small>${description}</small>` : ''}</span><span class="arrow" aria-hidden="true">→</span></a>`;
}

export function renderDemoHome() {
  return renderPage('BOLT demo reunión', `<nav aria-label="Accesos BOLT">
${entry('/', 'BOLT Cliente', 'Catálogo, carrito y pedidos de prueba')}
${entry(adminEntryPath, 'BOLT Admin', 'Pedidos y operación de tu sede')}
${entry('/conductor', 'BOLT Conductor', 'Despachos que tienes asignados')}
</nav><form method="post" action="/__demo/logout"><button class="secondary" type="submit">Salir de la demo</button></form>`);
}

export function renderCoordinationTools({ alerts, cargo, suba }) {
  return renderPage('Herramientas de prueba', `<nav aria-label="Ensayos de Coordinación">
${entry(suba, 'Simulación anterior de Suba')}
${cargo ? entry(cargo, 'Seguimiento de Rappi Cargo') : ''}
${alerts ? entry(alerts, 'Probar avisos por correo') : ''}
</nav><a class="secondary" href="${adminEntryPath}">Volver a BOLT Admin</a>`);
}
