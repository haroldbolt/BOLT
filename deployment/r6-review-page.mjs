const checks = [
  ['baseline', 'Disponibilidad inicial'],
  ['outageReceived', 'Recepción del aviso de caída'],
  ['retryDeduplicated', 'Reintento sin duplicar el aviso'],
  ['recoveryReceived', 'Recepción del aviso de recuperación'],
  ['securityReceived', 'Recepción del aviso de seguridad'],
];

const bogotaTime = new Intl.DateTimeFormat('es-CO', {
  dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Bogota',
});

function checkedTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) return null;
  return date;
}

export function renderR6Review(report) {
  const date = checkedTime(report?.checkedAt);
  const steps = date && report?.steps && typeof report.steps === 'object' ? report.steps : null;
  let verified = 0;
  let known = 0;
  const rows = checks.map(([key, label]) => {
    const result = steps && Object.hasOwn(steps, key) ? steps[key] : undefined;
    let status = 'Sin resultado';
    let style = 'missing';
    if (typeof result === 'boolean') {
      known++;
      if (result) verified++;
      status = result ? 'Verificado' : 'Sin verificar';
      style = result ? 'verified' : 'pending';
    }
    return `<div class="row"><dt>${label}</dt><dd class="${style}">${status}</dd></div>`;
  }).join('');
  const summary = known === checks.length
    ? `${verified} de ${checks.length} comprobaciones verificadas`
    : 'Sin resultado completo';
  const when = date
    ? `<p class="time">Ensayo del <time datetime="${date.toISOString()}">${bogotaTime.format(date)}</time> (Bogotá).</p>`
    : '<p class="time">Fecha del ensayo pendiente.</p>';

  return `<!doctype html>
<html lang="es-CO"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Alertas R6 · BOLT Demo</title>
<style>
  *{box-sizing:border-box} body{margin:0;background:#f5f7fa;color:#16233b;font:1rem/1.5 system-ui,-apple-system,sans-serif}
  main{max-width:44rem;margin:0 auto;padding:clamp(1rem,4vw,2rem)}
  header{padding:.5rem 0 1rem;border-bottom:1px solid #d5dde7}
  .brand{color:#b3001b;font-size:1.1rem;font-weight:800}
  h1{font-size:clamp(1.7rem,5vw,2.3rem);line-height:1.15;margin:1.2rem 0 .5rem}
  h2{font-size:1.2rem;line-height:1.3;margin:0} p{margin:.5rem 0}
  section{margin-top:1.2rem;padding:clamp(1rem,4vw,1.5rem);background:white;border:1px solid #d5dde7;border-radius:1rem}
  .time{color:#4a596e;font-size:.95rem} dl{margin:1rem 0 0}
  .row{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:.35rem 1rem;padding:.8rem 0;border-top:1px solid #e1e6ed}
  dt{font-weight:550;flex:1 1 12rem} dd{margin:0;border-radius:.5rem;padding:.18rem .55rem;font-weight:650}
  .verified{color:#135738;background:#e3f3e9}.pending{color:#774300;background:#fff1cf}.missing{color:#47546b;background:#eff2f6}
</style></head><body><main>
<header><span class="brand">BOLT Demo</span><h1>Comprobaciones de alertas R6</h1>
<p>Vista de solo lectura de un ensayo con datos de prueba. Abrir esta página muestra el resultado guardado.</p></header>
<section aria-labelledby="resultado"><h2 id="resultado">${summary}</h2>${when}
<dl>${rows}</dl></section></main></body></html>`;
}
